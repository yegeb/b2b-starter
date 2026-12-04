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
  -var source_archive=/tmp/b2b-functions.zip -var pubsub_triggers_enabled=true \
  -out=/tmp/b2b-functions.plan
```

The archive holds only the lockfile entries of the functions package, so a
dependency change of the backend or the storefront keeps its digest. The
packager writes LF line endings, so a checkout with CRLF line endings
gives the same digest.
`pubsub_triggers_enabled` has no default. Set it to `false` for any plan
while the Pub/Sub consumers are paused for P2.

Review the plan and coordinate the apply with the cloud session owner.
Apply the saved plan after the owner approves. Then run the
[post-apply script](#retries), as after every apply of this root.
Retain the source commit and archive digest so later trigger changes use
the same source. Keep the functions root and its source bucket between
sessions.

The source object name holds the SHA-256 digest of the archive. A new
digest replaces the object and redeploys the three functions. Terraform
ignores the local path of the archive, so the same archive at another
path, for example from a later checkout, gives no source change.

Each function runs with 1 vCPU, a 60-second timeout, zero minimum
instances and two maximum instances. The image function uses 1 GiB.
The other functions use 512 MiB. The builds push the function images to
the `b2b-starter` release repository, whose cleanup policy also applies to
them. Record billed instance time per function with the P6 telemetry
export. Multiply that time by the configured vCPU and GiB to compare
with the project caps of 120,000 vCPU-seconds and 60,000 GiB-seconds.
Include retries and startup. Keep counts within 1,000 image jobs, 1,000
PDF jobs and 10,000 notifications. The per-instance settings do not
enforce the aggregate project caps.

## Pause Pub/Sub consumers for P2

Before P2, record the current subscription identifiers from
`terraform -chdir=infra/terraform/functions output -json pubsub_trigger_subscriptions`.
Prepare the pause plan using the exact deployed source archive. It can
be at any local path.

```sh
infra/scripts/function-triggers.sh pause /tmp/b2b-functions.zip /tmp/b2b-pause.plan
```

The script accepts only a plan that deletes one or both Eventarc triggers
and changes nothing else. If an apply stops after the first trigger, run
the script again to plan the other one.
Apply it after the session owner approves. Deleting the triggers purges
their Eventarc-managed subscriptions and backlog. Confirm both original
subscriptions are absent before starting the run. A permissions error
does not confirm absence. Allow any invocation already in progress to
finish before recording the P2 start time.

After P2, allow the worker to finish publishing the test events before
resuming, including retries from the publication outbox. The paused
topics have no subscription, so every message published during the pause,
also a real one, is dropped and not delayed. Check for
unpublished P2 intents. The resume script requires topic retention to be
disabled. It creates fresh subscriptions that receive future publishes.

```sh
infra/scripts/function-triggers.sh resume /tmp/b2b-functions.zip /tmp/b2b-resume.plan
```

After approval, apply the saved plan. Set both new subscription
deadlines with the [post-apply script](#retries). Confirm both new
subscriptions are active and send one new synthetic event to verify delivery. Check that
the P2 correlation IDs have no function effects after resumption.

## Retries

Run the acknowledgement deadline script after every apply of the
functions root. Eventarc owns these subscriptions, and a new
subscription starts with Pub/Sub's 10-second default. A plan does not
show whether Eventarc replaced a subscription, and the script changes
nothing when the deadlines are already set.

```sh
# After every apply of the functions root.
infra/scripts/function-ack-deadlines.sh

# While the Pub/Sub consumers are paused for P2.
infra/scripts/function-ack-deadlines.sh image

# After resuming the Pub/Sub consumers for P2.
infra/scripts/function-ack-deadlines.sh notification quote-document
```

While the consumers are paused, only the image trigger exists, and the
script stops at the first absent trigger.

The script reads each function's deployed timeout and sets its
subscription deadline 10 seconds higher, up to Pub/Sub's 600-second
limit. A function with a 60-second timeout gets a 70-second deadline.
The script keeps any existing deadline at or above that minimum and
verifies each update. Use an operator account with permission to read
the functions and triggers and update their Pub/Sub subscriptions.

For the live regression check, run a bounded P3 burst after updating
the subscriptions. Compare `pubsub.googleapis.com/subscription/push_request_count`
by its `response_code` label over the run window. Expect no
`deadline_exceeded` push responses for deliveries that finish within the
function timeout. Check the reconciliation report for one side effect
per accepted event.

The Eventarc subscriptions retry a failed delivery with backoff for 24
hours and then drop the message. There is no dead-letter topic: each
function writes a rejection record for a terminal failure, and the image
function fails an event older than 23 hours with `EXPIRED`.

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
