# Browser regression tests

These Playwright tests drive the storefront and the Admin against a seeded backend.
They cover the role-specific account views, the buyer's own approval requests, the Admin quote details and the quote price override.
They also cover the seeded catalog and its laptop filter, a bulk add of two product variants to the cart, and the Admin sign-in over local HTTP.
They also cover the delivery step of the checkout: a chosen delivery method replaces the previous one, and the order summary shows the totals of the backend cart.
They also cover the quote PDF on the buyer's and the merchant's quote details: a pending PDF that becomes ready, a failed PDF, and a reopened quote whose PDF stays at the sent revision.
They also measure the label spacing and the column alignment of the quote details pages.
They also check that the "Sort by:" label of the store, category and collection pages stays on one line next to its select at mobile and desktop widths.

## Run the tests locally

Use Node 22.23.4 or later and pnpm 9.15.0.
Install dependencies from the repository root with `pnpm install --frozen-lockfile`.
Install the browser once with `pnpm --filter @b2b-starter/e2e exec playwright install chromium`.

Create an empty PostgreSQL database for the tests only.
Never use a shared, demo or development database: each run migrates the database and adds synthetic data.

```sh
E2E_DATABASE_URL=postgres://<user>:<password>@localhost:5432/<disposable-database> pnpm test:e2e
```

The command migrates and seeds the database, creates a synthetic Admin user, and starts the backend on port 9100.
It then creates synthetic companies, employees, carts with approval requests and a quote through the APIs.
Finally, it starts the storefront on port 8100 and runs Playwright.
Set `E2E_BACKEND_PORT` or `E2E_STOREFRONT_PORT` to use other ports.

The storefront server uses a separate backend URL, as a container does with an internal host name.
The browser uses the public backend URL on port 9100.
The storefront server uses `MEDUSA_BACKEND_URL` on the next port, 9101 by default, where a proxy forwards each request to the backend and records it.
The bulk cart test uses these records to check that server-side requests use `MEDUSA_BACKEND_URL` and that the browser never receives it.
The script generates all passwords and secrets for each run.
Each run uses new fixture names, so you can run it again on the same database.

## Quote document tests

The quote document tests need a local Pub/Sub emulator and a local Cloud Storage emulator.
Start them as the [functions README](../functions/README.md#checks) shows, and set both hosts for the run:

```sh
PUBSUB_EMULATOR_HOST=127.0.0.1:8085 CLOUD_STORAGE_EMULATOR_HOST=127.0.0.1:4443 \
E2E_DATABASE_URL=postgres://<user>:<password>@localhost:5432/<disposable-database> pnpm test:e2e
```

The command then creates a private bucket, the publication topics in a new emulator project and a pull subscription on the quote documents topic.
It starts the quote document function of `apps/functions` on the port after the server-side backend URL, 9102 by default.
The backend worker publishes each sent quote revision, and the function writes the PDF and its status to the bucket.
Each test pulls the request of its quote and posts it to the function in the push format of Pub/Sub, so the test sees the pending state before the PDF exists.
The run refuses emulator hosts that are not loopback addresses.
Without the two hosts, a local run skips the quote document tests.
When `CI` is set, the run stops with an error instead, so CI cannot skip these tests.
The `test:e2e` task in `turbo.json` passes both hosts through.

The HTML report is written to `apps/e2e/playwright-report`.

The seeded products use images from a public S3 bucket.
The tests import `test` from `tests/test.ts`, which serves a small local image for those URLs.
Page navigations wait for every image, so the tests do not depend on that bucket being fast or reachable.

The catalog test needs only a seeded storefront.
`scripts/verify-local-preview.mjs` runs it against the [local container preview](../../docs/local-container-preview.md).

## Continuous integration

The `Backend HTTP and browser tests` job in the pull request checks runs these tests against a PostgreSQL service container.
The same job also checks that `scripts/verify-local-preview.mjs` fails when no preview is running.
The `Linux container build networking check` job runs `scripts/verify-local-preview.mjs` against the storefront and backend containers that it builds from the repository Dockerfile.
