# Cloud functions

This root keeps the three functions and their Eventarc triggers outside
the shared session root. It reads the G3 accounts, buckets and topics from
the existing persistent root. The three functions use separate runtime
accounts and explicitly select the G3 build account. The image trigger
watches only finalization in the originals bucket.

## First deployment

Build the deterministic source archive from the release checkout.

```sh
python3 infra/scripts/package-functions.py /tmp/b2b-functions.zip
terraform -chdir=infra/terraform/functions init
terraform -chdir=infra/terraform/functions plan \
  -var source_archive=/tmp/b2b-functions.zip -out=/tmp/b2b-functions.plan
```

Review the plan and coordinate the apply with the cloud session owner.
Apply the saved plan after the owner approves. Retain the source commit
and archive digest so later trigger changes use the same source. Keep
the functions root and its source bucket between sessions.

Each function runs with 1 vCPU, a 60-second timeout, zero minimum
instances and two maximum instances. The image function uses 1 GiB.
The other functions use 512 MiB. Record billed instance time per function
with the P6 telemetry export. Multiply that time by the configured vCPU
and GiB to compare with the project caps of 120,000 vCPU-seconds and
60,000 GiB-seconds. Include retries and startup. Keep counts within
1,000 image jobs, 1,000 PDF jobs and 10,000 notifications. The per-instance
settings do not enforce the aggregate project caps.

## Pause Pub/Sub consumers for P2

Before P2, record the current subscription identifiers from
`terraform -chdir=infra/terraform/functions output -json pubsub_trigger_subscriptions`.
Prepare the pause plan using the exact deployed source archive.

```sh
infra/scripts/function-triggers.sh pause /tmp/b2b-functions.zip /tmp/b2b-pause.plan
```

The script accepts only a plan that deletes the two Eventarc triggers.
Apply it after the session owner approves. Deleting the triggers purges
their Eventarc-managed subscriptions and backlog. Confirm both original
subscriptions are absent before starting the run. A permissions error
does not confirm absence. Allow any invocation already in progress to
finish before recording the P2 start time.

After P2, allow the worker to finish publishing the test events before
resuming, including retries from the publication outbox. Check for
unpublished P2 intents. The resume script requires topic retention to be
disabled. It creates fresh subscriptions that receive future publishes.

```sh
infra/scripts/function-triggers.sh resume /tmp/b2b-functions.zip /tmp/b2b-resume.plan
```

After approval, apply the saved plan. Confirm both new subscriptions are
active and send one new synthetic event to verify delivery. Check that
the P2 correlation IDs have no function effects after resumption.

## Cloud checks

Before K3, publish a synthetic approval request and order confirmation.
Match the private captured messages and redacted receipts to their event
IDs. Publish a synthetic quote snapshot and verify the PDF fields and a
single private object after replay. Upload a synthetic original and
verify a private result and catalog derivative. Confirm no derivative
starts a second image job.

After K3, repeat through the API. Check buyer download authorization,
the captured notification recipient, and catalog reconciliation for the
latest image upload. Record the deployed revision, event IDs and
redacted results in the owning briefs.
