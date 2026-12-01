import { addCustomerAddress, updateCustomerAddress } from "@/lib/data/customer"
import AddAddress from "@/modules/account/components/address-card/add-address"
import EditAddress from "@/modules/account/components/address-card/edit-address-modal"
import { B2BCustomer } from "@/types/global"
import { HttpTypes } from "@medusajs/types"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/data/customer", () => ({
  addCustomerAddress: vi.fn(),
  updateCustomerAddress: vi.fn(),
  deleteCustomerAddress: vi.fn(),
}))

const region = {
  countries: [{ iso_2: "dk", display_name: "Denmark" }],
} as unknown as HttpTypes.StoreRegion

const address = {
  id: "addr_1",
  first_name: "Ada",
  last_name: "Buyer",
  address_1: "1 Main St",
  city: "Copenhagen",
  postal_code: "1000",
  country_code: "dk",
} as HttpTypes.StoreCustomerAddress

const submit = (modal: string) =>
  fireEvent.submit(
    screen.getByTestId(modal).querySelector("form") as HTMLFormElement
  )

describe.each([
  {
    name: "AddAddress",
    action: addCustomerAddress,
    modal: "add-address-modal",
    open: () => {
      render(<AddAddress region={region} />)
      fireEvent.click(screen.getByTestId("add-address-button"))
    },
  },
  {
    name: "EditAddress",
    action: updateCustomerAddress,
    modal: "edit-address-modal",
    open: () => {
      render(
        <EditAddress
          region={region}
          address={address}
          customer={{} as B2BCustomer}
        />
      )
      fireEvent.click(screen.getByTestId("address-edit-button"))
    },
  },
])("$name", ({ action, modal, open }) => {
  it("closes the modal after a successful save", async () => {
    vi.mocked(action).mockResolvedValue({ success: true, error: null })
    open()

    submit(modal)

    await waitFor(() => expect(screen.queryByTestId(modal)).toBeNull())
  })

  it("keeps the modal open and shows the error after a failed save", async () => {
    vi.mocked(action).mockResolvedValue({ success: false, error: "Refused" })
    open()

    submit(modal)

    await waitFor(() => expect(screen.getByText("Refused")).toBeTruthy())
    expect(screen.getByTestId(modal)).toBeTruthy()
  })
})
