const path = require("path")
const checkEnvVariables = require("./check-env-variables")

checkEnvVariables()

// The release image sets NEXT_OUTPUT_STANDALONE=1 to build a standalone
// server with only the files it needs (see the repository Dockerfile).
// Other builds keep the default output for `next start`.
const standalone = process.env.NEXT_OUTPUT_STANDALONE === "1"

/**
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  ...(standalone && {
    output: "standalone",
    // Trace dependencies from the workspace root, where pnpm keeps them.
    outputFileTracingRoot: path.join(__dirname, "../.."),
  }),
  reactStrictMode: true,
  // Do not name the framework in the x-powered-by response header.
  poweredByHeader: false,
  agentRules: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Link", value: '</.well-known/ucp>; rel="ucp"' },
          // Only pages of this origin may frame the shop (clickjacking).
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
      {
        source: "/:countryCode/products/:handle",
        headers: [{ key: "Vary", value: "Accept" }],
      },
    ]
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/:countryCode/products/:handle([^/.]+).md",
          destination: "/:countryCode/products/:handle/markdown",
        },
        {
          source: "/:countryCode/products/:handle([^/.]+)",
          has: [{ type: "header", key: "accept", value: ".*text/markdown.*" }],
          destination: "/:countryCode/products/:handle/markdown",
        },
      ],
    }
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  logging: {
    fetches: {
      fullUrl: true,
    },
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "http",
        hostname: "localhost",
      },
      {
        protocol: "https",
        hostname: "medusa-public-images.s3.eu-west-1.amazonaws.com",
      },
      {
        protocol: "https",
        hostname: "medusa-server-testing.s3.amazonaws.com",
      },
      {
        protocol: "https",
        hostname: "medusa-server-testing.s3.us-east-1.amazonaws.com",
      },
      {
        protocol: "https",
        hostname: "github.com",
      },
      {
        protocol: "https",
        hostname: "*.s3.*.amazonaws.com",
      },
      {
        protocol: "https",
        hostname: "*.s3.amazonaws.com",
      },
    ],
  },
}

module.exports = nextConfig
