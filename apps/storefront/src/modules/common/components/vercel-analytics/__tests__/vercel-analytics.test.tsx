import VercelAnalytics from "@/modules/common/components/vercel-analytics"
import { render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@vercel/analytics/next", () => ({
  Analytics: () => <div data-testid="vercel-analytics" />,
}))

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("VercelAnalytics", () => {
  it("does not render Vercel Web Analytics outside Vercel", () => {
    vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", undefined)

    const { container } = render(<VercelAnalytics />)

    expect(container.innerHTML).toBe("")
  })

  it("does not render Vercel Web Analytics for an empty Vercel environment", () => {
    vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", "")

    const { container } = render(<VercelAnalytics />)

    expect(container.innerHTML).toBe("")
  })

  it("renders Vercel Web Analytics in a Vercel build", () => {
    vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", "production")

    render(<VercelAnalytics />)

    expect(screen.queryByTestId("vercel-analytics")).not.toBeNull()
  })
})
