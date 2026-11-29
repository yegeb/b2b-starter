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
| E2 | E1 | Design durable publication intent and stable business IDs. For custom transitions, persist the intent with the business change where a shared transaction is available. For framework-owned transitions, specify a recovery scan over committed records with a persisted unique key. Record the commit boundary and demonstrate recovery across each crash gap. |
| E3 | E2, R2 | Implement the worker publisher. Retry transient GCP errors with bounded backoff. Mark progress after publish acknowledgement. Reconcile pending records on restart. Replay an interrupted publish and verify both deliveries retain the same business ID. |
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

**Proposed persistence.** Own the revision, frozen payload and outbox row in the quote module. Write them and the status update in one module transaction. A unique constraint on quote and revision prevents duplicate intent. For core cart completion, reconcile committed order links using a stable order ID. Persist approval intent only for committed, linked records. Run reconciliation in the worker as well as on event receipt. Page the scan with an overlapping cursor and a unique business key. A new worker can resume after the last acknowledged page. Exercise compensation and the crash windows below before freezing the interface.

**Transport contract.** Use a versioned JSON envelope in Pub/Sub data. Decode `data.message.data` from the trigger's CloudEvent. Preserve the commerce event ID across republishes. Set an initial 128 KiB UTF-8 cap for the raw message, including the snapshot. Check encoded envelope size against Eventarc Standard's 512 KB maximum. Validate the size before completing merchant send. Persist failures and enable retries explicitly on the second-generation function trigger. Test the largest accepted payload and the first rejected payload. Record handling of oversized quotes in Q1. [Eventarc limits](https://docs.cloud.google.com/eventarc/docs/quotas) · [Function retry configuration](https://docs.cloud.google.com/run/docs/tips/function-retries)

| Failure point | Expected outcome to demonstrate |
| --- | --- |
| Commerce write rolls back | No notification or PDF for the failed transition. |
| Commerce commits while publisher is unavailable | An identifiable pending intent survives. The recovered worker publishes it. |
| Publish succeeds, worker stops before marking the row | The worker can republish. Consumers deduplicate using the business ID. |
| A consumer succeeds before delivery acknowledgement | Replay produces one logical document or one accepted delivery per recipient. |
| Permanent payload or provider error | Record a redacted reason and event ID. A reviewer can distinguish terminal failure from a retry. |

**Handoff.** Save versioned synthetic fixtures, the sequence of commits and acknowledgements, and the failure table with evidence. Give identical fixtures to 04 and 05. Functions receive sufficient inputs to run without private database access.
