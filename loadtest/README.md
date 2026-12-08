# Locust load tests

This directory holds the versioned Locust tasks of CMPE 48A task P1 ([issue 68](https://github.com/yegeb/b2b-starter/issues/68)).
The [evaluation brief](../docs/project/implementation-plan/09-evaluation.md) defines the experiment.
The tasks model a visitor, buyers, a company approver and merchants with separate credentials.
They send the same HTTPS requests that the storefront server and the browser send.

| File | Purpose |
| --- | --- |
| `requirements.in`, `requirements.txt` | The pinned Locust version, and all dependencies with hashes |
| `seed_fixtures.py` | Creates one synthetic fixture batch through the Admin and Store APIs |
| `locustfile.py` | The virtual user, the journey mix, the staged load profile and the run records |
| `b2b_load/` | Journeys, request helpers and run parameters |
| `run_load.py` | Runs one calibration or measurement and records its parameters |
| `check_outcomes.py` | Compares the journeys of a run with the records in the backend |
| `evaluate_run.py` | Judges a run against the pass criteria and writes `slo.json` (see [Scenarios](SCENARIOS.md)), and reports the balance of the resources in `balance.json` and `balance.md` (see [Balance report](#balance-report)) |
| `list_scenarios.py` | Prints the scenario catalogue with the duration and cost of each scenario |
| `SCENARIOS.md` | The pass criteria, the scenario catalogue and the run order of the final session |
| `sample_cluster.py` | Samples the HPA, Deployment, pod and node status during a run (P6), and starts `sample_data.py` beside it |
| `export_telemetry.py` | Writes the VM and cluster telemetry of a run as CSV series (P6) |
| `sample_data.py` | Samples PostgreSQL and Redis on their VMs during a run, through IAP SSH (P8) |
| `disrupt.py` | Deletes an API pod, drains a node or rolls out the API during a run, behind a cluster guard (P8) |
| `analyze_stress.py` | Names the first component to saturate or fail, and checks the recovery (P8) |
| `async_check.py` | Runs the bounded async and retry check of the three functions and reconciles their side effects (P3) |
| `telemetry_targets.json` | The project, cluster, Deployment, VM and function names that the telemetry reads |
| `local/path-routing.nginx.conf` | A local stand-in for the one-hostname HTTPS entry point |
| `results/` | The calibrated smoke results of P1 and the async check results of P3 |
| `tests/` | Unit tests of the run parameters, the request helpers, the journey assertions, the telemetry export, the pass criteria, the balance report, the scenarios, the data probes, the failure driver and the stress analysis |

## Install

Use Python 3.11 or later.
Locust is pinned to 2.47.0.
The [P5 generator VM](../infra/terraform/session/locust.md) installs the same file.

```sh
python3 -m venv ~/locust-venv
~/locust-venv/bin/python -m pip install --require-hashes -r loadtest/requirements.txt
```

The seed and check scripts use only the standard library.
The analysis tests need matplotlib, so run the unit tests in a virtual environment with the analysis dependencies:

```sh
python3 -m venv ~/analysis-venv
~/analysis-venv/bin/python -m pip install --require-hashes -r loadtest/analysis/requirements.txt
~/analysis-venv/bin/python -m unittest discover -s loadtest/tests
```

The pull request checks run them too.
Lint with ruff 0.14: `ruff check loadtest` and `ruff format --check loadtest` read `loadtest/ruff.toml`.

## Target

The deployment uses one HTTPS hostname with path routing.
The shop serves `/` and Medusa serves `/store`, `/admin`, `/auth`, `/app`, `/static` and `/health`.
Give that URL to `--host`.
If Medusa has its own hostname, also give `--api-url` with the Medusa URL.
Keep the generator location and the entry point the same in all compared runs.

## Fixtures

The tasks need the catalog that the migration seed creates:

- a region that contains Denmark (`dk`) and a published variant `WEBCAM-BLACK` that does not manage inventory;
- a product whose title contains `webcam`, for the search step;
- a shipping option for the region and the system payment provider `pp_system_default`;
- an Admin user that the seed script signs in as.

The seed script creates one fixture batch.
Each slot of the batch has a company without approvals with one buyer, and a company that requires company-admin approval with one buyer and one approver.
The batch also has merchant Admin users, created through Admin invites.
The script generates every password at run time and writes the batch to the output file with mode 0600.
Keep that file outside the repository and delete it after the evaluation.
The script reads the Admin credentials from the environment and never writes or prints them.

```sh
LOAD_ADMIN_EMAIL=<admin email> LOAD_ADMIN_PASSWORD=<admin password> \
python3 loadtest/seed_fixtures.py --api-url https://<host> \
  --slots 100 --merchants 4 --batch b20261205a --output ~/load/fixtures-b20261205a.json
```

Seed at least as many slots as the peak user count.
Seed a new batch for each measured run, before the run starts.
The approver's list of pending approvals reads every cart of the company, so a company that collects carts over several runs makes later runs slower.
A new batch also keeps the outcome check exact.
In the local stack, seeding 60 slots took about 10 seconds.

`--stock-units N` also creates a product of the batch for the `stock` scenario.
Its variant manages its inventory, allows no backorder and has `N` units at the stock location of the publishable key's sales channel.
The fixture file records it under `stock`.

## Journeys and expected outcomes

Each virtual user claims one slot when it starts, and no other user receives that slot.
It signs in the two buyers, the approver and one merchant of its slot.
Every journey acts on the records of its own slot and on the records that it creates.
The approver selects the request of its own cart from its company list, and the merchant opens the quote by the ID that the buyer received.
So concurrent approvers and merchants never act on the records of another user.

A journey succeeds only when its last business assertion passes.
A page that returns HTTP 200 with the Next.js error boundary is a failure.
A cart completion that returns HTTP 200 with type `cart` and an error is a failure.

| Journey | Actor and steps | Expected outcome |
| --- | --- | --- |
| `browse` | Visitor. Opens the home page and the product listing, runs the listing search `POST /store/search` for `webcam`, opens the server-rendered search results and opens a random product page. | Each page renders without the error boundary. The search hits include the webcam product. The search page links to it. The product page shows the product title. |
| `cart` | Buyer of the company without approvals. Creates a cart for the company, adds 1 to 3 webcams, opens the cart page with the buyer's cookies, selects the first shipping option, creates the payment session and completes the cart. | The cart holds one line with the chosen quantity. The cart page shows the product. The completion returns an order with that quantity and the cart total. |
| `approval` | Buyer and approver of the company that requires approval. The buyer fills a cart and requests approval. The approver lists the pending approvals of the company, finds the request of that cart and approves it. The buyer then completes the checkout. | The approver's pending list contains the request. The approval becomes `approved`. The completion returns an order as in `cart`. |
| `quote` | Buyer of the company without approvals and a merchant. The buyer fills a cart and requests a quote. The merchant opens the quote preview, sets the unit price to 80% of the list price, reads the new edit version and sends the quote. The buyer reads the quote and its preview and accepts it. | The quote moves from `pending_merchant` to `pending_customer` to `accepted`. The buyer's preview shows the merchant's price. The draft order becomes an order. |

`check_outcomes.py` checks these outcomes again in the backend after the run.
It reads every order of every buyer of the batch.
Each order must have a journal line, or belong to a journey that did not finish after it sent the cart completion or the quote acceptance.
A journey records the cart before the completion call and the draft order before the acceptance call, so an order whose response was lost still has an owner.
The check also fails when Locust exited with a nonzero code, when fewer users started than planned, when the journal is empty, when a journey of the mix never succeeded, or when the journal counts differ from `summary.json`.

## Mix, seed and timing

The default mix of journeys is browse 50%, cart 25%, approval 15% and quote 10%, as the brief proposes.
Each user picks its journeys with a generator seeded with `--seed` (default 48) and its slot number.
The products and quantities come from a second generator with the same inputs, so a journey that fails early does not change the later picks.
The same seed, batch size and user count repeat the same sequence of journeys for each user.
Each user waits a think time of 1 to 3 seconds between journeys.
The workload is closed: each user waits for its responses, so the request rate falls when latency rises, and the same user count sends more requests to a faster deployment.
Compare throughput and latency together.
Request counts differ from journey counts, because each journey sends a different number of requests.
`summary.json` records the actual mix of each run.

A measured run ramps at `--spawn-rate` users per second (default 2), warms up for `--warmup` seconds (default 120) and measures for `--measure` seconds (default 300).
It then stops all users and keeps sampling for `--cooldown` seconds (default 120), so the deployment can return to its baseline.
The cooldown starts with the journeys that are still running: each user finishes its current journey before it stops, for at most `--stop-timeout` seconds (default 60).
Locust then stops the user, and the journal records the journey as `interrupted` with the record IDs that it has.
A calibration run starts one user per journey and runs `--iterations` journeys for each user.

A user signs in its four accounts when it starts and retries each sign-in up to four times.
If a sign-in still fails, the user does not start, and Locust does not replace it.
`summary.json` counts the users that started and the users that failed to start, and the outcome check rejects a run with fewer users than planned.

## Run

```sh
# Calibration: one user for each journey.
python loadtest/run_load.py calibration --async-triggers active --host https://<host> \
  --fixtures ~/load/fixtures-b20261205a.json --revision <deployed commit> --out-dir ~/load/runs

# Measured run of the HPA configuration, with the function triggers paused.
python loadtest/run_load.py hpa --users 25 --repeat 1 --async-triggers paused --host https://<host> \
  --fixtures ~/load/fixtures-b20261205b.json --revision <deployed commit> --out-dir ~/load/runs

# Measured run of the fixed configuration with four API replicas.
python loadtest/run_load.py fixed --api-replicas 4 --users 25 --repeat 1 --async-triggers paused \
  --host https://<host> --fixtures ~/load/fixtures-b20261205b.json --revision <deployed commit> \
  --out-dir ~/load/runs

# Outcome check after each run.
python3 loadtest/check_outcomes.py --run-dir ~/load/runs/<run id> \
  --fixtures ~/load/fixtures-b20261205b.json
```

After a large run, add `--workers 8` to check orders with eight concurrent reads.
Run the outcome check after Locust stops to keep its reads out of the measured traffic.

Use the Python of the Locust virtual environment for `run_load.py`.
The run ID contains the application revision, the fixture batch, the mode, the user count and the repeat number, for example `3a14382-b20261205b-hpa-u25-r1`.
The modes are `calibration`, `smoke`, `fixed` and `hpa`.
`--async-triggers` records the state of the notification and quote document function triggers: `paused`, `active` or `absent`.
The `fixed` and `hpa` modes refuse `active` (see [Side effects](#side-effects)), except in the `async-active` scenario, which needs it.
A `fixed` run needs `--api-replicas`, the API replica count of the fixed release, from 1 to 20: 4 for the main P2 arm, 1 for the optional arm, and up to 20 for the trial-maximum profile.
It has no default, and the other modes refuse it.
`--scenario <name> --capacity <users>` runs a scenario of the [catalogue](SCENARIOS.md) in the `fixed` or `hpa` mode.
The scenario sets the load profile, the mix and the think time, so the run refuses the options that set them.
The run ID then names the scenario after the mode, for example `3a14382-b20261206a-hpa-soak-u168-r1`.
The `fixed` and `hpa` modes check the cluster first (see [Scaling mode preflight](#scaling-mode-preflight)).
Locust checks the TLS certificate of the host.
Use `--insecure-tls` only for a local stack with a self-signed certificate.
The script refuses an existing run directory.
One Locust process uses one CPU core, and it reaches about 70 % of its core at 600 to 700 realistic users.
`--processes N` runs a Locust master and N local worker processes, for example one for each vCPU of the generator.
The master runs the load shape and judges the steps with the request samples that the workers send it once a second.
Each worker numbers its users `i`, `i + N`, `i + 2N`, ..., so the users of different workers get different fixture slots, and a run needs `N - 1` slots more than its users.
Each worker writes its own `journeys-w<i>.jsonl`, `requests-w<i>.csv`, `generator_cpu-w<i>.csv` and `worker-w<i>.json`.
After Locust exits, the script merges them into the files below (`b2b_load/workers.py`) and records the merge in `manifest.json` as `worker_merge`.
The worker CPU files and summary parts stay, and `generator_cpu-master.csv` holds the CPU of the master.
The locustfile refuses workers that `run_load.py` did not start, and a calibration run uses one process.

Each run directory holds these files:

| File | Content |
| --- | --- |
| `manifest.json` | Run ID, application and load test revisions, batch, host, users, phases, seed, mix, think time, stop timeout, async trigger state, the fixed API replica count and the [scaling mode preflight](#scaling-mode-preflight), TLS check, Locust and Python versions, start and end times in UTC and the Locust exit code |
| `locust_stats.csv`, `locust_failures.csv`, `locust_exceptions.csv` | Totals for each request and journey |
| `locust_stats_history.csv` | Rows every second for each request name and journey, with the Unix timestamp and the user count |
| `requests.csv` | Every request and journey sample: Unix timestamp of its end, type, name, response time in ms and result |
| `journeys.jsonl` | One line for each journey, also an interrupted one: start time in UTC, duration, slot, result, failed step and record IDs |
| `summary.json` | Started and failed users, journey counts by result, the actual mix, failures by step, orders and quote sends, the phase boundaries in UTC, the latency of each request name and journey in the measurement phase and the generator CPU |
| `generator_cpu.csv` | CPU use of the Locust process and of the generator host, every 5 seconds. With `--processes`, the busiest worker process and the highest host value of each 5 seconds |
| `report.html` | The Locust HTML report |
| `outcomes.json` | The result of `check_outcomes.py` |
| `cluster_samples.jsonl`, `cluster_sampler.log` | With `--sample-cluster`: the cluster status every 5 seconds (see [Telemetry](#telemetry)) |
| `data_samples.jsonl`, `data_sampler.log` | With `--sample-data`: the PostgreSQL and Redis status every 5 seconds (see [Stress analysis](#stress-analysis-p8)) |
| `telemetry/` | The output of `export_telemetry.py` |

Locust names each request by its route template, for example `/store/carts/{cart}/line-items`.
It also records each journey as a request of type `JOURNEY`, so the CSV files give completed journeys per second and journey latency.
To compare runs, use only the samples of the `measure` phase.
`summary.json` holds `measure_stats`: the count, failures, median, p95, p99 and maximum of each request name and journey over exactly that phase.
A sample belongs to the phase in which it ended, so a long journey that ended just inside the phase counts with its full duration.
`requests.csv` holds every request and journey sample with the Unix timestamp of its end, so other windows can be computed again.
Do not compute phase percentiles from `locust_stats_history.csv`: its totals are cumulative from the start, and its percentile columns cover a sliding window of about ten seconds.
Use the history for time series, such as requests per second and the user count, aligned with the P6 telemetry.
Use the [P2 analysis script](analysis/README.md) to generate comparison figures and measurement tables.
Read the generator CPU before the results: a Locust process near 100% of one core no longer keeps the request rate.

### Scaling mode preflight

The cluster, not the argument, decides the scaling mode: a release without `B2B_API_SCALING=fixed` applies the HPA again ([K5](../docs/project/implementation-plan/08-gke.md)).
Before a `fixed` or `hpa` run, `run_load.py` gets the cluster credentials as `infra/scripts/lib.sh` does (`gcloud container clusters get-credentials --dns-endpoint`, with the cluster in `telemetry_targets.json`).
It then reads the nodes, the HPA and the Deployments of the namespace with one read-only kubectl request and checks the start state of the mode:

| Mode | Start state |
| --- | --- |
| `hpa` | The HPA `api` exists, scales the Deployment `api` and reads its CPU use (`ScalingActive=True`). The API runs the HPA minimum replica count, all updated and ready, on one node. With API headroom (`api-headroom.yaml`, trial-max), all its placeholder pods are ready and the cluster has one more node. This is the baseline that `infra/scripts/k5-ramp.sh` waits for. |
| `fixed` | No HPA `api` exists. The API runs the `--api-replicas` count, all updated and ready. The node count is only recorded: four fixed pods need two nodes. |

In both modes no API pod may be terminating, and the Deployment status must be from its current generation.
A scenario without a cold start runs `hpa` warm: the HPA must exist and the API rollout must be complete, at any replica and node count (see [Warm start](SCENARIOS.md#warm-start)).
When the cluster differs, the script prints each difference, starts no load and creates no run directory, so the run ID stays free.
Wait or release again, then repeat the command.
A switch from four fixed pods to the HPA took about 18 to 20 minutes to reach the one-node baseline under the earlier `BALANCED` autoscaling profile ([K5 ramp](../docs/project/implementation-plan/08-gke.md)). With `OPTIMIZE_UTILIZATION` the cluster left its second node about 3 to 4 minutes after the HPA reached one pod ([#211](https://github.com/yegeb/b2b-starter/issues/211)).
`--skip-credentials` uses the current kubectl context instead of gcloud.
`manifest.json` records the check as `cluster_preflight`: the expected and the observed HPA, API replica counts and node count, the kubectl context and the check time.
The `calibration` and `smoke` modes do not read the cluster.

## Telemetry

Task P6 ([issue 127](https://github.com/yegeb/b2b-starter/issues/127)) adds the VM and cluster telemetry of each run.
The export writes one CSV file of series on the grid of the Locust history, so the P2 charts can pair the Locust series with the replica counts, CPU and memory.

### Sources

| Source | Series | Resolution |
| --- | --- | --- |
| Cluster API, through `sample_cluster.py` | Desired and current API replicas, the HPA CPU utilization, the specified and ready replicas of each Deployment, the pending pods of the cluster and of each Deployment in the namespace, split into unschedulable pods and pods that are starting, the nodes and the ready nodes, the CPU and memory of each Deployment from the metrics API, and for each Deployment its pods, the pods whose readiness probe fails, the pods in a crash loop, the container restarts and the containers killed out of memory since the first sample (counted for each pod, so a restart counts also when another pod goes away), and the sum of the memory limits and CPU requests. Each sample also records the machine type, allocatable CPU and memory of each node, and the node and address of each pod of the namespace (`placement`). | One sample every 5 s. A status value stays valid for 10 s. A metrics API value covers its measurement window, about 15 s, and 10 s after it. |
| Cloud Monitoring, GKE system metrics | CPU and memory of each Deployment, node count, node CPU and memory, and the highest CPU and memory use of a node as a percentage of its allocatable capacity. In `telemetry_entities.csv`: the CPU, allocatable CPU and memory of each node, and the CPU of each pod with its node. | 60 s |
| Cloud Monitoring, Cloud Logging entry counts | In `telemetry_entities.csv`: the requests of each API pod, from the access log lines of the pod (see [Requests of each API pod](#requests-of-each-api-pod)) | 60 s |
| Cloud Monitoring, Compute Engine and the G4 Ops Agent | CPU of the PostgreSQL, Redis and generator VMs, and the memory of the PostgreSQL and Redis VMs. In `telemetry_report.json` (`machines`): the machine type and the reserved vCPU of each VM and node during the window. | 60 s |
| Cloud Monitoring, Cloud Run | Active instances, idle instances and billable instance time of each function, and the responses of each function that are not 2xx | 60 s |
| Cloud Monitoring, load balancer | Requests, 5xx responses, 504 responses (backend timeouts) and the p95 total latency of the API and the storefront backend services | 60 s |
| Cloud Monitoring, Pub/Sub | Undelivered messages, the age of the oldest unacknowledged message and the push responses that are not acknowledgements, for the Eventarc subscription of each function | 60 s |
| Cloud Monitoring, Cloud NAT | The highest port use of a VM, the allocated ports and the connections dropped for lack of ports | 60 s |
| `data_samples.jsonl` of the run, through `sample_data.py` | PostgreSQL: connections and their percentage of `max_connections`, active and idle-in-transaction sessions, lock waits, ungranted locks, queries that run longer than 1 s, the longest query, deadlocks, commits and rollbacks. In `telemetry_entities.csv`: the connections, active, idle-in-transaction and busy connections of each client process. Redis: PING time, memory and its percentage of `maxmemory`, CPU, clients, blocked clients, rejected connections, operations per second, evictions and the slow log length | One sample every 5 s, valid for 10 s |
| `generator_cpu.csv` of the run | CPU of the Locust process and of the generator host | 5 s |
| `locust_stats_history.csv` of the run | User count, requests per second and failures per second | 1 s |

The cluster API keeps no history, so the sampler must run during the run.
The GKE system metrics keep about six weeks of history, so an export of an older run can read its nodes and pods later.
Compute Engine does not report the memory of a VM without an agent, so the VM memory series need the Ops Agent of task G4.
The generator VM has no Ops Agent, so its memory is not in the export.
The export only reads.
It does not enable log exports, VPC Flow Logs or Managed Service for Prometheus (PDF §3.4).

`telemetry_targets.json` names the project, the cluster, the namespace, the Deployments, the HPA, the VMs and the functions.
The cluster name and zone come from the cluster credentials of the foundation work, and the VM names from the PostgreSQL and Redis VMs.
The namespace `b2b` and the Deployment names `api` and `worker` match the namespace and the workload service accounts of the foundation Terraform.
The function service names `b2b-notification`, `b2b-quote-document` and `b2b-image` match the [functions Terraform root](../infra/terraform/functions/README.md).
The generator VM is `b2b-locust` ([P5](../infra/terraform/session/locust.md)).
The storefront Deployment `storefront` and the HPA `api` are proposals.
Change them in the file when the K3, K5, P5 and function deployments name them differently.
A wrong name gives a series of gaps, and for a function also a warning in the report.
The export selects the pods of a Deployment by their names, `<deployment>-<template hash>-<suffix>`.
Kubernetes builds the hash and the suffix without vowels, so the pod of a Job such as `api-migrate` is not counted as an `api` pod.

### Sample the cluster during a run

`run_load.py --sample-cluster` starts the sampler before Locust and stops it after Locust.
The sampler writes `cluster_samples.jsonl` and `cluster_sampler.log` in the run directory.
If no sample without errors arrives within 60 s, `run_load.py` records the errors of the last sample in `manifest.json` and starts no load.
A first sample with errors alone does not stop the run: the metrics API is away for about a minute while the cluster autoscaler moves `metrics-server` (#69).
A failed request or an answer in an unexpected form during the run costs only the fields of that source in that sample. The sampler records the reason in the sample and continues.
After Locust, `manifest.json` records the samples, the samples with errors, the last sample time and whether the sampler stopped before Locust ended. `run_load.py` prints a warning in those cases.

A pending pod is unschedulable when its `PodScheduled` condition is `False`: no node has room for it, so the cluster autoscaler must add a node or the node pool is at its limit.
Other pending pods have a node and are pulling their image or creating their containers.
Pending pods with a negative priority are the `api-headroom` placeholders, which give their room to new API pods and wait without a node when the node pool is at its limit (#69).
They are counted apart, in `pending_placeholder_pods`, and not as unschedulable pods.
The export gives both counts, so the report can separate a capacity limit from the start time of new replicas.

```sh
python loadtest/run_load.py hpa --users 25 --repeat 1 --async-triggers paused --sample-cluster \
  --host https://<host> --fixtures ~/load/fixtures-b20261205b.json --revision <deployed commit> \
  --out-dir ~/load/runs
```

`sample_cluster.py` also starts `sample_data.py` (see [Sample PostgreSQL and Redis](#sample-postgresql-and-redis)) and stops it at its own end.
So a run that samples the cluster also samples the data VMs.
The data sampler writes `data_samples.jsonl` and `data_sampler.log` beside the cluster samples, and the first and the last line of `cluster_samples.jsonl` record it.
`--data-out` names another file, `--data-interval` changes the 5 s interval, and `--no-data-samples` leaves the data sampler out.
`run_load.py --sample-cluster` passes `--no-data-samples`: the generator VM has no IAP SSH access to the data VMs, and `run_load.py --sample-data` starts the data sampler itself.

The sampler uses the current kubectl context.
In `fixed` and `hpa` runs, the preflight sets it before the sampler starts.
Otherwise get it with `gcloud container clusters get-credentials b2b-gke --zone us-central1-a --project b2b-starter-48a --dns-endpoint`.
Each sample sends four read-only requests: the nodes, the HPA and the Deployments of the namespace, the pending pods of all namespaces, the pods of the namespace, and the pod metrics of the namespace.
The P5 generator VM reads the cluster with its own service account.
If a generator cannot reach the cluster API, run the sampler on a workstation beside the run instead:

```sh
python3 loadtest/sample_cluster.py --out ~/load/runs/<run id>/cluster_samples.jsonl
```

Start it before `run_load.py` and stop it with Ctrl-C after the run.
It samples PostgreSQL and Redis too, with the operator account of the workstation.
Then give the file to the export with `--cluster-samples` if it is not in the run directory.
The export then also reads `data_samples.jsonl` beside it.

### Measure API scale-up (#315)

Start the ramp from the same idle replica and node counts in each arm.
Run with `--sample-cluster`. Record the API image digest and HPA settings.
After the run, use its UTC window to export API pod events and the existing API Gateway request logs.
Export only the pod identity, event reason, timestamps, backend address, and response status.
The commands below use the deployed project and namespace.

```sh
# Set run_dir, window_start and window_end to the captured run and its UTC bounds.
gcloud logging read \
  "log_id(\"events\") AND resource.labels.cluster_name=\"b2b-gke\" AND jsonPayload.involvedObject.namespace=\"b2b\" AND jsonPayload.involvedObject.kind=\"Pod\" AND timestamp>=\"$window_start\" AND timestamp<=\"$window_end\"" \
  --project=b2b-starter-48a --order=asc --limit=5000 \
  --format='json(timestamp,jsonPayload.eventTime,jsonPayload.firstTimestamp,jsonPayload.involvedObject,jsonPayload.reason)' \
  > "$run_dir/pod-events.json"
gcloud logging read \
  "resource.type=\"http_load_balancer\" AND resource.labels.backend_service_name=~\"^gkegw1-.*-b2b-api-9000-\" AND jsonPayload.statusDetails=\"response_sent_by_backend\" AND httpRequest.status>=200 AND httpRequest.status<400 AND timestamp>=\"$window_start\" AND timestamp<=\"$window_end\"" \
  --project=b2b-starter-48a --order=asc --limit=100000 \
  --format='json(timestamp,httpRequest.serverIp,httpRequest.status,jsonPayload.statusDetails)' \
  > "$run_dir/gateway-requests.json"
python3 loadtest/scale_up_timeline.py --run-dir "$run_dir" \
  --pod-events "$run_dir/pod-events.json" --gateway-logs "$run_dir/gateway-requests.json"
```

If an export reaches its limit, split the time range and pass each file, for example `--gateway-logs first.json rest.json`.
The report gives the span of the Gateway entries in `gateway_logs`.
It names the new pods without a first request whose sampled address outlasts the last entry, and the command warns about them: their gap comes from a short export.
If the sampler wrote its file outside the run directory, pass it with `--cluster-samples`.
For a named traffic phase, pass `--phase` to restrict the report.
The report records the first successful Gateway request it can associate with each new API pod.
It accepts an address match only within that pod's sampled address interval.
Missing events or requests leave gaps. Older samples can show when the sampler first saw a pod ready.
New samples also record Kubernetes' exact transition time.
Compare the stage timings and the ramp's request and journey errors before selecting a change.

### Export

Cloud Monitoring shows a point a few minutes after its period ends.
The export retries a rate limit, a server error and a network error up to four times, after 1, 2, 4 and 8 s. Any other error ends the export with a message and exit code 2.
Export at least 5 minutes after the run:

```sh
python3 loadtest/export_telemetry.py --run-dir ~/load/runs/<run id>
```

The export reads the application default credentials of gcloud and keeps the access token in memory.
It writes these files to `<run dir>/telemetry/`:

| File | Content |
| --- | --- |
| `telemetry.csv` | One row for each grid timestamp and series: Unix timestamp, UTC time, run phase, series, unit, value, status and the UTC time of the source value |
| `telemetry_entities.csv` | The per-entity series: one row for each grid timestamp in the life of a node, a pod or a database client, with the columns of `telemetry.csv` and the entity after the series |
| `telemetry_report.json` | The window, the sources, the coverage and gaps of each series and of each per-entity series (`entity_series`, with the node of each pod), the machine types (`machines`), the alignment check, the volume figures and the warnings |
| `monitoring/*.json` | The recorded Cloud Monitoring responses, one file for each query. A per-entity query records as `<series>_by_<label>.json`. |

The grid starts at the whole second of the Locust test start and steps at the Locust sampling interval, which `manifest.json` records as 1 s.
`--start`, `--end` and `--interval` change the window and the step.
With `--start` and `--end`, the run directory does not need recorded times.
Each row takes the latest source value that covers its timestamp.
A Cloud Monitoring value covers the 60 s period that ends at its point.
A cluster status value covers 10 s from its request.
A metrics API value covers its measurement window and 10 s after the window ends.
The export uses the measurement time of the metrics API, not the request time, so a measurement that the API repeats does not stay valid.
A Deployment without pod measurements gets a gap, not a zero.
A row that no value covers has the status `gap` and no value.
The report lists each gap with its start, end and length, and says whether each series has a value at the start and at the end of the window.
Cloud Run writes no instance or billable time point while a function has no instance.
The load balancer request rate has no point while its backend gets no request.
The error counts of the load balancer, the Pub/Sub pushes and the functions, and the NAT drops, have no point in a period without such an event.
Each of them has a companion series of the same source: the request rate, the backlog, the billable instance time and the allocated ports.
So for these series, a period without a point counts as zero, with the status `no_point_zero` and no source time.
For the function series and the load balancer request rate, the export applies this only when the source reported a point in the window or in the 6 hours before it.
Otherwise it cannot tell an idle source from a wrong name, so the series stays a gap and the report gives a warning.
An error or drop count without any point is zero only when its companion series has a point, which shows that the name is right.
Otherwise it stays a gap, and the report gives a warning.

The export checks the grid against `locust_stats_history.csv`.
Every history timestamp must be within one interval of a grid timestamp, and the history must start and end within one interval of the window.
The report also gives the lag of each series: the grid timestamp minus the time of the source value, from the smallest to the largest.
A Monitoring value has a lag from -60 s to 0 s, because its point ends its period. A status sample has a lag from 0 s to 10 s.
The check fails when a value sits farther from its source time than the time that one value covers.
The export exits with 1 when the check fails.
`--replay <run dir>/telemetry/monitoring` exports again from the recorded responses without Google Cloud, and `--no-monitoring` exports a local run.
A recording from before the per-entity queries has no response for them, so a replay of it gives a warning and no per-entity series.
Export the run again without `--replay` to read them.

A per-entity series covers the life of its entity: its rows start at the first grid timestamp that a value covers and end at the last.
Inside that time, a missing value is a gap, as in `telemetry.csv`.
The series of `telemetry_entities.csv` are:

| Series | Entity | Source |
| --- | --- | --- |
| `node_cpu_cores`, `node_cpu_allocatable_cores`, `node_cpu_allocatable_percent`, `node_memory_bytes`, `node_memory_allocatable_percent` | Node | GKE system metrics, grouped by node, with no reduction across nodes |
| `pod_cpu_cores` | Pod of the namespace, with its node | GKE system metrics, grouped by pod and by the node in the metadata of the container |
| `api_pod_requests_per_s` | API pod, with its node | Cloud Logging entry counts of the pod |
| `postgres_client_connections`, `postgres_client_active`, `postgres_client_idle_in_transaction`, `postgres_client_busy` | Pod of a PostgreSQL client address, or the address when no cluster sample names it | `data_samples.jsonl` and the pod addresses of the cluster samples |

`machines` in `telemetry_report.json` has the machine type and the reserved vCPU of each VM and node during the window (`instances`), from `compute.googleapis.com/instance/cpu/reserved_cores` and the machine type in the metadata of that series.
A shared-core e2-small reserves 0.5 vCPU, and the CPU utilization of such a VM is a share of the reserved part.
`machines` also has the nodes of the cluster samples with their machine type and allocatable CPU and memory (`cluster_nodes`), and the generator machine type that `run_load.py` read from the metadata server (`generator_from_manifest`).

#### Requests of each API pod

The API (Medusa) writes one JSON access log line for each request, except the health checks.
Cloud Logging counts the log entries of each pod in the Cloud Monitoring metric `logging.googleapis.com/log_entry_count`.
So the entry rate of an API pod is its request rate, and the export reads it without a download of the log entries.
Under load, all lines of an API pod are access lines.
In the f-cap plateau of 6 December, a 10 s sample had 1,076 lines and a 60 s sample had 6,744 lines, all of them access lines.
For each of the 20 API pods, the metric gave the same count as the access lines of that minute.
A minute without a line inside the life of a pod counts as a minute without a request.
The count includes the requests from the load balancer and from the storefront through the ClusterIP Service.
The metric does not split them.

### Metric and log volume for P4

The export and the sampler write no logs or metrics to Google Cloud.
The GKE system metrics and the Compute Engine metrics are not chargeable.
The Ops Agent metrics and logs of the two VMs are chargeable, and so are other logs that the project ingests.
So the report records two kinds of volume for the P4 ledger:

- `volume.monitoring_reads`: the API calls, response bytes, time series and points of the export. A P2 run of about 10 minutes needs one call for each of the 60 queries. Each series has about 12 points, and a function series up to 370 points, because it also reads the 6 hours before the window.
- `volume.ingested_bytes`: the chargeable log and metric bytes that the project ingested during the window, by monitored resource type, from `logging.googleapis.com/billing/bytes_ingested` and `monitoring.googleapis.com/billing/bytes_ingested`. Cloud Logging reports this usage in hourly batches, so these queries align to 1 hour, and each hour adds its bytes in proportion to its overlap with the window. The run's share is therefore an estimate that assumes even use within the hour. The recorded hourly totals are the measured figures. These billing metrics can lag by hours, so export the run again before P4 records the final figure.

The cluster sampler file of a 10-minute run holds about 120 samples of about 2 KB each.
The data sampler file holds about 240 samples of about 0.4 KB each.
`telemetry.csv` holds about 600 rows for each of the 121 series, about 6 MB for a 10-minute run.
`telemetry_entities.csv` holds one row each second for each series of each entity during its life: 23 MB for the 38 minutes of the f-cap run, with 6 nodes, 31 pods and no data samples.
The deployed calibration run gives the first measured figures.

## Stress analysis (P8)

Task P8 ([issue 240](https://github.com/yegeb/b2b-starter/issues/240)) loads the system past its capacity and names the first component that saturates or fails.
The [scenario catalogue](SCENARIOS.md) defines the runs: `breakpoint`, `stress-database`, `stress-storefront`, `failures-under-load` and the function burst.

### Sample PostgreSQL and Redis

The PostgreSQL and Redis VMs report only their CPU and memory to Cloud Monitoring.
`sample_data.py` reads the database and the cache from inside their VMs.
It opens one IAP SSH session to each VM and runs a read-only probe loop there every 5 s:

- PostgreSQL: one query of `pg_stat_activity`, `pg_locks` and `pg_stat_database` as the `postgres` operating system user, through the local socket. The query also counts the connections of each client address: all, active and idle in a transaction.
- Redis: `PING`, `INFO` and `SLOWLOG LEN` through TLS. The probe reads the password from the VM configuration, so the password does not leave the VM.

The probe sends its script in the SSH command, not in a file on the VM.
The loop ends when its SSH session closes, and in any case one minute after the planned duration, so a lost connection leaves no process on the VM.
If a session drops, the sampler records it and opens a new session after 10 s.

`run_load.py --sample-data` starts the sampler before Locust and stops it after Locust.
If the first sample of either VM fails, `run_load.py` records the error in `manifest.json` and starts no load.
`manifest.json` records the samples, the failed samples and the dropped sessions, and `run_load.py` prints a warning when there are any.
The sampler uses the gcloud account of the caller, which needs IAP tunnel access and OS Login administrator access to the data VMs, as for `infra/scripts/backup-restore-check.sh`.
To run the sampler alone, or to see its commands and scripts without a connection:

```sh
python3 loadtest/sample_data.py --out ~/load/runs/<run id>/data_samples.jsonl
python3 loadtest/sample_data.py --dry-run
```

`export_telemetry.py` reads `data_samples.jsonl` from `--data-samples`, the run directory or the directory of the cluster samples.

Each API or worker pod runs one Node.js process with its own Knex connection pool, so a client address of PostgreSQL is one process.
The export names each address by the pod that had it in the cluster samples.
`postgres_client_busy` counts the connections of a process that are active or idle in a transaction.
It is a lower bound of the connections that the process took from its pool: a connection taken between two queries outside a transaction looks idle.
The time that a request waits for a free connection of the pool (the Knex acquire wait) is not available.
Knex reports it only inside the application, and this change does not change the application.
A process whose busy connections stay at its open connections (the pool size) has requests that wait for the pool.

### Analyze a run

Run the analysis after `check_outcomes.py` and `export_telemetry.py`:

```sh
python3 loadtest/analyze_stress.py --run-dir ~/load/runs/<run id>
```

The analysis finds the onset of each saturation and failure signal in `telemetry/telemetry.csv`.
A signal starts when its series passes its threshold and stays past it, without a gap, for its sustain time.
`b2b_load/stress.py` holds the rules:

| Component | Saturation | Failure |
| --- | --- | --- |
| Generator | Locust process CPU at 90 % for 15 s, VM CPU at 90 % for 60 s | |
| Nodes | Highest node CPU or memory at 90 % of its allocatable capacity for 60 s | Unschedulable pods for 60 s |
| API | HPA at its maximum replicas for 30 s | |
| Each Deployment | Memory at 90 % of its limit | A readiness probe fails for 30 s, a container restart, a container killed out of memory, a crash loop |
| Load balancer | | 504 (backend timeout) or 5xx responses of the API or the storefront |
| PostgreSQL | VM CPU at 90 %, connections at 90 % of `max_connections` | Lock waits or queries longer than 1 s for 15 s, a deadlock |
| Redis | VM CPU or Redis CPU at 90 %, memory at 90 % of `maxmemory`, PING at 100 ms for 15 s | A rejected connection |
| Pub/Sub | Undelivered messages for 120 s, an oldest unacknowledged message of 60 s | A push that is not acknowledged |
| Functions | | A response that is not 2xx |
| Cloud NAT | Port use at 90 % of the allocated ports for 60 s | A connection dropped for lack of ports |

The report names the first component, the first saturation and the first failure, with the series, the value at the onset, the peak and the time the signal held.
A generator that saturates before every system component measured the generator, not the system, and the report says so.
The report also lists the signals without data, for example the data VM series of a run without `--sample-data`.

For a Locust run, the analysis reuses the pass criteria of `b2b_load/slo.py` (see [Scenarios](SCENARIOS.md)).
It reports the steps and the last passing step, and the client failures by kind.
A stress run fails its error and latency limits on purpose, so the analysis judges only the recovery and the data:

- `telemetry_aligned`: the export passed its alignment check;
- `telemetry_present`: the export holds data from each source that the run needs: the cluster samples for a Locust run, the PostgreSQL and Redis samples for a run with `--sample-data` or a `stress-database` run, and from Cloud Monitoring the nodes, the Pub/Sub backlog and, for a Locust run, the load balancer, unless the export used `--no-monitoring`;
- `measurement_complete`: every measured phase, the recovery included, ran to its planned end;

- `overload_recovery`: the request errors stop within 2 minutes of the end of the overload;
- `orders_reconciled`, `orders_not_duplicated`, `stock_no_oversell`, `async_effects` and `run_records`: no order or message is lost or duplicated;
- `no_crash_loop`: no pod is in a crash loop in the last cluster sample;
- `backlog_drained`: each Eventarc subscription has no undelivered message at the end;
- `messages_reconciled`: for an `async_check.py` run (the function burst), no job is lost, duplicated or outstanding in `reconciliation.json`;
- `disruption_schedule` and `disruption_recovery_<action>`: for a `failures-under-load` run or a run with `disruptions.jsonl`, see [Failures under load](#failures-under-load-p8).

The analysis writes `stress_analysis.json` to the run directory.
It exits with 0 when every criterion passes, 1 when one fails and 2 when an input is missing: `telemetry/telemetry.csv`, or for a run without `summary.json` (a function burst) `reconciliation.json`.
The onsets use the grid step of the export, from `telemetry/telemetry_report.json`.

## Balance report

`evaluate_run.py` reports the balance of the resources of a run when the run has a telemetry export.
It prints a short section for each measured window and writes `balance.json` and `balance.md` beside `slo.json`.
A measured window is a step of a stepped run after its settle time, the recovery segment, or the measurement phase of a staged run.
The balance is reported, not judged: it does not change the result or the exit code of the evaluator.

For each window, the report gives:

- the CPU of each node as a percentage of its allocatable CPU, and its spread over the nodes: minimum, mean, maximum, coefficient of variation and maximum over mean;
- the pool mean: the CPU of all nodes over their allocatable CPU;
- the memory of each node and its spread;
- the requests of each API pod, its share of the API requests, its CPU and its CPU time for each request, and the spread of the requests over the pods;
- the API pods, the placeholders and the other pods of each node, and the CPU of the pods of each node;
- the PostgreSQL VM CPU, the connections, the active sessions and the busy connections of each process;
- the Redis VM CPU (a share of its reserved vCPU) and the CPU of the Redis process;
- the generator VM CPU and the Locust process CPU;
- the CPU of each machine (nodes and VMs), the busiest and the idlest machine, and the busiest memory;
- the machine types of the nodes, the PostgreSQL VM, the Redis VM and the generator.

A node or a pod that is present for less than 90 % of the window is listed, but it is not part of the spread.
The window is even when the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.
At a pool mean of 75 %, this keeps the busiest node below 90 %.
The report names each input that the run does not have, for example the data samples.

```sh
python3 loadtest/evaluate_run.py ~/load/runs/<run id>
# A run in a read-only directory, with its export elsewhere:
python3 loadtest/evaluate_run.py <run dir> --telemetry-dir <export dir> --out-dir <report dir>
```

The f-cap run of 6 December, exported again with the per-entity queries, gives this section for its plateau step:

```text
balance step-300 at 300 users: UNEVEN
  busiest node km9k 99.8 % CPU, idlest generator VM 20.0 % CPU
  nodes (6) CPU min 37.5 %, mean 72.5 %, max 99.8 %, CV 0.271, max/mean 1.377; pool 72.5 %
  API pods (20 whole window) requests/s min 4.2, mean 5.4, max 6.58, CV 0.105, max/mean 1.217; share max 6.1 % (even 5.0 %)
  API pods per node: 5vfm 3, 75k5 4, km9k 4, ph8l 3, pt5c 4, s2bn 2
  PostgreSQL VM CPU 47.4 %
  Redis VM CPU 34.5 % of its reserved vCPU, generator VM CPU 20.0 %, Locust 15.6 % of one core
```

The f-cap run had no data samples, so its section has no PostgreSQL connections and no Redis process CPU.
The f-brk run of the same release had them: at its 300-user step, 105 connections, a mean of 1.2 active sessions, and the Redis process at 7.6 % of one core.

## Failures under load (P8)

`disrupt.py` changes the cluster during a load run, one action at a time, at offsets from its start:

| Action | Command | Target |
| --- | --- | --- |
| `delete-pod` | `kubectl delete pod --wait=false` | The first ready API pod by name |
| `drain-node` | `kubectl drain --ignore-daemonsets --delete-emptydir-data`, then `kubectl uncordon` | The node with the most ready API pods |
| `rollout` | `kubectl rollout restart` and `kubectl rollout status` | The API Deployment |

The drain honours the PodDisruptionBudget of the API.
The driver uncordons the node also when the drain fails.
The cluster autoscaler can remove a drained node before the uncordon, because no pod keeps it. The driver then records `node_removed` and counts the action as finished, since a node that does not exist needs no uncordon.
It refuses to drain the only ready node unless `--allow-single-node` is given.
An action ends when the API Deployment has all its replicas updated and ready.

The driver refuses to act, with exit code 2, when:

- `--project` is not the project of `telemetry_targets.json`;
- `--context` is not the context of the cluster in `telemetry_targets.json`, `gke_<project>_<zone>_<cluster>`;
- the current kubectl context is another one;
- a node of the cluster is not in that project and zone;
- the namespace has no API Deployment.

Every kubectl command names the context, so a change of the current context during the run does not move the actions to another cluster.
Run it with `--dry-run` first: the dry run checks the same guard and chooses the same targets, prints each command and changes nothing.

```sh
python3 loadtest/disrupt.py --context gke_b2b-starter-48a_us-central1-a_b2b-gke \
  --project b2b-starter-48a --schedule delete-pod@420,drain-node@840,rollout@1260 \
  --record ~/load/runs/<run id>/disruptions.jsonl --dry-run
```

Start the driver and `run_load.py` at the same time.
The driver appends one JSON line for each action to the record file: the action, the target, each command, the UTC start and end, the time when the API was ready again and the result.
It exits with 1 when an action fails.
On SIGINT or SIGTERM it stops: it records the running action with the result `stopped`, uncordons a drained node, writes a `stopped` line and exits with 130.

`analyze_stress.py` reads `disruptions.jsonl` from the run directory.
`disruption_schedule` passes when the last driver start in the file passed its guard, was not a dry run, ran every action of its schedule and was not stopped.
A `failures-under-load` run without `disruptions.jsonl` fails it, because no failure was injected.
For each action, it counts the requests and the failed requests from the action start to 60 s after its end (`--grace`).
An action fails when it started outside the load test, or when no request ran in that window: it hit no load.
`disruption_recovery_<action>` passes when no request fails from 2 minutes after the action ended (`--recovery-deadline`) until the next action or the end of the run.
It fails when the action did not finish, or when the run ended before the deadline.
A second action of the same kind gets the criterion `disruption_recovery_<action>_2`, and so on.

## Side effects

Every order stages an `order.placed` notification, every approval request stages approval notifications, and every quote send stages a quote document request.
The project caps the async jobs at 1,000 quote PDFs and 10,000 notifications in total (P3 in the [evaluation brief](../docs/project/implementation-plan/09-evaluation.md)).
Each order or approval request produces at least one notification, one for each recipient.

The local runs at load test revision `4d8c4a4` give these rates per user-minute of load (from the test start to the cooldown start):

| Source | Orders | Quote sends | Approval requests |
| --- | ---: | ---: | ---: |
| Local 10-user run `3a14382-p1smoke10b-smoke-u10-r1` | 8.2 | 1.7 | 2.2 |
| Local 50-user run `3a14382-p1smoke50b-smoke-u50-r1`, with the backend saturated | 2.0 | 0.36 | 0.58 |
| Estimate for a backend that is not saturated: calibration journey medians and a mean think time of 2 s give 23 journeys per user-minute | 11.5 | 2.3 | 3.4 |

The documented P2 matrix is 3 repeats of the fixed and the HPA configuration at 10, 25 and 50 users.
Each run has a ramp at 2 users per second, 2 minutes of warm-up and 5 minutes of measurement, so the matrix has about 3,730 user-minutes of load.

| Rate | Orders | Quote sends (PDFs) | Notifications, at least orders plus approval requests |
| --- | ---: | ---: | ---: |
| Local 10-user rate | 30,600 | 6,500 | 38,700 |
| Local 50-user rate | 7,500 | 1,300 | 9,600 |
| Estimate without saturation | 42,700 | 8,500 | 55,600 |
| Project cap (P3) | - | 1,000 | 10,000 |

Even the saturated local backend would exceed the PDF cap and use almost all of the notification cap, and the deployed system should not be saturated.

P2 measures the synchronous API under the fixed and the autoscaling configuration.
So during P2 the notification and quote document function triggers are paused on the consumer side, and P3 measures the async processing separately.
Pausing the triggers, and keeping the paused backlog from reaching the functions afterwards, belongs to the deployment tasks, not to this directory.
Each P2 run records the choice in `manifest.json` as `async_triggers`, and `run_load.py` refuses `fixed` and `hpa` runs with `active` triggers.
`summary.json` and `outcomes.json` report the orders and quote sends of each run, so P4 can track them against the caps.

## Async check (P3)

Task P3 ([issue 70](https://github.com/yegeb/b2b-starter/issues/70)) measures the three functions separately from P2.
`async_check.py` creates a bounded number of jobs, records three times for each job and compares the stored side effects with the accepted jobs.
It uses only the Python standard library.

### Jobs and times

| Kind | Job | Stable ID | Start and acceptance | Completion |
| --- | --- | --- | --- | --- |
| Image | A merchant uploads a PNG to a new draft product: `POST /admin/products/{id}/image-uploads` | Upload ID, original generation | The upload request and its 201 response. The row's `stored_at` is the server time. | The worker publishes the upload: `status` `published` and `processed_at`. The function's result object time is also recorded. |
| PDF | A buyer requests a quote and a merchant sends it: `POST /admin/quotes/{id}/send` | Event ID `quote-<id>-sent-r<n>` | The send request and its 200 response. The revision's `sent_at` is the server time. | `GET /store/quotes/{id}/document` returns `ready`. Its `updated_at` is the time that the function wrote the status. The check then downloads the PDF and compares its SHA-256 with the status. |
| Notification | A buyer completes an order, or requests an approval | Send key `ntf1-...` of the business event and recipient | The cart completion or approval request and its 200 response | The receipt `notifications/receipts/<send key>.json` is `accepted`. Its `accepted_at` is the time. |

The acceptance latency runs from the start to the acceptance on the generator clock.
The completion latency runs from the acceptance to the server time of the effect.
`manifest.json` records the offset between the generator clock and the API's `Date` header, at 1 s resolution.
The image completion includes the worker's reconciliation job, which runs once a minute.

### Retry and duplicate cases

| Case | What the check does | Expected outcome |
| --- | --- | --- |
| `synthetic_burst` | Publishes `--burst` synthetic order notifications to the notifications topic at once. Each function instance takes one request at a time and the function has at most two instances, so Cloud Run refuses part of the burst. Pub/Sub then delivers those messages again with backoff. | One accepted receipt and one captured message for each message. The refused pushes appear as non-`ack` codes in `push_responses`. |
| `duplicate` | Publishes each of `--duplicates` synthetic notifications and quote document requests twice in one request, so two instances can take the copies at once. After the first effect exists, it publishes each message once more. | One captured message for each send key and one PDF generation for each revision. |
| `replacement_old`, `replacement_new` | Uploads two images to one product, one right after the other | The older upload is `superseded`, and the newer one is `published`, also when its result comes first |
| `invalid` | Uploads bytes that start with the PNG signature but hold no image | The upload is `failed` with no derivative |
| `pilot_at_cap`, `pilot_over_cap` | Uploads a 4000 x 4000 PNG (16,000,000 pixels, the decoded cap) and a 4001 x 4000 PNG | The first is `published`. The second is `failed` with `DECODED_TOO_LARGE`. The billable instance time gives the memory and time pilot of the image brief. |

The synthetic messages carry the batch and the repeat in their IDs, for example `order_p3<batch>r1b0001`, so they never refer to a real order or quote.
A second run of the batch uses new IDs: a reused send key or quote revision with new content is a terminal conflict, not a duplicate.
Their recipient is `p3-<batch>r<repeat>@example.test`.
The notification function runs in capture mode, so no message leaves the project.

### Caps and billing

The project caps of the evaluation brief apply to the whole project: 1,000 image jobs, 1,000 PDF jobs and 10,000 notifications.
`plan` and `run` read the usage since the functions were created:

- image jobs: the larger of the original generations in the originals bucket and the successful image deliveries;
- PDF jobs: the larger of the PDF generations in the quote document bucket and the successful deliveries;
- notification jobs: the larger of the receipts in the notifications bucket and the successful deliveries.

The stored records are durable, and the deliveries also count duplicates.
Cloud Monitoring shows the last minutes late, and a message can still wait in a subscription, so both counts can miss accepted work.
`run` therefore keeps 5% of each cap free.
It refuses to start when the usage plus the planned deliveries passes 95% of a cap, when a function is not `ACTIVE`, or when a trigger is absent.
The billable instance time of each function comes from Cloud Monitoring (`run.googleapis.com/container/billable_instance_time`).
The check multiplies it by the configured vCPU and memory of each function and compares the sums with the 120,000 vCPU-second and 60,000 GiB-second envelope.

### Commands

The check needs a fixture batch from `seed_fixtures.py`, the application default credentials of gcloud and permission to read the buckets, the logs and the metrics.
`run` also needs permission to publish to the two topics.

```sh
# Read the usage and check the planned counts. This only reads.
python3 loadtest/async_check.py plan --images 20 --quotes 20 --orders 20 --approvals 10

# Run the jobs and observe them for up to 15 minutes.
python3 loadtest/async_check.py run --host https://<host> --fixtures ~/load/fixtures-p3a.json \
  --revision <deployed commit> --out-dir ~/load/runs

# Compare the side effects with the jobs. Run it again after about 10 minutes, because
# Cloud Monitoring and Cloud Logging show the last points late.
python3 loadtest/async_check.py reconcile --run-dir ~/load/runs/<run id>

# After a Locust run with active triggers (the async-active scenario): compare the
# notifications and PDFs with the orders, approval requests and quote sends of the run.
python3 loadtest/async_check.py reconcile-load --run-dir ~/load/runs/<run id> \
  --fixtures ~/load/fixtures-<batch>.json
```

The defaults are 20 images, 20 quotes, 20 orders, 10 approval requests, a burst of 150 notifications and 5 duplicates of each topic.
They plan 25 image, 35 PDF and 195 notification deliveries.
The counts cannot be negative. `--workers` (default 8) sets the number of jobs that the check starts at once.
Do not run the check during a P2 run: P2 pauses the notification and quote document triggers, and only one load test may use the shared deployment at a time.

The run directory holds these files:

| File | Content |
| --- | --- |
| `manifest.json` | Run ID, revision, batch, counts, the preflight (function configuration, triggers, usage and billing before the run), the clock offset, the events and the summary of each kind and case |
| `jobs.jsonl` | One line for each job: kind, case, stable ID, expected and final state, failure code, the three times in seconds and in UTC, and the record IDs. It holds no token. |
| `reconciliation.json` | For each kind: jobs, accepted jobs, unique successes, terminal failures, superseded and outstanding jobs, duplicates and problems. It also holds the check of each job, the function log outcomes, the HTTP status of each function request, the push responses of each trigger subscription, and the billing of the window and of the project. |

`reconcile` exits with 1 when a job ended in another state than expected or when a side effect does not match its job.
It also requires these conditions:

- A real quote's PDF downloaded for the buyer, with the digest of the status.
- The `invalid` and `pilot_over_cap` uploads failed with `INVALID_IMAGE` and `DECODED_TOO_LARGE`, and a failed result object names that code. A `RESULT_MISSING` failure does not count.
- The function logs show all 3 deliveries of each synthetic duplicate. Until the late one is logged, the duplicate check is incomplete. Run `reconcile` again later.
- No PDF or captured message was created after its job completed.
  The application buckets keep no noncurrent generations, so a rewrite would replace the object with a newer one.
  The functions create these objects with `ifGenerationMatch: 0`, so a later write must fail.
- The run completed, and it recorded the jobs that its counts plan for each kind. A run that stopped early does not pass.
- The older upload of the replacement pair is `superseded`. If the worker published it before the server stored the newer upload, `published` is correct. The job then records `published_before_replacement`.
The deployed results are in [results/README.md](results/README.md#async-check-p3).

## Local calibration

The local calibration uses the [local container preview](../docs/local-container-preview.md) with the API and the storefront behind `local/path-routing.nginx.conf`.
Give the backend container the network alias `api` and the storefront container the alias `storefront`.
Set the storefront's public backend URL and base URL to the gateway URL.
Then publish the gateway's port 8080 and use the gateway URL as `--host`.

```sh
docker run -d --name <prefix>-gateway --network <network> -p 127.0.0.1:26500:8080 \
  -v "$PWD/loadtest/local/path-routing.nginx.conf:/etc/nginx/nginx.conf:ro" nginx:1.27.4-alpine
```

## Calibrated smoke result

See [results/README.md](results/README.md).

## Limits

- Locust sends the HTML and API requests of each step. It does not run JavaScript and does not load images, scripts or style sheets.
- The browse journey sends the listing search request that the browser sends, with the term as the query. It does not send the facet requests of the listing.
- The sign-ins of each user happen when the user starts, so they fall in the ramp phase.
- One Locust process uses one CPU core. In the local runs, 50 users needed less than one core; on the e2-standard-2 generator, 500 realistic users needed up to 57 % of it. Use `--processes` past about 600 realistic users.
- Locust sends no `Origin` header, so the runs do not check CORS. With one hostname the browser sends same-origin requests, so the load is still representative, and the browser end-to-end tests stay the CORS evidence.
