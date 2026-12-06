import { MAX_QUANTITY } from "@/lib/ucp/ucp"
import { MinusMini, PlusMini } from "@medusajs/icons"
import { IconButton, Input } from "@medusajs/ui"
import { useEffect, useState } from "react"

type BulkTableQuantityProps = {
  variantId: string
  label: string
  onChange: (variantId: string, quantity: number) => void
}

const BulkTableQuantity = ({
  variantId,
  label,
  onChange,
}: BulkTableQuantityProps) => {
  const [quantity, setQuantity] = useState("0")
  const [shiftPressed, setShiftPressed] = useState(false)

  const updateQuantity = (value: string) => {
    const bounded = Math.min(
      MAX_QUANTITY,
      Math.max(0, Math.trunc(Number(value)))
    )
    setQuantity(value === "" ? "" : String(bounded))
    onChange(variantId, bounded)
  }

  const handleAdd = () => {
    updateQuantity(String(Number(quantity) + (shiftPressed ? 10 : 1)))
  }

  const handleSubtract = () => {
    updateQuantity(String(Number(quantity) - (shiftPressed ? 10 : 1)))
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault()
      handleAdd()
    }

    if (e.key === "ArrowDown") {
      e.preventDefault()
      handleSubtract()
    }
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        setShiftPressed(true)
      }
    }

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        setShiftPressed(false)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)

    return () => {
      window.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("keyup", handleKeyUp)
    }
  }, [])

  return (
    <div className="flex flex-row justify-between gap-2 w-full">
      <IconButton
        type="button"
        aria-label={`Decrease ${label.toLowerCase()}`}
        onClick={() => handleSubtract()}
        className="rounded-full hover:bg-neutral-200"
        variant="transparent"
      >
        <MinusMini />
      </IconButton>
      <Input
        name={`quantity[${variantId}]`}
        aria-label={label}
        min={0}
        max={MAX_QUANTITY}
        value={quantity}
        onChange={(event) => updateQuantity(event.target.value)}
        onKeyDown={handleKeyDown}
        type="number"
        className="max-w-10 text-center items-center justify-center [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      <IconButton
        type="button"
        aria-label={`Increase ${label.toLowerCase()}`}
        onClick={() => handleAdd()}
        className="rounded-full hover:bg-neutral-200"
        variant="transparent"
      >
        <PlusMini />
      </IconButton>
    </div>
  )
}

export default BulkTableQuantity
