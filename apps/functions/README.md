# Functions

This package holds the event-triggered functions of the B2B starter.
Task E4 adds the shared Pub/Sub trigger in `src/shared`.
The notification function (N2) and the quote document function (Q2) wrap their handlers with it.
The trigger and the fixtures are documented in [Worker bridge and Pub/Sub](../../docs/project/implementation-plan/03-events.md#trigger-failures-e4).
Task I3 adds the image function `processProductImage` in `src/image`.
A Cloud Storage trigger on the private originals bucket calls it, and it writes catalog derivatives and a private result for each original generation.
The function is documented in [Originals, resized catalog images and processing results](../../docs/project/implementation-plan/06-images.md).
Task Q2 adds the quote document function `quoteDocument` in `src/quote-document`.
A Pub/Sub trigger on the quote documents topic calls it, and it writes one private PDF and one status object for each sent quote revision.
The function is documented in [Quote snapshots, PDF function and download](../../docs/project/implementation-plan/05-documents.md#quote-document-function-q2).
Task N2 adds the notification function `notification` in `src/notification`.
A Pub/Sub trigger on the notifications topic calls it, and it renders one message for each recipient envelope.
Its capture transport writes the message and a redacted receipt to a private bucket and sends no e-mail.
The function is documented in [Notification function and capture transport (N2)](../../docs/project/implementation-plan/04-notifications.md#notification-function-and-capture-transport-n2).
Task N3 adds a stable send key for each event and recipient, the receipt states and the reconciliation of an ambiguous older send.
They are documented in [Send keys and delivery receipts (N3)](../../docs/project/implementation-plan/04-notifications.md#send-keys-and-delivery-receipts-n3).

| Path | Content |
| --- | --- |
| `src/shared/contract.ts` | The version 1 envelope, the 128 KiB cap and the checks of each delivery |
| `src/shared/cloud-event.ts` | Decoding of `data.message.data` from the Pub/Sub CloudEvent |
| `src/shared/trigger.ts` | `createPubSubTrigger`: outcomes, retries, the age bound and the logs |
| `src/shared/stores.ts` | The duplicate guard and the rejection record, with test adapters |
| `src/shared/storage-event.ts` | Decoding of the Cloud Storage object-finalized CloudEvent |
| `src/shared/cloud-storage.ts` | The Cloud Storage client policy of the API adapter and the conditional object operations |
| `src/image/` | The image function: configuration, validation and resizing, result keys and the event handler |
| `src/shared/object-rejections.ts` | The rejection records as objects in a private bucket |
| `src/quote-document/` | The quote document function: snapshot checks, the PDF, the objects and the trigger |
| `src/notification/` | The notification function: the content schema, the renderer, the e-mail adapter contract, the send key, the delivery protocol, the capture transport, the receipts and the trigger |
| `src/index.ts` | The functions that the Functions Framework serves |
| `fixtures/v1/` | Versioned message fixtures and the notification template catalog (N1), which the worker tests also read |
| `fixtures/images/v1/` | Original key cases and one result of each status, which the backend tests also read |
| `fixtures/cloud-storage/v1/` | Cloud Storage configuration cases, which the backend adapter tests also read |
| `test/` | The probe function, the quote and notification function servers, the fault-injecting notification server, the in-memory object store, the e-mail test adapters and the emulator suites |


## Checks

Run these commands from the repository root:

```sh
pnpm --filter @b2b-starter/functions typecheck
pnpm --filter @b2b-starter/functions test:unit
pnpm --filter @b2b-starter/functions build
```

The emulator suites need a Pub/Sub emulator and a Cloud Storage emulator on loopback ports.
The trigger suite pushes the fixtures from the Pub/Sub emulator to a probe function on this machine.
The image suite creates its own buckets in fake-gcs-server and sends storage events to `processProductImage` behind the Functions Framework server.
The quote document suite pushes quote document requests from the Pub/Sub emulator to `quoteDocument`, which writes to fake-gcs-server.
The notification suite pushes the notification fixtures from the Pub/Sub emulator to `notification`, which captures the messages in fake-gcs-server.
The notification delivery suite serves `notification` with a fault-injecting transport and checks the send keys, the receipts and the reconciliation.

```sh
docker run --detach --name pubsub-emulator --publish 127.0.0.1:8085:8085 \
  --add-host=host.docker.internal:host-gateway \
  gcr.io/google.com/cloudsdktool/google-cloud-cli:592.0.0-emulators \
  gcloud beta emulators pubsub start --host-port=0.0.0.0:8085 --project=local-emulator
docker run --detach --name storage-emulator --publish 127.0.0.1:4443:4443 \
  fsouza/fake-gcs-server:1.56.1 -scheme http -port 4443 -backend memory \
  -external-url http://127.0.0.1:4443
PUBSUB_EMULATOR_HOST=127.0.0.1:8085 CLOUD_STORAGE_EMULATOR_HOST=127.0.0.1:4443 \
  pnpm --filter @b2b-starter/functions test:emulator
```

The functions listen on `127.0.0.1`, and the emulator pushes to `host.docker.internal`.
Docker Desktop forwards that name to the loopback address of the host.
On Linux, set `FUNCTION_TEST_LISTEN_HOST` to the gateway of the Docker bridge network, as the CI job does.
Set `FUNCTION_TEST_OUTPUT_DIR` to keep the function logs and the run summaries, with the generations of the image suite.
