"""The four user journeys and their expected outcomes.

Each journey acts only on the records of its own fixture slot and on the
records that it creates. A journey succeeds only after its last business
assertion passes. ``JourneyFailure`` ends a journey at the failed step.

See loadtest/README.md for the expected outcome of each journey.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field

from .http import Api, JourneyFailure

PAYMENT_PROVIDER = "pp_system_default"

ADDRESS = {
    "first_name": "Load",
    "last_name": "Buyer",
    "address_1": "1 Test Street",
    "city": "Copenhagen",
    "postal_code": "1000",
    "phone": "12345678",
}


@dataclass
class Session:
    """The signed-in actors of one fixture slot."""

    slot: int
    open_company_id: str
    open_buyer_email: str
    open_buyer_token: str
    gated_company_id: str
    gated_buyer_email: str
    gated_buyer_token: str
    approver_token: str
    merchant_token: str


@dataclass
class Outcome:
    """Record IDs that a journey created, for the outcome check."""

    ids: dict[str, str] = field(default_factory=dict)


class Journeys:
    def __init__(self, api: Api, fixtures: dict, session: Session, rng: random.Random):
        self.api = api
        self.fx = fixtures
        self.s = session
        self.rng = rng
        self.country = fixtures["country"]

    # Browse and search -------------------------------------------------

    def browse(self, out: Outcome) -> None:
        """An anonymous visitor opens the shop, searches and opens a product."""
        api = self.api
        product = self.rng.choice(self.fx["products"])
        api.page("/{country}", path={"country": self.country})
        api.page(
            "/{country}/store",
            path={"country": self.country},
            # The product grid renders in the browser after the search below.
            expect_texts=('data-testid="category-container"',),
        )
        # The product listing runs the search in the browser.
        search = self.fx["search"]
        result = api.call(
            "POST",
            "/store/search",
            body={"queries": [search_query(search["term"])]},
        )
        hits = search_hits(result)
        api.check(
            any(hit.get("id") == search["product_id"] for hit in hits),
            "POST /store/search",
            f"no hit for {search['handle']} among {len(hits)} hits",
        )
        # The search box of the header opens the server-rendered results.
        api.page(
            "/{country}/search?q={term}",
            path={"country": self.country, "term": search["term"]},
            expect_texts=(f"/products/{search['handle']}",),
        )
        api.page(
            "/{country}/products/{handle}",
            path={"country": self.country, "handle": product["handle"]},
            expect_texts=(product["title"],),
        )
        out.ids["product"] = product["handle"]

    # Cart and checkout -------------------------------------------------

    def cart(self, out: Outcome) -> None:
        """A buyer of a company without approvals buys and checks out."""
        cart_id, quantity = self._fill_cart(
            self.s.open_buyer_token, self.s.open_buyer_email, self.s.open_company_id, out
        )
        self.api.page(
            "/{country}/cart",
            path={"country": self.country},
            cookies={"_medusa_jwt": self.s.open_buyer_token, "_medusa_cart_id": cart_id},
            expect_texts=(self.fx["variant"]["product_title"],),
        )
        self._checkout(self.s.open_buyer_token, cart_id, quantity, out)

    # Approval ----------------------------------------------------------

    def approval(self, out: Outcome) -> None:
        """A buyer asks for approval, the company admin approves, the buyer pays."""
        api = self.api
        token = self.s.gated_buyer_token
        cart_id, quantity = self._fill_cart(
            token, self.s.gated_buyer_email, self.s.gated_company_id, out
        )
        api.call(
            "POST", "/store/carts/{cart}/approvals", path={"cart": cart_id}, body={}, token=token
        )

        # The approver finds the request of this cart in the pending list of
        # the company. Other slots use other companies, so the list holds
        # only this slot's carts.
        pending = api.call(
            "GET", "/store/approvals", query="status=pending", token=self.s.approver_token
        )
        approval_id = _pending_approval(pending, cart_id)
        api.check(
            approval_id is not None,
            "GET /store/approvals",
            f"the pending list has no approval for cart {cart_id}",
        )
        out.ids["approval"] = approval_id
        approved = api.call(
            "POST",
            "/store/approvals/{approval}",
            path={"approval": approval_id},
            body={"status": "approved"},
            token=self.s.approver_token,
        )
        api.check(
            approved.get("approval", {}).get("status") == "approved",
            "POST /store/approvals/{approval}",
            f"status is {approved.get('approval', {}).get('status')!r}",
        )
        self._checkout(token, cart_id, quantity, out)

    # Quote -------------------------------------------------------------

    def quote(self, out: Outcome) -> None:
        """A buyer requests a quote, a merchant lowers the price and sends it,
        and the buyer accepts it."""
        api = self.api
        token = self.s.open_buyer_token
        cart_id, quantity = self._fill_cart(
            token, self.s.open_buyer_email, self.s.open_company_id, out
        )
        created = api.call("POST", "/store/quotes", body={"cart_id": cart_id}, token=token)
        quote = created.get("quote") or {}
        quote_id = quote.get("id")
        api.check(bool(quote_id), "POST /store/quotes", "the response has no quote")
        out.ids["quote"] = quote_id
        api.check(
            quote.get("status") == "pending_merchant",
            "POST /store/quotes",
            f"status is {quote.get('status')!r}",
        )
        draft_order_id = quote["draft_order_id"]
        items = (quote.get("draft_order") or {}).get("items") or []
        api.check(len(items) == 1, "POST /store/quotes", f"the draft has {len(items)} items")
        item = items[0]

        merchant = self.s.merchant_token
        api.call("GET", "/admin/quotes/{quote}/preview", path={"quote": quote_id}, token=merchant)
        offered = round(float(item["unit_price"]) * 0.8, 2)
        api.call(
            "POST",
            "/admin/order-edits/{order}/items/item/{item}",
            path={"order": draft_order_id, "item": item["id"]},
            body={"quantity": quantity, "unit_price": offered},
            token=merchant,
        )
        preview = api.call(
            "GET", "/admin/quotes/{quote}/preview", path={"quote": quote_id}, token=merchant
        )
        edit_version = preview.get("edit_version")
        api.check(
            isinstance(edit_version, int),
            "GET /admin/quotes/{quote}/preview",
            "the preview has no edit version",
        )
        sent = api.call(
            "POST",
            "/admin/quotes/{quote}/send",
            path={"quote": quote_id},
            body={"edit_version": edit_version},
            token=merchant,
        )
        out.ids["quote_revision"] = (sent.get("revision") or {}).get("id") or "unknown"
        api.check(
            sent.get("quote", {}).get("status") == "pending_customer",
            "POST /admin/quotes/{quote}/send",
            f"status is {sent.get('quote', {}).get('status')!r}",
        )

        detail = api.call("GET", "/store/quotes/{quote}", path={"quote": quote_id}, token=token)
        api.check(
            detail.get("quote", {}).get("status") == "pending_customer",
            "GET /store/quotes/{quote}",
            f"status is {detail.get('quote', {}).get('status')!r}",
        )
        buyer_preview = api.call(
            "GET", "/store/quotes/{quote}/preview", path={"quote": quote_id}, token=token
        )
        prices = _preview_unit_prices(buyer_preview)
        api.check(
            prices == [offered],
            "GET /store/quotes/{quote}/preview",
            f"unit prices are {prices}, expected [{offered}]",
        )
        # Acceptance turns the draft order into an order. Record its ID first,
        # so the outcome check can attribute the order when the response is
        # lost.
        out.ids["accepting_draft_order"] = draft_order_id
        accepted = api.call(
            "POST", "/store/quotes/{quote}/accept", path={"quote": quote_id}, body={}, token=token
        )
        api.check(
            accepted.get("quote", {}).get("status") == "accepted",
            "POST /store/quotes/{quote}/accept",
            f"status is {accepted.get('quote', {}).get('status')!r}",
        )
        out.ids["order"] = draft_order_id

    # Shared steps ------------------------------------------------------

    def _fill_cart(self, token: str, email: str, company_id: str, out: Outcome):
        api = self.api
        address = {**ADDRESS, "country_code": self.country}
        created = api.call(
            "POST",
            "/store/carts",
            body={
                "region_id": self.fx["region_id"],
                "email": email,
                "shipping_address": address,
                "billing_address": address,
                "metadata": {"company_id": company_id},
            },
            token=token,
        )
        cart_id = created["cart"]["id"]
        out.ids["cart"] = cart_id
        quantity = self.rng.randint(1, 3)
        filled = api.call(
            "POST",
            "/store/carts/{cart}/line-items",
            path={"cart": cart_id},
            body={"variant_id": self.fx["variant"]["id"], "quantity": quantity},
            token=token,
        )
        items = filled["cart"].get("items") or []
        api.check(
            len(items) == 1 and items[0].get("quantity") == quantity,
            "POST /store/carts/{cart}/line-items",
            f"the cart holds {[(i.get('variant_id'), i.get('quantity')) for i in items]}",
        )
        return cart_id, quantity

    def _checkout(self, token: str, cart_id: str, quantity: int, out: Outcome) -> None:
        api = self.api
        options = (
            api.call("GET", "/store/shipping-options", query=f"cart_id={cart_id}", token=token).get(
                "shipping_options"
            )
            or []
        )
        api.check(bool(options), "GET /store/shipping-options", "the cart has no shipping option")
        shipped = api.call(
            "POST",
            "/store/carts/{cart}/shipping-methods",
            path={"cart": cart_id},
            body={"option_id": options[0]["id"]},
            token=token,
        )
        expected_total = shipped["cart"]["total"]
        collection = api.call(
            "POST", "/store/payment-collections", body={"cart_id": cart_id}, token=token
        )["payment_collection"]
        api.call(
            "POST",
            "/store/payment-collections/{collection}/payment-sessions",
            path={"collection": collection["id"]},
            body={"provider_id": PAYMENT_PROVIDER},
            token=token,
        )
        # Mark the completion before the call, so the outcome check can
        # attribute an order whose response was lost.
        out.ids["completing_cart"] = cart_id
        completed = api.call(
            "POST", "/store/carts/{cart}/complete", path={"cart": cart_id}, body={}, token=token
        )
        # A completion that fails a business rule still returns HTTP 200 with
        # type "cart" and an error.
        if completed.get("type") != "order":
            error = completed.get("error") or {}
            raise JourneyFailure(
                "POST /store/carts/{cart}/complete",
                f"no order: {error.get('message') or completed.get('type')}",
            )
        order = completed["order"]
        out.ids["order"] = order["id"]
        quantities = [item.get("quantity") for item in order.get("items") or []]
        api.check(
            quantities == [quantity],
            "POST /store/carts/{cart}/complete",
            f"the order has quantities {quantities}, expected [{quantity}]",
        )
        api.check(
            order.get("total") == expected_total,
            "POST /store/carts/{cart}/complete",
            f"the order total {order.get('total')} differs from the cart total {expected_total}",
        )


def search_query(term: str) -> dict:
    """The body that the storefront's InstantSearch adapter posts for a term
    (apps/storefront/src/lib/search-client.ts)."""
    return {
        "entity": "product",
        "filters": {"q": term},
        "pagination": {"take": 12, "skip": 0},
        "search_options": {"count": "exact"},
    }


def search_hits(result: dict) -> list[dict]:
    results = result.get("results") or []
    return (results[0].get("hits") or []) if results else []


def _pending_approval(listing: dict, cart_id: str) -> str | None:
    for cart in listing.get("carts_with_approvals") or []:
        if cart.get("id") != cart_id:
            continue
        for approval in cart.get("approvals") or []:
            if approval.get("status") == "pending":
                return approval.get("id")
    return None


def _preview_unit_prices(preview: dict) -> list[float]:
    order = (preview.get("quote") or {}).get("order_preview") or {}
    return [round(float(item["unit_price"]), 2) for item in order.get("items") or []]
