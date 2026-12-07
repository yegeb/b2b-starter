import { listCategories } from "@/lib/data/categories"
import MegaMenu from "./mega-menu"

export async function MegaMenuWrapper() {
  // The menu shows only the names and links of the categories and their
  // parents. The default fields of listCategories also read every product of
  // every category, on each page that renders the menu (#313).
  const categories = await listCategories({
    fields: "id,name,handle,parent_category_id",
  }).catch(() => [])

  return <MegaMenu categories={categories} />
}

export default MegaMenuWrapper
