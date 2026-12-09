# Load test scenarios and pass criteria

This page defines the scenario catalogue and the pass criteria of the final measurement session ([#243](https://github.com/yegeb/b2b-starter/issues/243)).
Issue [#239](https://github.com/yegeb/b2b-starter/issues/239) owns them, as part of [#69](https://github.com/yegeb/b2b-starter/issues/69).
The [Locust README](README.md) describes the journeys, the fixtures and the run records that the scenarios use.

| File | Purpose |
| --- | --- |
| `b2b_load/scenarios.py` | The catalogue: one runnable definition for each scenario |
| `b2b_load/slo.py` | The pass criteria and their thresholds |
| `evaluate_run.py` | Prints PASS, FAIL or INFO for each criterion of a run and writes `slo.json`, and reports the balance of the resources in `balance.json` and `balance.md` |
| `list_scenarios.py` | Prints the catalogue with the duration and cost of each scenario |
| `analysis/compare_runs.py` | Also writes the `pass_criteria` table of all compared runs |
| `analysis/session_report.py` | Writes the tables and figures of a session, with one row for each measured window and the verdict of `evaluate_run.py` (see the [analysis README](analysis/README.md)) |

## Pass criteria

`evaluate_run.py <run dir> [<run dir> ...]` judges each run.
It exits with 1 when a run fails a criterion.
Run `check_outcomes.py` first, because the order criteria read its `outcomes.json`.

| Criterion | Pass condition | Window |
| --- | --- | --- |
| `users_started` | Every planned user started. | The run |
| `request_errors` | Failed HTTP requests are at most 0.1 % of the HTTP requests. A failure is an HTTP 5xx, a timeout, a connection error or a failed business assertion. The detail splits them by kind. | The run, from the first request to the last |
| `journey_failures` | Failed journeys are at most 0.1 % of the finished journeys. A journey that Locust stopped at the end of the run counts as interrupted: the detail reports it, and the order criteria account for its records. | The run |
| `p95_read_ms` | The nearest-rank p95 of the read requests is below 2 s. A read request is a GET (pages, lists, previews) or the listing search `POST /store/search`. | The measured windows |
| `p95_write_ms` | The nearest-rank p95 of the write requests is below 5 s. A write request is any other request, for example the cart, checkout, approval and quote writes. | The measured windows |
| `orders_reconciled` | `check_outcomes.py` passed: every order of the batch buyers has a journal line or an unfinished journey that accounts for it, and every successful journey has its expected records. | After the run |
| `orders_not_duplicated` | The journal records no order twice. | After the run |

The measured window of a staged run is its `measure` phase.
A segmented run measures each segment that it marks as measured, after the settle time of the segment.

### Why these thresholds

The thresholds are the targets of the brief.
The data of 5 December 2026 confirms them, and no change is necessary:

- Without saturation the service time is well below the limits.
  In the local 10-user smoke run `3a14382-p1smoke10b-smoke-u10-r1` (results/), the slowest p95 of one read request was 0.83 s (`GET /{country}/cart`), and of one write request 1.7 s (`POST /store/carts/{cart}/shipping-methods`).
  So 2 s and 5 s leave more than twice the service time for network, queueing and the larger deployed database.
- The two deployed 25-user runs that passed their outcome check (`b9d678a-b1205hpa-hpa-u25-r1`, `d7c4c9c-b1205fix4b-fixed-u25-r1`) pass the error, user and order criteria.
  They fail the latency criteria: read p95 3.9 s and 3.2 s, write p95 15.2 s and 13.8 s.
  In those runs the busiest node ran at 98-106 % of its allocatable CPU ([capacity curve](../docs/project/implementation-plan/08-gke.md)), so the latency is queueing on two saturated e2-standard-2 nodes, not service time.
  A threshold that passed those runs would accept a saturated system, so the evaluator correctly fails them.
- The HPA runs at 50 and 100 users had 269 and 911 HTTP 504 answers from the 30 s backend timeout of the load balancer, and only 626 of 897 and 553 of 1468 journeys passed.
  The 0.1 % limit fails them clearly, and it allows about one failure in a thousand requests for a transient error.

### Scenario criteria

A scenario names the criteria that it adds in `checks`.
The evaluator also runs a criterion when the run directory has its input.

| Check | Criterion | Pass condition |
| --- | --- | --- |
| `stock` | `stock_no_oversell` | The units sold of the stock product are at most its stock. The reserved quantity equals the units sold, the stocked quantity did not change, and no buyer was refused while units were left. `check_outcomes.py` computes it. |
| `async` | `async_effects` | Each order from a cart has one notification receipt and one captured message, each approval request one for each company admin, and each quote send one PDF. None is lost, failed or duplicated. `async_check.py reconcile-load` computes it. |
| `recovery` | `overload_recovery_errors`, `overload_recovery_p95_*` | In the `recovery` segment after an overload, no request fails later than 120 s after the segment starts, requests still end after that time, and the p95 latencies of the rest of the segment meet the limits above. |
| `scale_down` | `scale_down` | After the last segment with users, the HPA wants its minimum, that many API pods are ready, and the node count is back at the count of the first sample, until the end of the run. The detail gives the time to the baseline. |
| `autoscaler` | `autoscaler_reaction` (INFO) | Reports the seconds from the start of the `spike` segment to the first HPA scale-up, to the peak of ready API pods and to the first new node, and the most unschedulable API pods. It fails when the run has no spike phase or no cluster samples around it. |
| `drift` | `soak_p95_drift`, `soak_api_memory_growth` | The p95 of all requests in the last 10 minutes of the measurement is at most 1.5 times the p95 of the first 10 minutes. The memory of one API pod grows by at most 25 %. |

The scale-down, spike and soak criteria read `cluster_samples.jsonl`, so `run_load.py` refuses those scenarios without `--sample-cluster`.
A run without the samples fails these criteria: the evidence is missing, so the run cannot pass them.
The evaluator compares the exact values with each limit and rounds only the reported values.

### Stepped runs

A stepped scenario, such as `capacity`, holds each user count for one step.
Locust judges each step at its end with the criteria above, over the step's measured time.
The first failed step ends the steps, and the run continues with its recovery segment.
The evaluator judges each step again from `requests.csv` and reports the steps in `slo.json`.
Its capacity is the user count of the last step that passed.
A step that the run stopped during its measured window is `INCOMPLETE`: it is not judged and does not count toward the capacity.
Past the capacity, the whole-run error and latency figures are reported as INFO, because the run exceeds its limit on purpose.
A stepped run passes when at least one step passed, the recovery passed and the orders reconcile.

## Catalogue

`run_load.py <fixed|hpa> --scenario <name> --capacity <users>` runs a scenario.
The scenario sets the profile, the mix and the think time, so the run refuses `--users`, `--mix`, `--wait-min`, `--wait-max`, `--spawn-rate`, `--warmup`, `--measure` and `--cooldown`.
The run ID names the scenario, for example `fc4f8db-b1206cap-hpa-capacity-u500-r1`, with the peak user count.
`manifest.json` records the scenario, its capacity, its checks and its segments.

The capacity is the user count of the last passing step of the `capacity` scenario, at the realistic pace of 10-30 s think time.
The other scenarios are relative to it.
Before the capacity run, the catalogue uses an estimate of 240 users: on 5 December two e2-standard-2 nodes served about 10-12 requests per second, trial-maximum sizing has about six times the API CPU, and a realistic user sends about 0.25 requests per second.

The table shows the catalogue at the estimate of 240 users.
Print it for the measured capacity with `python3 loadtest/list_scenarios.py --capacity <users>`.
The overhead is 5 minutes for each run: seeding, the fixture copy, the outcome check and the copy of the run directory.
The cost uses USD 1.50 per hour for the trial-maximum stack.
A stepped scenario shows the time of all its steps, so it is shorter when a step fails.
A `baseline` start needs the HPA baseline: the HPA minimum of API pods on one node, and with API headroom (trial-max) its four placeholder pods ready on a second node.
A `warm` start needs only the HPA and a finished rollout, at any replica and node count (see [Warm start](#warm-start)).

<!-- The table below is the output of: python3 loadtest/list_scenarios.py --markdown -->

| Scenario | Issue | Start | Peak users | Think time (s) | Triggers | Load (min) | With overhead (min) | Cost (USD) | Drop order |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `capacity` | #239 | baseline | 500 | 10-30 | paused | 48.0 | 53.0 | 1.32 | 1 |
| `ceiling` | #316 | warm | 1600 | 10-30 | paused | 75.0 | 80.0 | 2.00 | 1 |
| `split-check` | #335 | warm | 312 | 10-30 | paused | 34.0 | 39.0 | 0.98 | 2 |
| `target-steps` | #335 | baseline | 900 | 10-30 | paused | 27.0 | 32.0 | 0.80 | 3 |
| `overload` | #299 | warm | 360 | 10-30 | paused | 19.0 | 24.0 | 0.60 | 2 |
| `plateau` | #314 | warm | 192 | 10-30 | paused | 12.6 | 17.6 | 0.44 | 4 |
| `spike` | #239 | baseline | 240 | 10-30 | paused | 20.0 | 25.0 | 0.62 | 2 |
| `soak` | #239 | warm | 168 | 10-30 | paused | 35.6 | 40.6 | 1.01 | 3 |
| `mix-read-heavy` | #239 | warm | 168 | 10-30 | paused | 11.6 | 16.6 | 0.41 | 4 |
| `mix-write-heavy` | #239 | warm | 168 | 10-30 | paused | 11.6 | 16.6 | 0.41 | 3 |
| `mix-approval-heavy` | #239 | warm | 168 | 10-30 | paused | 11.6 | 16.6 | 0.41 | 4 |
| `mix-quote-heavy` | #239 | warm | 168 | 10-30 | paused | 11.6 | 16.6 | 0.41 | 4 |
| `async-active` | #239 | warm | 48 | 10-30 | active | 9.2 | 14.2 | 0.35 | 1 |
| `stock` | #239 | warm | 100 | 0-1 | paused | 4.0 | 9.0 | 0.23 | 1 |
| `breakpoint` | #240 | warm | 600 | 10-30 | paused | 36.0 | 41.0 | 1.02 | 1 |
| `stress-database` | #240 | warm | 600 | 10-30 | paused | 28.0 | 33.0 | 0.83 | 2 |
| `stress-storefront` | #240 | warm | 600 | 10-30 | paused | 28.0 | 33.0 | 0.83 | 2 |
| `failures-under-load` | #240 | warm | 144 | 10-30 | paused | 30.5 | 35.5 | 0.89 | 2 |
| `scale-down` | #239 | baseline | 240 | 10-30 | paused | 53.0 | 58.0 | 1.45 | 3 |
| All | | | | | | 506.3 | 601.3 | 15.01 | |

### `capacity`

Steps of 50, 100, 150, 200, 250, 300, 400 and 500 users at the realistic pace, 5 minutes each, at 5 new users per second.
Each step is judged on its last 4 minutes.
The first failing step ends the steps, and a recovery of 6 minutes at 50 users and a cooldown of 2 minutes follow.
Seed a batch with 505 slots.

### `ceiling`

Issue [#316](https://github.com/yegeb/b2b-starter/issues/316).
The capacity run of 6 December passed all its steps up to 500 users, so its capacity is only a lower bound.
This scenario continues past it: a warm-up to 300 users at one new user a second for 7 minutes, not measured, then steps of 500 to 1600 users, 100 users apart, at the realistic pace, 5 minutes each at 5 new users per second.
The warm-up lets the HPA scale out before the first judged step, so the run starts warm and needs no two-node baseline.
Each step is judged on its last 4 minutes with the pass criteria above.
The first failing step ends the steps, and a recovery of 6 minutes at 250 users and a cooldown of 2 minutes follow.
The ceiling run of 8 December passed every step up to 1200 users, so the steps go on to 1600 users (#335).
Seed a batch with 1605 slots, and run it with `--processes 2` (see [Limits](#limits)).

### `split-check`

Issue [#335](https://github.com/yegeb/b2b-starter/issues/335).
A short stepped run that compares two deployments at the same load, one run for each change: a warm-up to half the capacity at two new users per second for 7 minutes, not measured, then steps of 80, 100, 110, 120 and 130 % of the capacity at the realistic pace, 5 minutes each at 5 new users per second, and a cooldown of 2 minutes.
Use the capacity of the last ceiling run, so the steps cover the limit of the deployment before the change and past it.
Each step is judged from 30 seconds after the ramp to it ends, and at most on its last 4 minutes, with the pass criteria above; the first failing step ends the steps.
There is no recovery phase, so the next arm can start warm.
Seed a batch with 1.3 times the capacity plus 5 slots, and run it with `--processes 2` (see [Limits](#limits)).

### `target-steps`

Issue [#335](https://github.com/yegeb/b2b-starter/issues/335).
A stepped run from the HPA baseline that compares HPA targets at the loads where they differ.
On backend `409d27c` an API pod is above every candidate target past about 225 users (26 %) to about 740 users (60 %), so a run that starts warm at the HPA maximum cannot separate the targets.
The run starts from rest with no warm-up, then holds steps of 150, 300, 450, 600 and 900 users at the realistic pace, 5 minutes each at 5 new users per second, and ends with a cooldown of 2 minutes.
Each step is judged from 30 seconds after the ramp to it ends, and at least 60 seconds into the step, with the pass criteria above; the first failing step ends the steps.
Run it once for each target with `--sample-cluster`, so the samples give the API pods of each step and the time to them.
A fixed replica count, or an HPA with its minimum at its maximum, gives the reference with every pod up from the start.
Seed a batch with 905 slots, and run it with `--processes 2` (see [Limits](#limits)).

### `overload`

Issue [#299](https://github.com/yegeb/b2b-starter/issues/299).
Half the capacity for 6 minutes at 10 new users per second (the first 2 minutes not measured), then 1.5 times the capacity at 20 new users per second for 5 minutes, then the recovery of 6 minutes at half the capacity and a cooldown of 2 minutes.
Both loads are steps, so the evaluator reports the overload step as failed and judges the recovery with the `recovery` criteria, as after the failed step of a capacity run.
Seed a batch with 1.5 times the capacity plus 5 slots.

### `plateau`

Issue [#314](https://github.com/yegeb/b2b-starter/issues/314).
The default mix at 80 % of the capacity, reached at 2 new users per second, then 3 minutes of warm-up, 7 measured minutes and 1 minute of cooldown.
Run it once for each HPA CPU target, and start each arm at the HPA minimum of API pods, so every target scales out from the same state.
The target that meets the pass criteria with the fewest API pods in the measured window wins.

### `spike`

A baseline of a quarter of the capacity for 4 minutes, then a jump to the full capacity at 50 new users per second, held for 8 minutes.
The first 2 minutes of the spike are its settle time: the latency criteria start after them, but the error criteria count the whole run.
Then 6 minutes back at the baseline (`recovery`) and a cooldown of 2 minutes.
The `autoscaler_reaction` line gives the reaction time of the HPA (one pod a minute in the default profile, eight in the trial-max profile) and of the cluster autoscaler.

### `soak`

70 % of the capacity for 30 minutes after a warm-up of 3 minutes.
The drift criteria compare the first and the last 10 minutes.
Read the PostgreSQL connections and the other component series from the component telemetry of the run.

### `mix-read-heavy`, `mix-write-heavy`, `mix-approval-heavy`, `mix-quote-heavy`

70 % of the capacity for 7 minutes after a warm-up of 2 minutes, with these mixes:

| Scenario | browse | cart | approval | quote |
| --- | ---: | ---: | ---: | ---: |
| `mix-read-heavy` | 90 | 5 | 3 | 2 |
| `mix-write-heavy` | 10 | 60 | 20 | 10 |
| `mix-approval-heavy` | 20 | 10 | 60 | 10 |
| `mix-quote-heavy` | 20 | 10 | 10 | 60 |

The approver's pending list reads all carts of the company, so the approval-heavy mix also shows how that list grows within one batch.

### `async-active`

The default mix at 20 % of the capacity for 5 minutes after a warm-up of 2 minutes, with the notification and quote document triggers active.
Resume the triggers first (`infra/scripts/function-triggers.sh`) and pass `--async-triggers active`.
Check the project caps first with `python3 loadtest/async_check.py plan`.
At a capacity of 240 users the run has about 700 journeys: about 280 orders from carts, 105 approval requests and 70 quote sends, so about 385 notifications and 70 PDFs.
After the run, wait for the functions, then check every expected effect:

```sh
python3 loadtest/check_outcomes.py --run-dir ~/load/runs/<run id> --fixtures ~/load/fixtures-<batch>.json
python3 loadtest/async_check.py reconcile-load --run-dir ~/load/runs/<run id> \
  --fixtures ~/load/fixtures-<batch>.json
```

`reconcile-load` derives the expected notifications and PDFs from the journal, reads their receipts, messages, statuses and PDFs in the buckets and writes `async_reconciliation.json`.
A quote's order has no cart, so it sends no `order.placed` notification.
A checkout, an approval request or a quote send can commit although its response is lost, and the journal then lacks its order, approval or revision ID.
The journeys mark each such attempt, and `check_outcomes.py` reads the committed records from the backend and lists them in `outcomes.json`.
So run it first: `reconcile-load` then checks their notifications and PDFs too.
Without `outcomes.json`, the report counts those attempts under `unnamed` and fails, because their effects are unchecked.
Run `reconcile-load` again when a job is still missing a few minutes after the run, because Pub/Sub retries a refused push with backoff.

### `stock`

100 buyers start within 2 seconds and order one unit of the same variant again and again for 3 minutes, with 0-1 s think time.
The variant has 50 units and allows no backorder.
Seed the batch with `seed_fixtures.py --slots 105 --stock-units 50`: the seed creates a product of the batch whose variant manages its inventory, at a stock location of the publishable key's sales channel.
The product gets the shipping profile of that location's shipping options, so the region's shipping option serves it.
The `stock` journey records a refusal for missing stock (HTTP 400 `insufficient_inventory` on the line, or a completion with an inventory error) as the expected outcome, not as an error.
`check_outcomes.py` then compares the units sold with the stock and the reservations.

Medusa reserves the inventory under a lock on the inventory item.
Since #257 a completion waits up to 15 seconds for that lock and then answers HTTP 409 with type `conflict`, and the failed completion reserves nothing.
The journeys retry a 409 conflict of the cart completion after a pause of 1 to 2 seconds, at most 5 attempts.
A retried attempt counts as a success under the name `POST /store/carts/{cart}/complete [409 retry]`, and the evaluator reports their number as `retried_requests` (INFO).
The last attempt and any other 409 still fail.
The buyers wait for one lock on purpose, so `stock` reports its p95 latency as INFO instead of judging it.

In the local container preview on 5 December 2026 with #257, the shop sold exactly 50 units, reserved 50 and refused 1385 orders cleanly as sold out.
No request failed, 35 completions were retried after a 409, and the write p95 was 11.6 seconds.
Before #257, 79 of 2759 requests failed with HTTP 500 after the 5-second default lock wait.

### `scale-down`

A quarter of the capacity for 4 minutes, then the capacity for 7 minutes, then 75, 50, 25 and 10 % of it for 3 minutes each, then 30 minutes without users while the sampler runs.
The quarter warms up the API, as in `spike`, so the HPA scales out before the full load arrives.
A jump from the baseline straight to the capacity is a known limit: in the trial-max rehearsal of 6 December, 200 users within 40 s failed 143 of 5475 journeys with 504 answers during the 3.5 minutes that 17 new API pods took to start (#69).
The HPA waits 5 minutes and then removes one pod a minute in the default profile and up to eight in the trial-max profile, and the cluster autoscaler then removes the empty nodes.
The HPA is back at its minimum at most 12 minutes after the load ends in the default profile (8 to 1 pod) and 8 minutes in the trial-max profile (20 to 3 pods), so the 30 idle minutes leave time for the cluster autoscaler.
The scenario runs only in the `hpa` mode, because it measures the return to the HPA minimum.
Every request of the taper must pass, and the cluster must reach the baseline before the run ends.

### `breakpoint`

Issue [#240](https://github.com/yegeb/b2b-starter/issues/240).
Steps of 0.5, 0.75, 1, 1.25, 1.5, 2 and 2.5 times the capacity, 4 minutes each at 5 new users per second, judged on their last 3 minutes.
The steps use the `breaking` limits of `b2b_load/slo.py`, not the SLO: a step breaks when more than 1 % of its requests fail, or its read p95 passes 5 s or its write p95 passes 10 s.
The SLO already fails at the capacity, so these limits find where the system breaks, not where it stops meeting the SLO.
The first broken step ends the steps, and a recovery of 6 minutes at half the capacity and a cooldown of 2 minutes follow.
Seed a batch with 2.5 times the capacity plus 5 slots, and run it with `--sample-cluster` and the data sampler on the workstation (see [Steps that need the operator account](#steps-that-need-the-operator-account)), so the analysis sees every component.

After the run, export the telemetry and run the stress analysis:

```sh
python3 loadtest/check_outcomes.py --run-dir ~/load/runs/<run id> --fixtures ~/load/fixtures-<batch>.json
python3 loadtest/export_telemetry.py --run-dir ~/load/runs/<run id>
python3 loadtest/analyze_stress.py --run-dir ~/load/runs/<run id>
```

`analyze_stress.py` names the first component that saturated and the first that failed, and how (see [Stress analysis](README.md#stress-analysis-p8)).
Its recovery criteria are the `overload_recovery_*` and order criteria of the evaluator, and no pod in a crash loop at the end of the run.

### `stress-database`, `stress-storefront`

Issue [#240](https://github.com/yegeb/b2b-starter/issues/240).
The same steps and limits as `breakpoint` from 0.5 to 2.5 times the capacity (0.5, 1, 1.5, 2 and 2.5), with a mix that loads one component:

| Scenario | browse | cart | approval | quote | Loads |
| --- | ---: | ---: | ---: | ---: | --- |
| `stress-database` | 0 | 60 | 25 | 15 | PostgreSQL and Redis: every journey writes carts, line items, orders, approvals or quotes |
| `stress-storefront` | 100 | 0 | 0 | 0 | The storefront: server-rendered pages, the listing search and product pages |

Run `stress-database` with the data sampler on the workstation (see [Steps that need the operator account](#steps-that-need-the-operator-account)), so the analysis has the PostgreSQL connections, locks and slow queries.

### `failures-under-load`

Issue [#240](https://github.com/yegeb/b2b-starter/issues/240).
60 % of the capacity for 25 minutes after a warm-up of 3 minutes, while `disrupt.py` deletes an API pod, drains a node and rolls out the API.
Start the driver in a second `tmux` window at the same time as `run_load.py`, on the workstation or the generator, with the schedule `delete-pod@420,drain-node@840,rollout@1260`:

```sh
python3 loadtest/disrupt.py --context gke_b2b-starter-48a_us-central1-a_b2b-gke \
  --project b2b-starter-48a --schedule delete-pod@420,drain-node@840,rollout@1260 \
  --record ~/load/runs/<run id>/disruptions.jsonl
```

Run it with `--dry-run` first: it checks the guard and prints each command without changing the cluster (see [Failures under load](README.md#failures-under-load-p8)).
The actions start 7 minutes apart, so each one ends and its errors can stop before the next one.
The error and latency criteria of the run fail by design during the disruptions.
`analyze_stress.py` counts the errors in each disruption window and checks that no request fails later than 2 minutes after each action ended.

### Function burst

Issue [#240](https://github.com/yegeb/b2b-starter/issues/240), building on [#226](https://github.com/yegeb/b2b-starter/issues/226).
This is not a Locust scenario: `async_check.py` sends many notifications and quote PDFs at once and reconciles every side effect.
Resume the triggers first, check the caps with `plan`, then run with a high concurrency:

```sh
python3 loadtest/async_check.py plan --images 0 --quotes 100 --orders 100 --approvals 50 \
  --burst 600 --duplicates 5 --no-replacement --no-invalid --no-pilot
python3 loadtest/async_check.py run --images 0 --quotes 100 --orders 100 --approvals 50 \
  --burst 600 --duplicates 5 --no-replacement --no-invalid --no-pilot --workers 32 \
  --host https://<host> --fixtures ~/load/fixtures-<batch>.json --revision <deployed commit> \
  --out-dir ~/load/runs
python3 loadtest/async_check.py reconcile --run-dir ~/load/runs/<run id>
python3 loadtest/export_telemetry.py --run-dir ~/load/runs/<run id>
python3 loadtest/analyze_stress.py --run-dir ~/load/runs/<run id>
```

The export reads the window from the `started_at` and `ended_at` of the run's `manifest.json`; pass `--end` to extend it over the retries after the run.
The run plans 115 quote PDFs and 765 notifications.
With the ack deadlines of #226, a push that the functions refuse is delivered again, not lost.
The analysis reads the Pub/Sub backlog and the push and function errors from the telemetry, requires the backlog to drain to 0, and takes the lost and duplicated jobs from `reconciliation.json`.
Seed 100 slots for its quotes and orders.

## Warm start

The `fixed` and `hpa` modes check the cluster before the load (see [Scaling mode preflight](README.md#scaling-mode-preflight)).
The `capacity`, `spike` and `scale-down` scenarios measure the reaction from the baseline, so they need the baseline of the HPA minimum of API pods on one node, and with API headroom its ready placeholder pods on a second node.
The other scenarios start warm: the HPA must exist and compute a replica count, and the API rollout must be complete, at any replica and node count.
So they need not wait the 20 to 30 minutes that the cluster takes to scale down after a run.
`manifest.json` records the choice as `cluster_preflight.warm_start`.

A `fixed` run accepts 1 to 20 API replicas, the counts of the trial-maximum profile.
The preflight still refuses the run when the release runs another count.

## One run

1. Seed a fresh batch: `seed_fixtures.py --slots <peak users + 5>`, with `--stock-units 50` for `stock`.
2. Run the scenario on the generator VM in `tmux`, with `--sample-cluster`. Run `sample_cluster.py` on the workstation beside it: it also starts the data sampler, so every run has PostgreSQL and Redis samples (see [Steps that need the operator account](#steps-that-need-the-operator-account)).
3. Run `check_outcomes.py`, and for `async-active` also `async_check.py reconcile-load` with the operator account (see [Steps that need the operator account](#steps-that-need-the-operator-account)).
4. Copy the run directory to the workstation and run `export_telemetry.py` at least 5 minutes after the run.
5. Run `evaluate_run.py` on the run directory. Keep its `slo.json`, `balance.json` and `balance.md` with the run. The balance section names the busiest and the idlest machine of each step (see the [balance report](README.md#balance-report)).
6. Report the session with `analysis/session_report.py`. It gives a row for each measured window, also for each step and segment of a segmented scenario, with the verdict of the evaluator. `analysis/compare_runs.py` compares staged runs by user level and writes the `pass_criteria` table of every run, but its measurement tables leave out segmented runs.

### Steps that need the operator account

The generator VM runs Locust with its own service account, which has no access to the data VMs or the function buckets, and it keeps that least privilege.
Run these steps on the workstation with the operator account instead:

- `sample_data.py`, which opens IAP SSH sessions to the PostgreSQL and Redis VMs. `run_load.py --sample-data` on the generator VM starts no load, because the data sampler gets no sample there. `sample_cluster.py` on the workstation starts the data sampler and stops it at its own end. Start it before the run and stop it after the run. `export_telemetry.py --cluster-samples <file>` then reads `data_samples.jsonl` beside the cluster samples. Without the cluster sampler, run `sample_data.py` alone and pass its file to `export_telemetry.py --data-samples`.
- `async_check.py reconcile-load`, `reconcile` and `run`, which read the notification and PDF buckets. Run them on the copied run directory with the fixture file of the batch.

In the trial-max rehearsal of 6 December, both failed on the generator VM with a permission error (#69).

## Run order of the final session

The order runs the cold-start scenarios when the cluster is at its baseline anyway, so it waits for the baseline only once.
The `scale-down` scenario ends at the baseline, so `spike` follows it directly.
The triggers stay paused until the last scenario, which needs them active.
The times use the estimate of 240 users.
Recompute them with the measured capacity after the first run.

| Order | Scenario or step | Start | Minutes | Cumulative minutes | Cost (USD) |
| ---: | --- | --- | ---: | ---: | ---: |
| 1 | `capacity` | baseline | 53.0 | 53.0 | 1.32 |
| 2 | `stock` | warm | 9.0 | 62.0 | 0.23 |
| 3 | `mix-write-heavy` | warm | 16.6 | 78.6 | 0.42 |
| 4 | `mix-read-heavy` | warm | 16.6 | 95.2 | 0.42 |
| 5 | `mix-approval-heavy` | warm | 16.6 | 111.8 | 0.42 |
| 6 | `mix-quote-heavy` | warm | 16.6 | 128.4 | 0.42 |
| 7 | `soak` | warm | 40.6 | 169.0 | 1.02 |
| 8 | Wait for the HPA baseline | - | 25.0 | 194.0 | 0.62 |
| 9 | `scale-down` | baseline | 58.0 | 252.0 | 1.45 |
| 10 | `spike` | baseline | 25.0 | 277.0 | 0.62 |
| 11 | `breakpoint` | warm | 41.0 | 318.0 | 1.02 |
| 12 | `stress-database` | warm | 33.0 | 351.0 | 0.82 |
| 13 | `stress-storefront` | warm | 33.0 | 384.0 | 0.82 |
| 14 | `failures-under-load` | warm | 35.5 | 419.5 | 0.89 |
| 15 | Resume the function triggers | - | 10.0 | 429.5 | 0.25 |
| 16 | `async-active` | warm | 14.2 | 443.7 | 0.35 |
| 17 | Function burst | - | 20.0 | 463.7 | 0.50 |

The full order takes about 464 minutes (7.7 hours) of trial-maximum sizing and costs about USD 11.59.
The scale-up of the stack before the session and its scale-down after it are not included.
The stress scenarios of [#240](https://github.com/yegeb/b2b-starter/issues/240) follow the SLO scenarios, because they overload the system on purpose.
A stepped stress scenario that breaks early is shorter than the table shows.

If time runs short, drop scenarios in this order, highest drop order first:

1. Drop order 4: `mix-read-heavy`, `mix-approval-heavy` and `mix-quote-heavy` (saves about 50 minutes).
2. Drop order 3: `soak`, `mix-write-heavy` and `scale-down` (saves about 90 minutes). Without `scale-down`, keep the wait for the baseline before `spike`.
3. Drop order 2: `spike`, `stress-database`, `stress-storefront` and `failures-under-load` (saves about 127 minutes).

Do not drop `capacity`, `stock`, `async-active` or `breakpoint`: the other scenarios need the capacity, only these runs test oversell and the async side effects under load, and `breakpoint` finds the first component to fail.

## Limits

- The capacity estimate and the realistic-pace request rate come from the runs of 5 December on smaller nodes. The capacity run replaces the estimate.
- One Locust process uses one CPU core. At the realistic pace 500 users sent about 160 requests a second at up to 57 % of the core of the e2-standard-2 generator (`cf8cd38-balf2-hpa-capacity-u500-r1`), so one process reaches about 70 % of its core at 600 to 700 users. `run_load.py --processes N` runs a Locust master and N local worker processes and merges their records after the run (`b2b_load/workers.py`); `generator_cpu.csv` then holds the busiest worker process. Check the generator CPU in each run.
- The evaluator judges a run after it ends. Only a stepped run judges its steps during the run.
- The stock journey depends on the Medusa refusal for missing stock. The unit tests cover both refusal forms. Check the first `stock` run for failures in the other steps of the journey.
