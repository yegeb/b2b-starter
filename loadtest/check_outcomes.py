#!/usr/bin/env python3
"""Compare the journeys of one run with its run records and the backend.

The script reads manifest.json, summary.json and journeys.jsonl of a run
directory and the fixture file of its batch. It fails the run when:

* Locust exited with a nonzero code, or the run records are missing;
* fewer users started than the manifest planned;
* the journal is empty, or a journey that the run selects has no success;
* the journal counts differ from the counts in summary.json;
* a successful journey does not have its expected outcome in the backend:
  the order exists, is not a draft, belongs to the slot's buyer and holds one
  line; the approval is approved in the approver's company list; the quote
  is accepted and belongs to the slot's buyer;
* the backend holds an order of a batch buyer that the journal cannot
  account for. An order counts as accounted for when a journal line records
  its ID, or when a journey that did not finish recorded the completion of
  its cart or the acceptance of its draft order;
* the batch has a stock product (seed_fixtures.py --stock-units) and the
  backend sold more units than its stock, its reservations differ from the
  units sold, or it refused a buyer while units were still available.

It reports the orders and quote sends of the run, which feed the
notification and quote document functions (see loadtest/README.md). Use it
after a run on a fixture batch that no other run used. It writes
outcomes.json to the run directory and exits with 1 when a check fails.

Example:
    python3 loadtest/check_outcomes.py --run-dir ~/load/runs/<run-id> \\
        --fixtures ~/load/fixtures-b1.json
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from b2b_load.plan import CORE_JOURNEYS, JOURNEYS  # noqa: E402
from seed_fixtures import Client, SeedError  # noqa: E402

PAGE = 200
ORDER_JOURNEYS = ("cart", "approval", "quote", "stock")


def sign_in(client, actor: str, account: dict) -> str:
    return client.call(
        "POST",
        f"/auth/{actor}/emailpass",
        {"email": account["email"], "password": account["password"]},
    )["token"]


def read_json(path: Path) -> dict | None:
    return json.loads(path.read_text()) if path.exists() else None


# The order fields that the check compares. The listing of a customer's
# orders carries them, so one paged listing per buyer replaces a read per
# order: the 52,583 orders of a 1,200-user ceiling run took over 2 hours as
# single reads at 16 workers.
ORDER_FIELDS = "id,customer_id,is_draft_order,cart.id,items.id"


def orders_of(client, token: str, customer_id: str) -> dict[str, dict]:
    """Return the orders of one customer by ID, with the fields of ORDER_FIELDS."""
    orders: dict[str, dict] = {}
    offset = 0
    while True:
        listing = client.call(
            "GET",
            f"/admin/orders?customer_id={customer_id}&fields={ORDER_FIELDS}"
            f"&limit={PAGE}&offset={offset}",
            token=token,
        )
        for order in listing["orders"]:
            orders[order["id"]] = order
        offset += PAGE
        if offset >= listing["count"]:
            return orders


def order_of(client, token: str, order_id: str) -> dict:
    return client.call(
        "GET",
        f"/admin/orders/{order_id}?fields=id,customer_id,is_draft_order,*items",
        token=token,
    )["order"]


def selected_journeys(manifest: dict) -> list[str]:
    """The journeys that the run must complete at least once."""
    if manifest.get("mode") == "calibration":
        return list(CORE_JOURNEYS[: min(len(CORE_JOURNEYS), manifest.get("users", 0))])
    return [name for name, weight in (manifest.get("mix") or {}).items() if weight > 0]


def check_run_records(manifest, summary, entries) -> list[str]:
    problems: list[str] = []
    if manifest is None:
        return ["manifest.json is missing."]
    if manifest.get("locust_exit_code") != 0:
        problems.append(f"Locust exited with {manifest.get('locust_exit_code')}.")
    if summary is None:
        return [*problems, "summary.json is missing."]
    users = summary.get("users") or {}
    # A stepped run that stops at a failed step plans fewer users than its
    # peak, and summary.json records that count.
    planned = users.get("planned", manifest.get("users"))
    if users.get("started") != planned or users.get("failed_to_start"):
        problems.append(
            f"{users.get('started')} of {planned} planned users started, "
            f"{users.get('failed_to_start')} failed to start."
        )
    if not entries:
        problems.append("The journal is empty.")
    for name in selected_journeys(manifest):
        if not any(entry["ok"] and entry["journey"] == name for entry in entries):
            problems.append(f"No {name} journey succeeded.")
    for name in JOURNEYS:
        journal = {"ok": 0, "failed": 0, "interrupted": 0}
        for entry in entries:
            if entry["journey"] == name:
                interrupted = (entry.get("error") or "").startswith("interrupted")
                journal["ok" if entry["ok"] else "interrupted" if interrupted else "failed"] += 1
        counted = (summary.get("journeys") or {}).get(name)
        if counted is None and not any(journal.values()):
            # A summary from before the journey existed.
            continue
        if counted != journal:
            problems.append(f"The journal counts {name} as {journal}, summary.json as {counted}.")
    return problems


def variant_units(client, token: str, customer_id: str, variant_id: str) -> tuple[int, int]:
    """Return the units of one variant in the orders of one customer, and those orders."""
    units = orders = offset = 0
    while True:
        listing = client.call(
            "GET",
            f"/admin/orders?customer_id={customer_id}&fields=id,items.variant_id,items.quantity"
            f"&limit={PAGE}&offset={offset}",
            token=token,
        )
        for order in listing["orders"]:
            lines = [i for i in order.get("items") or [] if i.get("variant_id") == variant_id]
            units += sum(int(i.get("quantity") or 0) for i in lines)
            orders += bool(lines)
        offset += PAGE
        if offset >= listing["count"]:
            return units, orders


def check_stock(client, token: str, fixtures: dict, entries: list[dict]) -> dict:
    """Compare the units sold of the stock product with its stock and reservations.

    The shop must never sell more units than the stock. Each unplaced order
    keeps a reservation, so the reserved quantity equals the units sold. A
    buyer may be refused only when no unit is left.
    """
    stock = fixtures["stock"]
    sold = ordered = 0
    for slot in fixtures["slots"]:
        for kind in ("open", "gated"):
            units, orders = variant_units(
                client, token, slot[kind]["buyer"]["customer_id"], stock["variant_id"]
            )
            sold += units
            ordered += orders
    levels = client.call(
        "GET", f"/admin/inventory-items/{stock['inventory_item_id']}/location-levels", token=token
    )["inventory_levels"]
    level = next((lv for lv in levels if lv.get("location_id") == stock["location_id"]), {})
    stocked = level.get("stocked_quantity")
    reserved = level.get("reserved_quantity")
    journeys = [e for e in entries if e["journey"] == "stock"]
    refused = sum(1 for e in journeys if e["ok"] and "sold_out" in e["ids"])
    placed = sum(1 for e in journeys if e["ok"] and "order" in e["ids"])
    initial = stock["initial_stock"]
    problems = []
    if sold > initial:
        problems.append(f"Oversold: {sold} units sold of a stock of {initial}.")
    if reserved is not None and reserved != sold:
        problems.append(f"The reserved quantity {reserved} differs from the {sold} units sold.")
    if stocked is not None and stocked != initial:
        problems.append(f"The stocked quantity changed from {initial} to {stocked}.")
    if refused and sold < initial:
        problems.append(
            f"{refused} buyers were refused as sold out, but only {sold} of {initial} units sold."
        )
    return {
        "initial_stock": initial,
        "sold": sold,
        "orders": ordered,
        "stocked_quantity": stocked,
        "reserved_quantity": reserved,
        "journeys_placed": placed,
        "refused": refused,
        "problems": problems,
    }


def evaluate(run_dir: Path, fixtures: dict, client, *, workers: int = 1) -> dict:
    manifest = read_json(run_dir / "manifest.json")
    summary = read_json(run_dir / "summary.json")
    journal_path = run_dir / "journeys.jsonl"
    entries = [
        json.loads(line)
        for line in (journal_path.read_text().splitlines() if journal_path.exists() else [])
        if line.strip()
    ]
    problems = check_run_records(manifest, summary, entries)

    merchant = sign_in(client, "user", fixtures["merchants"][0])
    slots = fixtures["slots"]
    checked = {"order": 0, "approval": 0, "quote": 0}
    approvals_by_slot: dict[int, dict[str, str]] = {}

    order_ids = dict.fromkeys(
        entry["ids"]["order"]
        for entry in entries
        if entry["ok"]
        and entry["journey"] in ORDER_JOURNEYS
        and (entry["journey"] != "stock" or "order" in entry["ids"])
    )
    customers = dict.fromkeys(
        slot[kind]["buyer"]["customer_id"] for slot in slots for kind in ("open", "gated")
    )
    get_order = partial(order_of, client, merchant)
    get_orders = partial(orders_of, client, merchant)

    def approvals_of(slot: int) -> dict[str, str]:
        token = sign_in(client, "customer", slots[slot]["gated"]["approver"])
        listing = client.call("GET", "/store/approvals?status=approved&limit=1000", token=token)
        return {
            approval["id"]: approval["status"]
            for cart in listing.get("carts_with_approvals") or []
            for approval in cart.get("approvals") or []
        }

    def quote_of(quote_id: str) -> dict:
        return client.call("GET", f"/admin/quotes/{quote_id}", token=merchant)["quote"]

    approval_slots = sorted(
        {entry["slot"] for entry in entries if entry["ok"] and entry["journey"] == "approval"}
    )
    quote_ids = list(
        dict.fromkeys(
            entry["ids"]["quote"]
            for entry in entries
            if entry["ok"] and entry["journey"] == "quote"
        )
    )
    executor = ThreadPoolExecutor(max_workers=workers)
    try:
        orders_by_customer = dict(zip(customers, executor.map(get_orders, customers), strict=True))
        order_details = {
            order_id: order
            for orders in orders_by_customer.values()
            for order_id, order in orders.items()
        }
        # An order that the listing leaves out, for example a draft, is read
        # on its own, so the check still reports what is wrong with it.
        unlisted = [order_id for order_id in order_ids if order_id not in order_details]
        order_details.update(zip(unlisted, executor.map(get_order, unlisted), strict=True))
        approvals_by_slot.update(
            zip(approval_slots, executor.map(approvals_of, approval_slots), strict=True)
        )
        quotes = dict(zip(quote_ids, executor.map(quote_of, quote_ids), strict=True))
    finally:
        executor.shutdown(cancel_futures=True)

    for entry in entries:
        if not entry["ok"]:
            continue
        slot = slots[entry["slot"]]
        ids = entry["ids"]
        name = entry["journey"]
        where = f"{name} journey at {entry['start_utc']} (slot {entry['slot']})"
        buyer = slot["gated" if name == "approval" else "open"]["buyer"]["customer_id"]
        if name == "stock" and "order" not in ids:
            continue
        if name in ORDER_JOURNEYS:
            order = order_details[ids["order"]]
            checked["order"] += 1
            if order.get("is_draft_order"):
                problems.append(f"{where}: order {ids['order']} is still a draft")
            if order.get("customer_id") != buyer:
                problems.append(
                    f"{where}: order {ids['order']} belongs to {order.get('customer_id')}"
                )
            if len(order.get("items") or []) != 1:
                problems.append(
                    f"{where}: order {ids['order']} has {len(order.get('items') or [])} lines"
                )
        if name == "approval":
            checked["approval"] += 1
            status = approvals_by_slot[entry["slot"]].get(ids["approval"])
            if status != "approved":
                problems.append(f"{where}: approval {ids['approval']} is {status}")
        if name == "quote":
            quote = quotes[ids["quote"]]
            checked["quote"] += 1
            if quote.get("status") != "accepted":
                problems.append(f"{where}: quote {ids['quote']} is {quote.get('status')}")
            if quote.get("customer_id") != buyer:
                problems.append(
                    f"{where}: quote {ids['quote']} belongs to {quote.get('customer_id')}"
                )

    # Every order of the batch buyers must be accounted for. Read every slot,
    # not only the slots in the journal: a user can stop before its first
    # journal line.
    recorded = [entry["ids"]["order"] for entry in entries if "order" in entry["ids"]]
    recorded_ids = set(recorded)
    if len(recorded) != len(recorded_ids):
        problems.append("The journal records one order more than once.")
    backend: dict[str, str | None] = {}
    buyers: dict[str, str] = {}
    for customer, orders in orders_by_customer.items():
        backend.update(
            {order_id: (order.get("cart") or {}).get("id") for order_id, order in orders.items()}
        )
        buyers.update(dict.fromkeys(orders, customer))
    missing = recorded_ids - backend.keys()
    if missing:
        problems.append(f"The journal records {len(missing)} orders that the backend lacks.")
    # A journey that did not finish can still have created its order: match
    # the order by the cart that it completed, or by the draft order of the
    # quote that it accepted, which keeps its ID as the order ID.
    unfinished = [entry["ids"] for entry in entries if "order" not in entry["ids"]]
    completing_carts = {ids["completing_cart"] for ids in unfinished if "completing_cart" in ids}
    accepting_drafts = {
        ids["accepting_draft_order"] for ids in unfinished if "accepting_draft_order" in ids
    }
    unrecorded = {order: cart for order, cart in backend.items() if order not in recorded_ids}
    unaccounted = sorted(
        order
        for order, cart in unrecorded.items()
        if order not in accepting_drafts and cart not in completing_carts
    )
    if unaccounted:
        problems.append(
            f"The backend holds {len(unaccounted)} orders of the batch buyers that no journal "
            f"line accounts for: {', '.join(unaccounted[:5])}."
        )

    # A quote send whose response was lost has no revision in the journal.
    # Its committed revisions name the PDFs that reconcile-load checks.
    unrecorded_sends = []
    for entry in entries:
        ids = entry["ids"]
        if "sending_quote" in ids and "quote_revision" not in ids:
            quote = client.call(
                "GET",
                f"/admin/quotes/{ids['sending_quote']}?fields=id,revisions.id,revisions.revision",
                token=merchant,
            )["quote"]
            unrecorded_sends += [
                {"quote": quote["id"], "revision": r["id"], "revision_number": r["revision"]}
                for r in quote.get("revisions") or []
            ]

    # An approval request whose response was lost has no approval IDs in
    # the journal. The approvals of its cart name the notifications that
    # reconcile-load checks.
    unrecorded_approvals = []
    buyer_tokens: dict[int, str] = {}
    for entry in entries:
        ids = entry["ids"]
        if "requesting_approval" in ids and "approval_requests" not in ids:
            if entry["slot"] not in buyer_tokens:
                account = slots[entry["slot"]]["gated"]["buyer"]
                buyer_tokens[entry["slot"]] = sign_in(client, "customer", account)
            buyer = buyer_tokens[entry["slot"]]
            cart = client.call(
                "GET",
                f"/store/carts/{ids['requesting_approval']}?fields=id,*approvals",
                token=buyer,
            )["cart"]
            unrecorded_approvals += [
                {"approval": approval["id"], "cart": cart["id"], "slot": entry["slot"]}
                for approval in cart.get("approvals") or []
            ]

    stock = None
    if fixtures.get("stock") and any(entry["journey"] == "stock" for entry in entries):
        stock = check_stock(client, merchant, fixtures, entries)
        problems += stock["problems"]

    quote_sends = sum(1 for entry in entries if "quote_revision" in entry["ids"])
    report = {
        "run_id": run_dir.resolve().name,
        "fixture_batch": fixtures["batch"],
        "locust_exit_code": (manifest or {}).get("locust_exit_code"),
        "users": (summary or {}).get("users"),
        "journeys": len(entries),
        "successful_journeys": sum(1 for entry in entries if entry["ok"]),
        "checked_records": checked,
        "backend_orders": len(backend),
        "journal_orders": len(recorded_ids),
        "orders_of_unfinished_journeys": len(unrecorded),
        # The orders that the journal cannot name, for async_check.py
        # reconcile-load: an order from a cart sends a notification.
        "unrecorded_quote_sends": unrecorded_sends,
        "unrecorded_approval_requests": unrecorded_approvals,
        "unrecorded_orders": [
            {"order": order, "cart": cart, "customer_id": buyers.get(order)}
            for order, cart in sorted(unrecorded.items())
        ],
        "side_effects": {"orders": len(backend), "quote_sends": quote_sends},
        "stock": stock,
        "problems": problems,
        "result": "pass" if not problems else "fail",
    }
    return report


def main(argv: list[str] | None = None, client=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--fixtures", required=True, type=Path)
    parser.add_argument("--api-url", help="Medusa base URL (default: the URL of the fixture file)")
    parser.add_argument(
        "--workers", type=int, default=1, help="Concurrent order reads, from 1 to 16 (default: 1)"
    )
    args = parser.parse_args(argv)
    if not 1 <= args.workers <= 16:
        parser.error("--workers must be from 1 to 16")

    fixtures = json.loads(args.fixtures.read_text())
    if client is None:
        client = Client(args.api_url or fixtures["api_url"])
        client.publishable_key = fixtures["publishable_key"]
    report = evaluate(args.run_dir, fixtures, client, workers=args.workers)
    (args.run_dir / "outcomes.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({k: v for k, v in report.items() if k != "problems"}))
    for problem in report["problems"][:50]:
        print(f"FAIL {problem}")
    return 0 if report["result"] == "pass" else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SeedError as error:
        print(f"Check failed: {error}", file=sys.stderr)
        sys.exit(1)
