import { Analytics } from "@vercel/analytics/next"

// Vercel sets NEXT_PUBLIC_VERCEL_ENV in its builds and serves the analytics
// script at /_vercel/insights. Other hosts do not serve that script, so the
// component would request a missing file and log a console error there.
const VercelAnalytics = () =>
  process.env.NEXT_PUBLIC_VERCEL_ENV ? <Analytics /> : null

export default VercelAnalytics
