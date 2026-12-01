# 04 · Notification function and email

**Assignment.** Backend owns recipient selection and function behavior. Use E1–E4 and architecture §2.1. Deliver an approval request to the eligible company approver and an order confirmation to the buyer who placed the order.

**Delivery decision, 30 November 2026.** The team selected option (b) of [Decisions needed before milestone 4](README.md#decisions-needed-before-milestone-4): a capture transport only, also in the deployed system.
The function writes each rendered message and its redacted receipt to a private bucket and sends no e-mail.
No external e-mail account, API key, Secret Manager secret or verified sender is necessary, so N2 replaces the `RESEND_API_KEY` and sender items of its first task text.
The team does not reopen this decision.
The capture shows rendering and routing to the intended recipient, but it does not prove delivery to a real inbox.
The provider key, the 24-hour key window and the provider test addresses in the receipt and replay paragraph below and in N3 and N4 assumed option (a), so N3 and N4 apply them to the capture transport.
The change from the PDF is [DV3](10-integration.md#deviations-from-the-architecture-pdf).
The rejected options were (a), the earlier proposal of this brief with Resend test addresses for one deployed smoke test, and (c), a real provider with a verified sender domain and an external cost.
The function and its contract are under [Notification function and capture transport (N2)](#notification-function-and-capture-transport-n2).

**Evidence and decisions, 19 November 2026.** A3 observed one eligible company admin approve a synthetic cart and a separate final order response. The approval step can produce multiple types. For N1 select Admin-type approval, join its cart to its company and enumerate distinct admin employees with customer emails. Order confirmation uses the committed buyer address and order ID. The worker supplies the resolved recipient and an opaque recipient ID to the function. With two eligible admins, expect two delivery records. With none, record a routing failure for review. [Approval creation](../../../apps/backend/src/workflows/approval/steps/create-approvals.ts) · [A3 fixture](01-application.md)

**Receipt and replay.** Freeze the template version and inputs for each recipient. Use the same provider key and identical request on each attempt. Store a private intent before the send, then the accepted provider ID. Use generation-conditional receipt updates for concurrent deliveries. On replay, skip an accepted receipt. A timeout with no accepted receipt stays ambiguous. Retry inside the provider's 24-hour key window, then require reconciliation. Exercise simulated success and bounce at the provider's test addresses. Retain a redacted receipt and event timeline. The team owns sender verification and access for N4. Provider delivery remains untested. [Resend test delivery](https://resend.com/docs/dashboard/emails/send-test-emails) · [Resend key lifetime](https://resend.com/docs/dashboard/emails/idempotency-keys)

| ID | Depends on | Backend task and verification |
| --- | --- | --- |
| N1 | E1 | Define each template and recipient rule from company membership, role and order ownership. Run synthetic cases for two companies, missing recipient and draft order. Record expected recipient count and template type. The [recipient resolution](../../../apps/backend/src/workflows/publication/notification-recipients.ts), the [rules and template catalog](../../../apps/backend/src/modules/publication/notifications.ts) and the [HTTP fixture](../../../apps/backend/integration-tests/http/notification-recipients/notification-recipients.spec.ts) are recorded under the recipients and templates heading below. |
| N2 | E2, N1 | Implement the second-generation function with schema validation and an email adapter. Map synthetic recipients to test destinations in provider-test mode. Keep the logical recipient in the fixture for assertions. The capture transport writes each message and its receipt to a private bucket, as the delivery decision of 30 November 2026 selected, so no `RESEND_API_KEY` or sender is configured. Check rendered subject, content and intended recipient. The [function](../../../apps/functions/src/notification/handler.ts) and its evidence are under the N2 heading below. |
| N3 | N2, E4 | Derive a stable send key per event and recipient. Persist a private delivery receipt. Simulate a timeout after provider acceptance. Retry with the same key within the provider's 24-hour window. Reconcile an ambiguous older send before retrying it. Check one accepted send, a redacted receipt and a distinct permanent-failure outcome. The [send key](../../../apps/functions/src/notification/send-key.ts), the [delivery protocol](../../../apps/functions/src/notification/delivery.ts) and their evidence are under the N3 heading below. |
| N4 | N3, G1–G3 | Provision the Pub/Sub trigger and function identity. Set minimum instances to zero and maximum to two. Restrict receipt and secret access. Publish one synthetic approval event and one order event. Compare function logs, provider test activity and stored receipts using their correlation IDs. |

## Recipients and templates (N1)

**Observed in source, 30 November 2026.** The inspected base is main at `a38365a` ([#145](https://github.com/yegeb/b2b-starter/pull/145)) with the N1 changes.
The installed Medusa packages are version `2.22.7`.

The worker resolves the recipients when it stages a notification effect, so the function needs no database.
Each staging path calls the same resolution: the approval workflow after its cart links commit, the `order.placed` subscriber and the reconciliation pass.
The approval workflow resolves while it holds the cart lock, and the reconcile workflow takes the same lock, so each path reads committed records.
[Recipient resolution](../../../apps/backend/src/workflows/publication/notification-recipients.ts) · [Rules and catalog](../../../apps/backend/src/modules/publication/notifications.ts) · [Envelopes](../../../apps/backend/src/modules/publication/envelopes.ts) · [Approval workflow](../../../apps/backend/src/workflows/approval/workflows/create-approvals.ts) · [Sources](../../../apps/backend/src/workflows/publication/sources.ts)

| Kind | Recipient rule | Authoritative records | Logical recipient | Template type | Expected recipients |
| --- | --- | --- | --- | --- | --- |
| `approval.requested` | `company_admins` | The pending Admin-type approval, its cart, the company link of the cart, the employees of that company with `is_admin`, and the e-mail address of each employee's customer | `company_admin` | `approval_request`, version 1 | One for each distinct admin customer with a deliverable address. None gives a routing failure. |
| `order.placed` | `order_buyer` | The placed order with its cart link, its `customer_id` and the `email` that the order committed | `buyer` | `order_confirmation`, version 1 | One. An order without a deliverable address gives a routing failure. |

A sales-manager approval and a quote's draft order have no notification, as in E2.
Two employee records of one customer give one recipient.
Two customers with one address give two recipients.
An admin whose customer has no address, or an address without a domain dot, is not a recipient.

**Envelope.** A notification effect has one version 1 envelope for each recipient.
The fields below extend the E2 notification envelopes, and the quote document request is unchanged.

| Field | Content |
| --- | --- |
| `event_id` | `<business_event_id>-to-<recipient.id>`, for example `approval-appr_1-requested-to-cus_1` |
| `business_event_id` | The E2 event ID: `approval-<approval_id>-requested` or `order-<order_id>-placed` |
| `company_id` | The company of the approval's cart (approval requests only) |
| `recipient.id` | The customer ID, or `guest_<order id>` for an order placed without a linked customer. It names no customer detail, so event IDs and logs can hold it. |
| `recipient.role` | The logical recipient: `company_admin` or `buyer` |
| `recipient.email` | The resolved address. Only the message data holds it. |
| `template` | The template `type` and `version` that the worker froze when it staged the envelope |
| `content` | The template content fields of the kind |

The [function contract](../../../apps/functions/src/shared/contract.ts) checks the business event ID, the recipient, the role and the template type of each kind, and derives the per-recipient event ID.
The worker publisher checks the same fields before each publish and fails an envelope without them with `INVALID_ENVELOPE`.
The [shared fixtures](../../../apps/functions/fixtures/v1/messages.json) hold one envelope for each of two admins of one approval request, a buyer confirmation, and four new rejected messages.

**Template catalog.** The [catalog](../../../apps/functions/fixtures/v1/notification-templates.json) is versioned data that the backend and the function share, and a unit test on each side keeps it equal to its copy.
Each kind has one template, version 1.
The worker publisher and the function accept only that version.
The function (N2) renders the plain text and the subject. N1 builds no renderer.

| Template type | Version | Subject | Content fields |
| --- | --- | --- | --- |
| `approval_request` | 1 | `Approval requested for a {{company_name}} cart` | `company_name`, `item_count`, `total`, `currency_code` |
| `order_confirmation` | 1 | `Order #{{order_display_id}} confirmed` | `order_display_id`, `item_count`, `total`, `currency_code` |

`item_count` is the sum of the line item quantities.
`total` is the cart or order total in major units as a decimal string, for example `"118"` or `"59.5"`.

**One decision for each business event.** A [migration](../../../apps/backend/src/modules/publication/migrations/Migration20261130101505.ts) adds `business_event_id` to `publication_intent` and sets it to `event_id` on existing rows.
The store stages the rows of one business event in one transaction under a transaction lock on its business event ID.
It inserts every row of the first call and nothing for a later call, also when the later call resolves other recipients or the earlier rows are soft-deleted.
The recipient set is therefore the set that the first staging resolved, and an admin who joins after a request gets no notification for it.
The reconciliation pass skips a marker whose business event has rows.

**Rows staged before N1.** A `pending` or `failed` notification row that an earlier release staged has no recipient, template or content, and the first migration gives it its own event ID as business event ID.
A [second migration](../../../apps/backend/src/modules/publication/migrations/Migration20261130140000.ts) removes each such row and moves the reconciliation checkpoint of its kind back to the earlier of the row's creation time and the envelope's `occurred_at` ([#151](https://github.com/yegeb/b2b-starter/issues/151)).
A catch-up pass can stage a row more than the reconciliation overlap after its commit marker, but `occurred_at` is the creation time of the approval or order, which comes before the marker.
The next pass reads the commit marker again and resolves the business event like a new one: one envelope per recipient, one `unrouted` record, or nothing when the approval was decided since.
A published row of an earlier release stays as it is.

**Routing failure.** A rule that finds no recipient stages one row with the terminal `unrouted` status instead of an envelope.
Its event ID is the business event ID, `last_error` holds `NO_RECIPIENT: <rule detail>` and `failed_at` holds the routing time.
Its stored record has the business IDs and no recipient, template or content.
No publisher claims an `unrouted` row and no replay selects it, so a reviewer can tell it from a `pending` retry and from a `failed` publish.
The worker logs `Publication routing failed event_id=<business event ID> reason=<reason>` at the error level, and the reconciliation pass counts `unrouted` separately.
List the routing failures with `SELECT business_event_id, kind, failed_at, last_error FROM publication_intent WHERE status = 'unrouted' ORDER BY failed_at;`.
The approval itself stays pending, so the company can still approve it from the storefront.
The down migration sets `unrouted` rows to `failed`, which the earlier release keeps terminal.

**Rejected alternatives.**

- Resolution in the function. The function would need the company, employee and customer records, and functions run without private database access.
- One message per effect with a recipient list. A failed delivery to one recipient would retry the others, and N3 keeps one receipt per recipient.
- An address hash as the recipient ID. A hash of a known address can be guessed, and the customer ID names no customer detail.
- Resolution on each staging call. Two paths could stage different recipient sets for one request after a membership change.
- A separate routing failure table. The pass and the store would need two lookups to decide one business event.

N1 does not choose the delivery mode and builds no function, adapter or receipt. N2 and N3 own them.

**Bugs found and fixed.** A customer could request an approval for a cart that the customer had linked to another company through `metadata.company_id` ([#142](https://github.com/yegeb/b2b-starter/issues/142)).
The request created a pending Admin approval of that company, and with N1 it staged one envelope for each of that company's admins.
The approval request now refuses a requester who is not an employee of the cart's company.
The cause was the cart creation hook, which linked any company that the metadata named, also for a guest cart ([#150](https://github.com/yegeb/b2b-starter/issues/150)).
The hook now links the company only when the cart's customer is an employee of it, and otherwise refuses the cart with HTTP 400 `not_allowed`.
The approval step check stays for a requester who left the company after the cart was created.
[Scope regressions](../../../apps/backend/integration-tests/http/approvals/company-scope.spec.ts) · [Cart creation hook](../../../apps/backend/src/workflows/hooks/cart-created.ts) · [Approval step](../../../apps/backend/src/workflows/approval/steps/create-approvals.ts)

**Observed at runtime, 30 November 2026.** The [fixture](../../../apps/backend/integration-tests/http/notification-recipients/notification-recipients.spec.ts) uses the seeded demo store and disposable PostgreSQL, with the local providers and with password-protected Redis providers.
It adds N1 Admin A2 and N1 Admin A3 (no address) to Company A, and creates Company C with one buyer and one admin, Company D with one buyer and no admin, and Company E with two admins that share one address.
Companies C, D and E require Admin approval.
Each request goes through the store API.

| Synthetic case | Expected recipients | Template type | Observed result |
| --- | --- | --- | --- |
| Approval request in Company A: Approver A and N1 Admin A2 are admins, Buyer A is not, and N1 Admin A3 has no address | 2 | `approval_request` | Two `pending` rows with one business event ID, one for each admin. Each envelope holds the company, the content and the admin's address. No event ID holds an address. |
| Approval request in Company C, one admin | 1 | `approval_request` | One `pending` row for the Company C admin. |
| Company B, an unrelated company | 0 | None | No row names Company B or its admin. Neither request reached an admin of the other company. |
| A Company C buyer creates a cart that names Company A | 0 | None | HTTP 400 and no cart link or row. Before the fixes: HTTP 200, and the approval request staged two rows for the Company A admins. |
| Approval request in Company D, no eligible admin | 0, routing failure | None | One `unrouted` row with `NO_RECIPIENT`, one routing log line and no address in the row or the log. The approval stays pending. A claim and both replay forms skip the row, and a pass reads it as decided. |
| Buyer B places an order | 1 | `order_confirmation` | One `pending` row for Buyer B's customer at the address that the order committed, with the order display ID. No admin gets a row. |
| Quote draft order after the merchant send and the acceptance | 0 | None | The reconcile workflow reports `ineligible`, and no row names the draft order. |
| A new admin joins Company C after a request, then the reconcile workflow, two concurrent passes and a redelivered `order.placed` run | Unchanged | Unchanged | The rerun resolved two admins and staged nothing. The rows are the rows of the first staging. |
| Eight concurrent stagings of one business event with four different recipient sets | One set | `approval_request` | One call staged its rows and the other seven staged nothing. A soft-deleted row still decides the business event. |
| The staging write fails in the approval request | 0 | None | Compensation leaves no approval and no row. |
| Rows of an earlier release without a recipient, staged more than the overlap after their commit markers: a pending approval request, an approval request that was approved since, and a failed order | 2 admins, 0 and the buyer | As above | Before the migration a pass leaves the rows as they are. After it, the pass stages the same envelopes as a new request for the pending approval and the order, and nothing for the approved one. A second migration and pass change nothing. |
| Approval request in Company E, where two admins are distinct customers (one with an account, one without) that share one address | 2 | `approval_request` | Two `pending` rows, one for each admin customer ID, each with the per-recipient event ID `<business event ID>-to-<customer ID>` and the shared address in the envelope. |
| A guest places an order through the store API with an e-mail address and no account | 1 | `order_confirmation` | One `pending` row with no error at the address that the order committed, with the order display ID and total. Medusa linked the order to a customer without an account, so the recipient ID is that customer ID and the event ID holds no address. |

The recipient ID `guest_<order id>` applies only to an order without a linked customer; the backend unit suite covers that case.

**Local verification.** On 30 November 2026 the N1 branch, rebased onto main at `a38365a`, ran in a separate clean checkout with Node 22.23.4, pnpm 9.15.0, disposable PostgreSQL 16 and Redis 7 containers, the Pub/Sub emulator container and the Cloud Storage emulator container (fake-gcs-server 1.56.1, set with `CLOUD_STORAGE_EMULATOR_HOST`).
The backend typecheck passed, and backend lint passed with "No lint issues found".
The backend unit suite passed 226 tests across 11 suites.
The N1 fixture passed 11 tests with the local providers and 11 tests with password-protected Redis.
The full backend HTTP suite passed 179 tests across 18 suites with the local providers, the Pub/Sub emulator and the Cloud Storage emulator.
That count includes the product image upload spec of main.
With Redis, the E1, E2, N1, approval request, approval scope and step compensation specs passed 56 tests across 6 suites.
The publisher and publisher failure specs passed 11 tests across 2 suites.
Before the fix, the approval scope regression failed with HTTP 200 instead of 400, and after it the regression passed ([#142](https://github.com/yegeb/b2b-starter/issues/142)).
Before the cart creation fix, the three refused carts were created with HTTP 200, and after it each returned HTTP 400 with no company link ([#150](https://github.com/yegeb/b2b-starter/issues/150)).
Before the re-queue migration, the rows without a recipient stayed after the migration and the pass, and after it the pass staged the expected envelopes ([#151](https://github.com/yegeb/b2b-starter/issues/151)).
The function unit suite passed 100 tests across 6 files.
The backend unit, function unit, N1 fixture, Redis and full HTTP results above were measured on the branch before its last documentation-only and comment-only commit and before the multi-process check fix below.
Neither of those changes touches backend or function code.
The functions typecheck and build, the emulator suite (9 tests) and the migration replay check passed on the N1 branch before the guest-order and shared-address change, and were not run again after it.
The multi-process check was run again after the guest-order and shared-address change.
A review of the pull request found a race that this branch introduced in `scripts/check-multiprocess.mjs`.
After an approval request, the per-recipient row lookup required the row to be `pending`, but in the publication check the running worker can publish the row before that read.
No recorded run failed from it: the earlier local runs and the CI run passed, so the failure was intermittent and review found it.
With the fix, the per-recipient row lookup checks only that one row exists and no longer asserts `pending`.
The worker-stopped check still asserts that the row stays `pending` and unpublished.
With the fix, the multi-process check passed all 36 checks in 3 consecutive local runs.
Each run used its own empty database in disposable password-protected Redis 7 and PostgreSQL 16 containers and the Pub/Sub emulator.
The node unit test of the check (`tests/check-multiprocess.test.mjs`) passed.
In the multi-process check, the approval of each request reached `notifications` once under its per-recipient event ID.
Run the fixture with `pnpm --filter @b2b-starter/backend test:integration:http --runTestsByPath integration-tests/http/notification-recipients/notification-recipients.spec.ts` and disposable `DB_*` settings.
Set `REDIS_URL` to a disposable password-protected Redis to select Redis providers.
The local provider CI job runs the fixture with every HTTP spec, and the Redis CI job runs it with the E2 specs.
CI results must be recorded from the final pull request run, and the pull request and its CI run record the exact validated head.

## Notification function and capture transport (N2)

**Observed in source, 1 December 2026.** The inspected base is main at `e807d28` ([#170](https://github.com/yegeb/b2b-starter/pull/170)) with the N2 changes.
N3 changed the delivery key, the object names and the receipt, and the corrected statements below say so.
[Send keys and delivery receipts (N3)](#send-keys-and-delivery-receipts-n3) describes the current behavior.
The function package uses `@google-cloud/functions-framework` 5.0.5 and `@google-cloud/storage` 9.0.0.
The function `notification` in [`apps/functions/src/notification`](../../../apps/functions/src/notification/handler.ts) is a second-generation CloudEvent function.
A Pub/Sub trigger on the notifications topic calls it, and it wraps its handler with the E4 [shared trigger](../../../apps/functions/src/shared/trigger.ts).
[Handler](../../../apps/functions/src/notification/handler.ts) · [Content schema](../../../apps/functions/src/notification/content.ts) · [Renderer](../../../apps/functions/src/notification/render.ts) · [Adapter contract](../../../apps/functions/src/notification/email.ts) · [Capture transport and receipts](../../../apps/functions/src/notification/capture.ts) · [Template copy](../../../apps/functions/src/notification/templates.ts)

**Steps of one delivery.**

1. The trigger decodes the message and checks the envelope with the version 1 contract: the business event ID, the derived per-recipient event ID, the recipient, its role and the template reference of the kind.
2. The handler finds the template in its copy of the N1 catalog.
3. The handler checks the content fields with the schema of the template. Invalid content is the terminal outcome `INVALID_CONTENT`, and its reason names the fields only.
4. The handler renders the subject and the plain text.
5. The handler addresses the message with the destination policy and gives it to the e-mail adapter. The delivery key is the per-recipient event ID.
6. The handler stores the redacted receipt.

The worker resolved the recipient with the N1 rules before it published, so the function reads no database.
A storage error is not terminal: the trigger answers with a retry.

**Content schema.** The contract accepts any JSON object as `content`, so the function checks each field that the template names.

| Field | Check | Rendered as |
| --- | --- | --- |
| `company_name` | Text with at least one visible character | One line with single spaces, at most 200 characters. A longer name ends with `…`. |
| `order_display_id` | An integer of at least 1 | Decimal |
| `item_count` | An integer of at least 0 | Decimal |
| `total` | A decimal string in major units without exponent, sign or leading zero | As it is |
| `currency_code` | Three ASCII letters | Upper case, for example `EUR` |

The backend accepts any company name, so the function does not reject a name for its length or its characters.
A line break in a name becomes a space, so the subject stays one header line.
A value is inserted as it is and is never read as a placeholder again.
A unit test keeps the template copy equal to [`fixtures/v1/notification-templates.json`](../../../apps/functions/fixtures/v1/notification-templates.json).

**E-mail adapter contract.** `EmailAdapter.send` takes one rendered message and resolves with the transport name and the transport message ID of the accepted message.

| Field of the message | Content |
| --- | --- |
| `deliveryKey` | The same key on each attempt of the message. N2 used the per-recipient event ID, and N3 uses the send key. |
| `to` | The address that receives the message, from the destination policy |
| `destinationMode` | `test` or `recipient` |
| `subject`, `text` | The rendered subject and plain text |
| `intendedRecipient` | The logical recipient that the worker resolved: `id`, `role` and `email` |
| `references` | The event ID, the business event ID, the kind and the template type and version |

An adapter must not deliver a second message for one delivery key.
A `PermanentEventError` means that no attempt can deliver the message, and any other error asks for a redelivery.
Error messages hold no address and no message text.
The capture transport is the only implementation.

**Destination policy.** In provider-test mode, the default, every message goes to the test destination, and the message keeps the logical recipient for assertions.
The default test destination `delivered@notifications.test` uses the reserved `.test` domain, so no real inbox can receive it.
In recipient mode the message goes to the resolved address.
The capture transport sends nothing in either mode.

| Setting | Default | Content |
| --- | --- | --- |
| `CLOUD_STORAGE_NOTIFICATIONS_BUCKET` | None, required | The private capture bucket |
| `NOTIFICATION_CAPTURE_PREFIX` | `notifications` | The prefix of the captured objects: lower-case path segments |
| `NOTIFICATION_DESTINATION_MODE` | `test` | `test` or `recipient` |
| `NOTIFICATION_TEST_DESTINATION` | `delivered@notifications.test` | The test destination of provider-test mode |
| `CLOUD_STORAGE_EMULATOR_HOST` | None | A local emulator. Without it the client uses Application Default Credentials. |

The function reads its settings at the first delivery, as the quote document function does.
A missing or invalid setting fails each delivery, and Pub/Sub keeps the message until an operator corrects the setting.
The function reads no key file and holds no secret.

**Objects.** In N2 each write was create-once with `ifGenerationMatch: 0`.
With N3 the message and rejection writes stay create-once, and the receipt changes with a generation precondition.

| Object | Content |
| --- | --- |
| `<prefix>/messages/<send_key>.json` (N2: `<event_id>`) | The captured message, version 1: the references, the destination mode, `to`, `intended_recipient` with the address, the subject and the text. The object has the metadata `event_id` and `message_sha256`. |
| `<prefix>/receipts/<send_key>.json` (N2: `<event_id>`) | The redacted receipt. N3 replaced version 1 with version 2. Version 1 had `state: accepted`, the delivery key, the references, the recipient ID and role, the destination mode, the transport, the transport message ID `<message key>#<generation>`, `content_sha256` and `accepted_at`. It holds no address, subject or text. |
| `<prefix>/rejections/notification/<message_id>.json` | One record for each terminal outcome, as for the quote document function |

The captured message holds no time, so each attempt of one message writes the same bytes.
A delivery that finds the message object of its key accepts it when the stored bytes are equal, and otherwise fails with `CAPTURE_CONFLICT`.
A delivery that finds a receipt accepts it when the delivery key and `content_sha256` are equal, and otherwise fails with `RECEIPT_CONFLICT`.
A change of the destination policy after a capture therefore gave `CAPTURE_CONFLICT` on a replay, and the first capture stays.
With N3 the receipt detects the change first, so the replay gets `RECEIPT_CONFLICT`.
In N2 these objects were the duplicate guard across function instances, so the trigger keeps no receipts of its own, as in Q2: a duplicate logs `processed` and writes nothing.
With N3 the receipt of the send key is the duplicate guard.
A process that stops after the capture and before the receipt writes the receipt on the next attempt and keeps the message generation.
The bucket must deny public access.
Only the function writes these objects, and the API does not read them.
The [shared rejection store](../../../apps/functions/src/shared/object-rejections.ts) writes the rejection records of the notification and quote document functions.

**Handoff to N3.** The adapter takes a delivery key, and the receipt has a version, a state, the delivery key, the transport message ID and a content digest.
N3 can derive its stable send key into `deliveryKey`, store an intent before the send and replace the receipt with a generation precondition without a new message or receipt shape.
N2 does not store an intent, reconcile an ambiguous send or keep a send window.

**Rejected alternatives.**

- Reject a company name with a line break or more than 200 characters. The backend accepts such a name, so the approver would get no notification.
- Keep the trigger receipts in function memory. Each instance has its own memory, so a redelivery to another instance would capture again without the create-once objects.
- One object with the message and the receipt. A receipt without the address and text can then not be read or kept separately.
- A plus label with the recipient ID in the test destination. A recipient ID can be up to 200 characters, which is longer than the 64-character local part of an address.

**Verification.** Run these commands from the repository root:

```sh
pnpm --filter @b2b-starter/functions typecheck
pnpm --filter @b2b-starter/functions test:unit
PUBSUB_EMULATOR_HOST=127.0.0.1:8085 CLOUD_STORAGE_EMULATOR_HOST=127.0.0.1:4443 \
  pnpm --filter @b2b-starter/functions test:emulator
```

The [unit suite](../../../apps/functions/src/notification/notification.test.ts) checks the template copy, the accepted and rejected content, the rendering, the destination policy and the capture output with an in-memory bucket.
It also checks a duplicate, a storage failure, a lost receipt response and both conflicts.
The [emulator suite](../../../apps/functions/test/notification.emulator.test.ts) starts `notification` behind the Functions Framework and publishes the N1 fixtures with run-specific business IDs through the Pub/Sub emulator.
The function writes to fake-gcs-server.

| Synthetic case | Expected result |
| --- | --- |
| A message before the capture bucket exists | A retry, then one capture after the bucket is created |
| Approval request for two admins of one company and one order confirmation | Three messages to `delivered@notifications.test`, each with the rendered subject and text and the logical recipient (`cus_n1fixture01`, `cus_n1fixture02`, `cus_n1fixture03`). Three receipts without an address. |
| The order confirmation published twice more | Both deliveries `processed`. The message and receipt generations stay. |
| Malformed JSON, a total in exponent form and a valid message in one publish | `MALFORMED_JSON`, `INVALID_CONTENT` with the field name and `processed`. No redelivery and no message for the invalid content. |
| The ACLs of all objects under the prefix | No `allUsers` or `allAuthenticatedUsers` grant. A control object with a public-read ACL shows that the check can fail. |
| The function log | No address, company name or message text |

**Observed at runtime, 1 December 2026.** The N2 branch on main at `e807d28` ran with Node 22.23.4, pnpm 9.15.0, the Pub/Sub emulator container (`google-cloud-cli:592.0.0-emulators`) and fake-gcs-server 1.56.1 with its public host set.
The functions typecheck and build passed.
The function unit suite passed 295 tests across 14 files, 64 of them in the notification file.
The function emulator suites passed 32 tests across 4 files, 5 of them in the notification suite.
These counts were measured before a review fix that accepts a `total` with the full precision of a Medusa raw amount and adds 3 notification unit cases; the suites were not run again after it.
In the outage case the function answered one retry and then captured the message.
The emulator run checked 12 objects under the capture prefix, and none had a public grant.
The repository guard tests passed, and backend lint passed with no issues.
Storefront lint reported the 22 warnings of main that [#165](https://github.com/yegeb/b2b-starter/issues/165) tracks, and N2 changes no storefront file.
The CI results are in the pull request of N2.

The plan does not ask N2 for a run through the API and the worker.
The worker publisher tests check that the publisher sends each valid fixture byte for byte, so the emulator suite reads the same messages.
N4 publishes one approval event and one order event in the deployed system.

## Send keys and delivery receipts (N3)

**Observed in source, 1 December 2026.** The inspected base is main at `ec2e432` ([#171](https://github.com/yegeb/b2b-starter/pull/171)) with the N3 changes.
N3 extends the N2 function, adapter contract and capture transport.
It changes no envelope, template, backend file or setting.
[Send key](../../../apps/functions/src/notification/send-key.ts) · [Delivery protocol](../../../apps/functions/src/notification/delivery.ts) · [Adapter contract](../../../apps/functions/src/notification/email.ts) · [Capture transport and receipts](../../../apps/functions/src/notification/capture.ts) · [Handler](../../../apps/functions/src/notification/handler.ts) · [Test adapters](../../../apps/functions/test/email-adapters.ts)

**Send key.** The function derives one send key from the business event ID and the recipient ID of each envelope.
The key is `ntf1-` and the SHA-256 hex digest of the JSON array `["notification-send", 1, business_event_id, recipient_id]`.

- Each delivery, redelivery and replay of one envelope gets the same key, because the key reads only the two IDs.
- Two recipients of one business event get different keys, and two business events of one recipient get different keys.
- The JSON array keeps the two IDs apart, so `a-to-b` with `c` and `a` with `b-to-c` get different keys, although their event IDs are equal.
- The key has 69 characters from `[a-z0-9-]`. Each ID can have 200 characters, so an event ID can be longer than the 256 characters that a provider accepts as an idempotency key.
- The key holds no ID and no customer detail, so logs, object names and receipts can hold it.
- `ntf1` names version 1 of the rule. A changed rule needs a new prefix, because a new key for an old event sends its message again.

The adapter gets the send key as `deliveryKey`, and the captured message and the receipt are stored under it.

**Adapter contract.** N3 adds these rules to the N2 contract.

| Rule | Content |
| --- | --- |
| Key window | `send` accepts one message for one key at most once while the key is less than 24 hours old (`SEND_KEY_WINDOW_MS`). A second send in that window returns the result of the first send and delivers nothing. After the window, a provider can deliver the message again. |
| `lookup` | Returns the transport's record of the accepted message of the key, or nothing. The answer must be authoritative, because the handler sends again after an empty answer. A record of other content fails with `CAPTURE_CONFLICT`. |
| Refusal | `PermanentSendError` means that the transport refused the message. The handler records a `failed` receipt, and the trigger records a terminal outcome. |
| Ambiguous send | Any other error, for example a timeout, leaves the send ambiguous, because the transport may have accepted the message. The trigger asks for a redelivery. |

The capture transport keeps each key while its message object exists, which is longer than the window of a provider.
Its `lookup` reads the message object of the key, which is the transport's own record.
The deployed capture transport refuses no recipient.
The tests drive a refusal with the `REFUSE` fault of the test-only `FaultyTransport`, which throws `RECIPIENT_REJECTED` before the capture.

**Receipt.** The receipt is the object `<prefix>/receipts/<send_key>.json`, version 2.
Each write has a generation precondition. The intent is create-once, and each later state replaces the generation that the delivery read.
A delivery that loses a race reads the receipt again. After 8 lost writes it asks for a retry with `RECEIPT_CONTENDED`.

| Field | Content |
| --- | --- |
| `state` | `sending`, `accepted` or `failed` |
| `delivery_key`, `event_id`, `business_event_id`, `kind`, `template` | The send key and the references |
| `recipient` | The recipient ID and role, without the address |
| `destination_mode`, `transport`, `content_sha256` | As in N2 |
| `window_started_at` | The first attempt of the current key window |
| `attempts` | The attempts that sent the message or were about to send it |
| `transport_message_id`, `accepted_at` | Set in the `accepted` state |
| `failure`, `failed_at` | Set in the `failed` state: the code and the redacted detail |
| `timeline` | One entry for each attempt, reconciliation and outcome, with its time. It keeps the first entry and the latest 63 entries. |

The receipt holds no address, subject or message text.
The function redacts the refusal detail with the E4 rules. It also removes the addresses, the subject and each text line of the message from the detail, because a transport can echo them.

**Delivery protocol.** The handler reads the receipt of the send key before each send.

| Receipt found | Action |
| --- | --- |
| None | Create the `sending` intent, then send. |
| `accepted` | Send nothing. The delivery is done. |
| `failed` | Send nothing. The trigger records the same terminal outcome again. |
| `sending`, window younger than 23 hours | The earlier attempt is ambiguous. Count the attempt and send again with the same key. |
| `sending`, window of 23 hours or older | Reconcile first with `lookup`. A found send makes the receipt `accepted` without a send. If the transport accepted no send, open a new window, count the attempt and send. |

After a send, an accepted message makes the receipt `accepted`, and a refusal makes it `failed`.
Any other error leaves the intent `sending`, and the trigger asks for a redelivery.
The first terminal state wins, so an `accepted` or `failed` receipt never changes again.
The retry bound of 23 hours keeps 1 hour of the 24-hour window for clock differences between instances and for the 540-second maximum run of one attempt.
So no attempt of a window is in progress when a reconciliation reads the transport's record.
The E4 age bound of 23 hours ends the redeliveries of one publish inside the window.
A replay or a republish from the worker can come later, and then the handler reconciles.

A delivery whose receipt names another event ID or content digest fails with `RECEIPT_CONFLICT` before it sends.
An envelope with `INVALID_CONTENT` or `UNKNOWN_TEMPLATE` gets no receipt, because the function sends nothing for it.
A `CAPTURE_CONFLICT` leaves the intent `sending`, because the transport neither accepted nor refused the message.
No release deployed N2, so no version 1 receipt or message under an event ID exists outside test buckets, and N3 reads neither.

**Rejected alternatives.**

- The event ID as the send key. It can be longer than a provider accepts.
- The address in the key. A changed address of one recipient would send a second message, and a hash of a known address can be guessed.
- A send with an older key without reconciliation. A provider delivers the message again after its key expires.
- A `failed` receipt for each terminal error. A conflict is not a refusal of the transport, and a reviewer must see the difference.
- One receipt write after the send only. A process that stops after the send then leaves no record of the attempt, so a later replay cannot know that it must reconcile.

**Verification.** Run the commands of the N2 verification.
The [unit suite](../../../apps/functions/src/notification/delivery.test.ts) checks these cases:

- The send key: its form, a pinned value, its stability across a republish, a different key for each recipient and each business event, the ID boundary, and its independence from the address and the content.
- The classification of each send error as a refusal, a terminal error of the function or an ambiguous send.
- A simulated provider that keeps each key for 24 hours. As a control, the provider delivers a second message when a send reuses a key after the window. With the handler: a timeout after acceptance, a redelivery and a replay after 30 days of an accepted message, a retry at the 23-hour bound, the reconciliation of an older ambiguous send that the provider accepted and of one that it did not accept, a refusal and its replays, one receipt for each recipient, and the timeline limit.
- The capture transport: a timeout after acceptance, an older ambiguous capture, a reconciliation conflict, a refusal and its replay, six concurrent deliveries, a receipt that changes on each write and a receipt store failure after the capture.
- The redaction of each receipt state, also for a transport that echoes the address and the subject.

The [emulator suite](../../../apps/functions/test/notification-delivery.emulator.test.ts) publishes run-specific N1 order fixtures through the Pub/Sub emulator.
The [test server](../../../apps/functions/test/notification-faults-function.ts) serves the notification function in recipient mode behind the Functions Framework, with its transport in a fault injector.
The function writes to fake-gcs-server.

| Synthetic case | Expected result |
| --- | --- |
| An order confirmation with a timeout after the capture accepted the message | One retry with `TRANSPORT_TIMEOUT`, then `processed`. Two sends with the same key, one message object and one `accepted` receipt with 2 attempts and the generation of the first capture. |
| The same event published twice more | Both deliveries `processed` with no transport call. The message and receipt generations stay. |
| An intent from 25 hours ago whose capture exists | One `lookup` and no send. The receipt becomes `accepted` with the earlier capture and a `reconciled: accepted` entry. |
| An intent from 25 hours ago without a capture | One `lookup`, then one send in a new window. One message, and a receipt with 2 attempts and a `reconciled: not_found` entry. |
| An order confirmation with a `REFUSE` fault from `NOTIFICATION_TEST_FAULTS` | Terminal `RECIPIENT_REJECTED` with a `failed` receipt, a rejection record and no message. No redelivery. A replay gets the same outcome without a send. |
| The objects and the function log | No public grant. No address or message text in the receipts or the log. |

The N2 suites run with the send key names.

**Observed at runtime, 1 December 2026.** The N3 branch on main at `ec2e432` ran with Node 22.23.4, pnpm 9.15.0, the Pub/Sub emulator container (`google-cloud-cli:592.0.0-emulators`) and fake-gcs-server 1.56.1 with its public host set.
The functions typecheck and build passed.
The function unit suite passed 327 tests across 15 files: 29 in the N3 file and 67 in the N2 notification file.
The function emulator suites passed 37 tests across 5 files: 5 in the N3 suite and 5 in the N2 notification suite.
The emulator suites passed in 3 consecutive runs.
In the timeout case the function logged one retry with `TRANSPORT_TIMEOUT`, and the transport got two sends with one send key and captured one message.
The reconciliation cases called `lookup` alone for the earlier accepted send, and `lookup` then one send for the send that the transport never accepted.
The refusal case recorded `RECIPIENT_REJECTED` twice with one send.
The run checked 9 objects under the capture prefix, and none had a public grant.
The repository guard tests passed, and backend lint passed with no issues.
N3 changes no backend or storefront file.
The CI results are in the pull request of N3.

**Close the brief** with the selected provider, verified sender prerequisite, synthetic message examples, retry window, receipt location, and evidence that an unrelated company receives no notification. Give 09 a capture-mode fixture and a separate provider smoke-test count.
