"""Tests of the outcome check with a fake backend client."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import check_outcomes  # noqa: E402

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

    def __init__(self, orders, approvals=None, quotes=None):
        self.orders = orders  # order ID -> (customer ID, cart ID)
        self.approvals = approvals or {}
        self.quotes = quotes or {}

    def call(self, method, path, body=None, token=None):
        if path.startswith("/auth/"):
            return {"token": "t"}
        if path.startswith("/admin/orders?"):
            customer = path.split("customer_id=")[1].split("&")[0]
            offset = int(path.split("offset=")[1])
            ids = sorted(o for o, (c, _cart) in self.orders.items() if c == customer)
            page = ids[offset : offset + check_outcomes.PAGE]
            orders = [{"id": i, "cart": {"id": self.orders[i][1]}} for i in page]
            return {"orders": orders, "count": len(ids)}
        if path.startswith("/admin/orders/"):
            order_id = path.split("/")[3].split("?")[0]
            return {
                "order": {
                    "id": order_id,
                    "customer_id": self.orders[order_id][0],
                    "is_draft_order": False,
                    "items": [{}],
                }
            }
        if path.startswith("/store/approvals"):
            return {
                "carts_with_approvals": [
                    {"approvals": [{"id": i, "status": s} for i, s in self.approvals.items()]}
                ]
            }
        if path.startswith("/admin/quotes/"):
            quote_id = path.split("/")[3]
            return {"quote": {"status": "accepted", "customer_id": self.quotes[quote_id]}}
        raise AssertionError(f"unexpected call {method} {path}")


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
    def run_check(self, entries, orders, *, exit_code=0, users=None, summary_counts=None):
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
            backend = FakeBackend(orders, approvals={"ap1": "approved"}, quotes={"q1": "cus_open"})
            return check_outcomes.evaluate(run_dir, FIXTURES, backend)

    def test_a_complete_run_passes_and_reports_side_effects(self):
        report = self.run_check(GOOD, GOOD_ORDERS)
        self.assertEqual(report["problems"], [])
        self.assertEqual(report["result"], "pass")
        self.assertEqual(report["side_effects"], {"orders": 3, "quote_sends": 1})
        self.assertEqual(report["checked_records"], {"order": 3, "approval": 1, "quote": 1})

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
