#!/usr/bin/env python3
"""Create one synthetic fixture batch for the Locust journeys.

The script signs in as an existing Admin user and creates, through the Admin
and Store APIs only:

* merchant Admin users for the quote journey, through Admin invites;
* for each slot, a company without approvals with one buyer, and a company
  that requires company-admin approval with one buyer and one approver;
* with --stock-units, a product of the batch whose variant manages its
  inventory and has that many units at one stock location, for the stock
  contention scenario.

It writes the batch, the catalog inputs and the generated passwords of the
synthetic accounts to the output file with mode 0600. Keep that file outside
the repository. The Admin credentials come from LOAD_ADMIN_EMAIL and
LOAD_ADMIN_PASSWORD and are never written or printed.

Example:
    LOAD_ADMIN_EMAIL=... LOAD_ADMIN_PASSWORD=... \\
    python3 loadtest/seed_fixtures.py --api-url https://shop.example \\
        --slots 100 --output ~/load/fixtures-b20261205a.json
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import secrets
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

FIXTURE_VERSION = 1
SEARCH_TERM = "webcam"


class SeedError(RuntimeError):
    pass


class TransientSeedError(SeedError):
    """A write lost its connection, so the backend may or may not have done it."""


class Client:
    def __init__(self, api_url: str):
        self.api_url = api_url.rstrip("/")
        self.publishable_key: str | None = None

    def call(self, method: str, path: str, body=None, token: str | None = None) -> dict:
        headers = {"content-type": "application/json", "accept": "application/json"}
        if path.startswith("/store") and self.publishable_key:
            headers["x-publishable-api-key"] = self.publishable_key
        if token:
            headers["authorization"] = f"Bearer {token}"
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(
            self.api_url + path, data=data, headers=headers, method=method
        )
        for attempt in range(4):
            try:
                with urllib.request.urlopen(request, timeout=60) as response:
                    return json.loads(response.read() or b"{}")
            except urllib.error.HTTPError as error:
                detail = error.read()[:300].decode(errors="replace")
                # Retry only server errors. A client error is a fixture bug.
                if error.code < 500 or attempt == 3:
                    raise SeedError(
                        f"{method} {path.split('?')[0]} returned {error.code}: {detail}"
                    ) from None
            except urllib.error.URLError as error:
                if attempt == 3:
                    raise SeedError(
                        f"{method} {path.split('?')[0]} failed: {error.reason}"
                    ) from None
            except (ConnectionError, http.client.HTTPException, TimeoutError) as error:
                # The connection broke after the request went out, for example
                # when the load balancer drops an API pod during a scale-in. A
                # read is safe to repeat; a write may have happened, so the
                # caller decides (create_slot starts the slot again).
                if method != "GET" or attempt == 3:
                    raise TransientSeedError(
                        f"{method} {path.split('?')[0]} lost its connection: {error!r}"
                    ) from None
            time.sleep(1 + attempt)
        raise AssertionError("unreachable")


def password() -> str:
    return secrets.token_urlsafe(24)


def admin_token(client: Client, email: str, secret: str) -> str:
    return client.call("POST", "/auth/user/emailpass", {"email": email, "password": secret})[
        "token"
    ]


def create_merchant(client: Client, token: str, batch: str, index: int) -> dict:
    email = f"load-merchant-{index}-{batch}@load.example.test"
    secret = password()
    invite = client.call("POST", "/admin/invites", {"email": email}, token)["invite"]
    registration = client.call(
        "POST", "/auth/user/emailpass/register", {"email": email, "password": secret}
    )["token"]
    client.call(
        "POST",
        f"/admin/invites/accept?token={invite['token']}",
        {"email": email, "first_name": "Load", "last_name": f"Merchant {index}"},
        registration,
    )
    admin_token(client, email, secret)
    return {"email": email, "password": secret}


def create_customer(
    client: Client, token: str, company_id: str, email: str, is_admin: bool
) -> dict:
    secret = password()
    registration = client.call(
        "POST", "/auth/customer/emailpass/register", {"email": email, "password": secret}
    )["token"]
    customer = client.call(
        "POST",
        "/store/customers",
        {"email": email, "first_name": "Load", "last_name": "Employee"},
        registration,
    )["customer"]
    client.call(
        "POST",
        f"/admin/companies/{company_id}/employees",
        # A spending limit of 0 means no limit.
        {"customer_id": customer["id"], "is_admin": is_admin, "spending_limit": 0},
        token,
    )
    return {"email": email, "password": secret, "customer_id": customer["id"]}


def create_company(
    client: Client, token: str, name: str, email: str, currency: str, gated: bool
) -> str:
    company = client.call(
        "POST",
        "/admin/companies",
        {"name": name, "email": email, "currency_code": currency},
        token,
    )["companies"][0]
    settings = client.call(
        "GET", f"/admin/companies/{company['id']}?fields=*approval_settings", token=token
    )["company"]["approval_settings"]
    client.call(
        "POST",
        f"/admin/companies/{company['id']}/approval-settings",
        {
            "id": settings["id"],
            "requires_admin_approval": gated,
            "requires_sales_manager_approval": False,
        },
        token,
    )
    return company["id"]


# Attempts of one slot. A slot whose write lost its connection is created
# again under a new tag, so no account or company clashes with the half-made
# one, which stays unused.
SLOT_ATTEMPTS = 3


def create_slot(client: Client, token: str, batch: str, index: int, currency: str) -> dict:
    for attempt in range(SLOT_ATTEMPTS):
        try:
            return create_slot_once(client, token, batch, index, currency, attempt)
        except TransientSeedError as error:
            if attempt == SLOT_ATTEMPTS - 1:
                raise
            print(f"Slot {index}: {error}; creating it again.", file=sys.stderr)
    raise AssertionError("unreachable")


def create_slot_once(
    client: Client, token: str, batch: str, index: int, currency: str, attempt: int = 0
) -> dict:
    tag = f"{index}-{batch}" + (f"-r{attempt}" if attempt else "")
    open_id = create_company(
        client, token, f"Load Open {tag}", f"load-open-{tag}@load.example.test", currency, False
    )
    gated_id = create_company(
        client, token, f"Load Gated {tag}", f"load-gated-{tag}@load.example.test", currency, True
    )
    return {
        "index": index,
        "open": {
            "company_id": open_id,
            "buyer": create_customer(
                client, token, open_id, f"load-buyer-{tag}@load.example.test", False
            ),
        },
        "gated": {
            "company_id": gated_id,
            "buyer": create_customer(
                client, token, gated_id, f"load-gated-buyer-{tag}@load.example.test", False
            ),
            "approver": create_customer(
                client, token, gated_id, f"load-approver-{tag}@load.example.test", True
            ),
        },
    }


def catalog(client: Client, token: str, country: str, sku: str) -> dict:
    keys = client.call("GET", "/admin/api-keys?type=publishable&limit=20", token=token)["api_keys"]
    live = [key for key in keys if not key.get("revoked_at")]
    if not live:
        raise SeedError("The backend has no publishable API key.")
    client.publishable_key = live[0]["token"]

    regions = client.call("GET", "/store/regions?limit=100")["regions"]
    region = next(
        (r for r in regions if any(c["iso_2"] == country for c in r.get("countries") or [])),
        None,
    )
    if region is None:
        raise SeedError(f"No region contains the country {country}.")

    products = client.call(
        "GET",
        f"/store/products?region_id={region['id']}&fields=id,title,handle,*variants,"
        "*variants.calculated_price&limit=100",
    )["products"]
    variant, product = next(
        ((v, p) for p in products for v in p.get("variants") or [] if v.get("sku") == sku),
        (None, None),
    )
    if variant is None:
        raise SeedError(f"No published variant has the SKU {sku}.")
    if variant.get("manage_inventory"):
        raise SeedError(f"The variant {sku} manages inventory. Use a variant without stock limits.")
    search_product = next((p for p in products if SEARCH_TERM in p["title"].lower()), None)
    if search_product is None:
        raise SeedError(f"No product title contains {SEARCH_TERM!r}.")
    return {
        "publishable_key": client.publishable_key,
        "region_id": region["id"],
        "currency": region["currency_code"],
        "variant": {
            "id": variant["id"],
            "sku": sku,
            "product_title": product["title"],
            "product_handle": product["handle"],
            "unit_price": variant["calculated_price"]["calculated_amount"],
        },
        "products": [{"handle": p["handle"], "title": p["title"]} for p in products],
        "search": {
            "term": SEARCH_TERM,
            "product_id": search_product["id"],
            "handle": search_product["handle"],
            "title": search_product["title"],
        },
    }


def create_stock_product(
    client: Client, token: str, batch: str, units: int, currency: str, price: float
) -> dict:
    """Create a published product of the batch with ``units`` units in stock.

    The variant manages its inventory and allows no backorder, so the shop
    must refuse an order once the units are gone. The product uses the
    sales channel of the publishable key and a stock location of that
    channel, so the shipping option of the region serves it.
    """
    keys = client.call(
        "GET",
        "/admin/api-keys?type=publishable&limit=20&fields=id,token,*sales_channels",
        token=token,
    )["api_keys"]
    key = next(k for k in keys if k.get("token") == client.publishable_key)
    channels = key.get("sales_channels") or []
    if not channels:
        raise SeedError("The publishable API key has no sales channel.")
    channel = channels[0]["id"]
    locations = client.call(
        "GET",
        f"/admin/stock-locations?sales_channel_id={channel}&limit=1&fields=id",
        token=token,
    )["stock_locations"]
    if not locations:
        raise SeedError(f"No stock location serves the sales channel {channel}.")
    # The shipping options of the stock location decide which shipping
    # profile a cart can complete with. A backend can have more than one
    # profile of type default, so take the profile of those options.
    location = locations[0]["id"]
    options = client.call(
        "GET",
        f"/admin/shipping-options?stock_location_id={location}&limit=50"
        "&fields=id,shipping_profile_id",
        token=token,
    )["shipping_options"]
    profiles = sorted({o["shipping_profile_id"] for o in options})
    if len(profiles) != 1:
        raise SeedError(
            f"The shipping options of the stock location {location} use "
            f"{len(profiles)} shipping profiles, not one: {profiles}."
        )
    sku = f"LOAD-STOCK-{batch.upper()}"
    product = client.call(
        "POST",
        "/admin/products",
        {
            "title": f"Load stock {batch}",
            "handle": f"load-stock-{batch}",
            "status": "published",
            "shipping_profile_id": profiles[0],
            "sales_channels": [{"id": channel}],
            "options": [{"title": "Default", "values": ["Default"]}],
            "variants": [
                {
                    "title": "Default",
                    "sku": sku,
                    "manage_inventory": True,
                    "allow_backorder": False,
                    "options": {"Default": "Default"},
                    "prices": [{"currency_code": currency, "amount": price}],
                }
            ],
        },
        token,
    )["product"]
    variant = product["variants"][0]
    items = client.call("GET", f"/admin/inventory-items?sku={sku}&fields=id", token=token)[
        "inventory_items"
    ]
    if len(items) != 1:
        raise SeedError(f"Expected one inventory item for {sku}, found {len(items)}.")
    client.call(
        "POST",
        f"/admin/inventory-items/{items[0]['id']}/location-levels",
        {"location_id": location, "stocked_quantity": units},
        token,
    )
    return {
        "product_id": product["id"],
        "product_title": product["title"],
        "variant_id": variant["id"],
        "sku": sku,
        "inventory_item_id": items[0]["id"],
        "location_id": location,
        "initial_stock": units,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--api-url", required=True, help="Medusa base URL, for example https://shop.example"
    )
    parser.add_argument(
        "--output", required=True, type=Path, help="fixture file to write (mode 0600)"
    )
    parser.add_argument("--batch", help="batch ID, letters and digits (default: bYYYYMMDDHHMMSS)")
    parser.add_argument(
        "--slots", type=int, default=100, help="slots, at least the peak user count"
    )
    parser.add_argument("--merchants", type=int, default=4, help="merchant Admin users")
    parser.add_argument("--country", default="dk")
    parser.add_argument("--sku", default="WEBCAM-BLACK")
    parser.add_argument("--workers", type=int, default=8, help="parallel API calls while seeding")
    parser.add_argument(
        "--stock-units",
        type=int,
        help="also create a product of the batch with this many units in stock (stock scenario)",
    )
    args = parser.parse_args(argv)

    email = os.environ.get("LOAD_ADMIN_EMAIL")
    secret = os.environ.get("LOAD_ADMIN_PASSWORD")
    if not email or not secret:
        parser.error("Set LOAD_ADMIN_EMAIL and LOAD_ADMIN_PASSWORD of an existing Admin user.")
    if args.slots < 1 or args.merchants < 1:
        parser.error("Use at least one slot and one merchant.")
    if args.stock_units is not None and args.stock_units < 1:
        parser.error("Use at least one unit with --stock-units.")
    if args.output.exists():
        parser.error(f"{args.output} exists. Use a new file for each batch.")
    batch = (args.batch or datetime.now(UTC).strftime("b%Y%m%d%H%M%S")).lower()
    if not batch.isalnum():
        parser.error("The batch ID may contain only letters and digits.")

    client = Client(args.api_url)
    started = time.monotonic()
    token = admin_token(client, email, secret)
    shop = catalog(client, token, args.country, args.sku)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        merchants = list(
            pool.map(lambda i: create_merchant(client, token, batch, i), range(args.merchants))
        )
        slots = list(
            pool.map(
                lambda i: create_slot(client, token, batch, i, shop["currency"]), range(args.slots)
            )
        )

    stock = None
    if args.stock_units is not None:
        stock = create_stock_product(
            client, token, batch, args.stock_units, shop["currency"], shop["variant"]["unit_price"]
        )

    fixtures = {
        "version": FIXTURE_VERSION,
        "batch": batch,
        "created_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "api_url": client.api_url,
        "country": args.country,
        **shop,
        "merchants": merchants,
        "slots": slots,
        **({"stock": stock} if stock else {}),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as handle:
        json.dump(fixtures, handle, indent=2)
    print(
        f"Fixture batch {batch}: {len(slots)} slots, {len(merchants)} merchants, "
        f"variant {args.sku} at {shop['variant']['unit_price']} {shop['currency'].upper()}, "
        f"{time.monotonic() - started:.0f} s. Wrote {args.output}."
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SeedError as error:
        print(f"Seeding failed: {error}", file=sys.stderr)
        sys.exit(1)
