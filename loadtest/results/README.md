# Load test results

This directory holds the calibrated smoke results of P1, the [async check of P3](#async-check-p3) the [deployed P2 runs of 5 December 2026](#deployed-p2-runs-5-december-2026) and the [final P2 session of 6 December 2026](#final-p2-session-6-december-2026).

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
