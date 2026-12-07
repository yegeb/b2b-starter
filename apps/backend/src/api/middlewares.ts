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
      matcher: "/store/customers/me",
      // groups.id: the storefront keys its shared catalog cache by the
      // customer groups that decide a buyer's prices.
      middlewares: [allowFields("employee", "groups.id")],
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
