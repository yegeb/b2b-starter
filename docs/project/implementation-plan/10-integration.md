# 10 · Implementation order and course submission

**Assignment.** Coordinator maintains task order. Reviewer checks evidence against the course brief. Each task's owner and acceptance test live in its numbered brief. Research proceeds in brief order. Build work follows the dependencies below.

| Milestone | Work and prerequisites | Acceptance gate |
| --- | --- | --- |
| 1 · Establish local behavior | Complete [A1–A5](01-application.md). Trace the original application before changing transitions. | Reproducible quote, approval and checkout evidence. Known authorization and build gaps have owners. |
| 2 · Separate the processes | Complete [R1–R3](02-runtime.md). Reuse the backend image for API and worker. | Cross-replica sign-in, worker consumption, Redis recovery and migration replay verified locally. |
| 3 · Add durable integrations | Complete [E1–E4](03-events.md), then local [N1–N3](04-notifications.md), [Q1–Q4](05-documents.md) and [I1](06-images.md). Implement I3 image conversion and I4 worker/catalog logic against local storage fixtures. Implement I5 stock-upload storage against a local storage emulator after the upload provider decision. Include the merchant action and any schema migration in the release source before K1. | A committed transition produces its intended effect. Replay and partial failure preserve the correct logical result. No function requires a private database connection. No upload path writes to the API's local disk. |
| 4 · Provision the foundation | Complete G1 and the initial P4 forecast before provisioning. Apply G2 with the budget alerts before any other billable resource, then provision K2 so test pods can verify G3–G4 identities and private access. Complete G5 on isolated restore targets. End each cloud session with the G6 teardown and start the next with the G6 recreate. [Foundation](07-foundation.md) · [Forecast](09-evaluation.md) | Private connectivity, verified PostgreSQL TLS, access boundaries, isolated restore and reviewed cost estimate. Budget alerts are active. A teardown leaves only the G6 persistent inventory. Record remaining trial hours and credit. |
| 5 · Deploy workloads and functions | Use K1’s backend digest and the K2 cluster to run K3. Bring up the K4 API route. Build the release storefront against that seeded API and finish K4. [GKE release](08-gke.md). Deploy [N4](04-notifications.md), [Q5](05-documents.md) and [I2–I4](06-images.md). Run I3 and I4 acceptance with real object generations after I2. Run I5 acceptance through the public entry point with two API replicas. Rebuild and redeploy affected images and apply compatible migrations if this trial requires code changes. | Two hostnames on one HTTPS entry point. A buyer sees the reviewed PDF, an approver gets the intended test notification, and the catalog shows the processed image. A stock Admin upload loads through every API replica. Direct private document reads fail. |
| 6 · Measure and recover | Verify [K5](08-gke.md). Provision the [P5](09-evaluation.md) generator and check the P6 telemetry export on the P1 calibration run. Then run P2–P4. Rehearse a G6 recreate, a G5 restart and recovery, and a costed G6 shutdown. | Fixed and HPA run data with aligned P6 telemetry, async completion evidence, preserved state and updated ledger. |
| 7 · Reproduce and submit | Complete D1–D5 below. | A second teammate can reproduce the deployed system from the repository and explain the observed results. |

## Release review on 19 November 2026

**Status on 29 November 2026.** Gates 1 and 2 passed their acceptance checks.
Issues [#16](https://github.com/yegeb/b2b-starter/issues/16) and [#17](https://github.com/yegeb/b2b-starter/issues/17) record the closure evidence, and GitHub shows milestones 01 and 02 as closed.

**Status on 1 December 2026.** Gate 3 met its acceptance checks on `main` at `aed80a0` in a full local replay.
The gate check found that CI skipped the 4 Q4 quote document browser tests, because turbo did not pass the emulator hosts to `test:e2e`.
Issue [#174](https://github.com/yegeb/b2b-starter/issues/174) records that check, and its fix closes the CI gap.

The rest of this section is the 19 November review.

The [application run](01-application.md) supplies real test inputs for E1, Q1 and P1. API approval and checkout succeeded. The original HTTP test command and ordinary buyer account screen failed. Both fixes passed their targeted checks in a disposable copy. Keep their implementation and clean-checkout verification in milestone 1. Verify independently on a clean checkout before using that journey as a success metric.

| Gate | Evidence artifact to record at implementation | Condition to advance |
| --- | --- | --- |
| Local baseline | A1 suite counts, A3 role-specific UI and HTTP observations, A5 online/offline builds | All original assertions execute, the ordinary buyer sees the sent revision, and the approver retains the correct queue. |
| Worker integrations | R2 process-tagged results, E4 replay log, N3 receipt, Q2 parsed sample, local stale-image-result fixture, I5 emulator upload | One logical effect per committed business key. Recovery succeeds after a worker restart. |
| First cloud run | G1 authorization and cost ledger. G2 reviewed Terraform plan and budget alerts. G4 TLS checks. K3 Job and digests. K4 public checks. I5 two-replica upload. Deployed I4 generation pair. G6 teardown inventory. | One Gateway, three workload Deployments, two private data VMs and three function outcomes. Reserve at least one approved session for D2 reproduction. |
| Submission | D2 clean-checkout record, P2 paired CSVs/figures with P6 telemetry, P3 end-to-end completion times, P4 spend and forecast, D4 video duration, D5 rehearsal record | A second team member can trace each rubric claim to the deployed revision. Include that revision, not credentials, in the GitHub README and report. |

Use staged dependencies for local and deployed tests. N2/Q2 can use test adapters before G3. E4 local replay validates handler behavior. Verify the actual trigger policy during N4/Q5. I1 defines the upload contract locally. Provision I2 after G2–G3 and complete the deployed reconciliation after K3. I5 uses a local storage emulator before G3 and runs its cluster check after K3. G5 uses isolated restore targets. K4 and P1 both depend on the buyer UI fix. A separate reviewer checked the ten briefs, the index, both PDFs and the cited application revision on 19 November 2026. The review corrected the I4 release order, the local image gate, concurrent quote edits, the credit comparison and the course originality evidence. Implementation, deployed checks and human partner review remain pending.

## Reproduction and evidence

| ID · owner | Depends on | Task and acceptance evidence |
| --- | --- | --- |
| D1 · Coordinator | Milestones 1–5 including G5, G6, K4, N4, Q5, I4 and I5 | Write the root README deployment procedure. Include tool versions, project and DNS prerequisites, state bootstrap, infrastructure plan/apply, budget alerts and secret provisioning. Include image builds, migration, seed, deployments, functions and health checks. Include the P5 workload generator, the P6 telemetry export and the G6 session teardown and recreate. Link real scripts and manifests at the implemented commit. |
| D2 · Reviewer | D1 | Start from a clean checkout in an authorized environment. Use the README to reach shop, Admin, worker, both private VMs and all three function outcomes. Record failures and fix the owning task. Run the G6 teardown and compare the remaining resources with the G6 persistent inventory. Record which resources stop billing and which remain chargeable after shutdown. Preserve required evidence and backups. |
| D3 · Coordinator | D2, P2–P4 | Draw the final diagram from the deployed system and show each entry in the deviation register below. Assemble the component interactions, deployment procedure, Locust configuration, charts, interpretation, limitations and actual cost breakdown. Put the application, Terraform, manifests, Locust scripts and replication README in the submission repo. Link each claim to a run ID, figure or source file. Cite the upstream starter and baseline commit. Identify the team-authored cloud design, Terraform, manifests, functions, integrations and experiment scripts by repository path and revision. |
| D4 · Reviewer | D3 | Record a demo of at most two minutes. Show one buyer/merchant flow, a function result and scaling evidence. Check runtime, readability and links from the final submission. Give the video to the D5 rehearsal. |
| D5 · Coordinator + reviewer ([#128](https://github.com/yegeb/b2b-starter/issues/128)) | D3, D4 | Build the in-class presentation deck from the D3 report. Cover the architecture as built, the deviations and the deployment procedure. Cover the Locust design, the charts and their interpretation, the cost against the $300 credit and the team-authored work. Cite a run ID, figure or source path on each results slide. Assign each section to a named team member. Run at least two timed rehearsals with both speakers against the course slot length. Fix overruns and figures that the audience cannot read. Keep the D4 video and screenshots as a fallback for each live step. Record the date, duration and deck revision of each rehearsal. D5 takes over the rehearsal step that the D4 issue ([#75](https://github.com/yegeb/b2b-starter/issues/75)) also names. |

## Traceability

The first table maps every element of the [architecture PDF](../tentative-cloud-architecture.pdf) to the tasks that deliver it.
The second table does the same for every requirement of the [course brief](<../CMPE 48A Term Project.pdf>).
Each row names the evidence that accepts the element or requirement.
A row is complete only when each listed task records its evidence.
During implementation, link that evidence from the owning brief and the task issue.
Section numbers refer to the PDF's printed headings, and page numbers refer to the course brief.

### Architecture PDF elements

| Element | PDF | Tasks | Acceptance evidence |
| --- | --- | --- | --- |
| Buyers, approvers and merchants with roles that the backend enforces | §2.1 | A3, A4, K4 | A4 ownership and company-scope suites pass in CI. K4 repeats a buyer and a merchant session through the public entry point. |
| HTTPS load balancer: one public entry point for the shop and API/Admin, with certificates | §1, §2.1 | G1, K4 | Gateway `Programmed`, each route `Accepted` and `ResolvedRefs`, active certificate, both hostnames on one address. |
| Google Cloud VPC with private data endpoints | §2.1 | G2, G4 | Firewall matrix with allowed and denied results. The data VMs have no external IP. |
| Public NAT for private hosts | §3.2 | G2, G6 | NAT in the session inventory. No VM has an external IP. |
| GKE Standard in one `us-central1` zone, one or two e2-standard-2 nodes with 50 GiB disks | §2.1, §3.1 | K2 | Measured allocatable resources, request budget and peak scheduling on at most two nodes. The P2 runs of #69 raised the cap to four nodes for the HPA peak of eight API pods. |
| Storefront Deployment | §1, §2.1 | K1, K4 | Release digest, healthy rollout and shop hostname checks. |
| Medusa API + Admin Deployment | §1, §2.1 | R1, R2, K1, K3, K4 | Healthy replicas, one session across replicas, Admin assets through the public entry point. |
| API horizontal pod autoscaling compared with fixed replicas | §2.1, §3.3 | K5, P2 | HPA conditions, replica counts and paired fixed/HPA runs. |
| Medusa worker Deployment without a public Service | §1, §2.1 | R2, K3 | Worker consumption and restart in the cluster. No Service selects the worker. |
| Worker event bridge to Pub/Sub with publication and retry | §2.1 | E1–E4 | E3 replay keeps the business ID. E4 failure table shows bounded failures and recovered valid work. |
| Worker checks image-processing results | §1, §2.1 | I4 | A late older result does not replace the newer image, also after a worker restart. |
| PostgreSQL VM with a persistent disk, backups and recovery | §2.1, §3.1 | R3, G4, G5 | Mounted data disk, verified TLS connection, isolated restore with compared IDs. |
| Redis VM with a persistent disk, persistence and recovery | §2.1, §3.1 | R1, R2, G4, G5 | Password-protected Redis on the VM and a restored pending job. |
| Original-image Cloud Storage with an object-finalized Eventarc trigger | §1, §2.1 | I1, I2, I5 | One logical job for each new original. A derivative or a stock upload starts no job (DV2). |
| Image-processing function | §2.1 | I2, I3 | Valid and invalid media fixtures, replay of one generation and a bounded failure. |
| Processed-image storage: public catalog images and private results | §2.1 | I2, I3, I4, I5 | Anonymous reads of catalog images succeed. Anonymous reads of private results fail. |
| Pub/Sub with separate notification and document topics | §2.1 | E2, E3, G2 | Two topics in the reviewed plan. Each message reaches the intended function. |
| Notification function | §2.1 | N1–N4 | Synthetic approval and order events with correlated logs and receipts. An unrelated company receives no notification. |
| Email provider with a test delivery mechanism | §2.1, §3.4 | N2, N4 | Captured messages and redacted receipts in the private bucket. The capture transport replaces the provider (DV3). |
| Quote-document function from an authorized request and a snapshot | §1, §2.1 | Q1, Q2, Q5 | The parsed PDF matches the frozen snapshot. One PDF exists for each revision. The worker publishes the request (DV1). |
| Private quote-PDF storage with API-authorized download | §1, §2.1 | Q3, Q4, Q5 | An authorized buyer download succeeds. Anonymous, unrelated-buyer and direct object reads fail. |
| Authorized access for uploads, functions and data services | §2.1 | G3, G4 | Actor, resource and operation matrix with one allowed and one denied check for each boundary. |
| Three second-generation functions with zero minimum and two maximum instances and no VPC connector | §3.1, §3.2 | N4, Q5, I2 | Function settings in the reviewed plan. No connector resource. |
| One zone for nodes and VMs, one region for functions, buckets and registry | §3.1 | G2, K2, I2 | Locations in the reviewed plan. |
| Cloud Build, Artifact Registry and a digest inventory | §3.2 | K1, G2 | Recorded digests, the registry in the reviewed plan and the scanning setting. |
| Secret Manager for runtime secrets | §3.2 | G2, G3 | Secret containers in the plan, values outside state and accessor grants for each identity. |
| Logging and Monitoring inside the log allowance | §3.2, §3.4 | P6, P4 | Exported telemetry series. Measured log and metric volume in the ledger. |
| Optional Cloud DNS and a Google-managed certificate | §3.2, §3.4 | G1, K4 | DNS answers and certificate state, after the HTTPS domain decision. |
| Temporary e2-standard-2 Locust VM, planned for 40 hours in the tentative architecture | §3.1, §3.3 | P5 | The VM exists only in evaluation sessions. Its hours are in the ledger. |
| Evaluation allowance and staged load of 10, 25 and 50 users, with 100 optional. Latency, throughput, errors, CPU, memory, replicas and the time until a PDF or image is ready | §3.3 | P1, P2, P3, P6 | Run IDs, Locust CSVs, aligned telemetry and completion times. |
| $225 working target, $75 reserve and the function usage envelope | §3, §3.2 | G1, P3, P4 | Ledger with spend, forecast and the 09 budget gate. |
| Budget alerts at $50, $100, $150, $200 and $250, and a credit check after each session | §3.4 | G2, P4 | Budget with five thresholds before any other billable resource. Credit recorded after each session. |
| Delete the cluster, load balancer, addresses and NAT between sessions, stop the data VMs, and keep backups and an inventory | §3.4 | G6, G5, P4 | The teardown inventory lists only persistent resources. Synthetic records survive a recreate. |
| Caps on nodes, API replicas, function instances, request volumes and log retention | §3.4 | K2, K5, N4, Q5, I2, P3, P6 | Caps in the manifests and the reviewed plan. P3 job caps applied. |

### Course requirements and grading

| Requirement | Course brief | Tasks | Acceptance evidence |
| --- | --- | --- | --- |
| Original cloud design and implementation, with reused application source allowed | p. 1 | D3 | Upstream license and starter revision. Team-authored design, Terraform, manifests, functions and scripts by path and revision. |
| Containerized workloads on Kubernetes, deployed for scale with Deployments and HPA | p. 1 | K3, K4, K5 | Three Deployments, the API HPA manifest and scaling observations. |
| Virtual machines with a functional role | p. 1 | G4, G5 | The application uses PostgreSQL and Redis on the VMs. Isolated restore results. |
| Google Cloud Functions | p. 1 | N4, Q5, I2, I3 | Three deployed functions, each with an end-to-end outcome. |
| Performance tests with Locust and realistic user behavior | p. 1 | P1, P5 | Versioned Locust tasks, the journey mix and a calibrated smoke result. |
| Independent and dependent variables | p. 1 | P2, P3 | Run parameters for each run ID. |
| Request latency, throughput, CPU and memory, and error rates under load | p. 1 | P2, P3, P6 | Locust CSVs with aligned telemetry. |
| Report: cloud architecture diagram | p. 2 | D3 | Final diagram of the deployed system with every deviation below. |
| Report: each component and how the components interact | p. 2 | D3 | One description for each row of the first table. |
| Report: step-by-step deployment process | p. 2 | D1, D2, D3 | README procedure and the D2 clean-checkout record. |
| Report: Locust experiment design and parameter configuration | p. 2 | P1, P2, D3 | Experiment design, run parameters and the journey mix. |
| Report: visualized performance results | p. 2 | P2, P3, P6, D3 | Paired charts with labeled units and sample intervals. |
| Report: explanation of the observed results | p. 2 | P2, P3, D3 | Bottleneck, error behavior, HPA delay and generator limits, with cited runs. |
| Report: cost breakdown within the $300 trial credit | p. 2 | G1, P4, D3 | Actual spend reconciled to the credit, with the retained-resource forecast. |
| Deliverable: a fully working system on GCP | p. 2 | Milestone 5 gate, D2 | Gate evidence and the D2 reproduction. |
| Deliverable: demo video of at most two minutes | p. 2 | D4 | Playable video and its measured duration. |
| Deliverable: repository with application source, deployment scripts and manifests, Locust scripts and a replication README | p. 2 | G2, G6, K1–K5, P1, P5, P6, D1 | Paths at the release revision and the README procedure. |
| Use GCP, stay within the $300 trial credit and monitor spending | p. 2 | G1, G2, P4 | Budget alerts, session ledger and final reconciliation. |
| Bonus: Terraform-based deployment (+5%) | p. 3 | G2, G6, P5 | Terraform files, provider lockfile and a repeat plan with no changes. |
| Grading: technical report content (45%) | p. 3 | D3 | Every report row above has evidence. |
| Grading: in-class presentation quality (25%) | p. 3 | D5 | Deck revision and rehearsal records. |
| Grading: repository organization and reproducibility (15%) | p. 3 | D1, D2 | README procedure and the clean-checkout record. |
| Grading: demo video clarity and presentation quality (15%) | p. 3 | D4 | Video duration and readability check. |

## Deviations from the architecture PDF

The PDF is the target design.
Record a deviation only when the plan or a test result differs from the PDF.
Give each entry an ID, the reason and the test that shows the difference.
D3 draws the final diagram from the deployed system and shows every entry.

| ID | PDF shows | Plan or result | Reason | Test | Final report |
| --- | --- | --- | --- | --- | --- |
| DV1 | The §1 diagram draws the "quote PDF request and snapshot" arrow from the API to Pub/Sub. §2.1 says that Pub/Sub carries the requests "from Medusa". | The API writes the reviewed snapshot and a publication intent in one module transaction (Q1, E2). The worker publishes the intent to the `quote-documents` topic (E3). | A publish inside the API request can lose the request when the process stops between the commit and the publish. It also makes merchant send wait for Pub/Sub. The worker retries and reconciles pending intents after a restart. | E3 interrupted-publish replay and the Q2 fixture | D3 draws the request arrow from the worker and keeps the snapshot write on the API. |
| DV2 | §2.1 says that original-image Cloud Storage stores product images uploaded through the API and that a finalized object starts processing. | The I1 merchant action writes originals and starts processing. A stock Admin upload goes to the catalog upload prefix (I5) and starts no image job. | The Medusa dashboard uploads a file before it associates the file with a product, and it attaches the returned public URL at once ([06](06-images.md)). The worker has no product ID to reconcile for a stock upload. | I1 synthetic upload and the I5 cluster check | D3 shows both upload paths. |
| DV3 | §2.1 shows an e-mail provider that sends the prepared notifications to their recipients and allows a test delivery mechanism during development. | The notification function uses a capture transport only, also in the deployed system. It writes each rendered message and its redacted receipt to a private bucket and sends no e-mail (N2). | The team selected option (b) of the e-mail delivery decision on 30 November 2026. It needs no external account, sender domain or secret, and it has no cost outside the trial credit. It does not prove delivery to a real inbox. | N2 emulator suite | D3 draws the function writing to the private capture bucket instead of an e-mail provider. |
| DV4 | §3.4 sets account-level budget alerts at $50, $100, $150, $200 and $250. | The G2 budget filters on project `b2b-starter-48a` only and uses TRY amounts: 12,709 TRY in total, with thresholds at 20, 40, 60, 80 and 100 percent ([G2](07-foundation.md#g2--terraform-foundation-network-and-budget)). | The billing account already has spend from earlier use, so an account-level budget would count costs from outside this project. The account bills in TRY, and a budget must use the account currency. | `gcloud billing budgets describe` on 2 December 2026 | The cost section states the project scope and the TRY conversion. |

The final diagram also shows resources that the PDF names only in its cost section, and resources that the plan adds.
These are Cloud NAT, Artifact Registry, Secret Manager, Cloud Monitoring, the Locust VM, the Terraform state bucket and the private capture bucket of the notification messages and receipts (N2, N3).

**Closure rule.** Record the actual verification date and artifact at each gate. Keep an open requirement visible when only a plan, fixture or static inspection exists. Reconcile the diagram and the cost ledger to the system the team actually deploys. [Course brief](<../CMPE 48A Term Project.pdf>)
