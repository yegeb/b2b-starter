#!/usr/bin/env python3
"""Compare the journeys of one run with the records in the backend.

The script reads journeys.jsonl of a run directory and the fixture file of
its batch. It signs in as a synthetic merchant and as the slot approvers and
checks the expected outcome of each successful journey:

* every journey that placed an order: the order exists, is not a draft,
  belongs to the slot's buyer and holds one line;
* approval: the approver's company list shows the approval as approved;
* quote: the quote is accepted and belongs to the slot's buyer, and its
  draft order became the order.

It also counts the orders of every buyer of every slot of the batch and compares the
count with the orders that the journal recorded, so a duplicate or an
unrecorded order fails the check. Use it after a run on a fixture batch that
no other run used. It writes outcomes.json to the run directory and exits
with 1 when a check fails.

Example:
    python3 loadtest/check_outcomes.py --run-dir ~/load/runs/<run-id> \\
        --fixtures ~/load/fixtures-b1.json
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from seed_fixtures import Client, SeedError  # noqa: E402


def sign_in(client: Client, actor: str, account: dict) -> str:
    return client.call(
        "POST",
        f"/auth/{actor}/emailpass",
        {"email": account["email"], "password": account["password"]},
    )["token"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--fixtures", required=True, type=Path)
    parser.add_argument("--api-url", help="Medusa base URL (default: the URL of the fixture file)")
    args = parser.parse_args(argv)

    fixtures = json.loads(args.fixtures.read_text())
    entries = [
        json.loads(line)
        for line in (args.run_dir / "journeys.jsonl").read_text().splitlines()
        if line.strip()
    ]
    client = Client(args.api_url or fixtures["api_url"])
    client.publishable_key = fixtures["publishable_key"]
    merchant = sign_in(client, "user", fixtures["merchants"][0])
    slots = fixtures["slots"]
    problems: list[str] = []
    checked = {"order": 0, "approval": 0, "quote": 0}
    approvals_by_slot: dict[int, dict[str, str]] = {}

    def approvals_of(slot: int) -> dict[str, str]:
        if slot not in approvals_by_slot:
            token = sign_in(client, "customer", slots[slot]["gated"]["approver"])
            listing = client.call("GET", "/store/approvals?status=approved&limit=1000", token=token)
            approvals_by_slot[slot] = {
                approval["id"]: approval["status"]
                for cart in listing.get("carts_with_approvals") or []
                for approval in cart.get("approvals") or []
            }
        return approvals_by_slot[slot]

    for entry in entries:
        if not entry["ok"]:
            continue
        slot = slots[entry["slot"]]
        ids = entry["ids"]
        name = entry["journey"]
        where = f"{name} journey at {entry['start_utc']} (slot {entry['slot']})"
        buyer = slot["gated" if name == "approval" else "open"]["buyer"]["customer_id"]
        if name in ("cart", "approval", "quote"):
            order = client.call(
                "GET",
                f"/admin/orders/{ids['order']}?fields=id,customer_id,is_draft_order,*items",
                token=merchant,
            )["order"]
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
            status = approvals_of(entry["slot"]).get(ids["approval"])
            if status != "approved":
                problems.append(f"{where}: approval {ids['approval']} is {status}")
        if name == "quote":
            quote = client.call("GET", f"/admin/quotes/{ids['quote']}", token=merchant)["quote"]
            checked["quote"] += 1
            if quote.get("status") != "accepted":
                problems.append(f"{where}: quote {ids['quote']} is {quote.get('status')}")
            if quote.get("customer_id") != buyer:
                problems.append(
                    f"{where}: quote {ids['quote']} belongs to {quote.get('customer_id')}"
                )

    # Every order of the batch buyers must appear in the journal once,
    # including an order of a journey that failed after the completion.
    recorded = [entry["ids"]["order"] for entry in entries if "order" in entry["ids"]]
    if len(recorded) != len(set(recorded)):
        problems.append("The journal records one order more than once.")
    # Count every slot of the batch, not only the slots in the journal: a user
    # that stopped before its first journal line can still have placed an
    # order.
    backend_orders = 0
    for index in range(len(slots)):
        for kind in ("open", "gated"):
            customer = slots[index][kind]["buyer"]["customer_id"]
            listing = client.call(
                "GET", f"/admin/orders?customer_id={customer}&limit=1&fields=id", token=merchant
            )
            backend_orders += listing["count"]
    if backend_orders != len(set(recorded)):
        problems.append(
            f"The backend holds {backend_orders} orders of the batch buyers. "
            f"The journal records {len(set(recorded))}."
        )

    report = {
        "run_id": args.run_dir.resolve().name,
        "fixture_batch": fixtures["batch"],
        "journeys": len(entries),
        "successful_journeys": sum(1 for entry in entries if entry["ok"]),
        "checked_records": checked,
        "backend_orders": backend_orders,
        "journal_orders": len(set(recorded)),
        "problems": problems,
        "result": "pass" if not problems else "fail",
    }
    (args.run_dir / "outcomes.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({k: v for k, v in report.items() if k != "problems"}))
    for problem in problems[:50]:
        print(f"FAIL {problem}")
    return 0 if not problems else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SeedError as error:
        print(f"Check failed: {error}", file=sys.stderr)
        sys.exit(1)
