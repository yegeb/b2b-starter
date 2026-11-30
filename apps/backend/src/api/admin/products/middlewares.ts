import { authorize } from "@medusajs/framework/http";
import { PolicyOperation } from "@medusajs/framework/utils";
import { MiddlewareRoute } from "@medusajs/medusa";

/**
 * Merchant image uploads on an existing product (CMPE 48A task I1).
 *
 * The `/admin` routes accept only an authenticated Admin user, through a
 * session, a bearer token or a secret API key. These routes also require the
 * product permissions of the stock product routes when RBAC is installed.
 * The upload route reads the raw request body as a stream, so no body
 * parser reads it first.
 */
export const adminProductImageUploadsMiddlewares: MiddlewareRoute[] = [
  {
    method: ["POST"],
    matcher: "/admin/products/:id/image-uploads",
    bodyParser: false,
    middlewares: [
      authorize({ resource: "product", operation: PolicyOperation.update }),
    ],
  },
  {
    method: ["GET"],
    matcher: "/admin/products/:id/image-uploads/:upload_id",
    middlewares: [
      authorize({ resource: "product", operation: PolicyOperation.read }),
    ],
  },
];
