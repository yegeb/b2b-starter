"""Unit tests of the request helpers and the journey assertions.

A fake Locust client answers each route template from a table, so the
tests run without Locust and without a backend.
"""

import json
import random
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from b2b_load import journeys as journeys_module  # noqa: E402
from b2b_load.http import Api, JourneyFailure, page_problem  # noqa: E402
from b2b_load.journeys import Journeys, Outcome, Session  # noqa: E402


class FakeResponse:
    def __init__(self, status, body, name=None):
        self.status_code = status
        self.text = body if isinstance(body, str) else json.dumps(body)
        self.result = None
        # Locust reports the request under request_meta["name"] at the exit.
        self.request_meta = {"name": name}

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def success(self):
        self.result = "success"

    def failure(self, message):
        self.result = f"failure: {message}"


class FakeClient:
    """Answer requests by (method, name) and record what was sent."""

    def __init__(self, routes):
        self.routes = routes
        self.sent = []

    def request(self, method, url, **kwargs):
        name = kwargs["name"]
        self.sent.append((method, url, kwargs))
        answer = self.routes[(method, name)]
        # A list holds the answers of consecutive requests, the last one repeats.
        if isinstance(answer, list):
            answer = answer.pop(0) if len(answer) > 1 else answer[0]
        status, body = answer
        response = FakeResponse(status, body, name)
        self.sent[-1] = (method, url, kwargs, response)
        return response


# The body of a busy inventory lock since #257: Medusa answers every
# conflict with this body.
CONFLICT = {
    "code": "invalid_state_error",
    "type": "conflict",
    "message": "The request conflicted with another request. You may retry the request "
    "with the provided Idempotency-Key.",
}

FIXTURES = {
    "country": "dk",
    "region_id": "reg_1",
    "variant": {"id": "variant_1", "product_title": "Webcam", "unit_price": 59},
    "products": [{"handle": "webcam", "title": "Webcam"}],
    "search": {"term": "webcam", "product_id": "prod_1", "handle": "webcam"},
}

SESSION = Session(
    slot=0,
    open_company_id="comp_open",
    open_buyer_email="buyer@example.test",
    open_buyer_token="buyer-token",
    gated_company_id="comp_gated",
    gated_buyer_email="gated@example.test",
    gated_buyer_token="gated-token",
    approver_token="approver-token",
    merchant_token="merchant-token",
)


def checkout_routes(quantity, complete):
    return {
        ("POST", "/store/carts"): (200, {"cart": {"id": "cart_1"}}),
        ("POST", "/store/carts/{cart}/line-items"): (
            200,
            {"cart": {"items": [{"variant_id": "variant_1", "quantity": quantity}]}},
        ),
        ("GET", "/{country}/cart"): (200, "<html>Webcam</html>"),
        ("GET", "/store/shipping-options"): (200, {"shipping_options": [{"id": "so_1"}]}),
        ("POST", "/store/carts/{cart}/shipping-methods"): (200, {"cart": {"total": 128}}),
        ("POST", "/store/payment-collections"): (200, {"payment_collection": {"id": "pay_1"}}),
        ("POST", "/store/payment-collections/{collection}/payment-sessions"): (200, {}),
        ("POST", "/store/carts/{cart}/complete"): (200, complete),
    }


def journeys(client, seed=1):
    api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
    return Journeys(api, FIXTURES, SESSION, random.Random(seed))


class ApiTest(unittest.TestCase):
    def test_a_request_without_a_response_reports_the_client_error(self):
        client = FakeClient({("POST", "/store/carts"): (0, "")})
        api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
        request = client.request

        def failing(method, url, **kwargs):
            response = request(method, url, **kwargs)
            response.error = ConnectionResetError(104, "Connection reset by peer")
            return response

        client.request = failing
        with self.assertRaisesRegex(JourneyFailure, "HTTP 0: ConnectionResetError: .*reset"):
            api.call("POST", "/store/carts", body={})
        self.assertIn("ConnectionResetError", client.sent[-1][3].result)

    def test_names_the_request_by_route_template_and_sends_the_keys(self):
        client = FakeClient({("GET", "/store/quotes/{quote}"): (200, {"quote": {}})})
        api = Api(client, "https://shop.example/", "https://api.example/", "pk_test")
        api.call("GET", "/store/quotes/{quote}", path={"quote": "quo_1"}, token="t")
        method, url, kwargs, response = client.sent[0]
        self.assertEqual(url, "https://api.example/store/quotes/quo_1")
        self.assertEqual(kwargs["name"], "/store/quotes/{quote}")
        self.assertEqual(kwargs["headers"]["x-publishable-api-key"], "pk_test")
        self.assertEqual(kwargs["headers"]["authorization"], "Bearer t")
        self.assertEqual(response.result, "success")

    def test_admin_requests_carry_no_publishable_key(self):
        client = FakeClient({("GET", "/admin/quotes/{quote}"): (200, {})})
        api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
        api.call("GET", "/admin/quotes/{quote}", path={"quote": "quo_1"}, token="t")
        self.assertNotIn("x-publishable-api-key", client.sent[0][2]["headers"])

    def test_unexpected_body_fails_the_request(self):
        client = FakeClient({("GET", "/store/quotes/{quote}"): (200, {})})
        api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
        with self.assertRaisesRegex(JourneyFailure, "unexpected body: KeyError"):
            api.call(
                "GET",
                "/store/quotes/{quote}",
                path={"quote": "q"},
                check=lambda body: body["quote"]["status"],
            )
        self.assertTrue(client.sent[0][3].result.startswith("failure: unexpected body"))

    def test_unexpected_status_fails_the_request_and_the_journey(self):
        client = FakeClient({("POST", "/store/carts"): (403, {"message": "Forbidden"})})
        api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
        with self.assertRaisesRegex(JourneyFailure, "HTTP 403"):
            api.call("POST", "/store/carts", body={})
        self.assertTrue(client.sent[0][3].result.startswith("failure: HTTP 403"))

    def test_page_with_error_boundary_fails_despite_http_200(self):
        body = "<h2>Application error: a server-side exception has occurred</h2>"
        client = FakeClient({("GET", "/{country}"): (200, body)})
        api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
        with self.assertRaisesRegex(JourneyFailure, "error boundary"):
            api.page("/{country}", path={"country": "dk"})
        self.assertEqual(client.sent[0][3].result, "failure: the page rendered the error boundary")

    def test_page_sends_the_session_cookies(self):
        client = FakeClient({("GET", "/{country}/cart"): (200, "<html></html>")})
        api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
        api.page("/{country}/cart", path={"country": "dk"}, cookies={"a": "1", "b": "2"})
        self.assertEqual(client.sent[0][2]["headers"]["cookie"], "a=1; b=2")

    def test_page_problem_accepts_html_escaped_text(self):
        self.assertIsNone(page_problem("<title>16&quot; Laptop</title>", ('16" Laptop',)))
        self.assertIn("does not contain", page_problem("<html></html>", ("Webcam",)))


class CheckoutJourneyTest(unittest.TestCase):
    def quantity(self, seed):
        return random.Random(seed).randint(1, 3)

    def test_cart_journey_records_the_order(self):
        quantity = self.quantity(1)
        complete = {
            "type": "order",
            "order": {"id": "order_1", "total": 128, "items": [{"quantity": quantity}]},
        }
        client = FakeClient(checkout_routes(quantity, complete))
        out = Outcome()
        journeys(client).cart(out)
        self.assertEqual(
            out.ids, {"cart": "cart_1", "completing_cart": "cart_1", "order": "order_1"}
        )
        cart_body = client.sent[0][2]["json"]
        self.assertEqual(cart_body["metadata"], {"company_id": "comp_open"})
        self.assertEqual(client.sent[0][2]["headers"]["authorization"], "Bearer buyer-token")

    def test_a_busy_inventory_lock_is_retried_apart_from_the_errors(self):
        quantity = self.quantity(1)
        complete = {
            "type": "order",
            "order": {"id": "order_1", "total": 128, "items": [{"quantity": quantity}]},
        }
        busy = (409, CONFLICT)
        routes = checkout_routes(quantity, complete)
        routes[("POST", "/store/carts/{cart}/complete")] = [busy, (200, complete)]
        client = FakeClient(routes)
        out = Outcome()
        pauses = []
        with mock.patch.object(journeys_module, "pause", pauses.append):
            journeys(client).cart(out)
        self.assertEqual(out.ids["order"], "order_1")
        self.assertEqual(out.ids["complete_retries"], 1)
        self.assertEqual(len(pauses), 1)
        self.assertTrue(1.0 <= pauses[0] <= 2.0)
        attempts = [x[3] for x in client.sent if x[2]["name"] == "/store/carts/{cart}/complete"]
        # The 409 counts as a success under its own name, not as an error.
        self.assertEqual(
            [(a.request_meta["name"], a.result) for a in attempts],
            [
                ("/store/carts/{cart}/complete [409 retry]", "success"),
                ("/store/carts/{cart}/complete", "success"),
            ],
        )

    def test_a_lock_that_stays_busy_fails_on_the_last_attempt(self):
        quantity = self.quantity(1)
        busy = (409, CONFLICT)
        routes = checkout_routes(quantity, {})
        routes[("POST", "/store/carts/{cart}/complete")] = [busy]
        client = FakeClient(routes)
        out = Outcome()
        with (
            mock.patch.object(journeys_module, "pause", lambda _s: None),
            self.assertRaisesRegex(JourneyFailure, "HTTP 409"),
        ):
            journeys(client).cart(out)
        attempts = [x[3] for x in client.sent if x[2]["name"] == "/store/carts/{cart}/complete"]
        self.assertEqual(len(attempts), journeys_module.COMPLETE_ATTEMPTS)
        self.assertTrue(attempts[-1].result.startswith("failure: HTTP 409"))
        self.assertEqual(out.ids["complete_retries"], journeys_module.COMPLETE_ATTEMPTS - 1)

    def test_another_conflict_is_not_retried(self):
        quantity = self.quantity(1)
        routes = checkout_routes(quantity, {})
        other = {"code": "invalid_request_error", "type": "not_allowed", "message": "other"}
        routes[("POST", "/store/carts/{cart}/complete")] = (409, other)
        client = FakeClient(routes)
        with self.assertRaisesRegex(JourneyFailure, "HTTP 409"):
            journeys(client).cart(Outcome())
        attempts = [x for x in client.sent if x[2]["name"] == "/store/carts/{cart}/complete"]
        self.assertEqual(len(attempts), 1)

    def test_completion_error_with_http_200_fails_the_journey(self):
        quantity = self.quantity(1)
        complete = {"type": "cart", "cart": {}, "error": {"message": "Cart requires approval"}}
        client = FakeClient(checkout_routes(quantity, complete))
        out = Outcome()
        with self.assertRaisesRegex(JourneyFailure, "no order: Cart requires approval"):
            journeys(client).cart(out)
        self.assertNotIn("order", out.ids)
        # The completion was attempted, so the outcome check can attribute
        # an order that the backend created anyway.
        self.assertEqual(out.ids["completing_cart"], "cart_1")
        # The endpoint request fails too, not only the journey.
        complete = next(x for x in client.sent if x[2]["name"] == "/store/carts/{cart}/complete")
        self.assertEqual(complete[3].result, "failure: no order: Cart requires approval")

    def test_order_total_that_differs_from_the_cart_fails_the_journey(self):
        quantity = self.quantity(1)
        complete = {
            "type": "order",
            "order": {"id": "order_1", "total": 1, "items": [{"quantity": quantity}]},
        }
        client = FakeClient(checkout_routes(quantity, complete))
        out = Outcome()
        with self.assertRaisesRegex(JourneyFailure, "differs from the cart total"):
            journeys(client).cart(out)
        # The order exists, so the journal keeps its ID for the outcome check.
        self.assertEqual(out.ids["order"], "order_1")


class ApprovalJourneyTest(unittest.TestCase):
    def routes(self, listing):
        quantity = random.Random(1).randint(1, 3)
        complete = {
            "type": "order",
            "order": {"id": "order_2", "total": 128, "items": [{"quantity": quantity}]},
        }
        routes = checkout_routes(quantity, complete)
        routes[("POST", "/store/carts/{cart}/approvals")] = (200, {"approvals": []})
        routes[("GET", "/store/approvals")] = (200, listing)
        routes[("POST", "/store/approvals/{approval}")] = (
            200,
            {"approval": {"status": "approved"}},
        )
        return routes

    def test_approver_approves_the_request_of_its_own_cart(self):
        listing = {
            "carts_with_approvals": [
                {"id": "cart_other", "approvals": [{"id": "appr_other", "status": "pending"}]},
                {"id": "cart_1", "approvals": [{"id": "appr_1", "status": "pending"}]},
            ]
        }
        client = FakeClient(self.routes(listing))
        out = Outcome()
        journeys(client).approval(out)
        approve = next(s for s in client.sent if s[2]["name"] == "/store/approvals/{approval}")
        self.assertTrue(approve[1].endswith("/store/approvals/appr_1"))
        self.assertEqual(approve[2]["headers"]["authorization"], "Bearer approver-token")
        self.assertEqual(
            out.ids,
            {
                "cart": "cart_1",
                "requesting_approval": "cart_1",
                "approval": "appr_1",
                "completing_cart": "cart_1",
                "order": "order_2",
            },
        )

    def test_missing_request_in_the_pending_list_fails_the_journey(self):
        listing = {
            "carts_with_approvals": [
                {"id": "cart_other", "approvals": [{"id": "a", "status": "pending"}]}
            ]
        }
        client = FakeClient(self.routes(listing))
        with self.assertRaisesRegex(JourneyFailure, "no approval for cart cart_1"):
            journeys(client).approval(Outcome())


class QuoteJourneyTest(unittest.TestCase):
    def routes(self, buyer_price):
        quantity = random.Random(1).randint(1, 3)
        quote = {
            "id": "quo_1",
            "status": "pending_merchant",
            "draft_order_id": "order_draft",
            "draft_order": {"items": [{"id": "item_1", "unit_price": 59}]},
        }
        routes = checkout_routes(quantity, {})
        routes.update(
            {
                ("POST", "/store/quotes"): (200, {"quote": quote}),
                ("GET", "/admin/quotes/{quote}/preview"): (200, {"edit_version": 2}),
                ("POST", "/admin/order-edits/{order}/items/item/{item}"): (200, {}),
                ("POST", "/admin/quotes/{quote}/send"): (
                    200,
                    {"quote": {"status": "pending_customer"}, "revision": {"id": "rev_1"}},
                ),
                ("GET", "/store/quotes/{quote}"): (200, {"quote": {"status": "pending_customer"}}),
                ("GET", "/store/quotes/{quote}/preview"): (
                    200,
                    {"quote": {"order_preview": {"items": [{"unit_price": buyer_price}]}}},
                ),
                ("POST", "/store/quotes/{quote}/accept"): (200, {"quote": {"status": "accepted"}}),
            }
        )
        return routes, quantity

    def test_merchant_lowers_the_price_sends_and_the_buyer_accepts(self):
        routes, quantity = self.routes(47.2)
        client = FakeClient(routes)
        out = Outcome()
        journeys(client).quote(out)
        edit = next(s for s in client.sent if "order-edits" in s[2]["name"])
        self.assertTrue(edit[1].endswith("/admin/order-edits/order_draft/items/item/item_1"))
        self.assertEqual(edit[2]["json"], {"quantity": quantity, "unit_price": 47.2})
        self.assertEqual(edit[2]["headers"]["authorization"], "Bearer merchant-token")
        send = next(s for s in client.sent if s[2]["name"] == "/admin/quotes/{quote}/send")
        self.assertEqual(send[2]["json"], {"edit_version": 2})
        self.assertEqual(
            out.ids,
            {
                "cart": "cart_1",
                "quote": "quo_1",
                "sending_quote": "quo_1",
                "quote_revision": "rev_1",
                "accepting_draft_order": "order_draft",
                "order": "order_draft",
            },
        )

    def test_a_buyer_price_other_than_the_merchant_price_fails(self):
        routes, _quantity = self.routes(59)
        out = Outcome()
        with self.assertRaisesRegex(JourneyFailure, r"unit prices are \[59.0\], expected \[47.2\]"):
            journeys(FakeClient(routes)).quote(out)
        # The quote was sent, so the side effect is recorded.
        self.assertEqual(out.ids["quote_revision"], "rev_1")
        self.assertNotIn("order", out.ids)


class BrowseJourneyTest(unittest.TestCase):
    def routes(self, hits):
        return {
            ("GET", "/{country}"): (200, "<html></html>"),
            ("GET", "/{country}/store"): (200, '<div data-testid="category-container">'),
            ("POST", "/store/search"): (200, {"results": [{"hits": hits}]}),
            ("GET", "/{country}/search?q={term}"): (200, '<a href="/dk/products/webcam">'),
            ("GET", "/{country}/products/{handle}"): (200, "<h1>Webcam</h1>"),
        }

    def test_visitor_finds_the_product_and_opens_it(self):
        client = FakeClient(self.routes([{"id": "prod_1"}]))
        out = Outcome()
        journeys(client).browse(out)
        search = next(s for s in client.sent if s[2]["name"] == "/store/search")
        self.assertEqual(search[2]["json"]["queries"][0]["filters"], {"q": "webcam"})
        self.assertNotIn("authorization", search[2]["headers"])
        self.assertEqual(out.ids, {"product": "webcam"})

    def test_search_without_the_product_fails(self):
        client = FakeClient(self.routes([{"id": "prod_other"}]))
        with self.assertRaisesRegex(JourneyFailure, "no hit for webcam among 1 hits"):
            journeys(client).browse(Outcome())
        search = next(x for x in client.sent if x[2]["name"] == "/store/search")
        self.assertEqual(search[3].result, "failure: no hit for webcam among 1 hits")


class PendingApprovalTest(unittest.TestCase):
    def test_ignores_an_approval_of_the_cart_that_is_no_longer_pending(self):
        from b2b_load.journeys import _pending_approval

        listing = {
            "carts_with_approvals": [
                {
                    "id": "cart_1",
                    "approvals": [
                        {"id": "appr_old", "status": "rejected"},
                        {"id": "appr_new", "status": "pending"},
                    ],
                }
            ]
        }
        self.assertEqual(_pending_approval(listing, "cart_1"), "appr_new")
        listing["carts_with_approvals"][0]["approvals"].pop()
        self.assertIsNone(_pending_approval(listing, "cart_1"))


if __name__ == "__main__":
    unittest.main()


STOCK_FIXTURES = {**FIXTURES, "stock": {"variant_id": "variant_stock", "initial_stock": 50}}
SOLD_OUT = {
    "type": "not_allowed",
    "code": "insufficient_inventory",
    "message": "Some variant does not have the required inventory",
}


def stock_journeys(client):
    api = Api(client, "https://shop.example", "https://shop.example", "pk_test")
    return Journeys(api, STOCK_FIXTURES, SESSION, random.Random(1))


def stock_routes(line=None, complete=None):
    routes = checkout_routes(
        1,
        complete
        or {"type": "order", "order": {"id": "order_9", "items": [{"quantity": 1}], "total": 128}},
    )
    routes[("POST", "/store/carts/{cart}/line-items")] = line or (
        200,
        {"cart": {"items": [{"variant_id": "variant_stock", "quantity": 1}]}},
    )
    return routes


class StockJourneyTest(unittest.TestCase):
    def test_a_buyer_orders_one_unit_of_the_stock_variant(self):
        client = FakeClient(stock_routes())
        out = Outcome()
        stock_journeys(client).stock(out)
        self.assertEqual(out.ids["order"], "order_9")
        line = next(s for s in client.sent if s[2]["name"] == "/store/carts/{cart}/line-items")
        self.assertEqual(line[2]["json"], {"variant_id": "variant_stock", "quantity": 1})

    def test_a_refused_line_is_the_expected_sold_out_outcome(self):
        client = FakeClient(stock_routes(line=(400, SOLD_OUT)))
        out = Outcome()
        stock_journeys(client).stock(out)
        self.assertEqual(out.ids["sold_out"], "POST /store/carts/{cart}/line-items")
        self.assertNotIn("order", out.ids)
        self.assertEqual(client.sent[-1][3].result, "success")

    def test_a_refused_completion_is_the_expected_sold_out_outcome(self):
        refused = {"type": "cart", "error": {"message": "Not enough stock available for item"}}
        client = FakeClient(stock_routes(complete=refused))
        out = Outcome()
        stock_journeys(client).stock(out)
        self.assertEqual(out.ids["sold_out"], "POST /store/carts/{cart}/complete")
        self.assertEqual(out.ids["completing_cart"], "cart_1")
        self.assertEqual(client.sent[-1][3].result, "success")

    def test_another_refusal_still_fails_the_journey(self):
        client = FakeClient(stock_routes(line=(400, {"message": "Invalid region"})))
        with self.assertRaisesRegex(JourneyFailure, "HTTP 400"):
            stock_journeys(client).stock(Outcome())

    def test_the_other_journeys_do_not_accept_a_sold_out_answer(self):
        client = FakeClient(stock_routes(line=(400, SOLD_OUT)))
        with self.assertRaises(JourneyFailure):
            journeys(client).cart(Outcome())


class SoldOutTest(unittest.TestCase):
    def test_names_the_two_refusal_forms(self):
        from b2b_load.journeys import sold_out

        self.assertIsNotNone(sold_out(400, SOLD_OUT))
        self.assertIsNotNone(sold_out(200, {"type": "cart", "error": {"message": "out of stock"}}))
        self.assertIsNone(sold_out(200, {"type": "order", "order": {}}))
        self.assertIsNone(sold_out(400, {"message": "Invalid region"}))
        self.assertIsNone(sold_out(500, SOLD_OUT))


class AsyncIdsTest(unittest.TestCase):
    def test_the_approval_request_records_its_approval_ids(self):
        routes = checkout_routes(1, {})
        routes[("POST", "/store/carts/{cart}/approvals")] = (
            200,
            {"approvals": [{"id": "appr_1"}, {"id": "appr_2"}]},
        )
        out = Outcome()
        journeys(FakeClient(routes)).request_approval(out)
        self.assertEqual(out.ids["approval_requests"], "appr_1,appr_2")

    def test_the_quote_send_records_the_revision_number(self):
        routes, _quantity = QuoteJourneyTest().routes(47.2)
        routes[("POST", "/admin/quotes/{quote}/send")] = (
            200,
            {"quote": {"status": "pending_customer"}, "revision": {"id": "rev_1", "revision": 2}},
        )
        out = Outcome()
        journeys(FakeClient(routes)).quote(out)
        self.assertEqual(out.ids["quote_revision_number"], 2)

    def test_an_approval_request_with_a_lost_response_keeps_its_attempt(self):
        routes = ApprovalJourneyTest().routes({"carts_with_approvals": []})
        routes[("POST", "/store/carts/{cart}/approvals")] = (504, {"message": "upstream timeout"})
        out = Outcome()
        with self.assertRaises(JourneyFailure):
            journeys(FakeClient(routes)).request_approval(out)
        self.assertEqual(out.ids["requesting_approval"], out.ids["cart"])
        self.assertNotIn("approval_requests", out.ids)

    def test_a_quote_send_with_a_lost_response_keeps_its_attempt(self):
        routes, _quantity = QuoteJourneyTest().routes(47.2)
        routes[("POST", "/admin/quotes/{quote}/send")] = (504, {"message": "upstream timeout"})
        out = Outcome()
        with self.assertRaises(JourneyFailure):
            journeys(FakeClient(routes)).quote(out)
        quote = out.ids["quote"]
        self.assertEqual(out.ids["sending_quote"], quote)
        self.assertNotIn("quote_revision", out.ids)
