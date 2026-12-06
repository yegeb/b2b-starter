"use client"

import Button from "@/modules/common/components/button"
import { useRouter } from "next/navigation"
import { useTransition } from "react"

type RetryButtonProps = Omit<
  React.ComponentProps<typeof Button>,
  "onClick" | "isLoading" | "children"
>

/** Reads the checkout page again, for example after a failed Store API read. */
const RetryButton = (props: RetryButtonProps) => {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  return (
    <Button
      {...props}
      isLoading={isPending}
      onClick={() => startTransition(() => router.refresh())}
    >
      Try again
    </Button>
  )
}

export default RetryButton
