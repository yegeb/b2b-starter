# Calibrated smoke results

These runs calibrate the Locust tasks before the deployed runs of P2.
They ran on 2 December 2026 on a local stack, not on Google Cloud.
They show that the journeys, the fixtures and the outcome check work together.
Their latencies describe a laptop and are not evidence about the deployed system.

## Setup

- Application revision `3a14382` and load test revision `9e43e64`.
- Release images built from the repository `Dockerfile`, with the backend and the storefront in separate containers and a PostgreSQL 16 container.
- The backend ran as one shared process with in-memory events, sessions and locks, as in the [local container preview](../../docs/local-container-preview.md).
- One hostname, `http://localhost:26500`, served by nginx with `local/path-routing.nginx.conf`. The storefront and the Medusa paths shared it, as in the planned Gateway.
- Locust 2.47.0 on Python 3.14.5 on an Apple silicon laptop with 10 cores. Docker Desktop had 10 CPUs.
- Seed 48, mix browse 50, cart 25, approval 15 and quote 10, think time 1 to 3 seconds.
- A new fixture batch for each run, seeded before the run started.

## Runs

| Run ID | Load | Journeys | Outcome check |
| --- | --- | --- | --- |
| [`3a14382-p1cal-calibration-u4-r1`](3a14382-p1cal-calibration-u4-r1) | One user for each journey, three journeys each | 12 of 12 passed, 127 requests, no failed request | Pass: 9 orders, 3 approvals and 3 quotes matched. The backend held 9 orders of the batch buyers, and the journal recorded 9. |
| [`3a14382-p1smoke-smoke-u50-r1`](3a14382-p1smoke-smoke-u50-r1) | 50 users, ramp at 2 users per second, 30 s warm-up, 120 s measurement, 30 s cooldown | 547 of 547 passed, 4,520 requests, no failed request | Pass: 265 orders, 71 approvals and 59 quotes matched. The backend held 265 orders of the batch buyers, and the journal recorded 265. |

Each run directory holds `manifest.json`, `summary.json`, `outcomes.json`, `locust_stats.csv`, `locust_failures.csv` and `generator_cpu.csv`.
The full CSV history, the journey journal and the HTML report stay with the run evidence outside the repository.

In the calibration run, the median journey times were 250 ms for browse, 1.4 s for cart, 1.5 s for approval and 0.9 s for quote.

In the measurement phase of the 50-user run, Locust sent 19.2 requests per second.
It completed 1.2 browse, 0.62 cart, 0.29 approval and 0.26 quote journeys per second.
The actual mix over the whole run was browse 51.6%, cart 24.7%, approval 13.0% and quote 10.8%.
The median journey times were 2.4 s for browse, 37 s for cart, 36 s for approval and 25 s for quote.
The slowest requests were cart writes: `POST /store/carts/{cart}/shipping-methods` had a median of 11 s, and line items and completion had medians of about 5 s.
Product, listing and search reads stayed fast.

## Findings

- **The local backend process was the bottleneck at 50 users.** A repeat of the 50-user load sampled `docker stats` every 4 seconds. The API container used 107% to 160% CPU, the database 21% to 38% and the storefront less than 55%. One Node.js process of Medusa runs its request handling on one thread, so it saturated while the database had spare capacity. P2 should therefore see the effect of more API replicas on the cart writes. The local run gives no evidence about the size of that effect.
- **The slow cart writes were queueing, not a slow step.** One user alone, 20 times in sequence, gave medians of 117 ms for line items, 215 ms for shipping methods (p95 356 ms) and 181 ms for completion. At 50 users all cart writes slowed by a similar factor of about 30 to 50.
- **The generator had spare capacity.** The Locust process used 2.3% of one core on average and at most 3.6% in the 50-user run.
- **A stopping user lost its record.** In an earlier 50-user run, the backend held 240 orders of the batch buyers, but the journal recorded 236. Locust had stopped users in the middle of a journey at the start of the cooldown, after the checkout and before the journal line. `run_load.py` now gives stopping users 60 seconds to finish their journey. The next two 50-user runs matched exactly. Journeys that finish after the end of the cooldown are in `summary.json` and the journal but not in the Locust CSV totals.

## Deployed calibration

The deployed calibration waits for the K4 deployment and the P5 generator.
Repeat both runs against the HTTPS hostname from the generator VM.
Use a new fixture batch, and use the release commit as `--revision`.
Check the P6 telemetry export on the deployed calibration run.
