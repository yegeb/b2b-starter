# Load test results

This directory holds the calibrated smoke results of P1, the [async check of P3](#async-check-p3), the [deployed P2 runs of 5 December 2026](#deployed-p2-runs-5-december-2026), the [final P2 session of 6 December 2026](#final-p2-session-6-december-2026) the [balanced trial-max runs of 6 December 2026](#balanced-trial-max-runs-6-december-2026) and the [database capacity checks of 7 December 2026](#database-capacity-checks-7-december-2026).

## Calibrated smoke results

These runs calibrate the Locust tasks before the deployed runs of P2.
They ran on 2 December 2026 on a local stack, not on Google Cloud.
They show that the journeys, the fixtures, the run records and the outcome check work together.
Their latencies describe a shared laptop and are not evidence about the deployed system.

### Setup

- Application revision `3a14382` and load test revision `4d8c4a4`.
- Release images built from the repository `Dockerfile`, with the backend and the storefront in separate containers and a PostgreSQL 16 container.
- The backend ran as one shared process with in-memory events, sessions and locks, as in the [local container preview](../../docs/local-container-preview.md).
- No notification or quote document function ran, so each run records `async_triggers: absent`.
- One hostname, `http://localhost:26500`, served by nginx with `local/path-routing.nginx.conf`. The storefront and the Medusa paths shared it, as in the planned Gateway.
- Locust 2.47.0 on Python 3.14.5 on an Apple silicon laptop with 10 cores. Docker Desktop had 10 CPUs.
- Seed 48, mix browse 50, cart 25, approval 15 and quote 10, think time 1 to 3 seconds, stop timeout 60 s.
- A new fixture batch for each run, seeded before the run started.
- The smoke runs ramp at 2 users per second, warm up for 30 s, measure for 120 s and cool down for 30 s.

### Runs

Each run directory holds `manifest.json`, `summary.json`, `outcomes.json`, `locust_stats.csv`, `locust_failures.csv` and `generator_cpu.csv`.
The full CSV history, `requests.csv`, the journey journal and the HTML report stay with the run evidence outside the repository.

| Run ID | Users | Journeys | Outcome check |
| --- | ---: | --- | --- |
| [`3a14382-p1cal3-calibration-u4-r1`](3a14382-p1cal3-calibration-u4-r1) | 4, one for each journey, three journeys each | 12 of 12 passed, 0 interrupted | Pass. 9 orders, 3 approvals and 3 quotes matched. 9 orders in the backend, 9 in the journal. |
| [`3a14382-p1smoke10b-smoke-u10-r1`](3a14382-p1smoke10b-smoke-u10-r1) | 10 | 430 of 430 passed, 0 interrupted | Pass. 212 orders, 56 approvals and 45 quotes matched. 212 orders in the backend, 212 in the journal. |
| [`3a14382-p1smoke50b-smoke-u50-r1`](3a14382-p1smoke50b-smoke-u50-r1) | 50 | 602 of 602 passed, 0 interrupted | Pass. 291 orders, 84 approvals and 52 quotes matched. 291 orders in the backend, 291 in the journal. |

In every run all planned users started, Locust exited with 0 and no request failed.

#### Measurement phase

These figures come from `measure_stats` in `summary.json`, so they cover only the 120 s measurement phase.

| | 10 users | 50 users |
| --- | ---: | ---: |
| Requests per second | 18.7 | 19.2 |
| Completed journeys per second: browse, cart, approval, quote | 1.36, 0.65, 0.38, 0.29 | 1.52, 0.73, 0.35, 0.24 |
| Journey median (p95), browse | 0.30 s (0.61 s) | 2.3 s (2.7 s) |
| Journey median (p95), cart | 3.0 s (5.4 s) | 31 s (35 s) |
| Journey median (p95), approval | 3.4 s (7.6 s) | 33 s (37 s) |
| Journey median (p95), quote | 2.5 s (5.4 s) | 22 s (24 s) |
| `POST /store/carts/{cart}/shipping-methods` median (p95) | 0.85 s (1.8 s) | 10.0 s (11.5 s) |
| `POST /store/carts/{cart}/line-items` median (p95) | 0.48 s (0.93 s) | 5.2 s (6.1 s) |
| `POST /store/carts/{cart}/complete` median (p95) | 0.60 s (1.1 s) | 4.6 s (5.6 s) |

Throughput hardly grew from 10 to 50 users, while the cart journeys became about ten times slower.
The quote figures of the 50-user phase rest on 29 journeys.

#### Whole run

These figures cover the whole run, from the ramp to the end of the cooldown.

| | Calibration | 10 users | 50 users |
| --- | --- | --- | --- |
| Actual mix: browse, cart, approval, quote | 25, 25, 25, 25 % | 50.7, 25.8, 13.0, 10.5 % | 51.7, 25.7, 14.0, 8.6 % |
| Orders and quote sends | 9 and 3 | 212 and 45 | 291 and 52 |
| Generator CPU, mean and maximum of one core | 1.4 % and 1.6 % | 2.1 % and 2.8 % | 2.5 % and 3.3 % |

In the calibration run, the journey medians were 0.24 s for browse, 1.2 s for cart, 0.74 s for approval and 0.88 s for quote.

### Findings

- **The local backend process was the bottleneck at 50 users.** During an earlier 50-user run at revision `9e43e64`, `docker stats` every 4 seconds showed the API container at 107% to 160% CPU, the database at 21% to 38% and the storefront below 55%. Medusa handles requests on one Node.js thread, so the process saturated while the database had spare capacity. More API replicas should therefore change the cart writes in P2. The local runs give no evidence about the size of that change.
- **The slow cart writes were queueing, not a slow step.** One user alone ran the cart journey 20 times in sequence. In the morning the medians were 117 ms for line items, 215 ms for shipping methods (p95 356 ms) and 181 ms for completion. At 50 users all cart writes slowed by a similar factor of about 30 to 50.
- **The local results depend on the load of the laptop.** The 50-user run gave 19.2 requests per second in the morning at revision `9e43e64`, 9.7 in the afternoon at `2f0ba01` and 19.2 again in the evening at `4d8c4a4`. In the afternoon the single-user medians were also about 35% higher than in the morning: 162 ms for line items, 288 ms for shipping methods and 225 ms for completion. The host load average was 8 then, and a file event process of the operating system alone used 1.7 cores. During the evening runs the load average was 3.8 to 6.7. The load test changes between these revisions do not add requests. So do not compare local runs from different times.
- **The generator had spare capacity.** The Locust process used at most 3.3% of one core in every run.
- **The outcome check finds lost records.** At revision `9e43e64`, a 50-user run left 4 orders without a journal line, because Locust stopped users in the middle of a journey when the cooldown started. Now a stopping user gets the stop timeout to finish, and a user that Locust still stops writes its journal line as `interrupted` with the IDs it has. A forced test with a stop timeout of 0 s gave 12 interrupted journeys, and the check attributed their 4 orders to them and passed.
- **The runs create many async side effects.** The [Side effects](../README.md#side-effects) section of the load test README projects them for the P2 matrix. They exceed the project caps unless the triggers of the notification and quote document functions are paused during P2.

### Deployed calibration

The deployed calibration waits for the K4 deployment and the P5 generator.
P5 uses one HTTPS hostname with path routing, as here.
Repeat the calibration and a smoke run against that hostname from the generator VM.
Use a new fixture batch, the release commit as `--revision` and the actual trigger state as `--async-triggers`.
Check the P6 telemetry export on the deployed calibration run.

## Async check (P3)

These runs check the image, quote document and notification functions on Google Cloud with [`async_check.py`](../README.md#async-check-p3).
They ran on 4 December 2026 from a workstation against `https://b2b-starter-48a.site`.

### Setup

- The deployed backend, worker and storefront images were built from `6e8cea8`.
  The run IDs carry `b5145bb`, the main commit at run time, which changes only infrastructure scripts and documents after `6e8cea8`.
- Function revisions `b2b-image-00001-zur` (1 vCPU, 1 GiB), `b2b-quote-document-00001-qok` and `b2b-notification-00001-det` (1 vCPU, 512 MiB each).
  Each function had at most 2 instances, a concurrency of 1 and a 60 s timeout.
- The three Eventarc push subscriptions had a 10 s acknowledgement deadline and a retry backoff from 10 s to 600 s.
- Fixture batch `p320261204a` with 10 slots and 1 merchant.
  The notification function ran in capture mode, so no message left the project.
- No trigger was paused or resumed, and no other load test ran.

### Runs

Each run directory holds `manifest.json`, `jobs.jsonl` and `reconciliation.json`.
They hold no token, password or email address of an account.

| Run ID | Jobs | Outcome |
| --- | --- | --- |
| [`b5145bb-p320261204a-p3-r0`](b5145bb-p320261204a-p3-r0) | Smoke: 2 images, 2 PDFs, 3 notifications | Pass. Every job ended in its expected state with one side effect. |
| [`b5145bb-p320261204a-p3-r1`](b5145bb-p320261204a-p3-r1) | 25 images, 25 PDFs, 185 notifications | Pass. Every job ended in its expected state with one side effect. |

In the full run, the 25 images were 20 uploads, a replacement pair, one invalid file and two pilot images at and above the decoded cap.
The 25 PDFs were 20 quote sends and 5 synthetic requests.
The 185 notifications were 20 orders, 10 approval requests, 150 synthetic burst messages and 5 synthetic duplicates.
Each synthetic duplicate was published twice at once and once more after its first effect existed.
So the run planned 25 image, 35 PDF and 195 notification deliveries.

### Reconciliation of the full run

| Kind | Accepted | Unique successes | Expected terminal failures | Superseded | Duplicates | Outstanding |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Image | 25 | 22 | 2 (`INVALID_IMAGE`, `DECODED_TOO_LARGE`) | 1 | 0 | 0 |
| PDF | 25 | 25 | 0 | 0 | 0 | 0 |
| Notification | 185 | 185 | 0 | 0 | 0 | 0 |

Each published image has one result object and the two derivatives, and each failed image has no derivative.
Each quote revision has one PDF generation, and its downloaded SHA-256 matches the status.
Each send key has one accepted receipt and one captured message.
The function logs show all 3 deliveries of each synthetic duplicate.
No PDF or captured message was created after its job completed, so no duplicate delivery rewrote an effect, and all 185 receipts show one send attempt.
The invalid and over-cap uploads failed with `INVALID_IMAGE` and `DECODED_TOO_LARGE`, and their result objects name these codes.
The buyer downloaded each of the 20 real PDFs, and its SHA-256 matched the status.

### Times

Acceptance runs from the start of the request to its response.
Completion runs from the acceptance to the server time of the effect.

| Case | Jobs | Acceptance median (p95) | Completion median (p95, max) |
| --- | ---: | ---: | ---: |
| Image upload | 20 | 0.74 s (0.89 s) | 24.2 s (26.4 s, 26.9 s) |
| Quote send to PDF | 20 | 0.56 s (1.05 s) | 1.72 s (3.33 s, 3.56 s) |
| Order to receipt | 20 | 1.66 s (2.76 s) | 2.03 s (2.80 s, 3.27 s) |
| Approval request to receipt | 10 | 0.58 s (0.86 s) | 2.44 s (2.96 s, 3.21 s) |
| Synthetic burst to receipt | 150 | 0.92 s (publish of the whole burst) | 11.4 s (31.3 s, 41.0 s) |
| Synthetic quote duplicate to PDF | 5 | 0.46 s | 1.57 s (2.27 s, 2.37 s) |
| Synthetic notification duplicate to receipt | 5 | 0.32 s | 28.8 s (30.7 s, 31.1 s) |

The image function wrote its result objects within about 2 to 7 s.
The image completion is about 25 s, because it also includes the worker's reconciliation job, which runs once a minute.
The notification duplicates were published right after the burst, so they waited behind it.

### Retries

The burst of 150 notifications forced the transient failure.
Two instances that take one request at a time cannot take 150 pushes at once.
Cloud Run refused 73 requests with HTTP 429.
Pub/Sub recorded 88 pushes as `webhook_timeout` and 3 as `unreachable_5xx_error_429`, and delivered those messages again with backoff.
All 150 burst messages ended with one accepted receipt, the last after 41 s.

The function answered 218 notification requests with 204, while the subscription recorded 200 acknowledged pushes.
So some pushes timed out at the 10 s deadline while the function still processed them, and Pub/Sub delivered them again.
The send key absorbed these extra deliveries: the bucket holds one receipt and one message for each of the 185 notification jobs.
The quote document and image subscriptions acknowledged every push on the first attempt.

The Cloud Monitoring counts cover whole minutes, so the full-run window also counts the smoke run.
The 27 image deliveries are the 25 of the full run and the 2 of the smoke run at 09:56 UTC.
The 39 quote document and 200 acknowledged notification deliveries are the 35 and 195 of the full run plus the 4 and 5 of the smoke run.
The function logs of the window hold 25 image outcomes, 23 successes and 2 expected failures.
The smoke run's reconciliation window ends 300 s after the run and so also covers the full run: its delivery counts are those of both runs.

### Caps and billing

At 10:51 UTC the project had used 28 image jobs, 56 PDF jobs and 278 notification deliveries since the functions were created.
The caps are 1,000, 1,000 and 10,000.
These counts include the earlier function checks and load tests.

| Function | Billable instance time in the full-run window | vCPU-seconds | GiB-seconds |
| --- | ---: | ---: | ---: |
| Image | 16.3 s | 16.3 | 16.3 |
| Notification | 62.2 s | 62.2 | 31.1 |
| Quote document | 21.1 s | 21.1 | 10.55 |
| Total | 99.6 s | 99.6 | 57.95 |

The project total since the functions were created was 158.1 vCPU-seconds and 90.4 GiB-seconds.
The ceilings are 120,000 vCPU-seconds and 60,000 GiB-seconds, so the project used about 0.13% and 0.15% of them.
The 16,000,000-pixel pilot image succeeded within the 1 GiB memory of the image function.

### Defects found

The first full-run attempt stopped before it created a job, and both defects were in the check itself:

- Medusa refused a draft product without an option (HTTP 400).
  The check now creates one default option.
- The product handles and the synthetic IDs carried only the batch, so the full run reused the names of the smoke run.
  A reused send key with new content is a terminal `RECEIPT_CONFLICT`, and a reused quote revision with a new snapshot is a `DOCUMENT_MISMATCH`.
  The names now carry the repeat, and unit tests cover both changes.

The runs found no defect in the application or the functions.

## Deployed P2 runs, 5 December 2026

These runs are the baseline for the before and after comparison of the final session (#242).
They ran against `https://b2b-starter-48a.site` from the `b2b-locust` VM (e2-standard-2, Locust 2.47.0).
[`p2-20261205/session.json`](p2-20261205/session.json) lists the runs, their scenarios and the defects.
Write the tables and figures with the [session report](../analysis/README.md#session-report):

```sh
python loadtest/analysis/session_report.py report \
  --session loadtest/results/p2-20261205/session.json --output /tmp/p2-report
```

### Setup

- Release images fc4f8db21c15. The first pair ran application `b9d678a`, the other runs `d7c4c9c` with the pod spread of #235.
- The API requested 300m CPU. The HPA scaled it from 1 to 4 pods at 70 % of the request, and the node pool had 1 or 2 e2-standard-2 nodes. Fixed runs had 4 API pods on 2 nodes.
- PostgreSQL on an e2-medium VM and Redis on an e2-small VM.
- The notification and quote document triggers were paused.
- Spawn rate 2 users per second, 120 s warm-up, 300 s measurement, 120 s cooldown, seed 48.
- Mix browse 50, cart 25, approval 15 and quote 10, think time 1 to 3 s: stress pace.
- A new fixture batch for each run.

### Runs

Each run directory holds `manifest.json`, `summary.json`, `outcomes.json`, the Locust statistics and failures, `generator_cpu.csv` and `telemetry/telemetry_report.json`.
`requests.csv.gz`, `journeys.jsonl.gz`, `telemetry/telemetry.csv.gz` and `workstation/pods.csv.gz` are compressed.
The import replaced the home directory paths with `~`.
The fixture files, the Locust log and the HTML report stay with the run evidence outside the repository.

The figures cover the measurement phase.
Timeouts are the requests that the load balancer ended with HTTP 504 in the whole run.

| Run ID | Users | Mode | Journeys ok / all | Journeys/s | p50 / p95 / p99 (ms) | Timeouts | Orders journal / backend |
| --- | ---: | --- | --- | ---: | --- | ---: | --- |
| [`b9d678a-b1205hpa-hpa-u25-r1`](p2-20261205/b9d678a-b1205hpa-hpa-u25-r1) | 25 | HPA | 423 / 423 | 1.41 | 933 / 10,163 / 18,982 | 0 | 334 / 334 |
| [`b9d678a-b1205fix4-fixed-u25-r1`](p2-20261205/b9d678a-b1205fix4-fixed-u25-r1) | 25 | fixed 4 | 389 / 391 | 1.30 | 748 / 12,102 / 25,182 | 5 | 323 / 325 |
| [`d7c4c9c-b1205hpa2-hpa-u25-r1`](p2-20261205/d7c4c9c-b1205hpa2-hpa-u25-r1) | 25 | HPA | 356 / 365 | 1.19 | 951 / 12,706 / 23,216 | 20 | 241 / 241 |
| [`d7c4c9c-b1205fix4b-fixed-u25-r1`](p2-20261205/d7c4c9c-b1205fix4b-fixed-u25-r1) | 25 | fixed 4 | 518 / 518 | 1.73 | 700 / 7,826 / 17,179 | 0 | 413 / 413 |
| [`d7c4c9c-b1205s50-hpa-u50-r1`](p2-20261205/d7c4c9c-b1205s50-hpa-u50-r1) | 50 | HPA | 352 / 513 | 1.17 | 963 / 30,004 / 30,006 | 269 | 182 / 234 |
| [`d7c4c9c-b1205s100-hpa-u100-r1`](p2-20261205/d7c4c9c-b1205s100-hpa-u100-r1) | 100 | HPA | 316 / 800 | 1.05 | 3,330 / 30,006 / 30,009 | 911 | 40 / 52 |

A backend order without a journal order is a `complete` call that the API finished after the client got a 504.

### Findings

- **The CPU of the two nodes was the first limit.** The busiest node ran at 102 to 106 % of its allocatable CPU in every run, and the API used 2.1 to 2.6 cores. PostgreSQL stayed at 32 to 43 % CPU, Redis at 11 to 22 % and the generator below 6 % of one core.
- **Throughput did not grow with the users.** From 25 to 100 users the completed journeys stayed at 1.1 to 1.7 per second. The added users only waited, and requests passed the 30 s load balancer timeout.
- **No run passed all criteria of #239.** The p95 latency of reads was 3.2 to 30 s, above the 2 s limit, in every run.
- **The saturated API pods failed their readiness probe.** The ready API pods fell while the Deployment kept its pod count once at 50 users and twice at 100 users. The Service then had fewer endpoints during the overload.
- **At stress pace 25 users equal about 24 to 35 realistic shoppers.** The capacity table multiplies the journey rate by the 20 s mean realistic think time.
- **The projection for 10,000 and 100,000 realistic shoppers is an estimate.** With the measured CPU per journey, 10,000 shoppers need about 1,400 API pods on about 210 e2-standard-8 nodes and more database vCPU than one Cloud SQL primary has. The report lists the assumptions and the required changes.

## Final P2 session, 6 December 2026

These runs are the final session of #242.
They ran against `https://b2b-starter-48a.site` from the `b2b-locust` VM (e2-standard-2, Locust 2.47.0).
[`p2-20261206/session.json`](p2-20261206/session.json) lists the runs, their disruptions and the defects.
The 5 December runs are in the same session as the before side.
Write the tables and figures with the [session report](../analysis/README.md#session-report) and the trial-max price list:

```sh
python loadtest/analysis/session_report.py report \
  --session loadtest/results/p2-20261206/session.json \
  --pricing loadtest/results/p2-20261206/pricing.json --output /tmp/p2-final
```

### Setup

- Trial-max sizing: the API requests 700m CPU, the HPA scales it from 3 to 20 pods at 30 % CPU, the node pool has 1 to 6 e2-standard-4 nodes and 4 placeholder pods keep room for new API pods.
- Release main `94a8c5e` until 11:31 UTC. Then main `f3706f7` with the Store admission gate of #277, and from 15:32 UTC main `e80c15c` with the gate fix of #288, for the reruns. The table names the release of each run.
- PostgreSQL on an e2-standard-4 VM (4 vCPU, 16 GB, since the persistent apply of 5 December at about 20:13 UTC) and Redis on an e2-small VM.
- The notification and quote document triggers were paused, except for `async-active`.
- Seed 48 and a new fixture batch for each run. The scenarios and their criteria are in [`SCENARIOS.md`](../SCENARIOS.md).
- `pricing.json` is the price list of the analysis with the e2-standard-4 rate (4 vCPU and 16 GiB at the E2 unit prices) for the GKE nodes and the PostgreSQL VM.
- Request rates count HTTP requests only. Locust also records one `JOURNEY` row for each completed journey, and the tables give journeys per second separately.

### Runs

Each run directory holds the files of the 5 December import, and also `slo.json`, `stress_analysis.json`, `disruptions.jsonl`, `async_reconciliation.json`, `cluster_samples.jsonl.gz` and `data_samples.jsonl.gz` where the run has them.
The import replaced the home directory paths with `~` and removed email addresses.

| Run ID | Window (UTC) | Journeys ok / all | Orders journal / backend | Result |
| --- | --- | --- | --- | --- |
| [`94a8c5e-fcap-hpa-capacity-u500-r1`](p2-20261206/94a8c5e-fcap-hpa-capacity-u500-r1) | 09:10-09:48 | 14,578 / 14,578 | 7,324 / 7,324 | Capacity 250 users. Steps 50 to 250 pass; step 300 fails on read p95 only. |
| [`94a8c5e-fstk-hpa-stock-u100-r2`](p2-20261206/94a8c5e-fstk-hpa-stock-u100-r2) | 10:00-10:04 | 2,922 / 2,929 | 50 / 50 | Fail: 7 HTTP 5xx. It started on 3 API pods, so 100 buyers in 2 s are a burst test, not stock contention. No oversell. |
| [`94a8c5e-fbrk-hpa-breakpoint-u500-r1`](p2-20261206/94a8c5e-fbrk-hpa-breakpoint-u500-r1) | 10:09-10:37 | 12,090 / 12,090 | 6,051 / 6,051 | Pass. Last passing step 250 users, break at 300 on read p95; recovery with 0 failed requests. |
| [`94a8c5e-fful-hpa-failures-under-load-u120-r1`](p2-20261206/94a8c5e-fful-hpa-failures-under-load-u120-r1) | 10:41-11:12 | 9,475 / 9,479 | 4,743 / 4,743 | Pass on the criteria of #239. Pod delete and rollout: 0 failures after 120 s. The drain took 6 min 51 s, so its recovery window was too short to judge. |
| [`94a8c5e-fasy-hpa-async-active-u40-r1`](p2-20261206/94a8c5e-fasy-hpa-async-active-u40-r1) | 11:16-11:25 | 820 / 820 | 404 / 404 | Pass. 457 of 457 notifications and 72 of 72 quote PDFs, 0 lost or duplicated. |
| [`f3706f7-b1206sdb2-hpa-stress-database-u500-r1`](p2-20261206/f3706f7-b1206sdb2-hpa-stress-database-u500-r1) | 11:44-11:56 | 2,253 / 2,367 | 2,253 / 2,253 | Recovery passes with 0 failed requests (164 on b8ae567). The break at 100 users is not comparable: the run started on 3 API pods after the release. |
| [`f3706f7-rstk-hpa-stock-u100-r1`](p2-20261206/f3706f7-rstk-hpa-stock-u100-r1) | 12:00-12:04 | 6,545 / 6,593 | 50 / 50 | Fail: 48 HTTP 503 from the admission gate on a warm API (#286). No oversell. |
| [`f3706f7-rbrk-hpa-breakpoint-u500-r1`](p2-20261206/f3706f7-rbrk-hpa-breakpoint-u500-r1) | 12:09-12:33 | 8,979 / 8,984 | 4,532 / 4,532 | Last passing step 200 users, break at 250 on read p95 (6.3 s) and 0.24 % failed journeys; recovery with 0 failed requests. |
| [`e80c15c-xsdb-hpa-stress-database-u500-r1`](p2-20261206/e80c15c-xsdb-hpa-stress-database-u500-r1) | 15:51-16:11 | 6,216 / 6,275 | 6,216 / 6,221 | Warm start on 14 API pods. Last passing step 200 users, break at 300. Recovery: 0 failed requests, but p95 read 5.2 s and write 5.6 s, above the limits. The 5 extra backend orders are `complete` calls that the API finished after a 504. |
| [`e80c15c-xstk-hpa-stock-u100-r1`](p2-20261206/e80c15c-xstk-hpa-stock-u100-r1) | 16:12-16:16 | 6,499 / 6,499 | 50 / 50 | Pass. Warm start on 20 API pods: 0 failed journeys, no oversell. #288 fixed #286. |

### Findings

- **The CPU of the GKE nodes was the first limit.** In capacity the CPU of the busiest node rose from 44 % at 100 users to 91 % at 250 and 102 % at 300 users, on 20 API pods and 6 nodes, the maxima of trial-max. The read p95 passed 2 s at 300 users.
- **Throughput reached a plateau at 250 users.** The API served 74.3 HTTP requests and 10.6 journeys per second at 250 users, and 75.7 HTTP requests per second at 300 users.
- **PostgreSQL was not a limit.** Its VM stayed at 50 % CPU or less, with 1.0 to 1.6 active queries on average (p90 2 to 3) at the plateau. The 105 connections are the configured pools that the API opens at start; at most about 14 were in use. Redis stayed at 36 % CPU or less.
- **50 and 100 users ran with 0 timeouts and 0 failed journeys** in the capacity, breakpoint and failures-under-load runs on 94a8c5e. Every order of these runs reconciled.
- **The fixes of the session work.** #276: the API rollout at the node cap finished in 116 s, and it stalled at 15 of 20 pods before. #277: the overload recovery of stress-database had 0 failed requests, and 164 before.
- **#277 added a regression, and #288 fixed it (#286).** The admission gate of f3706f7 refused 48 of 6,593 journeys of a warm stock burst with HTTP 503, and the breakpoint on f3706f7 broke one step earlier (250 users) than on 94a8c5e (300 users). On e80c15c the same warm stock run had 0 failed journeys. The breakpoint was not rerun on e80c15c.
- **The overload recovery has no errors, but it is slow on e80c15c.** The warm stress-database run on e80c15c broke at 300 users and recovered with 0 failed requests, as on f3706f7 (164 failed requests on b8ae567). Its recovery p95 was 5.2 s for reads and 5.6 s for writes, above the 2 s and 5 s limits. The f3706f7 run broke at 100 users from a cold start, so its fast recovery (571 ms read p95) followed a shorter overload and is not comparable. The final trial-maximum session measures the recovery after a full overload again (#299).
- **A cold jump fails.** A scenario that starts 100 or more stress-pace users on the 3-pod baseline gets 5xx answers for the 2 to 4 minutes that new nodes need. The `scale-down` scenario now warms up first (#283).
- **At the node cap the cluster autoscaler can delay a scale-up.** A drain held API pods pending for about 6 minutes until a replacement node was ready, and a scale-down decided just before a surge kept pods pending for about 4 minutes. The GKE `balanced` autoscaling profile or a longer scale-down delay would reduce this, at a higher cost.
- **The function burst was not repeated.** `async_check.py plan` refuses it: the project has 1,222 quote PDFs, above the cap of 1,000. The burst of the rehearsal on b8ae567 passed with 755 of 755 notifications and 105 of 105 PDFs, and the functions did not change since.
- **The projection for 10,000 and 100,000 realistic shoppers is an estimate.** It uses the CPU per journey of the capacity steps from 100 to 250 users. The report lists the hardware, the cost and the required changes.

## Balanced trial-max runs, 6 December 2026

These runs measure the balanced trial-max deployment of [#294](https://github.com/yegeb/b2b-starter/issues/294) against the capacity run `f-cap`, [`94a8c5e-fcap-hpa-capacity-u500-r1`](p2-20261206/94a8c5e-fcap-hpa-capacity-u500-r1), of the [final P2 session](#final-p2-session-6-december-2026) (release 94a8c5e, [#287](https://github.com/yegeb/b2b-starter/pull/287)).
They ran against `https://b2b-starter-48a.site` from the `b2b-locust` VM (e2-standard-2, Locust 2.47.0), with the load test code of main b651016 (#298).
[`balance-20261206/session.json`](balance-20261206/session.json) lists the runs.

### Setup

- The deployment of #294: API request 800m, API HPA 3 to 22 pods at 26 %, three placeholder pods, two to three storefront pods at 500m on separate nodes, the worker beside a storefront pod and `LEAST_REQUEST` endpoint choice on the Gateway.
  PostgreSQL on an e2-standard-4 VM with a pool of 5 for each API and worker process, Redis on an e2-small VM.
- Nodes: six e2-standard-4 nodes at most for the first two runs, six t2d-standard-4 nodes (AMD Milan) for the others.
  The project used 32 vCPU in both cases.
- Releases: `e80c15c` for the first run; `cf8cd38` (main 3634835 with the #294 manifests, including #289, #291 and #293) for the others.
  The backend is the same application code in both, and `cf8cd38` changes only the storefront.
  Images: `backend:cf8cd38deba4@sha256:82199c7ecc02cf52ea84cd19ef37ea12fb0d6ad215e06a13b9704c9c266fd7b9` and `storefront:cf8cd38deba4@sha256:e29559e627fb07e5689a151601f71dc66eff32fcdbfb25bf992ec7a1576a1d92` in `us-central1-docker.pkg.dev/b2b-starter-48a/b2b-starter`.
- Realistic pace: think time 10 to 30 s, mix browse 50, cart 25, approval 15 and quote 10, seed 48.
  The notification and quote document triggers were paused.
- Each run started from the two-node baseline and used a new fixture batch.
- The plateau runs had 420 users, a ramp of one user a second, 480 s of warm-up, 300 s of measurement and 60 s of cooldown.
  The capacity runs used the capacity scenario with the steps of `f-cap`: 50, 100, 150, 200, 250, 300, 400 and 500 users for 300 s each (the first 60 s of each step not measured), then 360 s of recovery at 50 users.
- Before the capacity runs, every storefront pod rendered `/dk`, `/dk/store` and each product page of the fixtures twice through a port-forward, because product pages render on their first request since #293.

### Runs

HTTP requests a second leave out the journey rows of Locust.
Node CPU is the share of the allocatable CPU from Cloud Monitoring, over the measured window.

| Run ID | Nodes | Users | HTTP req/s | p95 read / write (ms) | Errors | Node CPU min to max, pool mean | Node CV | API pods a node | PostgreSQL CPU |
| --- | --- | ---: | ---: | --- | --- | --- | ---: | --- | ---: |
| `f-cap` step-300 (before #294) | 6 x e2-standard-4 | 300 | 75.7 | 6,506 / 3,166 | 0 | busiest 100 %, pool 72.5 % | | 4, 4, 4, 3, 3, 2 | 47.4 % |
| [`e80c15c-bal1-hpa-u420-r1`](balance-20261206/e80c15c-bal1-hpa-u420-r1) | 6 x e2-standard-4 | 420 | 89.9 | 5,457 / 10,328 | 4 of 98,632 | 59 to 101 %, 85.0 % | 0.17 | 4, 4, 4, 4, 3, 3 | 58.9 % |
| [`cf8cd38-bal2-hpa-u420-r1`](balance-20261206/cf8cd38-bal2-hpa-u420-r1) | 6 x e2-standard-4 | 420 | 93.7 | 4,585 / 9,277 | 4 of 103,998 | 77 to 103 %, 89.5 % | 0.095 | 4, 4, 4, 4, 3, 3 | 61.0 % |
| [`cf8cd38-bal3b-hpa-u420-r1`](balance-20261206/cf8cd38-bal3b-hpa-u420-r1) | 6 x t2d-standard-4 | 420 | 136.7 | 257 / 702 | 1 of 147,817 | 47 to 58 %, 51.5 % | 0.07 | 4, 4, 4, 4, 3, 3 | 85.8 % |

At 420 users both e2 runs were past their capacity: the p95 is far above the limits of #239, and the HTTP rate is what the saturated nodes served.
On t2d-standard-4 the same 420 users stayed within the limits, so 136.7 is the rate that 420 users ask for, not a limit.

The capacity run [`cf8cd38-balf2-hpa-capacity-u500-r1`](balance-20261206/cf8cd38-balf2-hpa-capacity-u500-r1) passed all eight steps, so its capacity is at least 500 users, the largest step of the scenario.
`f-cap` passed up to 250 users and failed at 300 on the read p95.

| Step | `f-cap` HTTP req/s | `f-cap` p95 read / write (ms) | `f-cap` busiest node, pool | Balanced HTTP req/s | Balanced p95 read / write (ms) | Balanced node CPU min to max, pool | API pod request share max / mean | PostgreSQL CPU | Redis VM CPU (of its reserved vCPU) | Generator VM CPU |
| --- | ---: | --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: |
| 50 | 16.1 | 339 / 954 | 43 %, 37 % | 16.6 | 156 / 384 | 21 to 22 %, 18 % (4 nodes) | 1.20 | 13.8 % | 18.9 % | 13.1 % |
| 100 | 32.5 | 293 / 728 | 42 %, 32 % | 33.7 | 151 / 360 | 18 to 24 %, 19 % | 1.42 | 24.3 % | 24.7 % | 15.8 % |
| 150 | 48.9 | 377 / 929 | 60 %, 45 % | 50.7 | 154 / 352 | 20 to 26 %, 23 % | 1.47 | 33.3 % | 31.4 % | 18.0 % |
| 200 | 62.9 | 671 / 1,380 | 76 %, 57 % | 68.0 | 165 / 391 | 26 to 30 %, 29 % | 1.30 | 43.3 % | 39.8 % | 20.3 % |
| 250 | 74.3 | 1,367 / 2,214 | 88 %, 67 % | 84.0 | 179 / 430 | 32 to 38 %, 35 % | 1.23 | 53.2 % | 45.5 % | 20.5 % |
| 300 | 75.7 (fail) | 6,506 / 3,166 | 100 %, 72.5 % | 99.3 | 194 / 463 | 36 to 44 %, 40 % | 1.27 | 59.6 % | 50.4 % | 21.9 % |
| 400 | | | | 132.3 | 249 / 632 | 48 to 59 %, 52 % | 1.13 | 80.9 % | 60.2 % | 25.9 % |
| 500 | | | | 159.6 | 401 / 1,057 | 59 to 67 %, 62.5 % | 1.21 | 95.3 % | 65.6 % | 27.6 % |

The balanced columns come from `balance.md` of the run.
The node CPU coefficient of variation was 0.05 to 0.08 from 200 users on, and the busiest node stayed within 1.13 times the mean.
The balance report of [#298](https://github.com/yegeb/b2b-starter/pull/298) calls a window even when the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.
The nodes met it at every step.
The API pod request share met it only at step-400: from 200 users on the busiest pod got 1.13 to 1.30 times the mean share (1.21 at step-500), so the report marks the other steps uneven.
The CPU of the busiest pod stayed within 1.19 times the mean, and the pods of a node share its CPU, so the node spread is the one that limits the API.
Below 200 users the HPA still added pods, and the request share of the newest pods was lower while they warmed up.

The recovery phase at 50 users after 500 users passed: no failed request after the first 6 s, p95 167 ms read and 359 ms write.
These are the values of `evaluate_run.py`; the capacity table of `session_report.py` takes the whole 360 s window, which also holds the requests of the 450 users that stop at its start, and gives 254 ms read and 754 ms write.
The run did not overload the system, so this recovery does not repeat the overload of [#299](https://github.com/yegeb/b2b-starter/issues/299).

`check_outcomes.py` reconciled the orders of every run: 6,929, 7,325, 10,392, 2,649 and 14,832 orders in the journal of `bal1`, `bal2`, `bal3b`, `balf` and `balf2`, each found once in the backend, with no unrecorded order, quote send or approval request.
Its result is fail only because Locust exits with 1 when any request fails.

### Findings

- **The configuration balanced the nodes, and the hardware then decided the rest.**
  On e2-standard-4 the balanced layout raised the HTTP rate at saturation from 75.7 to 89.9 and 93.7 requests a second (+19 % and +24 %) and the pool mean from 72.5 % to 85 to 89.5 %.
  The remaining node spread came from the CPU platforms of E2: the API needed 107 to 121 ms of CPU for each request on an AMD Rome node and 124 to 150 ms on the Intel Broadwell nodes, while `LEAST_REQUEST` gave every API pod 3.7 to 6.3 % of the requests.
- **t2d-standard-4 nodes doubled the capacity.**
  Every node is AMD Milan with one physical core for each vCPU, and an API request needed 45 to 65 ms of CPU.
  The capacity scenario passed 500 users at 159.6 HTTP requests a second with a p95 of 401 ms read and 1,057 ms write; `f-cap` passed 250 users at 74.3.
  The nodes cost about USD 0.169 an hour each, against 0.134 for e2-standard-4.
- **PostgreSQL is the next limit.**
  It used 0.6 % of its CPU for each HTTP request a second on both node types and reached 95.3 % at 500 users, while the nodes averaged 62.5 %.
  At 300 users and more, some API processes had all 5 of their pool connections busy.
  More users need more database CPU: a larger PostgreSQL VM within the 32 vCPU quota, which means fewer node vCPU, or fewer database queries for each request.
- **The load balancer answered a few POST requests with HTTP 502 `internal_error`.**
  A first capacity run, [`cf8cd38-balf-hpa-capacity-u500-r1`](balance-20261206/cf8cd38-balf-hpa-capacity-u500-r1), stopped at 150 users: two such responses 0.6 s apart failed 2 of 1,741 journeys (0.115 %, limit 0.1 %), while the p95 was 164 ms read and 387 ms write and the nodes were 22 to 33 % busy.
  The rerun had one such pair at 500 users, within the limit.
  The load balancer logs show 9 of them on 6 December after 17:00 and 1 before, all POST requests to the API, with no pod, endpoint or node event at the same time.
  The cause is open: [#300](https://github.com/yegeb/b2b-starter/issues/300).
- **Two requests failed in the client.**
  `POST /store/carts` got no response after 2 to 3 ms twice (HTTP 0), once at 100 users and once 6 s after the recovery started.

## Database capacity checks, 7 December 2026

These short checks measure the changes of [#306](https://github.com/yegeb/b2b-starter/issues/306) (indexes), [#307](https://github.com/yegeb/b2b-starter/issues/307) (PostgreSQL settings) and [#309](https://github.com/yegeb/b2b-starter/issues/309) (PostgreSQL VM type).
In the capacity run `cf8cd38-balf2-hpa-capacity-u500-r1` of the [balanced trial-max runs](#balanced-trial-max-runs-6-december-2026) the PostgreSQL VM reached 95.3 % CPU at 500 users and was the first limit.
The checks ran against `https://b2b-starter-48a.site` from the `b2b-locust` VM (e2-standard-2, Locust 2.47.0), with the load test code of main b651016.
[`db-capacity-20261207/session.json`](db-capacity-20261207/session.json) lists the runs.

### Setup

- Each check ran the `mix-write-heavy` scenario at `--capacity 429`: 301 users, a ramp of 60 s, 120 s of warm-up, 420 s of measurement and 120 s of cooldown.
  The mix is browse 10, cart 60, approval 20 and quote 10, with a think time of 10 to 30 s and seed 48.
  The write-heavy mix puts the most load on PostgreSQL.
  It is a warm scenario, so a check can start after the previous one without waiting for the two-node baseline.
- The notification and quote document triggers were paused.
  Each check used a new fixture batch, seeded before its counters were reset.
- The deployment of #294 on t2d-standard-4 nodes: API HPA 3 to 22 pods, a pool of 5 connections for each API and worker process, Redis on an e2-small VM.
  All three checks ran on 5 nodes with 17 to 18 ready API pods in the measurement window.
- **A, baseline:** release `cf8cd38` (`backend:cf8cd38deba4@sha256:82199c7ecc02cf52ea84cd19ef37ea12fb0d6ad215e06a13b9704c9c266fd7b9`), PostgreSQL on e2-standard-4 with the settings before #307.
- **B, indexes and settings:** release `60fd3ce` (`backend:60fd3cef32ad@sha256:9bb3b4e97e9b2293a06a2c5c9da3d989da6c635a2eb51e5ed95848dbbece9fe2`, storefront unchanged), with the five indexes of #306 and the settings of #307, on the same e2-standard-4 VM.
  The new startup template was applied first, and the release migration created the indexes.
- **C, C2D VM:** as B, with the PostgreSQL VM changed to c2d-standard-4 by `terraform apply` with `sizing/trial-max.tfvars`.
  The VM stopped and started in 1 min 23 s, and the data disk stayed.
  The order and company counts and the newest order of B were the same after the start, and `verify-release.sh` passed.
- The PostgreSQL VM CPU comes from Cloud Monitoring over the measurement window.
  The backend CPU is the sum of the API and worker containers from `kubectl top` every 15 s.
  HTTP requests a second leave out the journey rows of Locust.
  The PostgreSQL counters (`pg_stat_*`, and `pg_stat_statements` in B and C) were reset before each check and read after its cooldown, so they also hold the ramp, the warm-up and the cooldown.

### Runs

| Run ID | PostgreSQL | HTTP req/s | p95 read / write (ms) | Errors | PostgreSQL CPU | PostgreSQL CPU a request | Backend CPU a request | Node pool CPU | Orders reconciled |
| --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| [`cf8cd38-dbca-hpa-mix-write-heavy-u301-r1`](db-capacity-20261207/cf8cd38-dbca-hpa-mix-write-heavy-u301-r1) | e2-standard-4, before | 109.0 | 520 / 1,070 | 2 of 65,496 | 93.9 % | 34.4 ms | 105.7 ms | 64.4 % | 6,999 of 6,999 |
| [`60fd3ce-dbcb-hpa-mix-write-heavy-u301-r1`](db-capacity-20261207/60fd3ce-dbcb-hpa-mix-write-heavy-u301-r1) | e2-standard-4, indexes and settings | 110.5 | 455 / 975 | 0 of 66,487 | 88.8 % | 32.1 ms | 102.2 ms | 63.6 % | 7,103 of 7,103 |
| [`60fd3ce-dbcd-hpa-mix-write-heavy-u301-r1`](db-capacity-20261207/60fd3ce-dbcd-hpa-mix-write-heavy-u301-r1) | c2d-standard-4, indexes and settings | 113.8 | 377 / 761 | 1 of 68,163 | 47.1 % | 16.6 ms | 97.0 ms | 62.4 % | 7,284 of 7,284 |

Every check passed the limits of #239.
The users ask for the same rate in each check, so the HTTP rate changes little and the CPU a request, the PostgreSQL CPU and the p95 show the effect.
`check_outcomes.py` found every order of the journal once in the backend, with no unrecorded order, quote send or approval request.
Its result is fail for A and C only because Locust exits with 1 when any request fails.
The failed requests came from the load balancer, not from the backend: two HTTP 503 `upstream connect error ... connection timeout` in A at 16:18, and one HTTP 502 on `POST /auth/user/emailpass` in C ([#300](https://github.com/yegeb/b2b-starter/issues/300)).

| PostgreSQL counter, reset to end of cooldown | A | B | C |
| --- | ---: | ---: | ---: |
| Transactions | 3.66 M | 3.70 M | 3.81 M |
| Rows read by sequential scans and index scans (`tup_returned`) | 695.6 M | 15.2 M | 15.6 M |
| Sequential scan rows of `approval_status`, `approval`, `order_cart`, `order_change_action`, `cart_cart_approval_approval` | 662.5 M | below 1,100 each | below 1,100 each |
| Buffer hits | 45.9 M | 32.0 M | 32.8 M |
| Checkpoints | 3 | 1 | 1 |
| Full-page images in the WAL | 20,245 | 11,899 | 12,784 |
| Statement calls, total execution time (`pg_stat_statements`) | not loaded | 3.83 M, 515 s | 3.94 M, 98 s |
| Temporary files | 0 | 0 | 0 |

### Findings

- **The indexes removed the large scans, and the e2 VM still stayed busy.**
  In A, five tables gave 662.5 million of the 696 million rows that PostgreSQL read, through full scans by `cart_id` and by the reconciliation pass.
  With the indexes each of these tables read fewer than 1,100 rows by sequential scan in the whole check, and the rows read fell by 98 %.
  The PostgreSQL CPU a request fell only from 34.4 to 32.1 ms (7 %), and the VM stayed at 89 %.
  On a busy e2-standard-4 VM each statement waits for a share of a core, and the about 36 statements of a request (the local count of #302), not the rows, take most of the time.
- **The C2D VM halved the PostgreSQL CPU a request.**
  With the same statements (3.9 million calls), their total execution time fell from 515 s to 98 s, and the CPU a request from 32.1 to 16.6 ms.
  At 301 users the VM used 47 % instead of 89 %.
  The p95 fell from 455 to 377 ms for reads and from 975 to 761 ms for writes, and the mean active sessions from 4.9 to 1.7.
  In A and B the busiest process had all 5 of its pool connections busy; in C at most 4.
- **The settings of #307 changed the WAL, not the CPU.**
  With a 15 min checkpoint the run had one checkpoint instead of three, and 41 % fewer full-page images.
  No query used a temporary file, so `work_mem` stays at 4MB.
  The settings and the indexes ran together in B, so this check does not measure their CPU effect apart.
- **The backend CPU a request fell by 8 %, from 105.7 to 97.0 ms,** because the API waited less for PostgreSQL.
- **The next limit.**
  At 301 users of this mix no component was saturated in C.
  The busiest machine was the Redis VM at 73 % of its reserved vCPU (e2-small, which can burst above it for short times); the `redis-server` process used 19 % of one core.
  The node pool was at 62 %, the busiest node at 68 %, and PostgreSQL at 47 %.
  If the CPU grows with the request rate, the Redis VM reaches its reserved vCPU at about 155 requests a second and the nodes at about 180; PostgreSQL would reach 100 % at about 240.
  A capacity run on the C2D VM must confirm the order.
  Of the remaining PostgreSQL time, the workflow engine writes most: the update of `workflow_execution` alone took 12.3 s of the 98 s in C.
- **One sixth node could not start during C.**
  At 17:06 the cluster autoscaler reported `scale.up.error.out.of.resources` for the node pool: the zone had no t2d-standard-4 capacity at that time.
  The project used 27 of its 32 vCPU, so the quota was not the cause.
  All three checks ran on 5 nodes in the measurement window, so the comparison holds.

### Cost

The checks used the cluster from 16:05 to 17:40 UTC: about 8.4 t2d-standard-4 node-hours at USD 0.169, the Locust VM and the data VMs for 1.6 hours, and the GKE cluster fee.
The estimated cost is about USD 1.90.
The c2d-standard-4 VM costs about USD 0.18 an hour, USD 0.05 more than e2-standard-4, and stays within the 32 vCPU of the trial.

## Final suite, 8 December 2026

These runs measure main fd807a0 at trial-max against the capacity run [`cf8cd38-balf2-hpa-capacity-u500-r1`](balance-20261206/cf8cd38-balf2-hpa-capacity-u500-r1) of the [balanced trial-max runs](#balanced-trial-max-runs-6-december-2026), the baseline of 159.6 HTTP requests a second at 500 users.
They cover the ceiling of [#316](https://github.com/yegeb/b2b-starter/issues/316), the HPA target comparison of [#314](https://github.com/yegeb/b2b-starter/issues/314), the overload and recovery of [#299](https://github.com/yegeb/b2b-starter/issues/299) and the scale-up from rest of [#315](https://github.com/yegeb/b2b-starter/issues/315).
They ran against `https://b2b-starter-48a.site` from the `b2b-locust` VM (e2-standard-2, Locust 2.47.0) with two Locust worker processes.
[`final-20261208/session.json`](final-20261208/session.json) lists the runs, and [`final-20261208/report/`](final-20261208/report/README.md) holds the tables and figures of `session_report.py`.

### Setup

- The trial-max deployment of main fd807a0: API request 800m, API HPA 3 to 22 pods at 26 %, a scale-up of 16 pods in 15 s ([#331](https://github.com/yegeb/b2b-starter/pull/331)), preStop 60 s and grace period 90 s ([#333](https://github.com/yegeb/b2b-starter/pull/333)), three placeholder pods ([#304](https://github.com/yegeb/b2b-starter/pull/304)), up to six t2d-standard-4 nodes.
- PostgreSQL on a c2d-standard-4 VM ([#309](https://github.com/yegeb/b2b-starter/issues/309)) with the indexes of #306 and the settings of #307.
  The shared Redis and the cache Redis of the Caching Module ([#322](https://github.com/yegeb/b2b-starter/pull/322)) on one e2-standard-2 VM.
- Releases: fd807a0 for the smoke and the ceiling runs (`backend:fd807a0ce98a@sha256:f99d67ff708606ccfacef3865b0518c25bb8bed168b7fd8246bade332260853d`, `storefront:fd807a0ce98a@sha256:02b47743e5206ceed7a57bf90a2d9fcc6aa8399e9ad24cc54c58d6b0de210932`).
  The other runs used backend d7896c1 of this branch (`backend:d7896c1c7265@sha256:e0ad8810528123e35174172612d8ead1e8fa7801522a8b7647309b178cb6254b`, five event bus jobs at a time) with the same storefront.
- Realistic pace: think time 10 to 30 s, mix browse 50, cart 25, approval 15 and quote 10, seed 48, triggers paused, a new fixture batch for each run.
- The project used 32 vCPU: six t2d-standard-4 nodes, the PostgreSQL VM, the Redis VM and the Locust VM.

### Baseline and now

| Measure | Baseline `cf8cd38-balf2` (6 December) | Now `fd807a0-fsceil2` (8 December) | Change |
| --- | ---: | ---: | ---: |
| Largest passed step | 500 users | 1,200 users (largest step of the scenario) | 2.4 times |
| HTTP requests a second at the largest passed step | 159.6 | 370.7 | 2.32 times |
| p95 read / write at 500 users (ms) | 401 / 1,057 | 122 / 391 | -70 % / -63 % |
| HTTP requests a second at 500 users | 159.6 | 170.0 | +6 % |
| Node CPU mean at 500 users | 62.5 % | 44.1 % | -18 points |
| PostgreSQL CPU at 500 users | 95.3 % | 41.2 % | -54 points |
| PostgreSQL CPU for each HTTP request a second | 0.60 % | 0.24 to 0.26 % | -58 % |
| Limit at the largest step | PostgreSQL (95.3 %) | PostgreSQL (96.0 %), then the nodes (86.3 %) | |

Both runs used the same mix, think time, node type and number of nodes, and stayed within the 32 vCPU quota of the trial.
The changes between them are the PostgreSQL VM type, indexes and settings (#306, #307, #309), the reads removed in #325, the store cache of #322, the deployment changes of #304, #331 and #333, and, for the runs after the ceiling, the event bus fix of this pull request.
The HTTP rate at 500 users rose less than the capacity because 500 users ask for about 160 to 170 requests a second at this pace: the shorter responses let each user finish its journeys a little faster.

### Ceiling (#316)

The ceiling scenario ran a warm-up of 7 minutes up to 300 users, then steps of 500 to 1,200 users for 5 minutes each (the first minute of each step not measured), then 6 minutes of recovery at 250 users.
[`fd807a0-fsceil2-hpa-ceiling-u1200-r1`](final-20261208/fd807a0-fsceil2-hpa-ceiling-u1200-r1) passed all eight steps.

| Step | HTTP req/s | p95 read / write (ms) | Errors | Node CPU min to max, mean | PostgreSQL CPU | Redis VM CPU | Generator VM CPU |
| --- | ---: | --- | --- | --- | ---: | ---: | ---: |
| 500 | 170.0 | 122 / 391 | 0 of 40,791 | 40 to 49 %, 44.1 % | 41.2 % | 35.0 % | 31.8 % |
| 600 | 202.0 | 126 / 421 | 1 of 48,488 | 47 to 56 %, 49.2 % | 48.8 % | 36.5 % | 35.8 % |
| 700 | 234.1 | 155 / 495 | 5 of 56,186 | 52 to 65 %, 55.7 % | 57.0 % | 42.3 % | 43.4 % |
| 800 | 268.0 | 174 / 603 | 0 of 64,315 | 59 to 73 %, 63.6 % | 68.3 % | 49.9 % | 39.1 % |
| 900 | 297.0 | 217 / 732 | 1 of 71,284 | 67 to 79 %, 70.3 % | 74.5 % | 51.9 % | 43.8 % |
| 1,000 | 325.3 | 267 / 932 | 0 of 78,063 | 71 to 85 %, 76.5 % | 83.0 % | 53.4 % | 45.1 % |
| 1,100 | 345.6 | 436 / 1,659 | 0 of 82,938 | 76 to 85 %, 80.8 % | 89.7 % | 61.3 % | 49.0 % |
| 1,200 | 370.7 | 557 / 1,891 | 4 of 88,977 | 83 to 90 %, 86.3 % | 96.0 % | 58.5 % | 49.8 % |

The API ran at its maximum of 22 pods from step-500 on, and the node CPU stayed even (coefficient of variation at most 0.09 in every step).
PostgreSQL reached 96.0 % at 1,200 users and is the first limit; the nodes follow at 86.3 %.
The p95 rose faster from 1,100 users on, when PostgreSQL passed about 90 %.
The generator VM stayed below 50 % and the busiest Locust process below 41 % of a core.

The recovery phase failed: 861 requests got HTTP 500 "OOM command not allowed when used memory > 'maxmemory'".
Since #322 the Caching Module subscribes to every event, so every event is an event bus job, and the worker ran one job at a time, about 250 a second under load.
From step-700 (13:23 UTC) the queue grew to 925,000 jobs and filled the shared Redis (1 GiB, `noeviction`) at 13:57 UTC, and writes failed until the queue drained.
Backend d7896c1 runs five jobs at a time and drained 3,200 jobs a second; the later runs at 960 and 1,800 users kept the queue short.

A first ceiling run, [`fd807a0-fsceil-hpa-ceiling-u1200-r1`](final-20261208/fd807a0-fsceil-hpa-ceiling-u1200-r1), stopped after step-500 (passed, 120 / 389 ms): Locust 2.47 parsed all its default arguments for every option of each spawn message, the workers used 63 % of a core at 90 users and missed their heartbeats.

### PostgreSQL at 960 users

[`final-20261208/db-evidence/`](final-20261208/db-evidence/README.md) holds `pg_stat_statements` of 414 s of the 40 % plateau run.
PostgreSQL ran 4.45 million statements (10,740 a second, about 37 for each API request) and 3.98 million commits in that time, but only 190 s of execution time (0.46 cores) while its VM used about 80 % of 4 vCPU.
So the cost is the number of round trips, not slow queries: 105 of 115 connections were idle, about 4 active, with no lock waits and 99.8 % buffer hits.
The cart graph loaded about 375 times a second as separate statements, and the workflow execution records were about 23 % of the execution time.

### HPA target at 960 users (#314)

Two plateau runs at 960 users compared the HPA target of 26 % with 40 % on backend d7896c1, each from its own start state with a new fixture batch.
The table shows the measured window of each run.

| Run ID | HPA target | HTTP req/s | p95 read / write (ms) | Errors | Node CPU mean | PostgreSQL CPU | API pods |
| --- | ---: | ---: | --- | --- | ---: | ---: | ---: |
| [`d7896c1-fsp26-hpa-plateau-u960-r1`](final-20261208/d7896c1-fsp26-hpa-plateau-u960-r1) | 26 % | 310.1 | 403 / 966 | 4 of 130,263 | 71.7 % | 78.0 % | 22 |
| [`d7896c1-fsp40b-hpa-plateau-u960-r1`](final-20261208/d7896c1-fsp40b-hpa-plateau-u960-r1) | 40 % | 313.8 | 278 / 827 | 0 of 131,781 | 72.8 % | 79.5 % | 22 |

Both runs ran at the HPA maximum of 22 pods for the whole measurement, so the target did not change the pod count at 960 users.
A pod used about 0.38 to 0.48 cores, more than either target (208m at 26 %, 320m at 40 %): the target matters only below about 340 users at 26 % or about 500 users at 40 %, where 22 pods times the target still cover the API CPU of about 60 ms a request.
The difference in p95 is within the spread of two runs, and it does not come from the pod count.
The ramps differed: the 26 % arm had 56 HTTP 503 responses "upstream connect error ... connection timeout" from 14:26 to 14:31 UTC while the HPA added pods ([#336](https://github.com/yegeb/b2b-starter/issues/336)), and 3 of its 960 users failed to start.
The sizing files keep 26 %.

### Overload and recovery (#299)

The overload scenario ran 600 users for 6 minutes, then 1,800 users (1.5 times the ceiling of 1,200) for 5 minutes, then 600 users for 6 minutes of recovery.

| Window | Users | HTTP req/s | p95 read / write (ms) | Errors | API pods ready | Node CPU min to max, mean | PostgreSQL CPU |
| --- | ---: | ---: | --- | --- | ---: | --- | ---: |
| step-600 | 600 | 197.9 | 235 / 1,014 | 0 of 47,483 | 13 | 61 to 84 %, 73.4 % | 48.2 % |
| step-1800 | 1,800 | 236.1 | 11,500 / 14,623 | 107 of 56,663 | 13 | 81 to 96 %, 89.1 % | 54.3 % |
| recovery | 600 | 245 in the first 3 minutes | 2,341 / 4,849 | 14 | 13 | 77 to 97 %, 86.9 % | 58.7 % |

The p95 of the recovery came back within the limits of #239 (2 s read, 5 s write) 210 to 240 s after the load dropped, and to the level before the overload (about 250 ms read and 900 ms write) after 270 s.
Until then the API served about 250 requests a second, the queue of the 1,800-user step.
The last failed request of the recovery came 158 s after its start.
In the 1,800-user step the API refused requests with HTTP 503 "The server is busy" from 16:26:44 to 16:26:54 UTC (its admission limit), and the load balancer answered 15 POST requests with HTTP 502 `internal_error` from 16:26 to 16:32 UTC.
`check_outcomes.py` found all 15,348 orders of the journal in the backend, and one more: an order whose journey failed in the client while the backend completed it.

The run measured four nodes, not six.
It started at 16:18:57 UTC while the cluster autoscaler still removed two nodes after an earlier run.
Those nodes still counted against the 32 vCPU quota, so the scale-up from 5 to 6 nodes that the HPA asked for failed with "GCE quota exceeded", and the autoscaler then stayed in its backoff ("in backoff after failed scale-up") for more than 27 minutes.
The API ran 13 ready pods, and 12 more stayed Pending for the whole run.
So the 1,800-user step overloaded about two thirds of the ceiling hardware, and the recovery time is for that cluster.

### Scale-up from rest (#315)

The spike scenario started from the rest state (3 API pods and the 3 placeholders on 2 nodes, checked by the preflight): 240 users at 5 a second for 4 minutes, then 960 users at 50 a second for 8 minutes, then 6 minutes back at 240 users.
At the target of 26 % the 240-user baseline already needs about 22 pods, so the scale-up from rest happened in the baseline, and the spike phase started with 22 ready pods.

| Milestone after the load started (17:09:40 UTC) | [`d7896c1-fsspk-hpa-spike-u960-r1`](final-20261208/d7896c1-fsspk-hpa-spike-u960-r1) | #331 run with 16 pods per 15 s (300-user spike) |
| --- | ---: | ---: |
| First new API pod ready | 29.5 s | |
| 22 API pods desired | 44.5 s | 38.3 s |
| Six nodes | 74.5 s | 73.3 s |
| 22 API pods ready | 119.5 s | 133.3 s |
| New pod's first request through the Gateway, median (19 pods) | 109.2 s | 124.9 s |
| Pod creation to scheduling, median | 37.0 s | 44.0 s |
| Image pull, median | 14.0 s | 14.0 s |
| Container start to ready, median | 12.0 s | 12.0 s |

The stage report of `scale_up_timeline.py` ([#327](https://github.com/yegeb/b2b-starter/issues/327)) is in [`scale-up-timeline.json`](final-20261208/d7896c1-fsspk-hpa-spike-u960-r1/scale-up-timeline.json).
The longest stage is the wait for new nodes (creation to scheduling); image pull and start take about 26 s together.
At most 16 API pods waited for a node.

| Phase | Users | HTTP req/s | p95 read / write (ms) | Errors |
| --- | ---: | ---: | --- | --- |
| baseline (scale-up from rest) | 240 | 78.5 | 170 / 631 | 23 of 18,907 |
| spike | 960 | 286.9 | 416 / 2,573 | 33 of 137,689 |
| recovery | 240 | 87.4 | 115 / 335 | 1 of 31,452 |

All phases stayed within the latency limits.
The write p95 of the spike phase comes from the 720 users that signed in and created carts within about 15 s.
`check_outcomes.py` found all 13,268 orders once in the backend.
The run failed only on the journey failure limit: 27 of 26,648 journeys (0.101 %, limit 0.1 %).

### Order reconciliation

`check_outcomes.py` found every journal order of every run in the backend exactly once, with no unrecorded quote send or approval request:

| Run | Journal orders | Backend orders | Approvals | Quotes |
| --- | ---: | ---: | ---: | ---: |
| `fd807a0-fssmk-smoke-u20-r1` | 58 | 58 | 15 | 10 |
| `fd807a0-fsceil-hpa-ceiling-u1200-r1` | 5,430 | 5,430 | 1,624 | 1,047 |
| `fd807a0-fsceil2-hpa-ceiling-u1200-r1` | 52,583 | 52,583 | 15,734 | 10,496 |
| `d7896c1-fsp26-hpa-plateau-u960-r1` | 24,513 | 24,515 | 7,257 | 4,918 |
| `d7896c1-fsp40b-hpa-plateau-u960-r1` | 24,579 | 24,579 | 7,301 | 4,928 |
| `d7896c1-fsovb-hpa-overload-u1800-r1` | 15,348 | 15,349 | 4,668 | 3,038 |
| `d7896c1-fsspk-hpa-spike-u960-r1` | 13,268 | 13,268 | 4,021 | 2,588 |

The extra backend orders of the 26 % plateau (2) and the overload (1) belong to journeys that failed in the client while the backend completed the order.
The check reports fail for every run except the smoke run only because Locust exits with 1 when any request fails, and for the 26 % plateau also because 3 users failed to start.

### Cost

| Step | Time (UTC) | Node-hours | Estimated cost |
| --- | --- | ---: | ---: |
| Ceiling run A | 12:24 to 12:36 | 1.0 | USD 0.26 |
| Ceiling | 13:06 to 14:01 | 5.3 | USD 1.29 |
| Plateau 26 % | 14:24 to 14:50 | 2.5 | USD 0.61 |
| Plateau 40 % | 15:10 to 15:36 | 2.4 | USD 0.59 |
| Overload, first run | 15:45 to 15:54 | 0.7 | USD 0.18 |
| Overload | 16:17 to 16:38 | 1.5 | USD 0.40 |
| Spike | 17:09 to 17:29 | 1.9 | USD 0.47 |
| Whole window, with seeding, order checks and waits for the rest state | 12:00 to 18:00 | about 26.5 | about USD 7.0 |

The node-hours come from the workstation samples of each run, and for the time between runs from an estimate of 3.5 nodes; a t2d-standard-4 node costs about USD 0.169 an hour, and the estimate adds the PostgreSQL, Redis and Locust VMs, the GKE cluster fee and NAT for the same time.

## Final campaign, 9 December 2026

The last measurement campaign ([#346](https://github.com/yegeb/b2b-starter/issues/346)) runs one test for each deployment choice on the release of main, backend `409d27c` and storefront `f312fc4`.
This section holds test 1 (the HPA CPU target) and test 2 (the node count).
Tests 3 to 5 (the API CPU request, the PostgreSQL pool and the Gateway balancing) and the combined confirmation are in [`tests-3-to-5.md`](campaign-20261209/tests-3-to-5.md).
The run folders are in [`campaign-20261209`](campaign-20261209).

### Setup

- Six fixed t2d-standard-4 nodes (#343), PostgreSQL on c2d-standard-4, Redis on e2-standard-2 and Locust on e2-standard-2, 32 of 32 vCPU.
- API request 800m, HPA 3 to 22 pods, sixteen pods every 15 s up and eight a minute down, three placeholder pods of API headroom.
- Locust with 2 processes and the cluster sampler, a fresh fixture batch for each arm, and `check_outcomes.py` after each run.
- Each arm changed one value and the next arm started only after the value was back on main's setting.
- The reference of test 2 is arm 0 of 9 December, [`409d27c-spb4-hpa-split-check-u1690-r1`](campaign-20261209/409d27c-spb4-hpa-split-check-u1690-r1), on six nodes.

Each run folder holds `manifest.json`, `summary.json`, `slo.json`, `balance.json`, `balance.md`, `outcomes.json`, the Locust CSV files, the compressed request, journey and sample records, the `telemetry` export and, under `workstation`, the pod and node samples of the workstation and `hpa_steps.txt` (the API pods and pod-minutes of each step).

### Test 1: HPA CPU target

Scenario `target-steps` (added for this test): from rest with three API pods, steps of 150, 300, 450, 600 and 900 users, 5 minutes each.
The fixed arm is the HPA with its minimum at its maximum (22) and the placeholders scaled to 0, so that the 22 pods fit on the six nodes.

| Value | Run | 150 users | 300 users | 450 users | 600 users | 900 users | 20 ready pods | API pod-minutes |
| --- | --- | --- | --- | --- | --- | --- | --- | ---: |
| fixed 22 | [`409d27c-fh22a-hpa-target-steps-u900-r1`](campaign-20261209/409d27c-fh22a-hpa-target-steps-u900-r1) | 51.1, 102 / 282 | 101.8, 99 / 278 | 154.5, 108 / 303 | 203.0, 113 / 343 | 301.9, 179 / 544 | at the start | 592.8 |
| 26 % (main) | [`409d27c-fh26a-hpa-target-steps-u900-r1`](campaign-20261209/409d27c-fh26a-hpa-target-steps-u900-r1) | 50.9, 102 / 279 | 102.4, 99 / 282 | 154.5, 103 / 302 | 202.5, 113 / 341 | 301.7, 170 / 533 | 55 s | 579.1 |
| 40 % | [`409d27c-fh40a-hpa-target-steps-u900-r1`](campaign-20261209/409d27c-fh40a-hpa-target-steps-u900-r1) | 50.8, 96 / 275 | 102.9, 97 / 289 | 155.0, 105 / 307 | 201.4, 112 / 343 | 300.7, 178 / 555 | 361 s | 545.7 |
| 60 % | [`409d27c-fh60a-hpa-target-steps-u900-r1`](campaign-20261209/409d27c-fh60a-hpa-target-steps-u900-r1) | 51.5, 98 / 271 | 101.8, 100 / 305 | 153.7, 106 / 331 | 201.6, 112 / 358 | 302.4, 183 / 551 | 946 s | 435.6 |

Each step cell gives requests per second and the p95 of reads / writes in milliseconds.
Every arm passed every step, and the order check found every journal order exactly once in the backend.
At most 3 requests and 3 journeys failed in a step.

- The request rate is the same within 1 % for every arm at every step, so the p95 decides.
- At 26 % the HPA asked for its maximum within a minute even at 150 users: the sign-in of the first users is enough.
- At 40 % the p95 stayed within 3 % of 26 % at every step from 150 to 900 users, with 14.7 and 20.2 ready API pods on average at 150 and 300 users against 19.2 and 22, and 6 % fewer pod-minutes.
- At 60 % the read p95 stayed the same, but the write p95 rose by 8 %, 10 % and 5 % at 300, 450 and 600 users, beyond the noise.
- The trial-max profile then scaled at 40 % (320m of the 800m request).
  After test 3 the request is 700m, so the profile scales at 280m.

### Test 2: node count

Scenario `split-check` with C scaled to the nodes: 870 users on 4 nodes, 1,085 on 5, and 1,300 on 6 (arm 0), with the HPA maximum at the API slots of the nodes (14, 18 and 22).
The 5-node arm counted here is the repeat on a fresh batch, after the PostgreSQL stop described below ended the first one.

| Nodes | Run | Steps (users: req/s, p95 read / write ms) | Highest passed step | Node CPU / PostgreSQL CPU at it |
| --- | --- | --- | --- | --- |
| 4 | [`409d27c-fn5b-hpa-split-check-u1131-r1`](campaign-20261209/409d27c-fn5b-hpa-split-check-u1131-r1) | 696: 229.4, 225 / 816; 870: 272.8, 494 / 1,723; 958: 281.2, 1,103 / 2,857; 1,044: 288.6, 1,780 / 3,657; 1,131: fail, read p95 2,019 | 1,044 | 96.4 % / 56.5 % |
| 5 | [`409d27c-fn5d-hpa-split-check-u1411-r1`](campaign-20261209/409d27c-fn5d-hpa-split-check-u1411-r1) | 868: 288.7, 221 / 713; 1,085: 344.1, 498 / 1,575; 1,194: 362.4, 827 / 2,297; 1,302: 372.4, 1,345 / 2,998; 1,411: 380.0, 1,891 / 3,497 | 1,411 (the last step) | 99.2 % / 76.4 % |
| 6 | [`409d27c-spb4-hpa-split-check-u1690-r1`](campaign-20261209/409d27c-spb4-hpa-split-check-u1690-r1) | 1,040: 342.4, 302 / 943; 1,300: 401.6, 680 / 1,864; 1,431: 414.6, 1,345 / 2,788; 1,560: fail, read p95 2,116 | 1,431 | 87.7 % / 86.0 % |

- Capacity grows with every node: the request rate at the highest passed step rises by 32 % from 4 to 5 nodes and by 9 % from 5 to 6, where PostgreSQL becomes the limit near 1,450 users.
- At 4 and 5 nodes the nodes are the limit, not PostgreSQL.
- At the same load, 1,302 users on 5 nodes against 1,300 on 6, the six nodes serve 7.8 % more requests a second with about half the p95.
- The node count stays at 6, the quota maximum.

### PostgreSQL disk full

PostgreSQL stopped at 16:15:53 UTC, during the 1,302-user step of the first 5-node arm, [`409d27c-fn5c-hpa-split-check-u1411-r1`](campaign-20261209/409d27c-fn5c-hpa-split-check-u1411-r1).
Its 30 GiB data disk was full: a WAL write failed with "No space left on device", the server shut down, and crash recovery could not start without free space.
From that moment the step served 504 and 503 answers, node CPU fell from 91 % to 59 %, and the step failed; the run measures the outage from there on, not the capacity.

- The database had grown to 27 GB with the load runs: 945,099 orders, 434,352 of them on 9 December.
  `workflow_execution` held 15 GB (666,069 rows, almost all of it the JSON context of each workflow run in TOAST), the order tables about 4.8 GB, the cart and payment tables about 3.5 GB, and `publication_intent` 1.6 GB.
  That is about 28 kB for each order; `pg_wal` held 2.0 GB, within `max_wal_size`.
- After a manual snapshot (`b2b-postgres-data-diskfull-202612091645`), the disk grew in place from 30 to 40 GiB with the persistent Terraform root, `resize2fs` grew the file system online, and PostgreSQL recovered and accepted connections at 16:45:08 UTC.
  `postgres_data_disk_gb` now defaults to 40; the four VM disks use the whole 70 GiB allowance.
- The settings were unchanged after the restart, the last order before the stop was kept, and `verify-release.sh` passed with 0 failures.
- The order check of the interrupted run found all 29,153 journal orders in the backend; 12 more backend orders belong to journeys that saw a failure while their order was committed.
- The 5-node arm ran again on a fresh batch, [`409d27c-fn5d-hpa-split-check-u1411-r1`](campaign-20261209/409d27c-fn5d-hpa-split-check-u1411-r1).
