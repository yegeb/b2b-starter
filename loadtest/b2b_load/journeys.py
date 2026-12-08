"""The four user journeys and their expected outcomes.

Each journey acts only on the records of its own fixture slot and on the
records that it creates. A journey succeeds only after its last business
assertion passes. ``JourneyFailure`` ends a journey at the failed step.

See loadtest/README.md for the expected outcome of each journey.
"""

from __future__ import annotations

import random
import time
from dataclasses import dataclass, field

from .http import Api, Refused, Retry

# A completion that waits too long for a busy inventory lock answers 409
# with type "conflict" (#257), and the failed completion reserves nothing.
# Medusa gives every conflict the same message, which asks to retry: a
# completion of the same cart by another request answers it too, and a
# retry of that returns the order. A buyer retries after a short pause, at
# most this many attempts, as the backend's stock-contention test does.
COMPLETE_ATTEMPTS = 5
RETRY_PAUSE_S = (1.0, 2.0)


def lock_conflict(status: int, body: dict) -> str | None:
    """A 409 conflict, such as a busy inventory lock, which the client can retry."""
    if status == 409 and body.get("type") == "conflict":
        return "the request conflicted, for example on a busy inventory lock"
    return None


# Locust patches time.sleep, so a pause yields to the other users. The tests
# replace it.
pause = time.sleep

# The Medusa error code of a variant without enough stock.
INSUFFICIENT_INVENTORY = "insufficient_inventory"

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

        def finds_product(result: dict) -> str | None:
            hits = search_hits(result)
            if any(hit.get("id") == search["product_id"] for hit in hits):
                return None
            return f"no hit for {search['handle']} among {len(hits)} hits"

        api.call(
            "POST",
            "/store/search",
            body={"queries": [search_query(search["term"])]},
            check=finds_product,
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

    # Stock contention --------------------------------------------------

    def stock(self, out: Outcome) -> None:
        """A buyer orders one unit of the low-stock variant of the batch.

        Many users run this journey at once, so the stock runs out during
        the run. The backend must then refuse the line or the completion:
        a refusal for missing stock is the expected outcome, not an error.
        The outcome check compares the orders with the stock.
        """
        variant = self.fx["stock"]["variant_id"]
        token = self.s.open_buyer_token
        try:
            cart_id, quantity = self._fill_cart(
                token,
                self.s.open_buyer_email,
                self.s.open_company_id,
                out,
                variant_id=variant,
                quantity=1,
                refusal=sold_out,
            )
            self._checkout(token, cart_id, quantity, out, refusal=sold_out)
        except Refused as refused:
            out.ids["sold_out"] = refused.step

    # Approval ----------------------------------------------------------

    def approval(self, out: Outcome) -> None:
        """A buyer asks for approval, the company admin approves, the buyer pays."""
        api = self.api
        token = self.s.gated_buyer_token
        cart_id, quantity = self.request_approval(out)

        # The approver finds the request of this cart in the pending list of
        # the company. Other slots use other companies, so the list holds
        # only this slot's carts.
        def keep_approval(listing: dict) -> None:
            approval_id = _pending_approval(listing, cart_id)
            if approval_id:
                out.ids["approval"] = approval_id

        api.call(
            "GET",
            "/store/approvals",
            query="status=pending",
            token=self.s.approver_token,
            record=keep_approval,
            check=lambda _listing: (
                None
                if "approval" in out.ids
                else f"the pending list has no approval for cart {cart_id}"
            ),
        )
        api.call(
            "POST",
            "/store/approvals/{approval}",
            path={"approval": out.ids["approval"]},
            body={"status": "approved"},
            token=self.s.approver_token,
            check=lambda body: status_is(body["approval"], "approved"),
        )
        self._checkout(token, cart_id, quantity, out)

    def request_approval(self, out: Outcome) -> tuple[str, int]:
        """The buyer of the gated company fills a cart and requests approval.

        The request stages one approval notification for each company admin.
        Returns the cart ID and the line quantity.
        """
        token = self.s.gated_buyer_token
        cart_id, quantity = self._fill_cart(
            token, self.s.gated_buyer_email, self.s.gated_company_id, out
        )

        def keep_requests(body: dict) -> None:
            # One approval notification goes to each company admin for each
            # approval, so async_check.py reconcile-load needs their IDs.
            approvals = [a["id"] for a in body.get("approvals") or [] if a.get("id")]
            if approvals:
                out.ids["approval_requests"] = ",".join(approvals)

        # The request can commit although its response is lost. Mark the
        # attempt, so the outcome check reads the cart's approvals.
        out.ids["requesting_approval"] = cart_id
        self.api.call(
            "POST",
            "/store/carts/{cart}/approvals",
            path={"cart": cart_id},
            body={},
            token=token,
            record=keep_requests,
        )
        return cart_id, quantity

    # Quote -------------------------------------------------------------

    def quote(self, out: Outcome) -> None:
        """A buyer requests a quote, a merchant lowers the price and sends it,
        and the buyer accepts it."""
        api = self.api
        token = self.s.open_buyer_token
        quote_id, draft_order_id, offered = self.send_quote(out)
        api.call(
            "GET",
            "/store/quotes/{quote}",
            path={"quote": quote_id},
            token=token,
            check=lambda body: status_is(body["quote"], "pending_customer"),
        )

        def shows_offer(body: dict) -> str | None:
            prices = _preview_unit_prices(body)
            return (
                None if prices == [offered] else f"unit prices are {prices}, expected [{offered}]"
            )

        api.call(
            "GET",
            "/store/quotes/{quote}/preview",
            path={"quote": quote_id},
            token=token,
            check=shows_offer,
        )
        # Acceptance turns the draft order into an order. Record its ID first,
        # so the outcome check can attribute the order when the response is
        # lost.
        out.ids["accepting_draft_order"] = draft_order_id
        api.call(
            "POST",
            "/store/quotes/{quote}/accept",
            path={"quote": quote_id},
            body={},
            token=token,
            check=lambda body: status_is(body["quote"], "accepted"),
        )
        out.ids["order"] = draft_order_id

    def send_quote(self, out: Outcome) -> tuple[str, str, float]:
        """A buyer requests a quote, and a merchant lowers the price and sends it.

        The send stages one quote document request for the new revision.
        Returns the quote ID, the draft order ID and the offered unit price.
        """
        api = self.api
        token = self.s.open_buyer_token
        cart_id, quantity = self._fill_cart(
            token, self.s.open_buyer_email, self.s.open_company_id, out
        )

        def keep_quote(body: dict) -> None:
            out.ids["quote"] = body["quote"]["id"]

        def requested(body: dict) -> str | None:
            items = body["quote"]["draft_order"]["items"]
            if len(items) != 1:
                return f"the draft has {len(items)} items"
            return status_is(body["quote"], "pending_merchant")

        quote = api.call(
            "POST",
            "/store/quotes",
            body={"cart_id": cart_id},
            token=token,
            record=keep_quote,
            check=requested,
        )["quote"]
        quote_id = quote["id"]
        draft_order_id = quote["draft_order_id"]
        item = quote["draft_order"]["items"][0]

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
            "GET",
            "/admin/quotes/{quote}/preview",
            path={"quote": quote_id},
            token=merchant,
            check=lambda body: (
                None if isinstance(body.get("edit_version"), int) else "no edit version"
            ),
        )

        def keep_revision(body: dict) -> None:
            revision = body.get("revision") or {}
            out.ids["quote_revision"] = revision.get("id") or "unknown"
            # The quote document function keys its PDF by the revision number.
            if isinstance(revision.get("revision"), int):
                out.ids["quote_revision_number"] = revision["revision"]

        # The send can commit although its response is lost. Mark the attempt,
        # so the outcome check reads the committed revision from the backend.
        out.ids["sending_quote"] = quote_id
        api.call(
            "POST",
            "/admin/quotes/{quote}/send",
            path={"quote": quote_id},
            body={"edit_version": preview["edit_version"]},
            token=merchant,
            record=keep_revision,
            check=lambda body: status_is(body["quote"], "pending_customer"),
        )
        return quote_id, draft_order_id, offered

    # Shared steps ------------------------------------------------------

    def _fill_cart(
        self,
        token: str,
        email: str,
        company_id: str,
        out: Outcome,
        *,
        variant_id: str | None = None,
        quantity: int | None = None,
        refusal=None,
    ):
        api = self.api
        address = {**ADDRESS, "country_code": self.country}
        created = api.call(
            "POST",
            "/store/carts",
            # Like the storefront, the cart mutations ask only for the fields
            # that the journey reads: the default response fields make the
            # API read the whole cart graph again (#334).
            query="fields=id",
            body={
                "region_id": self.fx["region_id"],
                "email": email,
                "shipping_address": address,
                "billing_address": address,
                "metadata": {"company_id": company_id},
            },
            token=token,
            record=lambda body: out.ids.__setitem__("cart", body["cart"]["id"]),
        )
        cart_id = created["cart"]["id"]
        if quantity is None:
            quantity = self.rng.randint(1, 3)

        def holds_line(body: dict) -> str | None:
            items = body["cart"].get("items") or []
            if len(items) == 1 and items[0].get("quantity") == quantity:
                return None
            return f"the cart holds {[(i.get('variant_id'), i.get('quantity')) for i in items]}"

        api.call(
            "POST",
            "/store/carts/{cart}/line-items",
            path={"cart": cart_id},
            query="fields=id,items.variant_id,items.quantity",
            body={"variant_id": variant_id or self.fx["variant"]["id"], "quantity": quantity},
            token=token,
            check=holds_line,
            refusal=refusal,
        )
        return cart_id, quantity

    def _checkout(
        self, token: str, cart_id: str, quantity: int, out: Outcome, *, refusal=None
    ) -> None:
        api = self.api
        options = api.call(
            "GET",
            "/store/shipping-options",
            query=f"cart_id={cart_id}",
            token=token,
            check=lambda body: None if body.get("shipping_options") else "no shipping option",
        )["shipping_options"]
        shipped = api.call(
            "POST",
            "/store/carts/{cart}/shipping-methods",
            path={"cart": cart_id},
            query="fields=id,total",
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

        def keep_order(body: dict) -> None:
            if body.get("type") == "order":
                out.ids["order"] = body["order"]["id"]

        def placed(body: dict) -> str | None:
            # A completion that fails a business rule still returns HTTP 200
            # with type "cart" and an error.
            if body.get("type") != "order":
                error = body.get("error") or {}
                return f"no order: {error.get('message') or body.get('type')}"
            order = body["order"]
            quantities = [item.get("quantity") for item in order.get("items") or []]
            if quantities != [quantity]:
                return f"the order has quantities {quantities}, expected [{quantity}]"
            if order.get("total") != expected_total:
                return (
                    f"the order total {order.get('total')} differs from "
                    f"the cart total {expected_total}"
                )
            return None

        for attempt in range(1, COMPLETE_ATTEMPTS + 1):
            try:
                api.call(
                    "POST",
                    "/store/carts/{cart}/complete",
                    path={"cart": cart_id},
                    query="fields=id,created_at,total,items.quantity",
                    body={},
                    token=token,
                    record=keep_order,
                    check=placed,
                    refusal=refusal,
                    # The last attempt fails on a 409 like on any other error.
                    retry=lock_conflict if attempt < COMPLETE_ATTEMPTS else None,
                )
                return
            except Retry:
                out.ids["complete_retries"] = attempt
                pause(self.rng.uniform(*RETRY_PAUSE_S))


def sold_out(status: int, body: dict) -> str | None:
    """Name the refusal when the backend refuses a line or an order for missing stock.

    Adding the line answers HTTP 400 with the code of insufficient
    inventory. The cart completion answers HTTP 200 with type ``cart`` and
    an error when the reservation fails.
    """
    if status == 400 and (
        body.get("code") == INSUFFICIENT_INVENTORY or _mentions_stock(body.get("message"))
    ):
        return f"HTTP 400: {body.get('message')}"
    if status == 200 and body.get("type") == "cart":
        error = body.get("error") or {}
        if error.get("code") == INSUFFICIENT_INVENTORY or _mentions_stock(error.get("message")):
            return f"completion refused: {error.get('message')}"
    return None


def _mentions_stock(message) -> bool:
    text = str(message or "").lower()
    return "inventory" in text or "stock" in text


def status_is(record: dict, expected: str) -> str | None:
    status = record.get("status")
    return None if status == expected else f"status is {status!r}, expected {expected!r}"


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
