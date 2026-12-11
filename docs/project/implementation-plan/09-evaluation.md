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

**Scope and account.** This ledger covers `b2b-starter-48a` only, in UTC.
The billing account uses TRY and also pays for `project-a54d83b5-6f4d-4636-af6`, which this account cannot inspect.
Do not attribute that project's charges to this project.
The team reported about USD 255 of the original USD 300 credit remaining on 2 December and an estimated expiry around 24 December.
Daily project charges remain pending.
At about 09:14 UTC on 11 December the console showed TRY 5,969.99 of trial credit remaining and 13 days left.
At 50.833 TRY per USD the balance is about USD 117.44.
The credit is held in TRY, so its USD value changes with the exchange rate.
The estimate below is not a billing statement or a current credit balance.

**Budget check, 11 December 2026.** Read-only `gcloud billing budgets list` and `describe` returned the project-filtered `b2b-starter-48a trial spend` budget.
Its amount is TRY 12,709 before credits and its current-spend thresholds are 20, 40, 60, 80 and 100 percent.
The amount represents USD 250 at the bootstrap rate of 50.833 TRY per USD, not a live exchange rate.
The account also has a separate TRY 1 monthly budget without a project filter.
The budget is separate from the credit balance shown in the console.
Check the console and the exchange rate before the next session and apply the budget gate above.

**List rates, checked 11 December 2026.** These are USD rates for us-central1, before taxes, credits and negotiated discounts.
The [saved Cloud Billing Catalog SKUs](../cost/compute-catalog-20261211.json) give the vCPU and memory rates used for the VM prices.
The estimate uses both vCPU and memory for each machine type.
The [VM price page](https://cloud.google.com/products/compute/pricing), [disk and snapshot prices](https://cloud.google.com/compute/disks-image-pricing), [network prices](https://cloud.google.com/vpc/network-pricing), [load balancer prices](https://cloud.google.com/load-balancing/pricing), [GKE prices](https://cloud.google.com/kubernetes-engine/pricing), [Cloud Run prices](https://cloud.google.com/run/pricing) and [Artifact Registry prices](https://cloud.google.com/artifact-registry/pricing) define the other rates.

| Resource | List rate in USD |
| --- | ---: |
| `e2-small` / `e2-medium` / `e2-standard-2` / `e2-standard-4` | 0.01675 / 0.03351 / 0.06701 / 0.13402 per hour |
| `t2d-standard-4` / `t2d-standard-8` | 0.168984 / 0.337968 per hour |
| `c2d-standard-4` / `c2d-standard-8` | 0.181596 / 0.363192 per hour |
| Standard / balanced persistent disk | 0.04 / 0.10 per GiB-month |
| Standard snapshots, regional / US multi-region | 0.05 / 0.083 per GiB-month, compressed stored bytes |
| Global static address | 0.01 per idle hour; no address charge when attached to a forwarding rule |
| HTTPS forwarding rules / processing | 0.025 per hour for the first five / 0.008 per GiB |
| Public NAT | 0.0014 per assigned VM-hour up to 32 VMs, 0.005 per NAT IP-hour, 0.045 per GiB processed |
| Zonal GKE Standard management | 0.10 per cluster-hour; up to USD 74.40 monthly credit per billing account |
| Cloud Run functions, active | 0.000024 per vCPU-second, 0.0000025 per GiB-second, 0.40 per million requests, before free tier |
| Artifact Registry | 0.10 per GiB-month, first 0.5 GiB-month free per billing account |

The GKE credit is shared at the billing-account level, so the table below keeps the full management fee.
The other project may also use account-level free tiers.
The three second-generation functions have zero minimum instances.
Monitoring reports 2,333.14 billable instance-seconds on 4-6 December, with no points returned for the other days in this query.
Missing points are not proof of zero usage.
Function configuration and request counts determine its final charge.
The monitoring export reports 47.34 billion project log bytes for 2-10 December, below the [50 GiB per project monthly logging allotment](https://cloud.google.com/logging/pricing), subject to other December usage and excluded log classes.

**Daily ledger.** The resource-hours are Monitoring uptime, grouped by UTC day.
Node-hours aggregate nodes of different sizes.
Data-hours combine PostgreSQL, Redis and the brief G5 restore VMs.
The cache Redis runs as a second process on the Redis VM, not a second compute VM.
Cluster and balancer hours use the audit event intervals, rounded to 0.01 hour.
The [usage evidence and calculation](../cost/README.md) retain machine types, rates, inputs and limitations.
The 11 December row projects a full idle day using the inventory observed that morning.

| UTC date | Node h | Data h | Locust h | Cluster h | Balancer h | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 Dec | 2.85 | 6.43 | 0.00 | 3.56 | 0.00 | 0.96 |
| 3 Dec | 22.32 | 36.29 | 0.00 | 18.15 | 14.09 | 5.23 |
| 4 Dec | 24.09 | 43.17 | 13.37 | 21.58 | 15.30 | 6.82 |
| 5 Dec | 43.32 | 29.70 | 14.97 | 14.98 | 14.72 | 10.14 |
| 6 Dec | 102.84 | 48.00 | 24.00 | 24.00 | 24.00 | 25.15 |
| 7 Dec | 75.58 | 47.97 | 24.00 | 24.00 | 24.00 | 22.96 |
| 8 Dec | 104.00 | 48.00 | 24.00 | 24.00 | 24.00 | 31.98 |
| 9 Dec | 126.87 | 47.97 | 24.00 | 24.00 | 24.00 | 40.39 |
| 10 Dec | 24.78 | 23.95 | 8.28 | 11.97 | 11.76 | 10.01 |
| 11 Dec, projected | 0 | 0 | 0 | 0 | 0 | 0.60 |
| **Total** | **526.65** | **331.48** | **132.62** | **166.24** | **151.87** | **154.22** |

The total uses unrounded daily estimates.
The estimates include VM compute, node and generator disks, persistent disks, observed snapshots, the reserved address, registry storage, secrets, forwarding rules, approximate NAT VM and IP hours, measured NAT and balancer bytes, and gross cluster management.
They exclude internet egress, build, function, bucket and operation charges.
Snapshot bytes are from the 11 December inventory, not historical storage measurements, and deleted snapshots are missing.
The estimates therefore cannot establish actual spending or a strict upper or lower bound.
The Monitoring sampling and hourly machine-type assignment also introduce small timing errors.

**Console actual, whole term.** The team supplied a project-filtered Billing Cost breakdown for 10 November through 11 December 2026, read at about 09:14 UTC on 11 December.
The December-only view has the same totals, so this project had no November charges.
No other project appears in the project-filtered view.

| Billing Reports item | TRY | USD at 50.833 TRY per USD |
| --- | ---: | ---: |
| Usage cost before discounts and credits | 8,232.30 | about 161.95 |
| Spending-based discounts | -1,137.75 | about -22.38 |
| Promotional credits, trial credit | -7,094.56 | about -139.57 |
| Total discounts and credits | -8,232.31 | about -161.95 |
| Reported subtotal and total | 0.00 | 0.00 |

The discounts and promotional credits cover the usage cost, with a TRY 0.01 difference in the displayed amounts.
The trial credit covered TRY 7,094.56, not the full usage cost.
At the stated rate the usage cost is USD 161.9479, about USD 161.95 when rounded to cents.
That is USD 7.73, or about 5.0 percent, above the USD 154.22 estimate, using the estimate as the denominator.
The periods do not match: the console total includes 1 December and part of 11 December, while the estimate starts on 2 December and projects all of 11 December.
The estimate also excludes some charges and keeps the gross GKE management fee.
The difference is therefore not a like-for-like error measure.
The console figures do not supply daily charges.
A separate account-wide view shows that the other project used TRY 1,363.08 and consumed TRY 1,294.99 of promotional credit, mostly in November.
Those charges are excluded from this project ledger, but they draw on the same account-wide trial credit.

The tentative architecture used planning quantities, not course limits.
The current observations compare with them as follows.

| Resource | Planning quantity | Observed through 10 December |
| --- | ---: | ---: |
| Cluster | 200 hours | about 166.24 hours |
| GKE nodes | 280 aggregate hours | 526.65 sampled hours |
| PostgreSQL / Redis | 250 hours each | 165.58 / 165.66 sampled hours |
| Balancer / NAT | 250 hours each | 151.87 balancer hours / about 166.24 cluster-hours as a NAT proxy |
| Locust VM | 40 hours | 132.80 elapsed hours across two sessions |

The final Locust VM existed from 5 December 09:01:30 to 10 December 08:17:35 UTC, about 119.27 elapsed hours and USD 7.99 of VM compute at the list rate.
A previous 4 December session added 13.53 elapsed hours according to its teardown summary.
Together these are about 132.80 elapsed hours and USD 8.90 of VM compute, compared with the tentative architecture's 40-hour, USD 2.69 planning estimate.
The final VM stayed up for the multi-day final measurement campaign.
The course assignment specifies the trial credit, not a 40-hour generator limit.
The 132.62 Monitoring hours in the table differ from elapsed time because of sampling.

**Forecast from the 11 December inventory.** Teardown ended at 11:59:58 UTC on 10 December.
The data VMs are stopped, while 20 GiB standard boot disks, 50 GiB balanced data disks, 46 snapshots with 72.51 billion stored bytes, the global address, registry and buckets remain.
The registry reports about 2.26 GiB.
Cloud Monitoring reports a daily mean of about 47 MB across the buckets at the 11 December sample, less than USD 0.001 per day at the standard regional storage rate.
The model prices these retained items and 13 secret versions at about USD 0.60 per day, with bucket storage rounded below one cent per day.
Actual snapshot storage can change if snapshots are created, expire or are deleted.

| Remaining item | Assumption | Estimated USD |
| --- | --- | ---: |
| Retained inventory after 11 December | 13 full days, 12-24 December, at 0.60 per day | 7.80 |
| Professor evaluation | 4 hours including `session-recreate` with `B2B_SIZING=trial-max` and `B2B_FIXED_NODE_POOL=0`, two resting `t2d-standard-4` nodes, data VMs, cluster, balancer and NAT, without Locust | 2.94 |
| Demo recording | 2 hours at the same resting layout | 1.47 |
| **Forecast after the 11 December row** | | **12.21** |

The modeled 2-11 December total plus the forecast after 11 December is about USD 166.43 before the GKE credit and other adjustments.
As a separate planning comparison, the USD 161.95 whole-term project usage plus USD 12.21 for 12-24 December and up to USD 0.60 for the rest of 11 December is about USD 174.76.
This comparison uses the stated fixed exchange rate and includes a conservative full-day amount for 11 December after the export.
It remains below the USD 225 working target, subject to omitted charges and exchange-rate changes.
Across both projects, the console shows TRY 8,389.55 of promotional credit used and TRY 5,969.99 remaining.
Their sum is TRY 14,359.54, consistent with a USD 300 grant converted at about 47.9 TRY per USD when issued.
At the ledger rate, used and remaining are about USD 165.04 and USD 117.44, or USD 282.48 together.
Adding the USD 12.81 gross project forecast for the rest of 11 December and 12-24 December gives about USD 177.85 of account credit used plus project forecast, against USD 282.48 used plus remaining.
The forecast alone is about USD 104.63 below the reported remaining credit.
This assumes the forecast is covered by trial credit and that the balance, exchange rate and other project usage do not change.
Recheck the credit balance and project usage before applying the budget gate.

| ID · owner | Depends on | Task and acceptance evidence |
| --- | --- | --- |
| P1 · Infrastructure ([#68](https://github.com/yegeb/b2b-starter/issues/68)) | A3, N2, Q3, I4, P5 | Write versioned Locust tasks, seeded fixture instructions and expected outcomes. Ensure concurrent merchant and approver actions select their own synthetic records. Record seed, mix and timings. Save a calibrated smoke result. **Status, 2 December 2026:** the tasks, fixture seeding, outcome check and run records are in [`loadtest/`](../../../loadtest/README.md), with Locust pinned to 2.47.0. The local calibration and local 10-user and 50-user smoke runs passed against the release images behind one path-routed hostname, and the backend records matched every journey ([results](../../../loadtest/results/README.md)). The default mix would exceed the P3 caps of PDFs and notifications, so P2 runs with the notification and quote document function triggers paused, and each run manifest records the trigger state ([side effects](../../../loadtest/README.md#side-effects)). The deployed calibration waits for K4 and P5. |
| P2 · Infrastructure | P1, K5, P6 | Run fixed/HPA pairs. Capture Locust CSVs with history, the P6 telemetry export, run parameters, commit and UTC timestamps. Hit the same HTTPS routes users use. Verify results include request latency, throughput, CPU/memory, errors and replica count for both configurations. **Preflight, 3 December 2026 ([#201](https://github.com/yegeb/b2b-starter/issues/201)):** `run_load.py` refuses a `fixed` or `hpa` run when the cluster is not at the start state of that mode and records the observed HPA, API replicas and nodes in `manifest.json` ([scaling mode preflight](../../../loadtest/README.md#scaling-mode-preflight)). A fixed run names its replica count with `--api-replicas`. A read-only check on the deployed cluster refused the `hpa` mode with two nodes up after the K5 ramps and refused the `fixed` mode while the HPA existed. |
| P3 · Infrastructure | P1, N4, Q4, Q5, I4, K4 | Run bounded async and retry checks. Record separate start, acceptance and completion times. Cap total jobs at 1,000 images, 1,000 PDFs and 10,000 notifications across the project. Track the PDF's 120,000 billed vCPU-second and 60,000 GiB-second ceilings across all three functions. Reconcile unique side effects against accepted jobs. **Status, 4 December 2026:** [`async_check.py`](../../../loadtest/README.md#async-check-p3) plans, runs and reconciles the check and refuses a run that would pass a cap. A smoke run and a full run of 25 image, 25 PDF and 185 notification jobs passed on the deployed functions: every job ended in its expected state, with one result and two derivatives for each published image, one PDF for each revision and one receipt for each send key ([results](../../../loadtest/results/README.md#async-check-p3)). A burst of 150 notifications forced 73 HTTP 429 refusals and 88 push timeouts, and Pub/Sub retries delivered every message once in effect, the last after 41 s. Duplicate deliveries of 5 notifications and 5 quote document requests left no second effect. After the runs the project had used 28 image jobs, 56 PDF jobs, 278 notification deliveries, 158 vCPU-seconds and 90 GiB-seconds. |
| P4 · Reviewer | G1, before each run and after P2–P3 | Reprice billable resources. Allocate 35 cluster test-hours as 5 setup, 15 interactive, 8 async, 7 repeat/analysis. Stop a run for incorrect outcomes, sustained saturation of the generator, projected target overrun or insufficient remaining credit. Save ledger and usage evidence with retained-resource forecast. After each session, check that the G2 budget and its five alert thresholds still exist, and price the G6 persistent inventory. **Status, 11 December 2026:** usage evidence and a partial list-price estimate are recorded above. The project-scoped whole-term usage cost is recorded above. The console credit balance and discount split are recorded above. Daily charges remain pending. |
| P5 · Infrastructure ([#126](https://github.com/yegeb/b2b-starter/issues/126)) | G1 quota, G2, G6, and K4 for the smoke run | Provision the temporary Locust VM in the G6 session root: e2-standard-2, a 10 GiB boot disk, the cluster's zone and no external IP (PDF §§3.1–3.2). It reaches the public entry point through Cloud NAT. Allow SSH only through IAP TCP forwarding. Install the Locust version that the repository pins. Create the VM only for evaluation sessions. Run a smoke test against both hostnames and record generator CPU. Copy the CSV files of each run off the VM before teardown. Check that destroy removes the VM and its disk. Record VM hours against the tentative architecture's 40-hour planning estimate. **Status, 11 December 2026:** the two sessions totaled about 132.80 elapsed hours, including 119.27 hours in the final campaign, as recorded in P4. |
| P6 · Infrastructure ([#127](https://github.com/yegeb/b2b-starter/issues/127)) | G4 Ops Agent, K2, P5 | Write a versioned telemetry export. For a run ID and a UTC window, it writes CSV series at the Locust sampling interval. The series cover desired and current API replicas, pending pods, CPU and memory for each Deployment, node count, and node CPU and memory. They also include PostgreSQL and Redis VM CPU and memory, generator CPU, and function instances and billable instance time. Read node, VM and function series from Cloud Monitoring. The G4 Ops Agent supplies VM memory, which Compute Engine does not report without an agent. Sample HPA and pod status from the cluster API. Do not enable log exports or VPC Flow Logs (PDF §3.4). On the P1 calibration run, check that each series covers the window and that the export marks gaps. Check that timestamps align with the Locust history within one interval. Record metric and log volume in P4. **Status, 2 December 2026:** the cluster sampler and the export are in [`loadtest/`](../../../loadtest/README.md#telemetry). `run_load.py --sample-cluster` runs the sampler beside Locust. The export writes the series on the 1 s grid of the Locust history, marks each gap, checks the alignment and records the metric reads and the ingested log and metric bytes for P4. Unit tests cover the series assembly, the gaps and the alignment with recorded kubectl and Cloud Monitoring responses. On the local P1 runs the grid aligned with the history. No cluster ran during this work, so the deployed check of each series waits for the first deployed calibration run. |

**Exit evidence.** Use paired charts with labeled units and sample intervals. Explain the observed bottleneck, error behavior, HPA delay and any generator limit. Cite actual outcomes. [Locust CSV output](https://docs.locust.io/en/2.37.8/configuration.html)
