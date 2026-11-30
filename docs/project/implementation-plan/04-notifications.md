# 04 · Notification function and email

**Assignment.** Backend owns recipient selection and function behavior. Use E1–E4 and architecture §2.1. Deliver an approval request to the eligible company approver and an order confirmation to the buyer who placed the order.

**Proposed delivery choice.** Use a local capture transport for development and deterministic load tests. Use Resend test delivery for the deployed smoke test, subject to sender/account eligibility. A capture transport can verify rendering and routing locally. A provider test address can demonstrate provider acceptance and simulated delivery outcomes. Neither proves delivery to a real buyer inbox. Confirm the sender setup and any external charge before enabling the integration. The team selects the delivery mode before N2 from the options in [Decisions needed before milestone 4](README.md#decisions-needed-before-milestone-4). [Provider test addresses](https://resend.com/docs/dashboard/emails/send-test-emails) · [Idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)

**Evidence and decisions, 19 November 2026.** A3 observed one eligible company admin approve a synthetic cart and a separate final order response. The approval step can produce multiple types. For N1 select Admin-type approval, join its cart to its company and enumerate distinct admin employees with customer emails. Order confirmation uses the committed buyer address and order ID. The worker supplies the resolved recipient and an opaque recipient ID to the function. With two eligible admins, expect two delivery records. With none, record a routing failure for review. [Approval creation](../../../apps/backend/src/workflows/approval/steps/create-approvals.ts) · [A3 fixture](01-application.md)

**Receipt and replay.** Freeze the template version and inputs for each recipient. Use the same provider key and identical request on each attempt. Store a private intent before the send, then the accepted provider ID. Use generation-conditional receipt updates for concurrent deliveries. On replay, skip an accepted receipt. A timeout with no accepted receipt stays ambiguous. Retry inside the provider's 24-hour key window, then require reconciliation. Exercise simulated success and bounce at the provider's test addresses. Retain a redacted receipt and event timeline. The team owns sender verification and access for N4. Provider delivery remains untested. [Resend test delivery](https://resend.com/docs/dashboard/emails/send-test-emails) · [Resend key lifetime](https://resend.com/docs/dashboard/emails/idempotency-keys)

| ID | Depends on | Backend task and verification |
| --- | --- | --- |
| N1 | E1 | Define each template and recipient rule from company membership, role and order ownership. Run synthetic cases for two companies, missing recipient and draft order. Record expected recipient count and template type. The [recipient resolution](../../../apps/backend/src/workflows/publication/notification-recipients.ts), the [rules and template catalog](../../../apps/backend/src/modules/publication/notifications.ts) and the [HTTP fixture](../../../apps/backend/integration-tests/http/notification-recipients/notification-recipients.spec.ts) are recorded under the recipients and templates heading below. |
| N2 | E2, N1 | Implement the second-generation function with schema validation and an email adapter. Map synthetic recipients to test destinations in provider-test mode. Keep the logical recipient in the fixture for assertions. Supply `RESEND_API_KEY` through Secret Manager and configure the sender separately. Check rendered subject, content and intended recipient. |
| N3 | N2, E4 | Derive a stable send key per event and recipient. Persist a private delivery receipt. Simulate a timeout after provider acceptance. Retry with the same key within the provider's 24-hour window. Reconcile an ambiguous older send before retrying it. Check one accepted send, a redacted receipt and a distinct permanent-failure outcome. |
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

**Close the brief** with the selected provider, verified sender prerequisite, synthetic message examples, retry window, receipt location, and evidence that an unrelated company receives no notification. Give 09 a capture-mode fixture and a separate provider smoke-test count.
