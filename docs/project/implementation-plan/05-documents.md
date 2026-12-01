# 05 · Quote snapshots, PDF function and download

**Assignment.** Backend owns snapshot and access decisions. Frontend owns buyer-visible state. Start with the quote trace, E2 and architecture §2.1. The PDF must reflect what the merchant sent, even after the draft order changes.

**Proposed interface.** At merchant send, record an immutable reviewed snapshot with a revision, event ID and currency. Include buyer-visible descriptions, quantities, prices, tax, shipping and total from the same preview. Exclude internal notes. Keep one document per logical revision. The function receives the authorized snapshot and writes a deterministic private object. The API checks the requesting actor before serving bytes. This avoids requiring the function to connect to PostgreSQL. The API writes the snapshot and its publication intent, and the worker publishes the request ([DV1](10-integration.md#deviations-from-the-architecture-pdf)).

**Observed at runtime, 19 November 2026.** The A3 merchant edit produced quantity 2, unit price 24 and total 48. The Store preview lacked a top-level currency code. Read currency from the same quote's draft order. Preserve decimal amounts in that currency's major units. Capture shipping, tax, discounts and the authoritative total from the reviewed order change. Verify an additional fixture with fractional prices and nonzero tax before freezing the schema. [Quote trace and build evidence](01-application.md)

**Proposed contract for Q1–Q4.** The order-change ID survives edits to its line actions. Add a monotonic edit version and return it with the merchant preview. Require every edit path, including the Admin SDK order-edit routes, to serialize with send for that draft. Send verifies the expected version while holding the same lock through snapshot and revision commit. Reject a stale version with 409 and prompt the merchant to review again. Race a price update against send. Accept only a PDF matching the acknowledged preview or a conflict with no publication intent. Store one snapshot hash with the revision. Write `quotes/<quote-id>/r<revision>.pdf` with `ifGenerationMatch=0`. On an existing object compare its snapshot hash before marking it ready. Retain a terminal error marker alongside the private object. Give only the authorized API read access for downloads. [Cloud Storage preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions)

| Authorized document request | Proposed API response | Fixture check |
| --- | --- | --- |
| Committed revision awaiting generation | 202 with revision and pending state | Bounded polling ends in ready or an explicit retry action. |
| Ready | 200 with PDF bytes, attachment disposition and private, no-store caching | Parse the bytes after another edit. The archived total remains 48 for the A3 snapshot. |
| Generation failed | Status resource returns a failed state and opaque reference | Keep provider diagnostics private. Display a recoverable buyer message. |
| Anonymous / unrelated actor or unknown revision | 401 / 404 respectively | Return no document metadata or bytes. |

Backend owns the open retention period with infrastructure and the team. Record a duration that covers the demo and the priced storage window. Gate deployed downloads on the role-correct buyer account screen in A3.

| ID · owner | Depends on | Task and acceptance evidence |
| --- | --- | --- |
| Q1 · Backend | A3, A4, E2 | Define which status transitions allow a send. Save the snapshot and publication intent consistently. Treat a repeated request for the same send as the same revision. Test a changed quantity/price and a retry. Compare the frozen fields with the merchant-visible preview. Implemented locally on 30 November 2026, as [Merchant send revisions (Q1)](#merchant-send-revisions-q1) records. |
| Q2 · Backend | Q1, E4 | Implement the second-generation PDF function and create the private object once per revision. Use object-generation preconditions and validate metadata on replay. Parse the resulting PDF. Assert quote reference, currency, line quantities and total match the fixture. An older replay cannot overwrite a newer revision. Implemented locally on 30 November 2026, as [Quote document function (Q2)](#quote-document-function-q2) records. |
| Q3 · Backend | Q1, Q2 | Add owner-scoped Store and merchant-authorized Admin document handlers. Use the recorded revision to select the object. Define pending, ready and failed states. Persist a terminal generation failure through a private status object observable by the API. Verify valid access, missing documents, wrong buyer and anonymous access, including direct object access. Implemented locally on 1 December 2026, as [Quote document access (Q3)](#quote-document-access-q3) records. |
| Q4 · Frontend | Q3 | Add document state and download to buyer quote details and merchant quote details. Poll pending state with a bound. Test pending → ready, failure, and a reopened earlier revision. Compare the downloaded file with the fixture after the live draft changes. Implemented locally on 1 December 2026, as [Quote document state and download (Q4)](#quote-document-state-and-download-q4) records. |
| Q5 · Infrastructure | G3, Q2, Q3, K3 | Deploy the quote-documents topic trigger and PDF function with a dedicated identity, zero minimum and two maximum instances. Use an authorized merchant send. Verify one private PDF per revision, parsed contents and authorized buyer download. Record function and object metadata against the event ID. |

**Handoff.** Record request and response examples for pending, ready, denied and failed cases. Document the private object key convention, permitted identities, versioning rule, size limit and retention. Give 09 timestamps for the original send and first authorized successful download. [Quote model](../../../apps/backend/src/modules/quote/models/quote.ts) · [Quote workflow](../../../apps/backend/src/workflows/quote/workflows/merchant-send-quote.ts) · [Storage preconditions](https://cloud.google.com/storage/docs/request-preconditions)

## Merchant send revisions (Q1)

**Observed in source, 30 November 2026.** The inspected base is `bc24526` with the Q1 changes.
The installed Medusa packages are version `2.22.7`.
A merchant send records an immutable revision of the quote and the `quote.document.requested` intent of that revision.
The quote module writes the status, the revision, the frozen snapshot and the intent in one transaction.
[Quote module](../../../apps/backend/src/modules/quote/service.ts) · [Revision model](../../../apps/backend/src/modules/quote/models/quote-revision.ts) · [Snapshot](../../../apps/backend/src/modules/quote/snapshot.ts) · [Send workflow](../../../apps/backend/src/workflows/quote/workflows/merchant-send-quote.ts) · [Preview workflow](../../../apps/backend/src/workflows/quote/workflows/preview-merchant-quote.ts) · [Migration](../../../apps/backend/src/modules/quote/migrations/Migration20261130103004.ts)

**API.** The merchant reviews the quote and then sends the reviewed edit version.

| Request | Response |
| --- | --- |
| `GET /admin/quotes/:id/preview` | 200 with `order`, the order change preview of the draft order, and `edit_version`. The `order` body is the body of `GET /admin/orders/:id/preview`. |
| `POST /admin/quotes/:id/send` with `{"edit_version": <n>}` | 200 with `quote` and `revision`: `id`, `quote_id`, `revision`, `event_id`, `edit_version`, `from_status`, `snapshot`, `snapshot_hash` and `sent_at`. |
| The same send with a stale `edit_version` | 409 with `{"type":"conflict","code":"invalid_state_error","message":"The quote changed after you reviewed it. Review the quote again."}`. Nothing is written. |
| The same send while an edit holds the draft for more than 5 s | 409 with the message `Another change to this quote is in progress. Review the quote again.` |
| A send that the transition table refuses | 400 `not_allowed`, for example `Cannot send quote when quote status is accepted`. |
| A send whose message is larger than 128 KiB | 400 `invalid_data`: `The quote is too large to send. Its document request is <bytes> bytes, and the limit is 131072 bytes. Remove lines and send the quote again.` Nothing is written. |

Medusa's error handler replaces the message of every `CONFLICT` error with a generic text about idempotency keys, so both routes write the 409 body themselves.
The `edit_version` field is required, and the Admin quote page sends the version of the preview that it shows.
The page keeps the send disabled while the preview reloads, and a 409 reloads the preview.

**Transition table.** The send runs under the draft order lock and locks the quote row in the module transaction.

| Quote status | Request | Result |
| --- | --- | --- |
| `pending_merchant` or `customer_rejected` | The current edit version, and the draft still has the reviewed snapshot | A new revision with the next number, status `pending_customer` |
| `pending_merchant` or `customer_rejected` | Another edit version, or the draft changed after the review | 409, nothing written |
| `pending_customer` | The edit version of the last revision | 200 with the last revision, nothing written |
| `pending_customer` | Another edit version | 400 `not_allowed` |
| `accepted` or `merchant_rejected` | Any | 400 `not_allowed` from the module transaction, nothing written |

A buyer can reject only a `pending_customer` quote ([#143](https://github.com/yegeb/b2b-starter/issues/143)).
Each successful send from `pending_merchant` or `customer_rejected` allocates one revision.
A repeated request for a send that committed is recognized by the edit version of the last revision.
Concurrent requests for one send serialize on the quote row and return the same revision.

**Buyer accept.** A buyer can accept only a `pending_customer` quote whose draft still has the content of the last sent revision ([#147](https://github.com/yegeb/b2b-starter/issues/147)).
`POST /store/quotes/:id/accept` takes the draft order lock before any write and builds the snapshot of the draft under it, as the send does.
When the snapshot hash differs from the `snapshot_hash` of the last revision, the accept gets 409 with `{"type":"conflict","code":"invalid_state_error","message":"The quote changed after it was sent. Ask the merchant to send it again."}` and writes nothing.
The quote stays `pending_customer`, and the draft order stays a draft.
The buyer can reject the quote, and the merchant can then send the edited draft as the next revision.
The accept holds the lock until the draft becomes an order, so no order edit runs between the check and the order conversion.
A quote with no revision, sent before Q1, is accepted as before.

**Revision record.** The quote module table `quote_revision` holds one row per revision.

| Column | Content |
| --- | --- |
| `quote_id`, `revision` | The quote and the revision number from 1. A unique index allows one row per revision. |
| `from_status` | `pending_merchant` or `customer_rejected`, the status that the send changed. |
| `edit_version` | The edit version that the merchant reviewed. |
| `snapshot`, `snapshot_hash` | The frozen snapshot and the SHA-256 hex digest of its canonical JSON. |
| `event_id`, `topic`, `kind`, `envelope` | The version 1 intent: `quote-<quote_id>-sent-r<revision>`, `quote-documents`, `quote.document.requested`. A unique index on `event_id` has no `deleted_at` scope. `envelope.occurred_at` is `created_at`. |
| `status`, `attempts`, `next_attempt_at`, `last_attempt_at`, `claimed_by`, `claim_expires_at`, `last_error`, `message_id`, `published_at`, `failed_at` | The outbox state, as in `publication_intent`. |

A database trigger refuses an update of any frozen column, so only the outbox state, `updated_at` and `deleted_at` can change.
The canonical JSON sorts the keys of every object and has no white space.
PostgreSQL `jsonb` reorders keys, so the hash uses this form and not the stored text.

**Snapshot schema.** The envelope carries this version 1 snapshot, and Q2 renders it.

| Field | Content |
| --- | --- |
| `currency_code` | The currency of the quote's draft order in lower case, for example `eur`. The preview has no currency code. |
| `display_id` | The draft order number, which the buyer sees as the quote number. |
| `lines[]` | `line_id`, `title`, `subtitle`, `product_title`, `variant_title`, `variant_sku`, `quantity`, `unit_price`, `is_tax_inclusive`, `subtotal`, `discount_total`, `tax_total`, `total`, `tax_lines[]` with `code`, `description`, `rate`, `total`, and `adjustments[]` with `code`, `description`, `amount`. |
| `shipping_methods[]` | `shipping_method_id`, `name`, `amount`, `is_tax_inclusive`, `subtotal`, `discount_total`, `tax_total`, `total`, `tax_lines[]` and `adjustments[]`. |
| `totals` | `item_subtotal`, `item_tax_total`, `item_total`, `shipping_subtotal`, `shipping_tax_total`, `shipping_total`, `discount_total`, `credit_line_total`, `subtotal`, `tax_total` and `total`. `total` is the authoritative total. |

Lines are sorted by `line_id`, shipping methods by `shipping_method_id`, and tax lines and adjustments by their canonical JSON.
The same draft therefore always gives the same snapshot and hash.
A line that the merchant set to quantity 0 stays in the snapshot with quantity `"0"`, as the preview shows it.
The snapshot has no customer details, addresses, internal notes, order change actions, metadata or image URLs.
The [version 1 fixture](../../../apps/functions/fixtures/v1/messages.json) carries the A3 reference snapshot for Q2.

**Money rules.**

- Each amount, quantity and rate is a decimal string in plain notation, for example `"24"`, `"19.99"` or `"14.9925"`.
- The value is the `raw_*` decimal that Medusa stores or computes, so no binary floating point rounding occurs.
- Money is in the major units of the draft order currency. `"24"` is 24.00 EUR.
- The snapshot does not round. A computed tax such as `"14.9925"` keeps its digits. A renderer rounds an amount to the decimal digits of the currency when it shows the amount.
- A missing amount fails the send. The builder never freezes a default of zero.

**Lock and version contract.**

1. Every core order edit and draft order workflow of Medusa 2.22.7 takes a lock on the order ID. The lock has a 2 s wait and a 10 s lifetime. This includes the Admin order edit routes that the quote manage page uses.
2. The merchant preview and the send take the same key, with a 5 s wait and a 30 s lifetime. No edit of the draft runs while they read the snapshot and commit.
3. The preview builds the snapshot of the draft and computes its hash. When the hash differs from the hash stored on the quote, the preview adds one to `edit_version` and stores the new hash. The version therefore names one reviewed content, and it never decreases.
4. The send builds the snapshot under the lock. In the module transaction it requires the named version to equal the stored version and the snapshot hash to equal the stored hash. Otherwise it returns 409 and writes nothing.
5. The envelope size is checked after the revision number is known and before the first write.

An edit through a path that does not take the lock still changes the hash, because the send hashes the draft that it freezes.
A send after such an edit gets 409, so the frozen snapshot always equals the acknowledged preview.
An edit and its reversal between one review and the send leave the hash unchanged, and the send freezes the reviewed content.

**Commit and compensation.** The send writes the status first and then the revision row.
A failure inside the transaction rolls back both.
A failure of a later workflow step deletes the revision and restores the earlier status in one transaction.
The compensation does this only while no publisher holds or held a claim on the revision.
A claimed intent can already be on its topic, so a claimed send stays committed, and the compensation logs a warning.
The send keeps emitting `quote.quote.updated` after the commit, in the workflow event group.

**Publication.** The quote module hosts a second worker publisher for `quote_revision`, beside the publisher of `publication_intent` ([DV1](10-integration.md#deviations-from-the-architecture-pdf)).
Both run the same outbox statements ([outbox-store.ts](../../../apps/backend/src/modules/publication/outbox-store.ts)) and the same publish, retry and terminal failure rules.
A `worker` or `shared` process with a Pub/Sub project starts both, and their log lines name the table with `store=<table>`.
The replay script sends each `quote-` event ID to `quote_revision` and replays the failed rows of both tables with `all-failed`.

**Rejected alternatives.**

- An edit counter that each edit route raises. The core edit workflows have no hooks, so a route middleware would raise the counter outside their lock. The preview could then return a new version with an old preview. An edit path without the middleware would not raise it at all.
- A version check without the snapshot hash. An edit that no route reports would then pass a stale version.
- The intent in `publication_intent`. The quote module transaction cannot write a table of another module, so the status and the intent would commit separately.
- A compensation that always deletes the revision. A publisher can claim the row right after the commit, and the topic would then hold a request for a deleted revision.
- Rounding the amounts to two decimals. Some currencies have other decimal digits, and a computed tax would no longer add up to the stored total.

**Bugs found and fixed.** A buyer could reject a quote that the merchant had not sent, and a quote that the buyer had already accepted ([#143](https://github.com/yegeb/b2b-starter/issues/143)).
Both became `customer_rejected`, and the merchant could then send revision 2 of a quote whose order was already placed.
Before the fix, both requests returned 200, and the regression tests failed.
After the fix, both return 400 `not_allowed` and keep the quote unchanged.
[Regression tests](../../../apps/backend/integration-tests/http/quotes/quotes.spec.ts)

Five custom Admin pages rendered their own `Toaster` beside the `Toaster` of the Medusa dashboard ([#144](https://github.com/yegeb/b2b-starter/issues/144)).
Each toast on these pages existed twice, and a screen reader could announce it twice.
Before the fix, the browser test of the send found the conflict message in two elements.
After the fix, the pages use the dashboard `Toaster` only, and the message is in one element.
[Browser test](../../../apps/e2e/tests/admin-quotes.spec.ts)

A buyer could accept a quote whose draft order the merchant changed after the send ([#147](https://github.com/yegeb/b2b-starter/issues/147)).
The order edit routes accept an edit of a sent quote's draft, and the accept then confirmed the edited draft, while the last sent revision kept the reviewed content.
Before the fix, the accept of the edited draft returned 200, and the regression test failed with `Expected: 409, Received: 200`.
After the fix, that accept returns 409 with the change message and writes nothing, and an accept after a new send of the edited draft returns 200 with the edited line in the order.
[Regression tests](../../../apps/backend/integration-tests/http/quote-revisions/quote-revisions.spec.ts)

**Observed at runtime, 30 November 2026.** The [send spec](../../../apps/backend/integration-tests/http/quote-revisions/quote-revisions.spec.ts) uses the seeded demo store and disposable PostgreSQL, with the local providers and with password-protected Redis providers.
The [publisher spec](../../../apps/backend/integration-tests/http/quote-revisions/quote-revision-publisher.spec.ts) also uses the Pub/Sub emulator in its own project ID and topics.

| Case | Observed result |
| --- | --- |
| The A3 merchant edit: quantity 2 at 24 EUR | Revision 1 from `pending_merchant`. The line has quantity `"2"`, unit price `"24"` and total `"48"`, the order total is `"48"`, and the currency is `eur`. Each frozen field equals the `raw_*` value and the number of the merchant preview and of the buyer preview. The row is `pending` with 0 attempts, and `occurred_at` equals `created_at`. No row holds the internal note of the edit or the buyer's e-mail address. |
| 3 x 19.99 EUR with a 25% tax rate and 10 EUR shipping | The line has tax `"14.9925"` and total `"74.9625"`, the shipping has tax `"2.5"` and total `"12.5"`, and the order has tax `"17.4925"` and total `"87.4625"`. Each frozen field equals the preview. |
| Every status | `pending_merchant` gave revision 1. In `pending_customer`, a new edit version got 400. `customer_rejected` gave revision 2 of the edited draft. `accepted` and `merchant_rejected` got 400. |
| Three concurrent requests and a late retry of one send | All got 200 with one revision ID, and one row exists. |
| An edit and a new send after a rejection | Revision 2 has quantity `"5"`, unit price `"21.5"` and total `"107.5"`. Revision 1 equals its earlier row. |
| A stale and an unknown edit version | 409 with the change message. No row, and the status and version stay unchanged. A new preview gave the next version, and its send froze the edited price. |
| A second preview, and an edit and its reversal with no review | The second preview kept the version. The send froze the reviewed snapshot. |
| An edit that holds the draft order lock | A send waited 5 s, got 409 with the busy message and wrote nothing. A send that started during the edit committed revision 1 after the edit released the lock. |
| A price update that races the send, 10 rounds | 5 sends froze the acknowledged price, and 5 sends got 409 and wrote nothing, with the local and with the Redis providers. The spec logs the split as `Q1_RACE_OUTCOMES` and does not assert it, because timing decides each round. |
| A database failure of the revision insert | A test trigger read `pending_customer` inside the send transaction and then failed. The send got 500, no row exists, and the quote is `pending_merchant`. The same send then gave revision 1. |
| A workflow step that fails after the send | Without a claim, the revision is gone and the quote is `pending_merchant`. With a claim, the revision and `pending_customer` stay, a retry returns the revision, and the compensation logs a warning. |
| An update of a sent revision | An SQL update of the snapshot and `updateQuoteRevisions` both fail. An update of `attempts` succeeds. |
| A line title of 22,000 three-byte characters | 400 with the size message. No row, and the quote stays `pending_merchant`. |
| A buyer request for internal quote fields | `?fields=*revisions`, `+revisions.claimed_by`, `+edit_version` and `+edit_fingerprint` got 400 on `GET /store/quotes/:id` and `GET /store/quotes`. No body held a revision ID or a snapshot hash. A plain request returned the quote with no `revisions`, `edit_version` or `edit_fingerprint`. |
| A merchant edit of a sent draft, then a buyer accept | 409 with the change message. The quote stayed `pending_customer`, and the draft order stayed a draft with status `draft`. After a rejection and revision 2 of the edited draft, the accept got 200 and the order has quantity 3 at 30 EUR. An unchanged sent draft was accepted with quantity 2 at 24 EUR. |
| The quote module publisher | The revision reached `quote-documents` once. The data equals the stored envelope, and the attributes carry the event ID, kind and version. The row is `published` after 1 attempt, and `notifications` got nothing. The start line names `store=quote_revision`. |
| A missing topic and an operator replay | The row is `failed` with `NOT_FOUND` after 1 attempt. The replay script in a new process reported the row for `quote_revision`. After the replay the row reached the topic once and is `published`. |

The [multi-process check](../../../scripts/check-multiprocess.mjs) starts two APIs and one worker with Redis and the emulator.
The worker started one publisher for `publication_intent` and one for `quote_revision`, and both APIs logged that the server role does not publish either table.
The merchant read the preview through API A and sent edit version 1 through API B.
The worker published `quote-<quote_id>-sent-r1` once, after 1 attempt.

The [browser test](../../../apps/e2e/tests/admin-quotes.spec.ts) opens the Admin quote page, and another session then changes the draft.
**Send Quote** showed the change message once and reloaded the preview with quantity 2 and total EUR 118.00.
The next **Send Quote** showed the success message, the status `Pending Customer` and no send button.
A repeated send through the API then returned revision 1.

**Local verification.** On 30 November 2026 the Q1 branch ran with Node 22.23.4, pnpm 9.15.0, PostgreSQL 16, Redis 7 and the emulator `google-cloud-cli:592.0.0-emulators`.

- The backend typecheck passed, and backend lint found no issue.
- The backend unit suite passed 159 tests across 8 suites, with 6 new snapshot tests.
- The function typecheck passed, the function unit suite passed 80 tests, and the emulator suite passed 9 tests with the new quote fixture.
- The Admin UI tests passed 6 tests, with 2 new tests, and the storefront tests passed 25 tests.
- The full backend HTTP suite passed 140 tests across 16 suites with the local providers and the emulator.
- With password-protected Redis, the Redis provider suite passed 6 tests and the event boundary spec 3 tests.
- With Redis, the publication intent, repeated request, step compensation and send specs passed 44 tests.
- With Redis and the emulator, the publisher, failure and quote publisher specs passed 13 tests.
- The multi-process check passed 36 checks, and the migration replay check passed.
- The new migration rolled back and applied again on a scratch database. The rollback deleted the table, the trigger function and both quote columns.
- The browser tests passed 9 tests. Before the toast fix, the new test failed with 2 elements for the change message.

**Changes after this run.** The review of the Q1 branch then made these changes.
The store quote query validator refuses a `fields` value that names `revisions`, `edit_version` or `edit_fingerprint`, or that selects every quote column with `*`.
Other buyer field requests, such as `+draft_order.is_draft_order`, work as before.
The merchant send workflow no longer checks the quote status before the lock, so the module transaction alone refuses an `accepted` or `merchant_rejected` quote.
The race test no longer requires at least one send and one conflict.
The buyer accept refuses a draft that changed after the send ([#147](https://github.com/yegeb/b2b-starter/issues/147)).

The targeted specs then ran again on 30 November 2026 with the same tools.
These are targeted runs, not the full suites, so the counts above are from the earlier head.

- With the local providers, the send, quote and ownership specs passed 36 tests across 3 suites.
- With password-protected Redis, the send and quote specs passed 25 tests across 2 suites.
- With the emulator, the quote publisher spec passed 2 tests.
- The event boundary and publication intent specs, which also accept quotes, passed 12 tests.
- Before the #147 fix, the new accept test failed with `Expected: 409, Received: 200`.

The final pull request run gives the full suite counts.

Run the specs with `pnpm --filter @b2b-starter/backend test:integration:http --runTestsByPath integration-tests/http/quote-revisions/quote-revisions.spec.ts` and disposable `DB_*` settings.
Set `REDIS_URL` to a disposable password-protected Redis to select Redis providers.
The publisher spec also needs `PUBSUB_EMULATOR_HOST`.
The local provider CI job runs every HTTP spec, and the Redis CI job runs both Q1 specs.
CI results must be recorded from the final pull request run.

## Quote document function (Q2)

**Observed in source, 30 November 2026.** The inspected base is `a38365a` with the Q2 changes.
The function `quoteDocument` renders the PDF of one sent revision from the snapshot in the request.
It reads no database and no other application data.
It wraps its handler with the [shared trigger](../../../apps/functions/src/shared/trigger.ts) of E4.
[Function entry](../../../apps/functions/src/index.ts) · [Handler](../../../apps/functions/src/quote-document/handler.ts) · [Objects](../../../apps/functions/src/quote-document/documents.ts) · [Renderer](../../../apps/functions/src/quote-document/render.ts) · [Snapshot checks](../../../apps/functions/src/quote-document/snapshot.ts) · [Trigger](../../../apps/functions/src/quote-document/trigger.ts)

**Configuration.** The function uses the official `@google-cloud/storage` client with the runtime identity and no key file.

| Variable | Use |
| --- | --- |
| `CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET` | The private document bucket. The bucket must deny public access. |
| `CLOUD_STORAGE_EMULATOR_HOST` | `host:port` of a local emulator, as in I1. Unset in a deployment. The function refuses `STORAGE_EMULATOR_HOST`. |

The function reads the settings at the first delivery.
A missing or invalid setting fails each delivery, and Pub/Sub keeps the message until an operator corrects the setting.

**Objects.** Each revision has its own keys, so a delivery for one revision never writes the objects of another revision.

| Object | Content |
| --- | --- |
| `quotes/<quote_id>/r<revision>.pdf` | The PDF, created once with `ifGenerationMatch=0`. Its custom metadata holds `event_id`, `quote_id`, `revision`, `snapshot_hash` and `pdf_sha256`. |
| `quotes/<quote_id>/r<revision>.status.json` | The state of the revision for Q3. No object means pending, unless the publication of the revision failed, as [Q3](#quote-document-access-q3) records. |
| `rejections/quote-document/<message_id>.json` | One record for each terminal outcome, with the event ID, the code and a redacted reason. |

The status object has `version` 1, `state`, `event_id`, `quote_id`, `revision`, `object` and `updated_at`.
A `ready` status adds `generation`, `snapshot_hash`, `pdf_sha256` and `bytes` of the PDF.
A `failed` status adds `code` and a redacted `reason`, for example `DOCUMENT_MISMATCH: the stored document bytes do not match their digest`.
No status holds customer details or snapshot text.

**Delivery steps.**

1. The trigger checks the envelope, its event ID and the age bound.
2. The handler computes the snapshot hash with the canonical JSON of Q1. A unit test in each package asserts the same digest for the A3 fixture.
3. When the PDF object exists, the handler reads it. It accepts the object only when the metadata matches the request and the bytes match `pdf_sha256`, and then goes to step 8 without a new render.
4. When the revision has a terminal `failed` status, the handler rejects the delivery with that code. It does not render the PDF or create the object.
5. The handler checks the snapshot fields that the PDF shows. An invalid snapshot gets the terminal `INVALID_SNAPSHOT` status.
6. When the object of step 3 did not match, the revision gets the terminal `DOCUMENT_MISMATCH` status, and the object stays for review.
7. The handler renders the PDF and creates the PDF object with `ifGenerationMatch=0`. When a concurrent delivery created the object first, the handler checks it as in steps 3 and 6.
8. The handler writes the `ready` status with the generation of the PDF.

Each status write names the generation that it replaces, so two deliveries cannot overwrite each other without notice.
The function reads at most 8 MiB of a PDF object and 64 KiB of a status object.
A stored PDF above the bound is a `DOCUMENT_MISMATCH`, and a rendered PDF above it is a `RENDER_FAILED`, so a replay can always read a PDF that the function wrote.
An unreadable or oversized status object counts as no status, and the next status write replaces it.
The image function (I3) and this function use the same Cloud Storage operations in `apps/functions/src/shared/cloud-storage.ts`.
A storage error is not terminal: the trigger answers with a retry, and Pub/Sub delivers the message again.

**Replay rules.**

- The trigger keeps no receipts. The create-once PDF and the conditional status writes are the duplicate guard, also across function instances.
- Each delivery first checks the stored PDF of its revision. When the object exists and its metadata and bytes match the request, the delivery records `ready` and logs `processed`. It does not check or render the snapshot again, and it writes no object.
- So a duplicate or a replay of a ready revision stays ready, also after a renderer or validator change or a renderer failure.
- A `ready` status stays until a `ready` status with a larger PDF generation replaces it. So when an operator removes a ready PDF and a replay creates it again, the status names the new object.
- A content failure, such as `DOCUMENT_MISMATCH` or `INVALID_SNAPSHOT`, replaces `ready` and is terminal. A terminal revision is not rendered again, so a replay of it creates no PDF object. A content failure replaces `ready` only when the stored PDF does not match the request, for example because the snapshot hash or the bytes differ.
- An `EXPIRED` rejection of the trigger writes a `failed` status with the code `EXPIRED` when the revision has no status. It never replaces `ready`. A later delivery of the same request, such as an operator replay of the intent, replaces it.
- An older revision has other keys, so its replay leaves a newer revision intact.

**PDF.** The renderer uses PDFKit with the embedded DejaVu Sans font, which covers Turkish, Greek and Cyrillic text.
The PDF shows the quote number, the revision, the quote reference, the send time and the currency.
The item table shows each line with its quantity, unit price, tax and total, and each shipping method.
The totals show the items subtotal, shipping, discount and credit when not zero, tax and the total of the snapshot.
The renderer rounds an amount half away from zero to the digits of the currency, only for display.
The document dates are the send time, so the same request always gives the same bytes.

**Observed at runtime, 30 November 2026.** The unit suite runs the trigger with an in-memory object store that has the generation rules of Cloud Storage.
The emulator suite runs the function with the Functions Framework, as a deployed function runs.
The Pub/Sub emulator pushes the requests to it through a push subscription, and the function writes to fake-gcs-server `1.56.1`.
A test parses each PDF with pdf.js.

| Case | Observed result |
| --- | --- |
| The A3 request | One PDF and a `ready` status. The parsed text has `Reference <quote_id>`, `Currency EUR`, the row `1080p HD Pro Webcam 2 24.00 0.00 48.00` and `Total EUR 48.00`. |
| 3 x 19.99 EUR with a 25% tax rate and 10 EUR shipping | The rows `Desk lamp 3 19.99 14.99 74.96` and `Shipping: Standard shipping 10.00 2.50 12.50`, then `Tax 17.49` and `Total EUR 87.46`. |
| A duplicate and a replay of one revision | All three deliveries logged `processed`. The PDF kept its generation, the status stayed equal, and the quote has two objects. |
| Two deliveries at once (unit) | Both processed, with one PDF and one `ready` status. |
| Revision 1 replayed after revision 2 | Revision 2 kept its generation, its status and the total 87.46. |
| PDF bytes replaced after `ready` | The next delivery was rejected with `DOCUMENT_MISMATCH`. The status is `failed`, the object stays, and a later delivery stays `failed`. |
| An existing PDF with another snapshot hash | Rejected with `DOCUMENT_MISMATCH: the stored document has another snapshot hash` and a `failed` status. |
| Malformed JSON, an invalid quantity and a valid request in one batch | `MALFORMED_JSON`, then `INVALID_SNAPSHOT` with a `failed` status, then `processed`. Each message had one delivery. |
| A stored PDF above 8 MiB, a rendered PDF above 8 MiB and a status object above 64 KiB (unit) | `DOCUMENT_MISMATCH`, `RENDER_FAILED` with no PDF object, and a `ready` status that replaced the oversized object. |
| A storage write error (unit) | A retry with no status. The next delivery made the revision ready. |
| A request older than the age bound (unit) | `EXPIRED` and a `failed` status. A replay made it `ready`, and the late redelivery of the old message left it `ready`. |
| 60 lines with a Turkish title (unit) | More pages, each with `Page <n> of <total>`, and the title text intact. |

Run the emulator suite with `PUBSUB_EMULATOR_HOST` and `CLOUD_STORAGE_EMULATOR_HOST` as the [functions README](../../../apps/functions/README.md#checks) shows.
The CI job `Function tests with the Pub/Sub and Cloud Storage emulators` runs it on each pull request.

## Quote document access (Q3)

**Observed in source, 1 December 2026.** The inspected base is `d2c00c2` with the Q3 changes.
The API reads the objects of the PDF function (Q2) and checks the caller before it returns state or bytes.
It only reads the bucket.
[Routes](../../../apps/backend/src/api/utils/quote-document.ts) · [Reader](../../../apps/backend/src/modules/quote/documents.ts) · [Storage adapter](../../../apps/backend/src/utils/cloud-storage.ts) · [Shared status cases](../../../apps/functions/fixtures/quote-documents/v1/status-cases.json)

**Configuration.** `CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET` names the private bucket, as for the function.
`CLOUD_STORAGE_EMULATOR_HOST` selects a local emulator.
The client uses the runtime identity of the API and no key file.
Without a bucket, each document route answers 503 with `Quote documents are not configured`.

**Routes.**

| Route | Caller |
| --- | --- |
| `GET /store/quotes/:id/document` | The buyer who owns the quote |
| `GET /store/quotes/:id/document/file` | The buyer who owns the quote |
| `GET /admin/quotes/:id/document` | An authenticated Admin user (merchant) |
| `GET /admin/quotes/:id/document/file` | An authenticated Admin user (merchant) |

The Store routes require a customer session or bearer token, and the quote must have the `customer_id` of that customer.
Another employee of the same company does not own the quote.
Medusa requires an Admin user session, token or secret API key for each `/admin` route.

**Revision selection.** The document is the PDF of the last revision that the merchant sent.
The routes read the largest `revision` of the `quote_revision` rows and use its event ID and snapshot hash.
The request names only the quote ID, so a caller cannot name an object key or an earlier revision.
After a new send, the earlier PDF stays in the bucket, but the routes do not serve it.

**States.**

| State | Status route | File route |
| --- | --- | --- |
| `pending`: no valid status object, and the request is not a failed publication | 202 | 409 `conflict`, `The quote document is pending` |
| `ready`: a `ready` status of the recorded revision | 200 with `bytes`, `sha256` and `updated_at` | 200 with the PDF |
| `failed`: a `failed` status of the recorded revision | 200 with `code`, the redacted `reason` and `updated_at` | 409 `conflict`, `The quote document is failed` |
| `failed` with `PUBLICATION_FAILED`: no status, and the revision row is `failed` in the outbox | 200 with `updated_at: null` | 409 |

Each status body holds `quote_id`, `revision`, `reference` (the event ID) and `state`.
The terminal failure is the status object that Q2 writes for the revision.
The API reports it and does not change it.
A failed publication never reaches the function, so the API reports the revision row instead.
An operator replay of the row makes the revision `pending` again.

**Checks before the API serves bytes.**

1. The status object is at most 64 KiB, has version 1 and names the event ID, the quote, the revision and the PDF key of the recorded revision. A `ready` status also names the snapshot hash of the revision. Any other status counts as no status.
2. The PDF has the generation that the `ready` status names.
3. The PDF has the content type `application/pdf`, and its metadata names the same request, snapshot hash and digest.
4. The API reads that generation, at most 8 MiB. The size and the SHA-256 of the bytes equal the `ready` status.

A failed check gives 409 `The quote document is not available` and an error log with the event ID and the failed check.
A Cloud Storage error gives 503 `The quote document is temporarily unavailable`.
The response holds no provider detail.

**Download decision.** The API sends the bytes itself, with `Content-Disposition: attachment`, `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
It does not give a signed URL.
The plan gives only the API read access to the documents (Proposed contract for Q1–Q4), and architecture §2.1 keeps the bucket private.
A signed URL is a bearer credential that gives direct object access to any holder until it expires.
It also needs a signing permission for the API identity.
The API reads the whole PDF before it sends the first byte, so it can check the digest.
The 8 MiB bound of Q2 limits the memory of one download.

**Not found.** A quote that does not exist and a quote of another buyer get the same 404, `Quote id not found: <id>`.
A quote of the caller without a sent revision gets 404 `Quote document not found: <id>`.
No 404 holds document metadata or bytes.

**Direct object access.** The API gives out no bucket name, object key, generation or URL.
The suite checks the headers and bodies of each refused request for the bucket name, the `quotes/` prefix and PDF bytes.
fake-gcs-server `1.56.1` has no IAM.
On 1 December 2026 an anonymous JSON API read of an object on the emulator returned 200.
So the emulator cannot show that the bucket refuses an anonymous read.
The team accepted this split on 1 December 2026.
Q3 shows the API refusals and the private writes locally.
Q5 shows that the deployed bucket refuses a raw anonymous read and gives read access to the API only, as the [integration matrix](10-integration.md) records.

Two local checks stop a change that makes a document public or gives out its location:

- The functions emulator suite reads the ACL of each object that the function writes: the PDF, the `ready` and `failed` statuses and the rejection records. No ACL entry may name `allUsers` or `allAuthenticatedUsers`. A control object with `predefinedAcl: publicRead` gets `allUsers READER` on the emulator, so the check can fail.
- The HTTP suite checks the Store and Admin responses through the routes. The requests follow no redirect. Each refused response and each `ready` status and download response must have no 3xx status and no `Location` header. Its headers, and its body unless the body is the expected PDF, must not hold a storage host (`storage.googleapis.com`, `storage.cloud.google.com` or the emulator host), the bucket name, a `quotes/` key or a signed URL parameter (`X-Goog-Signature`, `X-Goog-Credential`, `X-Goog-Algorithm`, `X-Goog-Expires`, `GoogleAccessId` or `Signature=`).

With `predefinedAcl: "publicRead"` added to the write of the function, the emulator check failed with `allUsers READER`.
With a signed-style `url` added to the `ready` status body, both ready tests of the HTTP suite failed on `storage.googleapis.com`.
With a 302 and a `Location` to the object from the file route, both ready tests failed on the redirect status.
With the routes restored, the suite passed.

**Observed at runtime, 1 December 2026.** The suite `integration-tests/http/quote-documents/quote-documents.spec.ts` ran against PostgreSQL 16 and fake-gcs-server `1.56.1`.
It writes the PDF and status objects with the keys, metadata and fields of Q2.
The functions unit suite checks that the Q2 function writes the statuses of the shared cases, and the backend unit suite reads the same cases.
The suite passed 17 tests, with the response checks above.

| Case | Observed result |
| --- | --- |
| Owner and merchant, `ready` | 200. The bytes equal the stored PDF, with the headers above. The status has the size and the SHA-256 of the PDF. |
| After the send, with no status | 202 `pending` for the buyer and the merchant. The file route gave 409. A PDF without a status stayed `pending`. |
| A status with another event ID | `pending`, and the file route gave 409. |
| A `failed` status | 200 with `INVALID_SNAPSHOT` and its reason. The file route gave 409. |
| A revision row `failed` in the outbox | `failed` with `PUBLICATION_FAILED`. |
| PDF bytes replaced after `ready`, and bytes that do not match their digest | 409 `The quote document is not available`, with no bytes. |
| A quote without a sent revision, and an unknown quote | 404 with the messages above, on the Store and Admin routes. |
| A buyer of the same company and a buyer of another company | 404 `Quote id not found` on both Store routes. |
| No customer token, no Admin token, a buyer token and an invalid token on the Admin routes | 401 with no document data. |
| The other buyer's quote ID, its object key as the ID, and a key or revision in the query | 404 for the other quote and the key. The query gave the caller's own PDF only. |
| Revision 1 ready, then a reject and the send of revision 2 | 202 `pending` for revision 2 and 409 for the file, with the revision 1 PDF still in the bucket. After the revision 2 objects, the file route gave the revision 2 bytes. |
| Cloud Storage unreachable | 503 on both Store routes, with no provider detail. |
| The ACL of each object that the function wrote on the emulator (functions emulator suite) | No `allUsers` or `allAuthenticatedUsers` entry on the PDF, the statuses or the rejection records. The public-read control object had `allUsers READER`. |

## Quote document state and download (Q4)

**Observed in source, 1 December 2026.** The inspected base is `985d5c8` with the Q4 changes.
The buyer's quote details in the storefront and the merchant's quote details in the Admin show a "Quote PDF" panel.
The panel shows the state of the last sent revision, which the Q3 routes select on the server.
[Storefront panel](../../../apps/storefront/src/modules/quotes/components/quote-document/index.tsx) · [Storefront routes](../../../apps/storefront/src/lib/util/quote-document-proxy.ts) · [Admin panel](../../../apps/backend/src/admin/routes/quotes/components/quote-document/index.tsx) · [Browser tests](../../../apps/e2e/tests/quote-documents.spec.ts)

| State | Answer of the status route | Panel |
| --- | --- | --- |
| `pending` | 202 | The revision and "The PDF is being generated". The panel polls. |
| `stalled` | 202 at the last check of the bound | "The PDF is still being generated. Refresh the page later." and a "Check again" button. |
| `ready` | 200 `ready` | The revision, the size, the generation time and a "Download PDF" button. |
| `failed` | 200 `failed` | The revision and the redacted reason of the API. No download. |
| `not_sent` | 404 | The PDF is available after the merchant sends the quote. |
| `signed_out` | 401 or 403 | "Sign in again to see the PDF." |
| `unavailable` | 503, another status, a malformed body or a network error | "The PDF is temporarily unavailable." and a "Check again" button. |

**Poll bound.** The panel reads the state at most 8 times.
The delay starts at 2 seconds, grows by a factor of 1.5 and stops at 15 seconds, so the bound is 56.4 seconds.
Each read stops after 10 seconds.
A failed or stopped read during the poll counts as one check, and the poll continues.
After the last check, the panel shows `stalled` and keeps no timer.
"Check again", a new quote status and a 409 or 404 answer of the file route each start one new bounded poll.
The panel stops its timer when the page closes.

**Download.** The panel reads the PDF through the file route with the session of the caller, and saves it as `quote-<quote number>-r<revision>.pdf`.
The revision in the file name is the revision in the `Content-Disposition` of the answer, because the file route selects the revision on the server.
When that revision is not the revision on the panel, the panel reads the state again.
It saves only an answer with the content type `application/pdf` and a revision in its file name.
A 409 shows "The PDF is not ready" and reads the state again, a 401 asks for a new sign-in, and a 503 or a network error asks for a later try.
The panel removes a download error when the state or the revision on the panel changes.
The browser never gets a bucket, an object key or a signed URL.

**Storefront routes.** The storefront keeps the buyer token in an HTTP-only cookie, so the browser cannot call the Store API document routes itself.
`GET /api/quotes/:id/document` and `GET /api/quotes/:id/document/file` read the token on the storefront server and forward the request to the Store routes with the publishable key.
Without a token they answer 401, and a quote ID with other characters than letters, digits, `_` and `-` gets 404 without a request.
They forward the answers 200, 202, 401, 404, 409 and 503, and the PDF bytes with the `Content-Disposition` of the API.
Any other answer, and an API answer that takes longer than 8 seconds, becomes 503.
Each answer has `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.

**Reopened quote.** When the quote is `pending_merchant` or `customer_rejected` and has a sent revision, both panels say that the PDF shows that revision.
Changes to the draft appear in a PDF only after the merchant sends the quote again.

**Defects found.** The storefront quote details page showed a runtime error, not the not found page, for a quote of another buyer ([#168](https://github.com/yegeb/b2b-starter/issues/168)).
The page now turns the 404 of the Store API into the not found page.
The label spacing and the Admin column offset of the quote details pages are fixed as well ([#169](https://github.com/yegeb/b2b-starter/issues/169)).
A review found two defects of the download in both panels.
The panel named the file after the revision on the panel, so a PDF of a later revision could get the name of an earlier revision.
A download error stayed on the panel after the state of the PDF changed.

**Observed at runtime, 1 December 2026.** The browser test of another buyer failed with the earlier page and passed with the fix.
A browser test measures the gap between the email label and the address, and the tops of both Admin columns at 1100 and 1250 pixels.
With the earlier pages it measured a gap of 0 and an offset of 8 pixels and failed, and with the fix it passed.
In an early local run, one status read through the storefront route took 67 seconds while the development backend compiled the Admin, and the buyer panel stayed `pending`.
The read timeouts and the rule for failed reads above remove that hang.
A unit test with a 503 answer and a read that never answers during a poll failed with the earlier hook and passed with the fix.
For the two download defects, each panel suite has 3 new tests and 1 changed test that failed with the earlier panels and passed with the fix.
The changed test now expects no alert after a 409 when the state that was checked again is `failed`.
One more new test in each suite keeps the 409 message while the state stays the same, and it passed with the earlier panels as well.
Locally, the storefront panel suite passed 25 tests, and the Admin panel suite passed 25 tests.

**Browser test pipeline.** When `PUBSUB_EMULATOR_HOST` and `CLOUD_STORAGE_EMULATOR_HOST` name loopback emulators, `pnpm test:e2e` creates a private bucket, the publication topics in a new emulator project and a pull subscription on the quote documents topic.
It starts the backend with the worker publisher and the bucket, and the Q2 function with the Functions Framework.
Each test pulls the request of its quote and posts it to the function in the push format of Pub/Sub, so the test sees `pending` before the PDF exists.
The function writes the PDF and the status to the Cloud Storage emulator, as in a deployment.
The CI job `Backend HTTP and browser tests` sets both hosts for the browser tests.
Before the fix for [#174](https://github.com/yegeb/b2b-starter/issues/174), CI skipped these 4 tests.
The `test:e2e` task in `turbo.json` did not pass the two hosts through, so the runs of [#170](https://github.com/yegeb/b2b-starter/pull/170) and [#173](https://github.com/yegeb/b2b-starter/pull/173) showed 4 skipped and 12 passed.
From that fix onward, turbo passes both hosts through and CI runs all 16 browser tests.
When `CI` is set and either host is missing, `pnpm test:e2e` stops with an error instead of a skip.
