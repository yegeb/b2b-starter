"""Tests of the outcome check with a fake backend client."""

import contextlib
import io
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import check_outcomes  # noqa: E402
from seed_fixtures import SeedError  # noqa: E402

FIXTURES = {
    "batch": "b1",
    "merchants": [{"email": "m@example.test", "password": "x"}],
    "slots": [
        {
            "open": {"buyer": {"customer_id": "cus_open", "email": "o", "password": "x"}},
            "gated": {
                "buyer": {"customer_id": "cus_gated", "email": "g", "password": "x"},
                "approver": {"email": "a", "password": "x"},
            },
        }
    ],
}

MIX = {"browse": 50, "cart": 25, "approval": 15, "quote": 10}


class FakeBackend:
    """Answer the outcome check's Admin and Store calls from Python data."""

    def __init__(self, orders, approvals=None, quotes=None, revisions=None):
        self.orders = orders  # order ID -> (customer ID, cart ID)
        self.approvals = approvals or {}
        self.quotes = quotes or {}
        self.revisions = revisions or {}  # quote ID -> committed revision numbers
        self.cart_approvals: dict[str, list[str]] = {}  # cart ID -> committed approval IDs
        # Draft orders: the listing leaves them out and the detail read shows the draft.
        self.unlisted: set[str] = set()
        self.detail_reads: list[str] = []

    def call(self, method, path, body=None, token=None):
        if path.startswith("/auth/"):
            return {"token": "t"}
        if path.startswith("/admin/orders?"):
            customer = path.split("customer_id=")[1].split("&")[0]
            offset = int(path.split("offset=")[1])
            ids = sorted(o for o, (c, _cart) in self.orders.items() if c == customer)
            page = ids[offset : offset + check_outcomes.PAGE]
            orders = [
                {
                    "id": i,
                    "customer_id": customer,
                    "is_draft_order": False,
                    "cart": {"id": self.orders[i][1]},
                    "items": [{}],
                }
                for i in page
                if i not in self.unlisted
            ]
            return {"orders": orders, "count": len(ids)}
        if path.startswith("/admin/orders/"):
            order_id = path.split("/")[3].split("?")[0]
            self.detail_reads.append(order_id)
            return {
                "order": {
                    "id": order_id,
                    "customer_id": self.orders[order_id][0],
                    "is_draft_order": order_id in self.unlisted,
                    "items": [{}],
                }
            }
        if path.startswith("/store/approvals"):
            return {
                "carts_with_approvals": [
                    {"approvals": [{"id": i, "status": s} for i, s in self.approvals.items()]}
                ]
            }
        if path.startswith("/store/carts/") and "fields=id,*approvals" in path:
            cart_id = path.split("/")[3].split("?")[0]
            approvals = [{"id": a} for a in self.cart_approvals.get(cart_id, [])]
            return {"cart": {"id": cart_id, "approvals": approvals}}
        if path.startswith("/admin/quotes/") and "fields=id,revisions" in path:
            quote_id = path.split("/")[3].split("?")[0]
            numbers = self.revisions.get(quote_id, [])
            return {
                "quote": {
                    "id": quote_id,
                    "revisions": [{"id": f"qrev_{n}", "revision": n} for n in numbers],
                }
            }
        if path.startswith("/admin/quotes/"):
            quote_id = path.split("/")[3]
            return {"quote": {"status": "accepted", "customer_id": self.quotes[quote_id]}}
        raise AssertionError(f"unexpected call {method} {path}")


class FailingOrderBackend(FakeBackend):
    """Fail the order listing of the buyer of o2 as Client.call fails after its retries."""

    def call(self, method, path, body=None, token=None):
        if path.startswith("/admin/orders?customer_id=cus_gated&"):
            raise SeedError("GET /admin/orders?customer_id=cus_gated returned 503: unavailable")
        return super().call(method, path, body, token)


class OverlapBackend(FakeBackend):
    """Answer the first two order listings only when both are in flight."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.barrier = threading.Barrier(2, timeout=5)
        self.lock = threading.Lock()
        self.listings = 0

    def call(self, method, path, body=None, token=None):
        if path.startswith("/admin/orders?"):
            with self.lock:
                self.listings += 1
                first_two = self.listings <= 2
            if first_two:
                self.barrier.wait()
        return super().call(method, path, body, token)


def entry(journey, ok=True, error=None, **ids):
    return {"start_utc": "t", "slot": 0, "journey": journey, "ok": ok, "error": error, "ids": ids}


def counts(entries):
    result = {}
    for name in MIX:
        c = {"ok": 0, "failed": 0, "interrupted": 0}
        for e in entries:
            if e["journey"] == name:
                if e["ok"]:
                    c["ok"] += 1
                elif (e["error"] or "").startswith("interrupted"):
                    c["interrupted"] += 1
                else:
                    c["failed"] += 1
        result[name] = c
    return result


GOOD = [
    entry("browse", product="p"),
    entry("cart", cart="c1", completing_cart="c1", order="o1"),
    entry("approval", cart="c2", approval="ap1", completing_cart="c2", order="o2"),
    entry(
        "quote", cart="c3", quote="q1", quote_revision="r1", accepting_draft_order="o3", order="o3"
    ),
]
GOOD_ORDERS = {"o1": ("cus_open", "c1"), "o2": ("cus_gated", "c2"), "o3": ("cus_open", None)}


class OutcomeCheckTest(unittest.TestCase):
    def run_check(
        self,
        entries,
        orders,
        *,
        exit_code=0,
        users=None,
        summary_counts=None,
        revisions=None,
        cart_approvals=None,
        workers=1,
        backend_type=FakeBackend,
        unlisted=(),
    ):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run-1"
            run_dir.mkdir()
            (run_dir / "manifest.json").write_text(
                json.dumps({"mode": "smoke", "users": 2, "mix": MIX, "locust_exit_code": exit_code})
            )
            (run_dir / "summary.json").write_text(
                json.dumps(
                    {
                        "users": users or {"planned": 2, "started": 2, "failed_to_start": 0},
                        "journeys": summary_counts or counts(entries),
                    }
                )
            )
            (run_dir / "journeys.jsonl").write_text("".join(json.dumps(e) + "\n" for e in entries))
            backend = backend_type(
                orders,
                approvals={"ap1": "approved"},
                quotes={"q1": "cus_open"},
                revisions=revisions,
            )
            backend.cart_approvals = cart_approvals or {}
            backend.unlisted = set(unlisted)
            self.backend = backend
            return check_outcomes.evaluate(run_dir, FIXTURES, backend, workers=workers)

    def test_a_complete_run_passes_and_reports_side_effects(self):
        report = self.run_check(GOOD, GOOD_ORDERS)
        self.assertEqual(report["problems"], [])
        # The buyers' order listings carry every order: no order is read on its own.
        self.assertEqual(self.backend.detail_reads, [])
        self.assertEqual(report["result"], "pass")
        self.assertEqual(report["side_effects"], {"orders": 3, "quote_sends": 1})
        self.assertEqual(report["checked_records"], {"order": 3, "approval": 1, "quote": 1})

    def test_parallel_order_reads_keep_the_same_report(self):
        orders = {
            **GOOD_ORDERS,
            "o1": ("cus_gated", "c1"),
            "o9": ("cus_open", "c9"),
        }
        serial = self.run_check(GOOD, orders)
        parallel = self.run_check(GOOD, orders, workers=4)
        self.assertEqual(parallel, serial)
        self.assertEqual(parallel["result"], "fail")
        self.assertEqual(len(parallel["problems"]), 2)

    def test_an_order_that_the_listing_leaves_out_is_read_on_its_own(self):
        report = self.run_check(GOOD, GOOD_ORDERS, unlisted={"o2"})
        self.assertEqual(self.backend.detail_reads, ["o2"])
        self.assertIn("order o2 is still a draft", " ".join(report["problems"]))
        self.assertEqual(report["result"], "fail")

    def test_parallel_order_reads_overlap(self):
        report = self.run_check(GOOD, GOOD_ORDERS, workers=2, backend_type=OverlapBackend)
        self.assertEqual(report["result"], "pass")

    def test_a_failed_order_read_stops_the_check_with_any_worker_count(self):
        for workers in (1, 4):
            with self.subTest(workers=workers), self.assertRaisesRegex(SeedError, "cus_gated"):
                self.run_check(GOOD, GOOD_ORDERS, workers=workers, backend_type=FailingOrderBackend)

    def test_a_worker_count_outside_1_to_16_is_rejected(self):
        for workers in ("0", "17"):
            with (
                self.subTest(workers=workers),
                self.assertRaises(SystemExit) as stop,
                contextlib.redirect_stderr(io.StringIO()),
            ):
                check_outcomes.main(
                    ["--run-dir", "r", "--fixtures", "f.json", "--workers", workers],
                    client=FakeBackend({}),
                )
            self.assertEqual(stop.exception.code, 2)

    def test_an_empty_journal_fails(self):
        report = self.run_check([], {})
        self.assertEqual(report["result"], "fail")
        self.assertIn("The journal is empty.", report["problems"])
        self.assertIn("No quote journey succeeded.", report["problems"])

    def test_a_selected_journey_without_success_fails(self):
        entries = [*GOOD[:3], entry("quote", ok=False, error="POST /store/quotes: HTTP 500")]
        report = self.run_check(entries, {"o1": ("cus_open", "c1"), "o2": ("cus_gated", "c2")})
        self.assertEqual(report["problems"], ["No quote journey succeeded."])

    def test_a_nonzero_locust_exit_code_fails(self):
        report = self.run_check(GOOD, GOOD_ORDERS, exit_code=1)
        self.assertEqual(report["problems"], ["Locust exited with 1."])

    def test_fewer_started_users_than_planned_fails(self):
        users = {"planned": 2, "started": 1, "failed_to_start": 1}
        report = self.run_check(GOOD, GOOD_ORDERS, users=users)
        self.assertEqual(report["problems"], ["1 of 2 planned users started, 1 failed to start."])

    def test_a_stepped_run_that_stopped_early_compares_the_users_it_planned(self):
        # The manifest has the peak of all steps (2), but the run stopped at a
        # failed step and planned only 1 user.
        users = {"planned": 1, "started": 1, "failed_to_start": 0}
        report = self.run_check(GOOD, GOOD_ORDERS, users=users)
        self.assertEqual(report["problems"], [])
        users = {"planned": 1, "started": 0, "failed_to_start": 1}
        report = self.run_check(GOOD, GOOD_ORDERS, users=users)
        self.assertEqual(report["problems"], ["0 of 1 planned users started, 1 failed to start."])

    def test_a_quote_send_with_a_lost_response_names_its_committed_revision(self):
        lost = entry("quote", ok=False, error="interrupted", quote="q7", sending_quote="q7")
        never = entry("quote", ok=False, error="interrupted", quote="q8", sending_quote="q8")
        report = self.run_check([*GOOD, lost, never], GOOD_ORDERS, revisions={"q7": [1]})
        self.assertEqual(
            report["unrecorded_quote_sends"],
            [{"quote": "q7", "revision": "qrev_1", "revision_number": 1}],
        )

    def test_an_approval_request_with_a_lost_response_names_its_approvals(self):
        lost = entry("approval", ok=False, error="x", cart="c7", requesting_approval="c7")
        report = self.run_check([*GOOD, lost], GOOD_ORDERS, cart_approvals={"c7": ["ap7"]})
        self.assertEqual(
            report["unrecorded_approval_requests"],
            [{"approval": "ap7", "cart": "c7", "slot": 0}],
        )

    def test_journal_counts_that_differ_from_the_summary_fail(self):
        summary_counts = counts(GOOD)
        summary_counts["cart"] = {"ok": 2, "failed": 0, "interrupted": 0}
        report = self.run_check(GOOD, GOOD_ORDERS, summary_counts=summary_counts)
        self.assertEqual(len(report["problems"]), 1)
        self.assertIn("The journal counts cart", report["problems"][0])

    def test_an_order_that_no_journey_accounts_for_fails(self):
        report = self.run_check(GOOD, {**GOOD_ORDERS, "o9": ("cus_gated", "c9")})
        self.assertEqual(
            report["problems"],
            [
                "The backend holds 1 orders of the batch buyers that no journal line "
                "accounts for: o9."
            ],
        )

    def test_an_unfinished_completion_accounts_only_for_the_order_of_its_own_cart(self):
        unfinished = entry("cart", ok=False, error="x", cart="c9", completing_cart="c9")
        report = self.run_check([*GOOD, unfinished], {**GOOD_ORDERS, "o8": ("cus_gated", "c8")})
        self.assertEqual(
            report["problems"],
            [
                "The backend holds 1 orders of the batch buyers that no journal line "
                "accounts for: o8."
            ],
        )

    def test_an_order_of_an_interrupted_completion_is_accounted_for(self):
        interrupted = entry(
            "cart", ok=False, error="interrupted: stopped", cart="c9", completing_cart="c9"
        )
        report = self.run_check([*GOOD, interrupted], {**GOOD_ORDERS, "o9": ("cus_open", "c9")})
        self.assertEqual(report["problems"], [])
        self.assertEqual(report["orders_of_unfinished_journeys"], 1)
        # reconcile-load checks the notification of that order.
        self.assertEqual(
            report["unrecorded_orders"], [{"order": "o9", "cart": "c9", "customer_id": "cus_open"}]
        )

    def test_an_order_of_a_lost_quote_acceptance_is_accounted_for_by_its_id(self):
        lost = entry(
            "quote",
            ok=False,
            error="POST /store/quotes/{quote}/accept: HTTP 504",
            quote="q2",
            quote_revision="r2",
            accepting_draft_order="o8",
        )
        report = self.run_check([*GOOD, lost], {**GOOD_ORDERS, "o8": ("cus_open", None)})
        self.assertEqual(report["problems"], [])
        self.assertEqual(report["side_effects"], {"orders": 4, "quote_sends": 2})

    def test_a_recorded_order_that_the_backend_lacks_fails(self):
        failed = entry("cart", ok=False, error="x", cart="c7", order="o7")
        report = self.run_check([*GOOD, failed], GOOD_ORDERS)
        self.assertEqual(
            report["problems"], ["The journal records 1 orders that the backend lacks."]
        )

    def test_a_duplicate_order_fails(self):
        report = self.run_check(
            [*GOOD, entry("cart", ok=False, error="x", order="o1")], GOOD_ORDERS
        )
        self.assertIn("The journal records one order more than once.", report["problems"])


if __name__ == "__main__":
    unittest.main()


STOCK = {
    "variant_id": "var_stock",
    "inventory_item_id": "iitem_1",
    "location_id": "sloc_1",
    "initial_stock": 2,
}


class StockBackend(FakeBackend):
    """Orders hold lines of the stock variant; the inventory level is given."""

    def __init__(self, orders, units, reserved, stocked=2):
        super().__init__(orders)
        self.units = units  # order ID -> units of the stock variant
        self.level = {
            "location_id": "sloc_1",
            "stocked_quantity": stocked,
            "reserved_quantity": reserved,
        }

    def call(self, method, path, body=None, token=None):
        if path.startswith("/admin/inventory-items/iitem_1/location-levels"):
            return {"inventory_levels": [{"location_id": "other"}, self.level]}
        if path.startswith("/admin/orders?") and "items.variant_id" in path:
            listing = super().call(method, path, body, token)
            for order in listing["orders"]:
                units = self.units.get(order["id"], 0)
                order["items"] = [{"variant_id": "var_stock", "quantity": units}] if units else []
            return listing
        return super().call(method, path, body, token)


class StockCheckTest(unittest.TestCase):
    def run_check(self, entries, backend):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            mix = {"browse": 0, "cart": 0, "approval": 0, "quote": 0, "stock": 100}
            (run_dir / "manifest.json").write_text(
                json.dumps({"mode": "hpa", "users": 2, "mix": mix, "locust_exit_code": 0})
            )
            summary_counts = {name: {"ok": 0, "failed": 0, "interrupted": 0} for name in MIX}
            summary_counts["stock"] = {"ok": len(entries), "failed": 0, "interrupted": 0}
            (run_dir / "summary.json").write_text(
                json.dumps(
                    {
                        "users": {"planned": 2, "started": 2, "failed_to_start": 0},
                        "journeys": summary_counts,
                    }
                )
            )
            (run_dir / "journeys.jsonl").write_text("".join(json.dumps(e) + "\n" for e in entries))
            return check_outcomes.evaluate(run_dir, {**FIXTURES, "stock": STOCK}, backend)

    def entries(self, refused=1):
        placed = [
            entry("stock", cart=f"c{i}", completing_cart=f"c{i}", order=f"o{i}") for i in (1, 2)
        ]
        sold_out = [
            entry("stock", cart=f"c{i}", sold_out="POST /store/carts/{cart}/line-items")
            for i in range(3, 3 + refused)
        ]
        return placed + sold_out

    ORDERS = {"o1": ("cus_open", "c1"), "o2": ("cus_open", "c2")}

    def test_selling_exactly_the_stock_passes(self):
        report = self.run_check(self.entries(), StockBackend(self.ORDERS, {"o1": 1, "o2": 1}, 2))
        self.assertEqual(report["problems"], [])
        self.assertEqual(
            {k: report["stock"][k] for k in ("sold", "refused", "journeys_placed")},
            {"sold": 2, "refused": 1, "journeys_placed": 2},
        )

    def test_an_oversell_fails(self):
        orders = {**self.ORDERS, "o9": ("cus_open", "c9")}
        entries = [*self.entries(), entry("stock", cart="c9", completing_cart="c9", order="o9")]
        report = self.run_check(entries, StockBackend(orders, {"o1": 1, "o2": 1, "o9": 1}, 3))
        self.assertIn("Oversold: 3 units sold of a stock of 2.", report["problems"])

    def test_reservations_that_differ_from_the_sold_units_fail(self):
        report = self.run_check(self.entries(), StockBackend(self.ORDERS, {"o1": 1, "o2": 1}, 1))
        self.assertIn("The reserved quantity 1 differs from the 2 units sold.", report["problems"])

    def test_a_refusal_while_units_remain_fails(self):
        entries = [e for e in self.entries() if e["ids"].get("order") != "o2"]
        orders = {"o1": ("cus_open", "c1")}
        report = self.run_check(entries, StockBackend(orders, {"o1": 1}, 1))
        self.assertIn(
            "1 buyers were refused as sold out, but only 1 of 2 units sold.", report["problems"]
        )

    def test_a_run_without_the_stock_journey_skips_the_stock_check(self):
        report = OutcomeCheckTest.run_check(OutcomeCheckTest(), GOOD, GOOD_ORDERS)
        self.assertIsNone(report["stock"])
