import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { MedusaError } from "@medusajs/framework/utils";
import { signPrivateFileDownloadUrl } from "../../../modules/file-cloud-storage/downloads";

/**
 * Download a private File Module file, such as a product export (CMPE 48A
 * task I5).
 *
 * `key` is the key of a file under the private prefix. The route redirects
 * with 302 to a new signed URL that expires after a few minutes, so the
 * stable link in the export notification keeps working. Only an
 * authenticated Admin user reaches the route. A key outside the private
 * prefix, or a missing file, gets 404.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const { key } = req.query;
  if (typeof key !== "string") {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "The key query parameter must be one file key"
    );
  }
  const url = await signPrivateFileDownloadUrl(key);
  res.setHeader("Cache-Control", "private, no-store");
  res.redirect(302, url);
};
