import { getCatalogStore } from "@/lib/data/catalog-cache"
import {
  readRevalidateSecret,
  secretMatches,
} from "@/lib/util/revalidate-secret"
import { revalidatePath } from "next/cache"
import { NextRequest, NextResponse } from "next/server"

/**
 * Catalog revalidation (#317). The backend worker calls this route on every
 * storefront pod when a product, price, price list, category, collection or
 * region changes. It empties the shared catalog cache of this process and
 * expires the pages that Next.js keeps (product and home pages), so the next
 * request reads the catalog again.
 *
 * The caller sends `Authorization: Bearer <secret>`, the secret of
 * REVALIDATE_SECRET or of the file that REVALIDATE_SECRET_FILE names. Without
 * a configured secret the route does not exist.
 */
export async function POST(request: NextRequest) {
  const secret = await readRevalidateSecret()

  if (!secret) {
    return NextResponse.json({ message: "Not found" }, { status: 404 })
  }

  const header = request.headers.get("authorization") ?? ""
  const presented = header.startsWith("Bearer ") ? header.slice(7) : ""

  if (!secretMatches(presented, secret)) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
  }

  const store = getCatalogStore()
  const dropped = store.size.entries
  store.invalidate()
  revalidatePath("/", "layout")

  return NextResponse.json({ revalidated: true, dropped })
}
