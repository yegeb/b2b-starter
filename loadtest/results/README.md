# Calibrated smoke results

These runs calibrate the Locust tasks before the deployed runs of P2.
They ran on 2 December 2026 on a local stack, not on Google Cloud.
They show that the journeys, the fixtures, the run records and the outcome check work together.
Their latencies describe a shared laptop and are not evidence about the deployed system.

## Setup

- Application revision `3a14382` and load test revision `4d8c4a4`.
- Release images built from the repository `Dockerfile`, with the backend and the storefront in separate containers and a PostgreSQL 16 container.
- The backend ran as one shared process with in-memory events, sessions and locks, as in the [local container preview](../../docs/local-container-preview.md).
- No notification or quote document function ran, so each run records `async_triggers: absent`.
- One hostname, `http://localhost:26500`, served by nginx with `local/path-routing.nginx.conf`. The storefront and the Medusa paths shared it, as in the planned Gateway.
- Locust 2.47.0 on Python 3.14.5 on an Apple silicon laptop with 10 cores. Docker Desktop had 10 CPUs.
- Seed 48, mix browse 50, cart 25, approval 15 and quote 10, think time 1 to 3 seconds, stop timeout 60 s.
- A new fixture batch for each run, seeded before the run started.
- The smoke runs ramp at 2 users per second, warm up for 30 s, measure for 120 s and cool down for 30 s.

## Runs

Each run directory holds `manifest.json`, `summary.json`, `outcomes.json`, `locust_stats.csv`, `locust_failures.csv` and `generator_cpu.csv`.
The full CSV history, `requests.csv`, the journey journal and the HTML report stay with the run evidence outside the repository.

| Run ID | Users | Journeys | Outcome check |
| --- | ---: | --- | --- |
| [`3a14382-p1cal3-calibration-u4-r1`](3a14382-p1cal3-calibration-u4-r1) | 4, one for each journey, three journeys each | 12 of 12 passed, 0 interrupted | Pass. 9 orders, 3 approvals and 3 quotes matched. 9 orders in the backend, 9 in the journal. |
| [`3a14382-p1smoke10b-smoke-u10-r1`](3a14382-p1smoke10b-smoke-u10-r1) | 10 | 430 of 430 passed, 0 interrupted | Pass. 212 orders, 56 approvals and 45 quotes matched. 212 orders in the backend, 212 in the journal. |
| [`3a14382-p1smoke50b-smoke-u50-r1`](3a14382-p1smoke50b-smoke-u50-r1) | 50 | 602 of 602 passed, 0 interrupted | Pass. 291 orders, 84 approvals and 52 quotes matched. 291 orders in the backend, 291 in the journal. |

In every run all planned users started, Locust exited with 0 and no request failed.

### Measurement phase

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

### Whole run

These figures cover the whole run, from the ramp to the end of the cooldown.

| | Calibration | 10 users | 50 users |
| --- | --- | --- | --- |
| Actual mix: browse, cart, approval, quote | 25, 25, 25, 25 % | 50.7, 25.8, 13.0, 10.5 % | 51.7, 25.7, 14.0, 8.6 % |
| Orders and quote sends | 9 and 3 | 212 and 45 | 291 and 52 |
| Generator CPU, mean and maximum of one core | 1.4 % and 1.6 % | 2.1 % and 2.8 % | 2.5 % and 3.3 % |

In the calibration run, the journey medians were 0.24 s for browse, 1.2 s for cart, 0.74 s for approval and 0.88 s for quote.

## Findings

- **The local backend process was the bottleneck at 50 users.** During an earlier 50-user run at revision `9e43e64`, `docker stats` every 4 seconds showed the API container at 107% to 160% CPU, the database at 21% to 38% and the storefront below 55%. Medusa handles requests on one Node.js thread, so the process saturated while the database had spare capacity. More API replicas should therefore change the cart writes in P2. The local runs give no evidence about the size of that change.
- **The slow cart writes were queueing, not a slow step.** One user alone ran the cart journey 20 times in sequence. In the morning the medians were 117 ms for line items, 215 ms for shipping methods (p95 356 ms) and 181 ms for completion. At 50 users all cart writes slowed by a similar factor of about 30 to 50.
- **The local results depend on the load of the laptop.** The 50-user run gave 19.2 requests per second in the morning at revision `9e43e64`, 9.7 in the afternoon at `2f0ba01` and 19.2 again in the evening at `4d8c4a4`. In the afternoon the single-user medians were also about 35% higher than in the morning: 162 ms for line items, 288 ms for shipping methods and 225 ms for completion. The host load average was 8 then, and a file event process of the operating system alone used 1.7 cores. During the evening runs the load average was 3.8 to 6.7. The load test changes between these revisions do not add requests. So do not compare local runs from different times.
- **The generator had spare capacity.** The Locust process used at most 3.3% of one core in every run.
- **The outcome check finds lost records.** At revision `9e43e64`, a 50-user run left 4 orders without a journal line, because Locust stopped users in the middle of a journey when the cooldown started. Now a stopping user gets the stop timeout to finish, and a user that Locust still stops writes its journal line as `interrupted` with the IDs it has. A forced test with a stop timeout of 0 s gave 12 interrupted journeys, and the check attributed their 4 orders to them and passed.
- **The runs create many async side effects.** The [Side effects](../README.md#side-effects) section of the load test README projects them for the P2 matrix. They exceed the project caps unless the triggers of the notification and quote document functions are paused during P2.

## Deployed calibration

The deployed calibration waits for the K4 deployment and the P5 generator.
P5 uses one HTTPS hostname with path routing, as here.
Repeat the calibration and a smoke run against that hostname from the generator VM.
Use a new fixture batch, the release commit as `--revision` and the actual trigger state as `--async-triggers`.
Check the P6 telemetry export on the deployed calibration run.
