# 03 · Worker bridge and Pub/Sub

**Assignment.** Backend owns the bridge. Use A3, R1–R2 and architecture §2.1. Trace each business transition before choosing an event. Medusa's internal event bus connects API and worker. The worker publishes selected messages to the two GCP topics. The PDF diagram draws the quote-document request from the API, and this plan routes it through the worker, as [deviation DV1](10-integration.md#deviations-from-the-architecture-pdf) records.

| Proposed topic | Producer boundary | Consumer and example payload fields |
| --- | --- | --- |
| `notifications` | A committed pending approval or placed non-draft order. Resolve recipients from authoritative records. | Notification function. Example: `{"version":1,"event_id":"approval-ap1-requested-r1","kind":"approval.requested","approval_id":"ap1","recipient":"approver@example.invalid"}` |
| `quote-documents` | An authorized merchant sends a reviewed revision. Capture the preview with that revision. | PDF function. Example: `{"version":1,"event_id":"quote-q1-sent-r1","kind":"quote.document.requested","quote_id":"q1","revision":1,"snapshot":{"currency":"EUR","lines":[{"label":"Sample","quantity":2,"amount":"24.00"}],"total":"24.00"}}` |

These examples are proposed contracts. Define money units, rounding, line amounts, tax and shipping consistently with the Medusa preview before freezing version 1. Define notification fan-out per recipient. Keep customer details out of resource names and logs. [Approval creation](../../../apps/backend/src/workflows/approval/workflows/create-approvals.ts) · [Merchant send](../../../apps/backend/src/workflows/quote/workflows/merchant-send-quote.ts) · [Pub/Sub delivery](https://docs.cloud.google.com/pubsub/docs/subscription-overview)

| ID | Depends on | Backend task and verification |
| --- | --- | --- |
| E1 | A3, R1 | Backend: trace approval, cart completion and merchant send using the [HTTP fixture](../../../apps/backend/integration-tests/http/event-boundaries/event-boundaries.spec.ts). The fixture checks compensation and draft-order event boundaries with both local and Redis providers. Local results and the CI job are recorded below. |
| E2 | E1 | Design durable publication intent and stable business IDs. For custom transitions, persist the intent with the business change where a shared transaction is available. For framework-owned transitions, specify a recovery scan over committed records with a persisted unique key. Record the commit boundary and demonstrate recovery across each crash gap. The [publication module](../../../apps/backend/src/modules/publication/envelopes.ts), the [reconciliation pass](../../../apps/backend/src/workflows/publication/reconciliation-pass.ts) and the [HTTP fixture](../../../apps/backend/integration-tests/http/publication-intents/publication-intents.spec.ts) are recorded under the publication intent heading below. |
| E3 | E2, R2 | Implement the worker publisher. Retry transient GCP errors with bounded backoff. Mark progress after publish acknowledgement. Reconcile pending records on restart. Replay an interrupted publish and verify both deliveries retain the same business ID. The [publisher](../../../apps/backend/src/modules/publication/publisher.ts), the [HTTP fixture](../../../apps/backend/integration-tests/http/publication-publisher/publication-publisher.spec.ts) and the multi-process check are recorded under the worker publisher heading below. |
| E4 | E3 | Implement version and size validation, retry policy and terminal failure handling for each trigger. Record the supported retention/replay procedure for the chosen trigger type. Send malformed, duplicate and valid fixtures. Verify bounded failures and recovery of valid work. |

## Transition decisions

**Observed in source, 29 November 2026.** The inspected application base is `1aaf60a8922fb2c84b1b4f1863adca9f1b665c0c`.
The installed Medusa packages are version `2.22.7`.
The approval workflow creates approval and status records, then links them to the cart.
The approval step can create Admin and sales-manager approvals according to company settings.
Its approval step deletes new approvals during compensation.
The status step now restores an existing status or deletes a newly created status on compensation ([#130](https://github.com/yegeb/b2b-starter/issues/130)).
Each module step commits its own write, and the workflow compensates completed steps after a later failure.
The merchant-send workflow updates the quote to `pending_customer` through the nested update workflow.
That update is its last business step, and its compensation restores the prior quote fields.
The send workflow has no revision, snapshot, or publication intent.

The installed `complete-cart` workflow creates an order and its cart link.
It stages `order.placed` with the order ID in parallel with link creation, before payment authorization.
The installed `emitEventStep` groups the event for the workflow.
The workflow export releases grouped events after successful completion and clears them on failure or compensation.
A release failure is logged, so the event bus alone is not a durable publication intent.
The quote request creates an order with `is_draft_order: true` and starts an edit.
Quote acceptance confirms the edit and updates that order to `is_draft_order: false` and `pending`.
[Approval](../../../apps/backend/src/workflows/approval/workflows/create-approvals.ts) · [Approval status step](../../../apps/backend/src/workflows/approval/steps/create-approval-status.ts) · [Request quote](../../../apps/backend/src/workflows/quote/workflows/create-request-for-quote.ts) · [Accept quote](../../../apps/backend/src/workflows/quote/workflows/customer-accept-quote.ts) · [Merchant send](../../../apps/backend/src/workflows/quote/workflows/merchant-send-quote.ts)

**Observed at runtime, 29 November 2026.** The [fixture](../../../apps/backend/integration-tests/http/event-boundaries/event-boundaries.spec.ts) uses the seeded demo buyer, approver, merchant, cart, catalog and system payment provider.
It asserts the resolved event bus and workflow storage for each run.
Both the local providers and password-protected Redis providers passed all three cases against disposable PostgreSQL and Redis containers.
The existing [Redis CI job](../../../.github/workflows/pr-checks.yml) is configured to run this fixture with Redis.
CI results must be recorded from the final pull request run.

| Transition | Committed state and observed events |
| --- | --- |
| Pending Admin approval | The response has a pending Admin approval and the cart has links to the approval and pending status. The bus delivers `approval.approval.created`, `approval.approval-status.created`, and both cart link attachment events. |
| Failed new approval | The test fails status creation after the approval write. Compensation deletes the new approval. No approval or status remains, and no event from that workflow reaches the subscriber. |
| Failed retry after rejection | The test rejects an approval through HTTP, then fails link creation on a second request. Before the fix, compensation deleted the rejected status. After the fix, the same status ID and rejected value remain. |
| Quote draft request | The quote references a draft order. The bus delivers `order.order.created`, `quote.quote.created`, and related order creation events. It does not deliver `order.placed`. The draft has no `order_cart` link. |
| Compensated merchant send | The test nests the actual send workflow and injects a failure after it returns. The quote returns to `pending_merchant`, and no send event reaches the subscriber. |
| Merchant send | The quote is `pending_customer` and the bus delivers `quote.quote.updated` with the quote ID. No `order.placed` event is delivered. |
| Quote acceptance | The order becomes non-draft. The bus delivers `quote.quote.updated`, `order.order.updated` and `order-edit.confirmed`, among other events. It does not deliver `order.placed`. |
| Cart completion | The bus delivers `order.placed` with the completed order ID. The same subscriber queries the committed `order_cart` link for that order and cart. |

The fixture subscribes before each transition and sends a sentinel after each workflow returns.
The sentinel uses the lowest Redis queue priority and the test waits for its delivery.
The same subscriber observes the later completed-cart `order.placed` event as a positive control.
This proves the tested transitions through their sentinels, not delivery after an arbitrary delay or recovery after a process crash.
The Redis test uses one shared-mode worker and does not establish ordering between multiple workers.
The initial test harness used Jest's `rejects.toThrow` on Medusa's serialized workflow error and reported a misleading matcher failure.
A diagnostic run showed the failure step executed, the returned error had the expected message, and the transaction state was `reverted`.
The registered test workflow used the same global workflow manager as the application.
The final tests check the returned error explicitly and pass with both storage providers.

**Local verification.** On 29 November 2026, the regression failed before the fix because the status query returned an empty array.
After the fix, the targeted HTTP suite passed 3 of 3 tests with the local providers and 3 of 3 with Redis.
The full backend HTTP suite passed 81 tests across nine suites.
The backend unit suite passed 25 tests across two suites.
The backend typecheck passed.
Backend lint passed without warnings after [#131](https://github.com/yegeb/b2b-starter/issues/131).
The suite is run with `pnpm --filter @b2b-starter/backend test:integration:http --runTestsByPath integration-tests/http/event-boundaries/event-boundaries.spec.ts` and disposable `DB_*` settings.
Set `REDIS_URL` to a disposable password-protected Redis to select Redis providers.
The CI job generates and masks its Redis password at runtime.

**Decisions for E1–E3.** Use a completed-cart order for the first confirmation fixture. Qualify it by its committed cart/order link. Treat accepted quotes as a separate team decision on confirmation coverage. Use committed Admin-type pending approvals for company-approver notifications. Stage each eligible recipient once. For resend, the Admin UI offers send from `pending_merchant` or `customer_rejected`. Enforce the selected transitions in the backend. Allocate one revision per successful transition and return the same revision on a retry of that send. [Admin quote detail](../../../apps/backend/src/admin/routes/quotes/%5BquoteId%5D/page.tsx)

**Proposed persistence.** The E2 entries below record which parts are implemented.
Own the revision, frozen payload and outbox row in the quote module (proposed for Q1).
Write them and the status update in one module transaction (proposed for Q1).
A unique constraint on quote and revision prevents duplicate intent (proposed for Q1).
For core cart completion, reconcile committed order links using a stable order ID (implemented in E2).
Persist approval intent only for committed, linked records (implemented in E2).
Run reconciliation in the worker as well as on event receipt (implemented in E2).
Page the scan with an overlapping cursor and a unique business key (implemented in E2).
A new worker can resume after the last acknowledged page (implemented in E2).
Exercise compensation and the crash windows below before freezing the interface (done for approvals and orders in E2, open for the Q1 send).

### Publication intent (E2)

**Observed in source, 29 November 2026.** The inspected base is `f45dcb96e8ccf1d49b7539ffbb00561426776691` with the E2 changes.
The installed Medusa packages are version `2.22.7`.

A new `publication` module owns the `publication_intent` table.
Each row holds one versioned envelope, its topic, its kind, a `pending` or `published` status and a `published_at` time.
A unique index on `event_id` has no `deleted_at` scope, so a business key can be staged once only.
The module stages rows with `INSERT ... ON CONFLICT ("event_id") DO NOTHING` in one transaction and reports which event IDs already existed.
The worker publisher (E3) reads the `pending` rows and marks them `published` after acknowledgement.
E2 implements no publisher, no retry and no acknowledgement.
E3 adds them, as the worker publisher heading below records.
[Envelopes and IDs](../../../apps/backend/src/modules/publication/envelopes.ts) · [Module service](../../../apps/backend/src/modules/publication/service.ts) · [Migrations](../../../apps/backend/src/modules/publication/migrations/Migration20261129174944.ts) · [Coverage start](../../../apps/backend/src/modules/publication/migrations/Migration20261129190925.ts)

| Kind | Topic | Event ID | Version 1 envelope fields |
| --- | --- | --- | --- |
| `approval.requested` | `notifications` | `approval-<approval_id>-requested` | `version`, `event_id`, `kind`, `approval_id`, `cart_id`, `occurred_at` |
| `order.placed` | `notifications` | `order-<order_id>-placed` | `version`, `event_id`, `kind`, `order_id`, `cart_id`, `occurred_at` |
| `quote.document.requested` | `quote-documents` | `quote-<quote_id>-sent-r<revision>` | `version`, `event_id`, `kind`, `quote_id`, `revision`, `snapshot`, `occurred_at` |

Each approval request creates new approval records, and an order is placed once, so those event IDs carry no revision.
A quote can be sent again after a rejection, so its event ID carries the revision.
Every path builds the envelope from committed record fields only, and `occurred_at` is the record's creation time.
The subscriber, the workflow step and the reconciliation pass therefore stage the same bytes for one business key.
The envelope holds business IDs and a time, and no customer details.
N1 resolves the recipients, and N3 derives one send key from the event ID and each recipient.

**Commit boundaries.** Each module call commits its own transaction.
The table lists the writes of each transition in order.

| Transition | Writes in order | Intent written | Crash gap and recovery |
| --- | --- | --- | --- |
| Admin approval request | Cart lock. Approvals (approval module). Approval status (approval module). Cart links (link module). Intent (publication module). Lock release. | After the cart links, in the same workflow. Compensation of an earlier write runs before any intent exists. | The process stops after the cart links commit. The reconciliation pass finds the committed link and stages the intent after the lock is released or expires (120 s). |
| Cart completion (core `complete-cart`) | Cart lock. Order. Cart link, completed cart, reservations and the grouped `order.placed` event. Payment authorization. Order transactions. Lock release. Event release. | The `order.placed` subscriber in the worker stages it after the workflow completes. | The subscriber fails on every attempt or never runs, for example after a local bus release failure. The reconciliation pass finds the committed order link and stages the intent. |
| Merchant send (Q1) | One quote module transaction: status, revision, frozen snapshot and intent. | In that transaction. | None inside the transaction. E3 reconciles pending rows after a restart. |

No transaction spans the approval write and the cart links, because they belong to different modules.
The custom approval workflow therefore cannot write the intent in the approval transaction without staging intents that compensation later deletes.
E2 treats the cart links as the commit marker of a request, like the order link of a placed order.

**Approval request.** The workflow now takes the cart lock that `complete-cart` uses, with the same 30 s wait and 120 s lifetime.
The lock serializes requests for one cart and tells the reconciliation pass that a request is in progress.
After the cart links commit, the workflow stages one intent for each pending Admin-type approval.
A sales-manager approval gets no intent.
A failed staging write compensates the links, the status and the approvals.
[Approval workflow](../../../apps/backend/src/workflows/approval/workflows/create-approvals.ts)

**Placed order.** The [subscriber](../../../apps/backend/src/subscribers/stage-order-placed-intent.ts) runs the [reconcile workflow](../../../apps/backend/src/workflows/publication/steps/reconcile-publication-intent.ts) for the order ID.
The workflow reads the order's cart link and takes the cart lock.
Under the lock it reads the order.
It stages the intent when the order exists, is neither a draft nor canceled, and keeps its cart link.
A quote's draft order has no cart link, also after acceptance, so it never qualifies.
A held lock after 30 s makes the subscriber fail, so the Redis event bus retries it.

**Reconciliation pass.** A [scheduled job](../../../apps/backend/src/jobs/reconcile-publication-intents.ts) runs every minute in `worker` and `shared` processes.
A lock lets one pass run at a time across workers.
The pass reads the cart link rows of approvals and of orders, which commit last in each transition.
It reads them in `created_at` order, in pages of 100, starting 10 minutes before the stored checkpoint.
The overlap covers a link whose transaction committed after a later link was read.
Each page starts at the millisecond of the last link that the pass read.
It skips the links of that millisecond that the pass already read.
Many links in one millisecond therefore cannot stall or repeat a page.
A link whose intent exists needs no lock.
For any other link the pass runs the same reconcile workflow with a 1 s lock wait.
A held cart lock makes the link `in_flight`, and the checkpoint stays before it.
After each page the pass stores the creation time of the last link in the decided prefix.
A new worker resumes from that checkpoint.
The module migrations record a coverage start, `covered_from`, for both sources.
A pass never starts before it, also inside the overlap, so records committed before the module was installed get no intent.
`PUBLICATION_RECONCILIATION_JOB=off` stops the scheduled pass in one process, and the integration suites set it.

**Merchant send interface for Q1.** Q1 owns the revision allocation and the frozen snapshot, and E2 builds neither.
Q1 adds a quote module record with `quote_id`, `revision`, `snapshot`, `event_id`, `envelope`, `status` and `published_at`.
A unique constraint on `quote_id` and `revision` and a unique `event_id` prevent a duplicate intent.
One quote module method decorated with `@InjectTransactionManager()` writes the status, that record and its envelope.
`quoteDocumentRequestedIntent` builds the event ID, the topic and the envelope from the sent revision.
A retry of the same send returns the existing revision and writes nothing.
E3 reads `pending` rows from the publication module.
Q1 connects this record to the same publisher through the store interface under the worker publisher heading below (proposed for Q1).
Q1 runs the crash-gap cases of this section against the send.

**Rejected alternatives.**

- An outbox row in the approval module transaction of the approval insert. The request is not committed until the cart links commit in another module, so the row would exist for approvals that compensation then deletes.
- Staging only in the `order.placed` subscriber. The local event bus never retries, a grouped event release failure is only logged, and the Redis bus retries three times.
- Staging in the `complete-cart` `orderCreated` hook. The hook runs in the API before the workflow completes, and the worker would still need the pass for a stopped process.
- Scanning orders instead of their cart links. An order commits before its cart link, so a scan cannot tell an unfinished completion from a quote draft. The cart ID for the lock is also on the link.
- Offset paging. A compensated transition deletes its link during a pass, and the offsets then skip a later link.
- One intent per recipient. N1 owns the recipient rules, so E2 stages one intent per business effect, and N3 derives the per-recipient key.
- Reconciling all history on the first pass. The first deployment would publish notifications for every old order and approval.

**Bugs found and fixed.** Concurrent requests for one cart created duplicate pending approvals ([#133](https://github.com/yegeb/b2b-starter/issues/133)).
A refused approval request deleted every approval ([#134](https://github.com/yegeb/b2b-starter/issues/134)).
The workflow engine also compensates a step whose own invoke failed, and it passes no input then.
Several custom compensations then deleted every employee or message, could not undo a granted admin role, or threw ([#135](https://github.com/yegeb/b2b-starter/issues/135)).
[Approval regressions](../../../apps/backend/integration-tests/http/approvals/repeated-requests.spec.ts) · [Compensation regressions](../../../apps/backend/integration-tests/http/workflows/step-compensation.spec.ts)

**Observed at runtime, 29 November 2026.** The [fixture](../../../apps/backend/integration-tests/http/publication-intents/publication-intents.spec.ts) uses the seeded demo store and disposable PostgreSQL, with the local providers and with password-protected Redis providers.

| Crash gap | Observed result |
| --- | --- |
| The approval request fails at staging, at the status write or at the cart links | No approval, link or intent remains. |
| Cart completion fails at payment authorization after the order write | Compensation deletes the order and its cart link. The pass finds no link, and no intent exists. |
| The request commits and no publisher exists | A new `medusa exec` process in `server` mode reads the same `pending` intents and envelopes. |
| The subscriber fails on every attempt after the order commits | No intent exists until the pass stages exactly one. The envelope equals the one the subscriber builds. |
| The request stops after the cart links commit | The pass stages exactly one approval intent. A rejected approval gets none. |
| Repeated passes, redelivered `order.placed`, four concurrent workflows and two concurrent passes | One intent per business key. Five concurrent direct writes of one envelope insert one row. |
| A completion still holds the cart lock | The pass reports `in_flight`, stages nothing and keeps the checkpoint. After the release it stages the intent. |
| A quote request, merchant send and acceptance | The draft order has no cart link and no intent. |
| A cart link created just before the recorded coverage start | The pass does not read it, also inside the overlap, and stages no intent. |

The [pass unit tests](../../../apps/backend/src/workflows/publication/__tests__/reconciliation-pass.unit.spec.ts) cover many links in one millisecond and a link deleted during a pass.
They also cover a late commit inside the overlap, the coverage start, an in-flight link and a pass that stops between pages.

**Local verification.** On 29 November 2026 the E2 branch ran with Node 22.23.4, pnpm 9.15.0 and disposable PostgreSQL 16 and Redis 7 containers.
The backend typecheck passed, and backend lint passed without warnings.
The backend unit suite passed 50 tests across four suites.
The full backend HTTP suite passed 112 tests across 12 suites with the local providers.
With password-protected Redis, the Redis provider suite passed 6 tests.
The E1, E2, approval request and step compensation specs passed 34 tests with Redis.
The migration replay check passed, and the multi-process check passed 56 checks with no failure.
Before the fixes, a refused approval request left the cart with no approval.
Three concurrent requests left two pending approvals with the local providers and three with Redis.
Before the compensation guards, 13 of the 20 compensation cases failed.
Before the coverage start, a pass staged an order whose cart link was created inside the overlap before the recorded start.
The scheduled job case runs the workflow that Medusa's job loader registers for the job, as the scheduler does.
No local run waited for the one-minute cron timer.
Run the specs with `pnpm --filter @b2b-starter/backend test:integration:http --runTestsByPath integration-tests/http/publication-intents/publication-intents.spec.ts` and disposable `DB_*` settings.
Set `REDIS_URL` to a disposable password-protected Redis to select Redis providers.
The local provider CI job runs every HTTP spec, and the Redis CI job runs the three new specs.
CI results must be recorded from the final pull request run.

### Worker publisher (E3)

**Observed in source, 29 November 2026.** The inspected base is `f4490ca` with the E3 changes.
The installed Medusa packages are version `2.22.7`, and the Pub/Sub client is `@google-cloud/pubsub` `6.4.1`.

The [publisher](../../../apps/backend/src/modules/publication/publisher.ts) belongs to the publication module.
The module starts it in its application start hook and stops it in the shutdown hooks.
[The configuration](../../../apps/backend/src/utils/pubsub-config.ts) enables it only in a `worker` or `shared` process with `PUBSUB_PROJECT_ID` set.
A `server` process, the API, never publishes, also with a full Pub/Sub configuration.
A worker without `PUBSUB_PROJECT_ID` logs a warning and leaves its intents `pending`.
`PUBLICATION_PUBLISHER=off` stops the publisher in one process, and the integration suites set it.
The [transport](../../../apps/backend/src/modules/publication/transport.ts) wraps the official client behind two methods, `publish` and `close`.
The client reads `PUBSUB_EMULATOR_HOST` itself.
Without an emulator it uses Application Default Credentials, for example Workload Identity, so no key file exists.
`PUBSUB_TOPIC_NOTIFICATIONS` and `PUBSUB_TOPIC_QUOTE_DOCUMENTS` name the topics, and empty values keep the logical names.
In emulator mode the transport sets the default universe domain, so the auth library does not probe the Compute Engine metadata server.

A [migration](../../../apps/backend/src/modules/publication/migrations/Migration20261129200346.ts) adds the publish state to `publication_intent`.
`attempts` counts the started publish attempts.
`next_attempt_at` holds the retry time, and null means that the row is due.
`claimed_by` and `claim_expires_at` hold the current claim.
`last_attempt_at`, `last_error` and `message_id` record the last attempt, its error and the acknowledged Pub/Sub message.
The status values stay `pending` and `published`, so E4 can add a terminal failure state without a data change.

**Sequence of commits and acknowledgements.** One claim cycle of one publisher does these steps:

1. One transaction claims up to 50 due `pending` rows, oldest first, with `FOR UPDATE SKIP LOCKED`.
   It sets the claim owner, a 60 s lease and one more attempt on each row, and commits.
2. The publisher sends each envelope to its topic: `notifications` for approvals and orders, `quote-documents` for quote document requests.
   The message data is the envelope JSON.
   The attributes `event_id`, `kind` and `version` repeat the business key, so a consumer can deduplicate without the data.
   One publish call has a 10 s deadline and no retry inside the call.
3. After the acknowledgement returns, a second transaction sets `published`, `published_at` and `message_id` and ends the claim.
   Any publisher can mark a `pending` row, because the topic has the message.
4. After a failed publish, a second transaction stores the error and the retry time and ends the claim.
   It changes the row only while the same owner holds the claim.

A row is due when its retry time has passed and no live claim holds it.
All times are database times, so the clocks of the workers do not matter.
A publisher that stops after step 1 or step 2 leaves its claim.
When the lease ends, any publisher claims the row again and sends the same envelope with the same event ID.
The publisher drains the due rows at application start, then once every 2 s.
Cycles of one publisher never overlap, and a graceful stop waits for the running cycle.

**Retry bounds.** After `n` attempts the delay ceiling is `min(60 s, 1 s × 2^(n-1))`.
The delay is between half the ceiling and the ceiling: 0.5 to 1 s, 1 to 2 s, 2 to 4 s, and up to 30 to 60 s.
The publisher treats `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `RESOURCE_EXHAUSTED`, `ABORTED` and `INTERNAL` as transient, and also socket and DNS errors such as `ECONNREFUSED`.
E3 retries every error with the same backoff, and logs and stores the error code.
E4 adds the terminal state for errors that are not transient, the attempt limit, and the version and size checks.

**Quote document requests.** The publisher takes a store with three methods: claim, mark and schedule a retry.
The publication module implements them for `publication_intent`.
Q1 can implement the same three methods for its quote module record and start a second publisher with that store and the same transport (proposed for Q1).
A unit test sends a `quote.document.requested` envelope to the `quote-documents` topic through the message builder.

**Rejected alternatives.**

- A publish in the API request after the commit. The process can stop between the commit and the publish, and the request waits for Pub/Sub (DV1).
- A row lock for the whole publish. The transaction then stays open for a network call, and a stopped worker holds the lock until its connection ends.
- Retries inside the client call. The client defaults retry for up to 600 s, which exceeds the lease and hides the attempt count.
- A scheduled job for the publisher. Medusa jobs have a one-minute schedule and run on one worker per tick. A start hook and a poll publish at once and let every worker claim rows.

**Observed at runtime, 29 November 2026.** The [fixture](../../../apps/backend/integration-tests/http/publication-publisher/publication-publisher.spec.ts) uses the seeded demo store and disposable PostgreSQL, with the local providers and with password-protected Redis providers.
It sends to a Pub/Sub emulator (`google-cloud-cli:592.0.0-emulators`, emulator 0.8.37) in its own project ID and topics.
An observer subscription on each topic acknowledges every message, so each publish is one delivery.

| Case | Observed result |
| --- | --- |
| A committed Admin approval and a placed order | Each reaches `notifications` once. The data equals the stored envelope, and the attributes carry the event ID, kind and version. `quote-documents` gets nothing. Each row is `published` after 1 attempt with the delivered message ID. A later cycle claims nothing. |
| The order commits while the endpoint is unreachable | A TCP proxy to the emulator is closed. The cycle stores `UNAVAILABLE`, 1 attempt and a retry time 0.5 to 1 s later. A cycle before that time claims nothing. After the proxy opens, the running publisher publishes the row once. |
| A worker process stops between the acknowledgement and the mark | A `medusa exec` process claims the row, publishes it and stops with SIGKILL after the acknowledgement. The row stays `pending` with the claim of that process. A publisher that runs inside the lease claims nothing. A new process republishes the row after the lease. The subscriber sees two deliveries with different message IDs and the same event ID and data. The row is `published` after 2 attempts. |
| Five injected transient errors | The transport fails with `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `RESOURCE_EXHAUSTED`, `ABORTED` and `INTERNAL`. Each stored delay is between half the ceiling and the ceiling, with ceilings of 400, 800, 1000, 1000 and 1000 ms for a 400 ms base and a 1000 ms bound. No cycle claims the row before its retry time. The sixth attempt publishes it once. |
| Concurrent claims and two workers | Six concurrent claims of 60 rows take disjoint rows, 60 in total, and a seventh claim gets none inside the lease. After the leases end, two workers with batches of 10 drain the rows in parallel. Each publishes some rows, and each row has exactly one publish and one delivery. |
| A `server` process with the full Pub/Sub settings | The application starts no publisher. |

The [multi-process check](../../../scripts/check-multiprocess.mjs) builds the backend and starts two APIs and one worker with Redis.
Every process gets the same emulator settings.
Only the worker logs a publisher start, and both APIs log that the server role does not publish.
An approval requested through API A reaches `notifications` once, published by the worker.
An approval requested through API B while the worker is stopped stays `pending` with no attempt.
The restarted worker publishes it when it starts, after a graceful stop and after SIGKILL.
No API logs a publish.

**Local verification.** On 29 November 2026 the E3 branch ran with Node 22.23.4, pnpm 9.15.0, disposable PostgreSQL 16 and Redis 7 containers and the emulator container.
The backend typecheck passed, and backend lint passed without warnings.
The backend unit suite passed 95 tests across six suites.
The full backend HTTP suite passed 118 tests across 13 suites with the local providers and the emulator.
An earlier full run failed the publisher spec in its setup, when a Medusa module migration timed out acquiring a database connection before any test ran.
A loop of 15 setups reproduced it once, in another module.
The local PostgreSQL container listened on `127.0.0.1:55432` only, and that port is in the macOS ephemeral range.
For `DB_HOST=localhost` the client tries `::1` first, and one probe connection in 20000 connected to itself (`::1:55432` to `::1:55432`) and never answered.
The module pools in the test runner have no connect timeout, so the pool reported the hang after its 30 s create timeout.
The same probe on port 15432 had no such connection, and the [HTTP test notes](../../../apps/backend/integration-tests/http/README.md) now name the port rule.
The Jest configuration now rejects `DB_HOST=localhost` with a port from 32768 to 65535, and a unit test covers the rule ([#137](https://github.com/yegeb/b2b-starter/issues/137)).
CI publishes PostgreSQL on port 5432, which is outside the ephemeral range, and no CI run has shown the failure.
With password-protected Redis, the Redis provider suite passed 6 tests.
The E1, E2, approval request, step compensation and publisher specs passed 40 tests with Redis.
The migration replay check passed.
The multi-process check passed 35 checks with no failure.
Before the universe domain setting, the emulator runs logged a metadata server probe from the auth library.
The check now fails when a process logs that probe ([#138](https://github.com/yegeb/b2b-starter/issues/138)).
A unit test points the metadata server host at a local listener and shows that an emulator client resolves its universe domain without a request to it, while a client without the emulator sends one.
Start the emulator with `docker run --publish 127.0.0.1:8085:8085 gcr.io/google.com/cloudsdktool/google-cloud-cli:592.0.0-emulators gcloud beta emulators pubsub start --host-port=0.0.0.0:8085`.
Run the spec with `PUBSUB_EMULATOR_HOST=127.0.0.1:8085 pnpm --filter @b2b-starter/backend test:integration:http --runTestsByPath integration-tests/http/publication-publisher/publication-publisher.spec.ts` and disposable `DB_*` settings.
The suite refuses an emulator host that is not a loopback address.
The local provider CI job runs every HTTP spec with the emulator, the Redis CI job runs the publisher spec with Redis, and the multi-process CI job runs the check with the emulator.
CI results must be recorded from the final pull request run.

**Transport contract.** Use a versioned JSON envelope in Pub/Sub data. Decode `data.message.data` from the trigger's CloudEvent. Preserve the commerce event ID across republishes. Set an initial 128 KiB UTF-8 cap for the raw message, including the snapshot. Check encoded envelope size against Eventarc Standard's 512 KB maximum. Validate the size before completing merchant send. Persist failures and enable retries explicitly on the second-generation function trigger. Test the largest accepted payload and the first rejected payload. Record handling of oversized quotes in Q1. [Eventarc limits](https://docs.cloud.google.com/eventarc/docs/quotas) · [Function retry configuration](https://docs.cloud.google.com/run/docs/tips/function-retries)

| Failure point | Expected outcome to demonstrate | Status on 29 November 2026 |
| --- | --- | --- |
| Commerce write rolls back | No notification or PDF for the failed transition. | E2 shows no intent for compensated approvals and orders. Q1 covers the send. |
| Commerce commits while publisher is unavailable | An identifiable pending intent survives. The recovered worker publishes it. | E2 shows the pending intent in a new process. E3 shows a stored retry time after an unreachable endpoint and one publish after recovery. A restarted worker publishes an approval committed while it was stopped. |
| Publish succeeds, worker stops before marking the row | The worker can republish. Consumers deduplicate using the business ID. | E3 shows two deliveries with the same event ID and data after a SIGKILL between the acknowledgement and the mark. Consumer deduplication is open for N3 and Q2. |
| A consumer succeeds before delivery acknowledgement | Replay produces one logical document or one accepted delivery per recipient. | Open for E4, N3 and Q2. |
| Permanent payload or provider error | Record a redacted reason and event ID. A reviewer can distinguish terminal failure from a retry. | Open for E4. |

**Handoff.** Save versioned synthetic fixtures, the sequence of commits and acknowledgements, and the failure table with evidence. Give identical fixtures to 04 and 05. Functions receive sufficient inputs to run without private database access.
