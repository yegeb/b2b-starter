# Integration Tests

The `medusa-test-utils` package provides utility functions to create integration tests for your API routes and workflows.

For example:

```ts
import { medusaIntegrationTestRunner } from "medusa-test-utils"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    describe("Custom endpoints", () => {
      describe("GET /store/custom", () => {
        it("returns correct message", async () => {
          const response = await api.get(
            `/store/custom`
          )
  
          expect(response.status).toEqual(200)
          expect(response.data).toHaveProperty("message")
          expect(response.data.message).toEqual("Hello, World!")
        })
      })
    })
  }
})
```

Learn more in [this documentation](https://docs.medusajs.com/v2/debugging-and-testing/testing-tools/integration-tests).

## Running the HTTP suites

Use Node 22.23.4 or later and pnpm 9.15.0.
Install dependencies from the root with `pnpm install --frozen-lockfile`.
Run the tests against a disposable PostgreSQL instance separate from any demo or development database.
The runner creates, restores, and removes test databases on the configured instance.
The database role therefore needs permission to create databases.

Set `DB_HOST`, `DB_PORT`, `DB_USERNAME`, and `DB_PASSWORD` explicitly before running `pnpm test:integration:http` from the root.
The command fails if any of these values is missing.
For a local PostgreSQL instance without TLS, use `localhost` as `DB_HOST`.
The installed Medusa test runner enables TLS for other host strings.
Publish a PostgreSQL container on a port below 32768.
The client tries `::1` first for `localhost`.
When nothing listens on `::1` and the port is in the ephemeral range of the operating system (49152 to 65535 on macOS, 32768 to 60999 on Linux), the client can pick the same port as its source and connect to itself.
That connection never answers, and the runner reports `Knex: Timeout acquiring a connection` after 30 s, usually during the module migrations of a suite.
The Jest configuration therefore rejects `DB_HOST=localhost` with a `DB_PORT` from 32768 to 65535 before any suite starts ([#137](https://github.com/yegeb/b2b-starter/issues/137)).
Set `JWT_SECRET` and `COOKIE_SECRET` to test-only values if the suites need them.
Never use production or demo credentials for this command.

The publisher suites (`publication-publisher/`, `publication-failures/` and `quote-revisions/quote-revision-publisher.spec.ts`) also need a local Pub/Sub emulator.
Set `PUBSUB_EMULATOR_HOST` to its `host:port` on a loopback address.
Each suite refuses any other host and creates its own project ID and topics on the emulator.
For example, start the emulator with Docker:

```sh
docker run --detach --name pubsub-emulator --publish 127.0.0.1:8085:8085 \
  gcr.io/google.com/cloudsdktool/google-cloud-cli:592.0.0-emulators \
  gcloud beta emulators pubsub start --host-port=0.0.0.0:8085 --project=local-emulator
export PUBSUB_EMULATOR_HOST=127.0.0.1:8085
```

The product image upload suite (`product-image-uploads/`), the product image result suite (`product-image-results/`), the File Module suite (`file-storage/`) and the quote document suite (`quote-documents/`) also need a local Cloud Storage emulator.
Set `CLOUD_STORAGE_EMULATOR_HOST` to its `host:port` on a loopback address.
Each suite refuses any other host and creates its own buckets on the emulator.
Start the emulator with `-public-host 127.0.0.1`, so that it answers the signed URLs of the File Module suite.
For example, start fake-gcs-server with Docker:

```sh
docker run --detach --name storage-emulator --publish 127.0.0.1:4443:4443 \
  fsouza/fake-gcs-server:1.56.1 \
  -scheme http -port 4443 -backend memory -external-url http://127.0.0.1:4443 -public-host 127.0.0.1
export CLOUD_STORAGE_EMULATOR_HOST=127.0.0.1:4443
```

## A1 recorded run

The A1 run used Node 22.23.4, pnpm 9.15.0, a frozen lockfile, and a dedicated PostgreSQL 16 instance.
The final run passed all 15 tests with 0 failures: 7 store quotes, 7 companies, and 1 admin quote messages.

Before repairs, all three suites failed to load the ESM fixture.
After the loader and database configuration repairs, seven cart setup cases failed with HTTP 400 and eight admin-authenticated cases failed with HTTP 401.
After the fixture repairs, 14 tests passed and the quote summary assertion failed.
The final run passed after the assertion was updated.
See issue #33 for the recorded results.
