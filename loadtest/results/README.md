# Calibrated smoke results

These runs calibrate the Locust tasks before the deployed runs of P2.
They ran on 2 December 2026 on a local stack, not on Google Cloud.
They show that the journeys, the fixtures, the run records and the outcome check work together.
Their latencies describe a shared laptop and are not evidence about the deployed system.

## Setup

- Application revision `3a14382` and load test revision `2f0ba01`.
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
| [`3a14382-p1cal2-calibration-u4-r1`](3a14382-p1cal2-calibration-u4-r1) | 4, one for each journey, three journeys each | 12 of 12 passed, 0 interrupted | Pass. 9 orders, 3 approvals and 3 quotes matched. 9 orders in the backend, 9 in the journal. |
| [`3a14382-p1smoke10-smoke-u10-r1`](3a14382-p1smoke10-smoke-u10-r1) | 10 | 427 of 427 passed, 0 interrupted | Pass. 209 orders, 54 approvals and 44 quotes matched. 209 orders in the backend, 209 in the journal. |
| [`3a14382-p1smoke50-smoke-u50-r1`](3a14382-p1smoke50-smoke-u50-r1) | 50 | 331 of 331 passed, 0 interrupted | Pass. 167 orders, 43 approvals and 28 quotes matched. 167 orders in the backend, 167 in the journal. |

In every run all planned users started, Locust exited with 0 and no request failed.

### Measurement phase

These figures come from `measure_stats` in `summary.json`, so they cover only the 120 s measurement phase.

| | 10 users | 50 users |
| --- | ---: | ---: |
| Requests per second | 18.9 | 9.7 |
| Completed journeys per second: browse, cart, approval, quote | 1.40, 0.65, 0.38, 0.29 | 0.70, 0.52, 0.19, 0.08 |
| Journey median (p95), browse | 0.31 s (0.53 s) | 3.4 s (6.4 s) |
| Journey median (p95), cart | 3.2 s (5.0 s) | 45 s (83 s) |
| Journey median (p95), approval | 3.5 s (5.4 s) | 46 s (83 s) |
| Journey median (p95), quote | 2.8 s (4.1 s) | 35 s (67 s) |
| `POST /store/carts/{cart}/shipping-methods` median (p95) | 0.78 s (1.7 s) | 18.8 s (40 s) |
| `POST /store/carts/{cart}/line-items` median (p95) | 0.45 s (0.82 s) | 7.7 s (27 s) |
| `POST /store/carts/{cart}/complete` median (p95) | 0.54 s (1.0 s) | 6.4 s (20 s) |

The 50-user phase has 10 quote and 23 approval journeys, so their p95 values rest on few samples.

### Whole run

These figures cover the whole run, from the ramp to the end of the cooldown.

| | Calibration | 10 users | 50 users |
| --- | --- | --- | --- |
| Actual mix: browse, cart, approval, quote | 25, 25, 25, 25 % | 51.1, 26.0, 12.6, 10.3 % | 49.5, 29.0, 13.0, 8.5 % |
| Orders and quote sends | 9 and 3 | 209 and 44 | 167 and 28 |
| Generator CPU, mean and maximum of one core | 1.6 % and 1.6 % | 2.2 % and 3.1 % | 1.9 % and 2.8 % |

In the calibration run, the journey medians were 0.17 s for browse, 1.1 s for cart, 0.86 s for approval and 0.96 s for quote.

## Findings

- **The local backend process was the bottleneck at 50 users.** During an earlier 50-user run at revision `9e43e64`, `docker stats` every 4 seconds showed the API container at 107% to 160% CPU, the database at 21% to 38% and the storefront below 55%. Medusa handles requests on one Node.js thread, so the process saturated while the database had spare capacity. More API replicas should therefore change the cart writes in P2. The local runs give no evidence about the size of that change.
- **The slow cart writes were queueing, not a slow step.** One user alone ran the cart journey 20 times in sequence. In the morning the medians were 117 ms for line items, 215 ms for shipping methods (p95 356 ms) and 181 ms for completion. At 50 users all cart writes slowed by a similar factor of about 30 to 50.
- **The local results depend on the load of the laptop.** The same 50-user run gave 19.2 requests per second in the morning at revision `9e43e64` and 9.7 in the afternoon at `2f0ba01`. In the afternoon the single-user medians were also about 35% higher: 162 ms for line items, 288 ms for shipping methods and 225 ms for completion. The host load average was 8, and a file event process of the operating system alone used 1.7 cores. The load test changes between the two revisions do not add requests. So do not compare local runs from different times.
- **The generator had spare capacity.** The Locust process used less than 3.2% of one core in every run.
- **The outcome check finds lost records.** At revision `9e43e64`, a 50-user run left 4 orders without a journal line, because Locust stopped users in the middle of a journey when the cooldown started. Now a stopping user gets the stop timeout to finish, and a user that Locust still stops writes its journal line as `interrupted` with the IDs it has. A forced test with a stop timeout of 0 s gave 12 interrupted journeys, and the check attributed their 4 orders to them and passed.
- **The runs create many async side effects.** The [Side effects](../README.md#side-effects) section of the load test README projects them for the P2 matrix. They exceed the project caps unless the triggers of the notification and quote document functions are paused during P2.

## Deployed calibration

The deployed calibration waits for the K4 deployment and the P5 generator.
P5 uses one HTTPS hostname with path routing, as here.
Repeat the calibration and a smoke run against that hostname from the generator VM.
Use a new fixture batch, the release commit as `--revision` and the actual trigger state as `--async-triggers`.
Check the P6 telemetry export on the deployed calibration run.
