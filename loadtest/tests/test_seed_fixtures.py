"""Tests of the stock product of seed_fixtures.py against a fake Admin API.

The fake backend has two shipping profiles of type default, as the local
container preview has after its migration seed: the region's shipping
options serve only the second one. A stock product on the first profile
cannot complete a cart.
"""

import contextlib
import io
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import seed_fixtures  # noqa: E402

SERVED = "sp_served"


class FakeAdmin:
    publishable_key = "pk_test"

    def __init__(self, option_profiles=(SERVED, SERVED)):
        self.option_profiles = option_profiles
        self.calls = []

    def call(self, method, path, body=None, token=None):
        self.calls.append((method, path, body))
        if path.startswith("/admin/api-keys"):
            return {"api_keys": [{"token": "pk_test", "sales_channels": [{"id": "sc_1"}]}]}
        if path.startswith("/admin/stock-locations?sales_channel_id=sc_1"):
            return {"stock_locations": [{"id": "sloc_1"}]}
        if path.startswith("/admin/shipping-profiles"):
            return {"shipping_profiles": [{"id": "sp_unserved"}, {"id": SERVED}]}
        if path.startswith("/admin/shipping-options?stock_location_id=sloc_1"):
            return {
                "shipping_options": [
                    {"id": f"so_{i}", "shipping_profile_id": p}
                    for i, p in enumerate(self.option_profiles)
                ]
            }
        if method == "POST" and path == "/admin/products":
            return {"product": {"id": "prod_1", "title": body["title"], "variants": [{"id": "v1"}]}}
        if path.startswith("/admin/inventory-items?sku=LOAD-STOCK-B1"):
            return {"inventory_items": [{"id": "iitem_1"}]}
        if path == "/admin/inventory-items/iitem_1/location-levels":
            return {"inventory_item": {"id": "iitem_1"}}
        raise AssertionError(f"unexpected call {method} {path}")


class StockProductTest(unittest.TestCase):
    def test_the_product_uses_the_profile_that_the_location_ships(self):
        admin = FakeAdmin()
        stock = seed_fixtures.create_stock_product(admin, "tok", "b1", 50, "eur", 59)
        product = next(body for method, path, body in admin.calls if path == "/admin/products")
        self.assertEqual(product["shipping_profile_id"], SERVED)
        self.assertEqual(product["sales_channels"], [{"id": "sc_1"}])
        variant = product["variants"][0]
        self.assertEqual((variant["manage_inventory"], variant["allow_backorder"]), (True, False))
        level = admin.calls[-1]
        self.assertEqual(level[2], {"location_id": "sloc_1", "stocked_quantity": 50})
        self.assertEqual(
            stock,
            {
                "product_id": "prod_1",
                "product_title": "Load stock b1",
                "variant_id": "v1",
                "sku": "LOAD-STOCK-B1",
                "inventory_item_id": "iitem_1",
                "location_id": "sloc_1",
                "initial_stock": 50,
            },
        )

    def test_refuses_a_location_whose_options_use_several_profiles(self):
        admin = FakeAdmin(option_profiles=(SERVED, "sp_other"))
        with self.assertRaisesRegex(seed_fixtures.SeedError, "2 shipping profiles"):
            seed_fixtures.create_stock_product(admin, "tok", "b1", 50, "eur", 59)
        self.assertFalse(any(path == "/admin/products" for _m, path, _b in admin.calls))


class ResetResponse:
    """A response whose body read fails as when the peer resets the connection."""

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self):
        raise ConnectionResetError(54, "Connection reset by peer")


class OkResponse(ResetResponse):
    def read(self):
        return b'{"ok": true}'


class ConnectionResetTest(unittest.TestCase):
    def setUp(self):
        self.urlopen = seed_fixtures.urllib.request.urlopen
        self.sleep = seed_fixtures.time.sleep
        seed_fixtures.time.sleep = lambda _s: None
        self.client = seed_fixtures.Client("https://shop.example")

    def tearDown(self):
        seed_fixtures.urllib.request.urlopen = self.urlopen
        seed_fixtures.time.sleep = self.sleep

    def answer(self, *responses):
        queue = list(responses)
        seed_fixtures.urllib.request.urlopen = lambda _request, timeout: queue.pop(0)

    def test_a_read_is_repeated_after_a_reset(self):
        self.answer(ResetResponse(), OkResponse())
        self.assertEqual(self.client.call("GET", "/admin/companies"), {"ok": True})

    def test_a_write_that_lost_its_connection_is_not_repeated(self):
        self.answer(ResetResponse(), OkResponse())
        with self.assertRaisesRegex(seed_fixtures.TransientSeedError, "POST /admin/customers"):
            self.client.call("POST", "/admin/customers", {"email": "e"})

    def test_a_slot_is_created_again_under_a_new_tag(self):
        attempts = []

        def once(_client, _token, _batch, index, _currency, attempt=0):
            attempts.append(attempt)
            if attempt == 0:
                raise seed_fixtures.TransientSeedError("POST /admin/customers lost its connection")
            return {"index": index}

        original = seed_fixtures.create_slot_once
        seed_fixtures.create_slot_once = once
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                slot = seed_fixtures.create_slot(None, "t", "b1", 7, "eur")
        finally:
            seed_fixtures.create_slot_once = original
        self.assertEqual(slot, {"index": 7})
        self.assertEqual(attempts, [0, 1])


if __name__ == "__main__":
    unittest.main()
