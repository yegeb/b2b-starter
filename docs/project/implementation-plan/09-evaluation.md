# 09 · Locust, observability and trial cost

**Assignment.** Infrastructure designs the experiment. Reviewer checks that the comparison is reproducible. Use architecture §§3.1–3.4 and the course performance criteria. Supply functional and financial evidence for the report.

## Experiment design

| Run | Independent variables and controls | Outcome and evidence |
| --- | --- | --- |
| Calibration | Use the temporary e2-standard-2 Locust VM from P5. Start with one synthetic user per journey. Use a seeded region, stocked SKU, fixed application revision and test payment/email transports. | Compare completed user actions with backend records. Record generator CPU, exceptions and timeouts. Fix fixture failures before measuring latency. |
| Interactive mix | Proposed mix of completed journeys: browse/search 50%, cart 25%, approval 15%, quote 10%. Model buyer, approver and merchant with separate credentials. Give each synthetic buyer an isolated cart. | Record requests/s, completed journeys/s, median and p95 latency, and errors by endpoint and journey. Save the actual mix; route request counts differ from journey counts. |
| Fixed API vs HPA | Use the same fixtures, request mix, node policy, starting replicas, request limits, warm-up and think time. Exercise 10, 25 and 50 concurrent users. Attempt 100 only if capacity and remaining budget permit. | Align Locust time series with replica counts, CPU, memory and pending pods from the P6 export. Record queue time and node scale events. Repeat comparable runs and record variance. |
| Async completion | Use bounded image, notification and quote bursts. Track a stable ID from upload/send/request to published catalog image, email receipt or available PDF. Include worker and function retry cases. | Record acceptance latency separately from completion latency. Count unique successes, terminal failures, duplicates and outstanding jobs at the end of observation. |

**Arms of the fixed/HPA comparison, decided 3 December 2026 after the K5 review.** The main comparison is the HPA (one to four API pods) against four fixed API pods: both have the same peak capacity and both reach two nodes. Four fixed pods need two nodes even at rest (K2 leaves 1105m per node). One fixed pod is an optional arm with the same baseline cost. Report the difference as the HPA's time to full capacity and the node-hours of each arm.
Both arms run under the GKE autoscaling profile `OPTIMIZE_UTILIZATION`, set since 3 December 2026 ([#211](https://github.com/yegeb/b2b-starter/issues/211)): pods go to the most allocated node that fits, and unneeded nodes go sooner. It changes the node-hours of a run and the time back to the baseline, not the HPA's reaction to CPU, so compare only runs made under the same profile. The K5 ramps before 14:00Z on 3 December ran under `BALANCED`.
The HPA target is 70 % of the 300m API request, about 210m. The K5 ramp crossed it with two parallel clients of `GET /store/products`, so at 10 users or more the HPA arm runs at its maximum of four pods after about three to four minutes. Releases and restarts also scale it out, because Medusa start-up and the check traffic pass the target.
Start every run only after the baseline check of `infra/scripts/k5-ramp.sh`: the API at its baseline pod count, all ready, on the baseline node count ([K5](08-gke.md#k5--autoscaling-verified-3-december-2026)).

For a first comparison, ramp at two users per second, warm for two minutes, measure five minutes and cool down to baseline. Repeat each fixed/HPA pair three times, alternating order. Treat these as proposed settings. If a pilot shows that HPA stabilization or node startup exceeds the window, lengthen both runs equally and record the change. Keep the generator location and ingress path constant.

## Cost worksheet

The following figures reproduce the submitted estimate. Enter current unit prices and actual account data in the ledger before cloud work. Preserve dated evidence for each change. [PDF cost estimate](../tentative-cloud-architecture.pdf) · [Pricing calculator](https://cloud.google.com/products/calculator)

| PDF estimate group | Budgeted USD | Quantity to track |
| --- | ---: | --- |
| GKE nodes and management | 38.77 | 200 cluster-hours, 280 aggregate node-hours, at most 80 second-node hours |
| PostgreSQL and Redis VMs | 15.00 | Up to 250 hours each |
| Persistent disks | 32.00 | 100 GiB node disks for one month, 70 GiB VM disks for three months, 10 GiB generator disk for one month |
| HTTPS balancer and NAT | 10.50 | 250 hours each, forwarding rules, data processing and NAT IP |
| Locust VM and internet transfer | 22.69 | 40 generator-hours and 20 GiB internet egress |
| Functions, events, storage and backups | 14.00 | Three functions with 0–2 instances each, up to 10 GiB stored objects and 50 GiB aggregate Pub/Sub throughput |
| Build, registry and scanning | 36.00 | 500 build-minutes, 10 GiB retained images for three months, up to 100 billed scans |
| Logging, monitoring, secrets and DNS | 16.00 | 10 GiB project log ingestion, secret access and optional DNS zone |
| **Base / contingency / working target** | **184.96 / 40.04 / 225.00** | **$75 reserve against the $300 trial ceiling** |

Use columns for resource, SKU, region, unit, estimate, current rate, actual quantity, actual cost, forecast-to-finish, owner and observation time. Include retained disks, addresses, NAT, load balancer, backups, object versions, build sources and idle clusters. Record third-party email and domain costs separately. Budget alerts at $50, $100, $150, $200 and $250 are notifications. G2 creates them before any other billable resource. Check actual credit after each cloud session. [Cloud Billing budgets](https://cloud.google.com/billing/docs/how-to/budgets)

**Measurement contract, proposed.** Use run IDs containing revision, fixture batch, fixed/HPA mode, user count and repeat number. Name dynamic Locust requests by route template. Capture `--csv` and `--csv-full-history` for per-route history. Measure one journey success only after its last business assertion passes. Treat HTTP 200 with a checkout error or a buyer error boundary as a failed journey. Exclude warm-up and cooldown samples from both arms. Report observations per run, then median and range across paired repeats. Align UTC timestamps at a common sampling interval and mark scale decisions and Ready times. Record sample count beside p95. Keep fixture creation outside the measurement interval. [Locust CSV options](https://docs.locust.io/en/2.37.8/configuration.html) · [Observed buyer failure](01-application.md)

**Budget gate, checked against PDF §3 on 19 November 2026.** The eight estimate groups sum to USD 184.96. Contingency brings the working target to USD 225. Three load levels × two configurations × three repeats yield 18 measured runs before the optional 100-user stage. At five measured minutes each, the initial matrix uses 90 minutes of measurement plus ramp, warm-up, cooldown and resets. Book the full elapsed time against the 15 interactive cluster-hours. At session close, calculate spent-to-date plus forecast remaining compute, retained storage and networking. Halt additional runs if projected total spend exceeds USD 225. Compare the remaining forecast alone with available trial credit and halt if it exceeds that balance. Record actual balance and rates in G1/P4. Cost and performance figures here are design inputs. No load or billing measurements have been collected. [PDF budget](../tentative-cloud-architecture.pdf) · [Budget alerts](https://docs.cloud.google.com/billing/docs/how-to/budgets)

## P4 ledger and forecast

**Account baseline, 2 December 2026.** The team reported about USD 255 of trial credit and 22 trial days left, so the trial ends about 24 December 2026 ([G1](07-foundation.md#g1--account-quota-and-baseline-cost-observed-2-december-2026)).
The billing account bills in TRY. The G2 budget tracks this project's usage before credits and alerts at USD 50, 100, 150, 200 and 250 (12,709 TRY in total at 50.833 TRY per USD).
The budget uses a fixed rate, so its alerts fire early if the lira weakens and late if it strengthens. Re-check the rate at each ledger entry and change `usd_exchange_rate` in the bootstrap root when it moves by more than 5 percent.
The USD 225 working target leaves a USD 30 reserve against the credit. The forecast below stays far below it, so the target does not change.

**Rates.** Rates are the 2 December 2026 Cloud Billing Catalog prices in [G1](07-foundation.md#g1--account-quota-and-baseline-cost-observed-2-december-2026). Cloud NAT uses the PDF rates: USD 0.0014 per VM-hour, USD 0.005 per address-hour and USD 0.045 per GiB.

| Scope | Resource | Rate | USD per unit |
| --- | --- | --- | ---: |
| Session | GKE management, zonal cluster | 1 cluster-hour | 0.1000 |
| Session | e2-standard-2 node with a 50 GiB balanced disk | 1 node-hour | 0.0738 |
| Session | PostgreSQL e2-medium, running | 1 hour | 0.0335 |
| Session | Redis e2-small, running | 1 hour | 0.0168 |
| Session | Cloud NAT: address and three VMs | 1 hour | 0.0092 |
| Session | **One-node session** | **1 hour** | **0.2333** |
| Persistent | Boot disks 2 × 10 GiB standard, data disks 30 + 10 GiB balanced | 1 day | 0.158 |
| Persistent | 13 active secret versions | 1 day | 0.026 |
| Persistent | State and application buckets, topics, internal addresses, service accounts, firewall rules | 1 day | below 0.01 |
| Persistent | **Persistent inventory after a teardown** | **1 day** | **0.19** |

The GKE free tier credits USD 74.40 per month against the management fee of one zonal cluster, so the real session rate is about USD 0.13 per hour. The ledger keeps the gross rate.
Registry storage starts with K1. At USD 0.10 per GiB-month above the free 0.5 GiB, 2 GiB of images add about USD 0.005 per day.

**Session ledger.** Times are UTC. Costs are gross estimates from the rates above, before credits. After each session the budget still had its five thresholds (`gcloud billing budgets describe`).

| Session | Date | Resources and hours | Estimated USD |
| --- | --- | --- | ---: |
| 1 · G2–G4, K2 and the first G6 teardown | 2 December 2026 | Data VMs 13:09–14:25 (1.27 h each). Cluster 13:23–14:20 (1.0 h). Node 1 for 0.8 h, node 2 for 0.35 h during the K2 peak check. NAT 13:23–14:15 (0.9 h) | 0.26 |
| 2 · G6 recreate 1 and teardown 2 | 2 December 2026 | Cluster and NAT 14:27–14:53 (0.45 h), one node 0.4 h. Data VMs 14:34–14:54 (0.33 h each) | 0.10 |
| 3 · G6 recreate 2 and teardown 3 | 2 December 2026 | Cluster and NAT 14:55–15:16 (0.35 h), one node 0.3 h. Data VMs 15:02–15:17 (0.25 h each) | 0.07 |
| 4 · G6 recreate 3, K2 check and teardown 4 | 2 December 2026 | Cluster and NAT 15:41–16:02 (0.35 h), node 1 for 0.35 h, node 2 for 0.1 h. Data VMs 15:49–16:05 (0.27 h each) | 0.09 |
| 5 · Security review fixes: recreate 4, checks and teardown 5 | 2 December 2026 | Cluster and NAT 16:19–16:48 (0.5 h), one node 0.4 h. Data VMs 16:26–16:50 (0.4 h each) | 0.10 |
| Persistent inventory | 2 December 2026 | Disks, secrets and buckets for one day | 0.19 |
| **Total, 2 December 2026** | | | **0.81** |

**Forecast to the end of the trial, 2 December 2026.**

| Item | Quantity | USD |
| --- | --- | ---: |
| One-node sessions for K1–K5, P1–P3, D2 and the demonstration | 40 h × 0.2333 | 9.33 |
| Second node during scaling runs | 10 h × 0.0752 (node and NAT) | 0.75 |
| HTTPS load balancer while sessions run | 30 h × 0.025 and 5 GiB × 0.008 | 0.79 |
| Locust VM (P5) | 10 h × 0.0670 and its 10 GiB disk | 0.70 |
| Persistent inventory | 22 days × 0.19 | 4.18 |
| Cloud Build, registry storage and internet egress | 200 build-minutes, 2 GiB images, 5 GiB egress | 2.00 |
| Functions, Pub/Sub, Cloud Storage operations, logging and secrets access | PDF envelope, mostly inside free tiers | 3.00 |
| **Forecast total** | | **20.75** |

The first day used about USD 0.81. Spent plus forecast is about USD 21, against the USD 225 target and the USD 255 credit.
The budget gate above still applies before each run. Record the credit that the console shows after each session in this ledger.

| ID · owner | Depends on | Task and acceptance evidence |
| --- | --- | --- |
| P1 · Infrastructure ([#68](https://github.com/yegeb/b2b-starter/issues/68)) | A3, N2, Q3, I4, P5 | Write versioned Locust tasks, seeded fixture instructions and expected outcomes. Ensure concurrent merchant and approver actions select their own synthetic records. Record seed, mix and timings. Save a calibrated smoke result. **Status, 2 December 2026:** the tasks, fixture seeding, outcome check and run records are in [`loadtest/`](../../../loadtest/README.md), with Locust pinned to 2.47.0. The local calibration and local 10-user and 50-user smoke runs passed against the release images behind one path-routed hostname, and the backend records matched every journey ([results](../../../loadtest/results/README.md)). The default mix would exceed the P3 caps of PDFs and notifications, so P2 runs with the notification and quote document function triggers paused, and each run manifest records the trigger state ([side effects](../../../loadtest/README.md#side-effects)). The deployed calibration waits for K4 and P5. |
| P2 · Infrastructure | P1, K5, P6 | Run fixed/HPA pairs. Capture Locust CSVs with history, the P6 telemetry export, run parameters, commit and UTC timestamps. Hit the same HTTPS routes users use. Verify results include request latency, throughput, CPU/memory, errors and replica count for both configurations. **Preflight, 3 December 2026 ([#201](https://github.com/yegeb/b2b-starter/issues/201)):** `run_load.py` refuses a `fixed` or `hpa` run when the cluster is not at the start state of that mode and records the observed HPA, API replicas and nodes in `manifest.json` ([scaling mode preflight](../../../loadtest/README.md#scaling-mode-preflight)). A fixed run names its replica count with `--api-replicas`. A read-only check on the deployed cluster refused the `hpa` mode with two nodes up after the K5 ramps and refused the `fixed` mode while the HPA existed. |
| P3 · Infrastructure | P1, N4, Q4, Q5, I4, K4 | Run bounded async and retry checks. Record separate start, acceptance and completion times. Cap total jobs at 1,000 images, 1,000 PDFs and 10,000 notifications across the project. Track the PDF's 120,000 billed vCPU-second and 60,000 GiB-second ceilings across all three functions. Reconcile unique side effects against accepted jobs. **Status, 4 December 2026:** [`async_check.py`](../../../loadtest/README.md#async-check-p3) plans, runs and reconciles the check and refuses a run that would pass a cap. A smoke run and a full run of 25 image, 25 PDF and 185 notification jobs passed on the deployed functions: every job ended in its expected state, with one result and two derivatives for each published image, one PDF for each revision and one receipt for each send key ([results](../../../loadtest/results/README.md#async-check-p3)). A burst of 150 notifications forced 73 HTTP 429 refusals and 88 push timeouts, and Pub/Sub retries delivered every message once in effect, the last after 41 s. Duplicate deliveries of 5 notifications and 5 quote document requests left no second effect. After the runs the project had used 28 image jobs, 56 PDF jobs, 278 notification deliveries, 156 vCPU-seconds and 89 GiB-seconds. |
| P4 · Reviewer | G1, before each run and after P2–P3 | Reprice billable resources. Allocate 35 cluster test-hours as 5 setup, 15 interactive, 8 async, 7 repeat/analysis. Stop a run for incorrect outcomes, sustained saturation of the generator, projected target overrun or insufficient remaining credit. Save ledger and usage evidence with retained-resource forecast. After each session, check that the G2 budget and its five alert thresholds still exist, and price the G6 persistent inventory. |
| P5 · Infrastructure ([#126](https://github.com/yegeb/b2b-starter/issues/126)) | G1 quota, G2, G6, and K4 for the smoke run | Provision the temporary Locust VM in the G6 session root: e2-standard-2, a 10 GiB boot disk, the cluster's zone and no external IP (PDF §§3.1–3.2). It reaches the public entry point through Cloud NAT. Allow SSH only through IAP TCP forwarding. Install the Locust version that the repository pins. Create the VM only for evaluation sessions. Run a smoke test against both hostnames and record generator CPU. Copy the CSV files of each run off the VM before teardown. Check that destroy removes the VM and its disk. Record VM hours against the PDF's 40-hour allowance. |
| P6 · Infrastructure ([#127](https://github.com/yegeb/b2b-starter/issues/127)) | G4 Ops Agent, K2, P5 | Write a versioned telemetry export. For a run ID and a UTC window, it writes CSV series at the Locust sampling interval. The series cover desired and current API replicas, pending pods, CPU and memory for each Deployment, node count, and node CPU and memory. They also include PostgreSQL and Redis VM CPU and memory, generator CPU, and function instances and billable instance time. Read node, VM and function series from Cloud Monitoring. The G4 Ops Agent supplies VM memory, which Compute Engine does not report without an agent. Sample HPA and pod status from the cluster API. Do not enable log exports or VPC Flow Logs (PDF §3.4). On the P1 calibration run, check that each series covers the window and that the export marks gaps. Check that timestamps align with the Locust history within one interval. Record metric and log volume in P4. **Status, 2 December 2026:** the cluster sampler and the export are in [`loadtest/`](../../../loadtest/README.md#telemetry). `run_load.py --sample-cluster` runs the sampler beside Locust. The export writes the series on the 1 s grid of the Locust history, marks each gap, checks the alignment and records the metric reads and the ingested log and metric bytes for P4. Unit tests cover the series assembly, the gaps and the alignment with recorded kubectl and Cloud Monitoring responses. On the local P1 runs the grid aligned with the history. No cluster ran during this work, so the deployed check of each series waits for the first deployed calibration run. |

**Exit evidence.** Use paired charts with labeled units and sample intervals. Explain the observed bottleneck, error behavior, HPA delay and any generator limit. Cite actual outcomes. [Locust CSV output](https://docs.locust.io/en/2.37.8/configuration.html)
