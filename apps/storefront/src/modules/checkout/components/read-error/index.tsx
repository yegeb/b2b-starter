import RetryButton from "@/modules/checkout/components/retry-button"

/**
 * Shows a failed read of a checkout section, such as the delivery methods,
 * with a way to read the page again (#279).
 */
const ReadError = ({
  error,
  "data-testid": dataTestid,
}: {
  error: string
  "data-testid"?: string
}) => (
  <div
    className="flex items-center justify-between gap-x-4 py-4"
    data-testid={dataTestid}
  >
    <span className="text-rose-500 text-small-regular" role="alert">
      {error}
    </span>
    <RetryButton variant="secondary" size="small" />
  </div>
)

export default ReadError
