import { MAX_QUANTITY } from "@/lib/ucp/ucp"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import BulkTableQuantity from "../components/bulk-table-quantity"

describe("BulkTableQuantity", () => {
  it("reports the cart form bounds and applies them to typed quantities", () => {
    const onChange = vi.fn()
    render(
      <BulkTableQuantity
        variantId="variant_webcam"
        label="Quantity for Webcam Black"
        onChange={onChange}
      />
    )
    const input = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Quantity for Webcam Black",
    })

    expect(input.min).toBe("0")
    expect(input.max).toBe(String(MAX_QUANTITY))
    expect(input.name).toBe("quantity[variant_webcam]")

    fireEvent.change(input, { target: { value: String(MAX_QUANTITY + 1) } })
    expect(input.valueAsNumber).toBe(MAX_QUANTITY)
    expect(onChange).toHaveBeenLastCalledWith("variant_webcam", MAX_QUANTITY)

    fireEvent.change(input, { target: { value: "-1" } })
    expect(input.valueAsNumber).toBe(0)
    expect(onChange).toHaveBeenLastCalledWith("variant_webcam", 0)

    fireEvent.change(input, { target: { value: "" } })
    expect(input.value).toBe("")
    expect(onChange).toHaveBeenLastCalledWith("variant_webcam", 0)
  })

  it("keeps button and keyboard steps within the advertised range", () => {
    const onChange = vi.fn()
    render(
      <BulkTableQuantity
        variantId="variant_webcam"
        label="Quantity for Webcam Black"
        onChange={onChange}
      />
    )
    const input = screen.getByRole<HTMLInputElement>("spinbutton")
    const increase = screen.getByRole("button", { name: /^increase/i })

    fireEvent.click(increase)
    expect(input.valueAsNumber).toBe(1)

    fireEvent.change(input, { target: { value: String(MAX_QUANTITY - 1) } })
    fireEvent.keyDown(window, { key: "Shift" })
    fireEvent.keyDown(input, { key: "ArrowUp", shiftKey: true })
    expect(input.valueAsNumber).toBe(MAX_QUANTITY)
    expect(onChange).toHaveBeenLastCalledWith("variant_webcam", MAX_QUANTITY)

    fireEvent.keyUp(window, { key: "Shift" })
    fireEvent.click(increase)
    expect(input.valueAsNumber).toBe(MAX_QUANTITY)

    fireEvent.change(input, { target: { value: "1" } })
    fireEvent.keyDown(window, { key: "Shift" })
    fireEvent.keyDown(input, { key: "ArrowDown", shiftKey: true })
    expect(input.valueAsNumber).toBe(0)
    expect(onChange).toHaveBeenLastCalledWith("variant_webcam", 0)
  })
})
