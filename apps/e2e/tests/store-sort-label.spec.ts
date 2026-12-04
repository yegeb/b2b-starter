import { openPage, storefrontUrl } from "./storefront"
import { expect, test } from "./test"

// The "Sort by:" label of the sort select in the sidebar of the product lists
// (issue #223). The sidebar is narrow on desktop, and the label used to wrap
// onto two lines. This test needs only a storefront with the initial seed.

const pages = [
  { name: "store", path: "/dk/store" },
  { name: "category", path: "/dk/categories/laptops" },
  { name: "collection", path: "/dk/collections/featured" },
]

const widths = [390, 1024, 1200, 1440, 1920]

for (const { name, path } of pages) {
  test(`the ${name} page keeps the Sort by label on one line next to the select`, async ({
    page,
  }) => {
    await openPage(page, `${storefrontUrl}${path}`)

    const select = page.getByRole("combobox", { name: "Sort by:" })
    await expect(select).toBeVisible()
    const label = page.locator(
      `label[for="${await select.getAttribute("id")}"]`
    )
    await expect(label).toHaveText("Sort by:")

    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })

      const layout = await label.evaluate((element: HTMLLabelElement) => {
        const target = document.getElementById(element.htmlFor)!
        const row = element.parentElement!.getBoundingClientRect()
        const text = element.getBoundingClientRect()
        const box = target.getBoundingClientRect()
        return {
          labelHeight: text.height,
          lineHeight: parseFloat(getComputedStyle(element).lineHeight),
          labelRight: text.right,
          labelMiddle: text.top + text.height / 2,
          selectLeft: box.left,
          selectRight: box.right,
          selectMiddle: box.top + box.height / 2,
          rowRight: row.right,
        }
      })

      // One line of text.
      expect(layout.labelHeight, `label height at ${width}px`).toBeLessThan(
        layout.lineHeight * 1.5
      )
      // The select is to the right of the label, on the same row, and
      // inside the sidebar.
      expect(layout.selectLeft, `select start at ${width}px`).toBeGreaterThan(
        layout.labelRight
      )
      expect(
        Math.abs(layout.selectMiddle - layout.labelMiddle),
        `vertical offset at ${width}px`
      ).toBeLessThan(2)
      expect(
        layout.selectRight,
        `select end at ${width}px`
      ).toBeLessThanOrEqual(layout.rowRight + 0.5)
    }
  })
}
