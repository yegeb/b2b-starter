# Functions

This package holds the Pub/Sub-triggered functions of the B2B starter.
Task E4 adds the shared trigger in `src/shared`.
The notification function (N2) and the quote document function (Q2) wrap their handlers with it.
The trigger and the fixtures are documented in [Worker bridge and Pub/Sub](../../docs/project/implementation-plan/03-events.md#trigger-failures-e4).

| Path | Content |
| --- | --- |
| `src/shared/contract.ts` | The version 1 envelope, the 128 KiB cap and the checks of each delivery |
| `src/shared/cloud-event.ts` | Decoding of `data.message.data` from the Pub/Sub CloudEvent |
| `src/shared/trigger.ts` | `createPubSubTrigger`: outcomes, retries, the age bound and the logs |
| `src/shared/stores.ts` | The duplicate guard and the rejection record, with test adapters |
| `fixtures/v1/` | Versioned message fixtures and the notification template catalog (N1), which the worker tests also read |
| `test/` | The probe function and the Pub/Sub emulator suite |

## Checks

Run these commands from the repository root:

```sh
pnpm --filter @b2b-starter/functions typecheck
pnpm --filter @b2b-starter/functions test:unit
pnpm --filter @b2b-starter/functions build
```

The emulator suite pushes the fixtures from a Pub/Sub emulator to a probe function on this machine.
Start the emulator on a loopback port:

```sh
docker run --detach --name pubsub-emulator --publish 127.0.0.1:8085:8085 \
  --add-host=host.docker.internal:host-gateway \
  gcr.io/google.com/cloudsdktool/google-cloud-cli:592.0.0-emulators \
  gcloud beta emulators pubsub start --host-port=0.0.0.0:8085 --project=local-emulator
PUBSUB_EMULATOR_HOST=127.0.0.1:8085 pnpm --filter @b2b-starter/functions test:emulator
```

The probe listens on `127.0.0.1`, and the emulator pushes to `host.docker.internal`.
Docker Desktop forwards that name to the loopback address of the host.
On Linux, set `FUNCTION_TEST_LISTEN_HOST` to the gateway of the Docker bridge network, as the CI job does.
Set `FUNCTION_TEST_OUTPUT_DIR` to keep the probe logs and the run summary.
