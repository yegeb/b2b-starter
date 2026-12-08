import { allowFields } from "@medusajs/framework/http";
import { defineMiddlewares } from "@medusajs/medusa";
import { adminMiddlewares } from "./admin/middlewares";
import { storeMiddlewares } from "./store/middlewares";
import { lockTimeoutErrorHandler } from "./utils/lock-timeout";

export default defineMiddlewares({
  // Answers a lock wait timeout with a retryable 409 instead of 500.
  errorHandler: lockTimeoutErrorHandler(),
  routes: [
    ...adminMiddlewares,
    ...storeMiddlewares,
    {
      // groups.id: the storefront keys its shared catalog cache by the
      // customer groups that decide a buyer's prices.
      // orders: the storefront's spending limit check reads only the date and
      // total of each order. Selecting these fields instead of `*orders`
      // avoids reading and serializing every field of every order of the
      // customer (#313).
      matcher: "/store/customers/me",
      middlewares: [
        allowFields(
          "employee",
          "groups.id",
          "orders.id",
          "orders.created_at",
          "orders.total"
        ),
      ],
    },
    {
      matcher: "/store/carts",
      middlewares: [
        allowFields(
          "company",
          "company.approval_settings",
          "approvals",
          "approval_status"
        ),
      ],
    },
  ],
});
