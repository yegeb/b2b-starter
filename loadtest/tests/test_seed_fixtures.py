"""Tests of the stock product of seed_fixtures.py against a fake Admin API.

The fake backend has two shipping profiles of type default, as the local
container preview has after its migration seed: the region's shipping
options serve only the second one. A stock product on the first profile
cannot complete a cart.
"""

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


if __name__ == "__main__":
    unittest.main()
