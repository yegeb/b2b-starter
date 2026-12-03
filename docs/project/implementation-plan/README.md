# GCP implementation roadmap

**Current state on 29 November 2026.**
Milestones 1 and 2 of the [release sequence](10-integration.md) are complete on `main`.
Brief 01 verified the application baseline (A1–A5), and brief 02 verified the API, worker and Redis process split (R1–R3).
The pull request checks repeat both results on every change.
The milestone 4 foundation (G1–G4, K2, G6) exists in project `b2b-starter-48a` since 2 December 2026. Between sessions only the G6 persistent inventory stays.
The next work is milestone 3, the local integrations of briefs 03–06, before any GCP spend.
[Application evidence](01-application.md) · [Runtime evidence](02-runtime.md) · [HTTP suite results](../../../apps/backend/integration-tests/http/README.md)

The ten briefs specify the implementation backlog. Local observations cover the application and selected process boundaries. The cloud-facing briefs specify interfaces, dependencies and acceptance tests. The account owner must supply quota, credit, DNS and sender evidence before a deployed trial. Follow the [release sequence](10-integration.md) when building.

The [course requirements](<../CMPE 48A Term Project.pdf>) govern acceptance.
The [architecture PDF](../tentative-cloud-architecture.pdf) is the target design.
Its file name keeps the word "tentative" from the submission.
Implement the PDF architecture first.
Change it only after a test shows a need, and record each change in the [deviation register](10-integration.md#deviations-from-the-architecture-pdf).
The [traceability tables](10-integration.md#traceability) map every PDF element and course requirement to the tasks and evidence that deliver it.
Claims about the application cite the revision in the evidence of each brief.
The roadmap started from `fc5f49ab9e05fee4c094c9d7a5a79f6c950d2935`, the fetched `main` revision on 19 November 2026.
Track work on the roadmap in [issue #15](https://github.com/yegeb/b2b-starter/issues/15).

## GitHub tracking

[Issue #15](https://github.com/yegeb/b2b-starter/issues/15) is the parent
for the ten workstream issues linked below. Each issue contains task IDs and
acceptance checks from its brief. The [milestones](https://github.com/yegeb/b2b-starter/milestones)
follow the seven gates in the [release sequence](10-integration.md). Some
workstream issues span gates, so their milestone does not replace the release
sequence.
Milestone numbers 1–7 name release gates, and brief numbers 01–10 name workstreams.
If an issue and its brief differ, the brief on `main` governs.

Before starting a task, check its current issue, related PRs, and milestone on
GitHub. Record implementation evidence and blockers in the owning brief and
the issue. Update the task checklist when its acceptance criteria are met.
Create a sub-issue when a task needs its own owner, PR, or acceptance check.
Link the new issue to its parent, task ID, dependencies, and relevant brief.
Keep labels, milestones, and any project board current. Close an issue when its
outcome is complete. Close a milestone when its release gate is verified and
its assigned work is complete. If GitHub is unavailable, report pending updates
and reconcile them when access returns.

## Research sequence and coverage

Work on one brief at a time. The sequence below orders investigations. The [release sequence](10-integration.md) orders implementation across those investigations.

| Session | Lead | Prerequisite evidence | Course or architecture coverage | Current state |
| --- | --- | --- | --- | --- |
| [01 · Application baseline](01-application.md) ([#16](https://github.com/yegeb/b2b-starter/issues/16)) | Backend, then frontend | Course brief and source revision | Buyers, approvers, merchants, existing code, test fixtures | Complete on 26 November 2026. CI runs the HTTP, browser, type and storefront build checks. |
| [02 · Redis and processes](02-runtime.md) ([#17](https://github.com/yegeb/b2b-starter/issues/17)) | Backend | 01 process entry points and tests | API/Admin, worker, PostgreSQL migrations, Redis coordination | Complete on 29 November 2026. CI runs the Redis provider, two-API and migration replay checks. VM recovery moves to G5. |
| [03 · Business events](03-events.md) ([#18](https://github.com/yegeb/b2b-starter/issues/18)) | Backend | 01 transitions and 02 worker boundary | Redis-backed application events, worker bridge, two Pub/Sub topics | Commerce transition boundaries traced (E1). Durable publication intents and the worker reconciliation pass implemented locally (E2). Worker publisher with bounded retry and interrupted-publish replay implemented against the Pub/Sub emulator (E3). Failure trials pending (E4). |
| [04 · Notifications](04-notifications.md) ([#19](https://github.com/yegeb/b2b-starter/issues/19)) | Backend | 03 notification contract | Notification function and email delivery | Capture transport only, decided on 30 November 2026. N1, N2 and N3 done locally. N4 open. |
| [05 · Quote documents](05-documents.md) ([#20](https://github.com/yegeb/b2b-starter/issues/20)) | Backend, then frontend | 01 quote trace and 03 document contract | Quote function, private PDFs, authorized downloads | Version and access design proposed. The request publisher differs from the PDF diagram (DV1). |
| [06 · Product images](06-images.md) ([#21](https://github.com/yegeb/b2b-starter/issues/21)) | Backend, then infrastructure | 01 catalog and worker inputs | Originals, Eventarc, image function, catalog, private results, stock Admin uploads in Cloud Storage | Admin upload and attachment traced in the installed packages. Stock Admin uploads use a Cloud Storage file provider, implemented locally (I5). Processing trial pending. |
| [07 · Foundation and VMs](07-foundation.md) ([#22](https://github.com/yegeb/b2b-starter/issues/22)) | Infrastructure | 02–06 identities and access needs | VPC, IAM, Terraform, budget alerts, dedicated data VMs with PostgreSQL TLS, session teardown and recreate | G1–G4 and G6 applied and verified in the project on 2 December 2026. G5 data disk snapshots and an isolated restore verified on 3 December 2026. HTTPS domain open. |
| [08 · GKE and HTTPS](08-gke.md) ([#23](https://github.com/yegeb/b2b-starter/issues/23)) | Infrastructure | 01 build inputs and 07 network | Images, registry, three Deployments, API HPA, HTTPS entry point | Build ordering tested locally. CI builds the storefront with the API unavailable and available. K2 cluster and request budget measured on 2 December 2026. Release, TLS and HPA trials pending. |
| [09 · Performance and cost](09-evaluation.md) ([#24](https://github.com/yegeb/b2b-starter/issues/24)) | Infrastructure, then reviewer | 03–08 functional outcomes and resource limits | Locust VM, telemetry export, charts, cost and trial evidence | Experiment design proposed. P4 ledger started on 2 December 2026, with a USD 21 forecast against the USD 225 target. |
| [10 · Integration and submission](10-integration.md) ([#25](https://github.com/yegeb/b2b-starter/issues/25)) | Coordinator, then reviewer | Findings and task IDs from 01–09 | Reproducible deployment, GitHub README, report, presentation deck and rehearsal, video | Task order, traceability tables and deviation register drafted. |

## Decisions and constraints

- Use one zonal GKE Standard cluster in `us-central1`. Deploy the storefront, Medusa API/Admin, and worker separately. Compare fixed API replicas with API HPA. Keep storefront replicas fixed for that comparison. Deploy all three functions.
- Use Terraform for GCP resources. Use versioned Kubernetes manifests for workloads, Services, Gateway and routes. Give the Gateway controller ownership of the generated load balancer resources. Assign resource ownership before writing Terraform.
- Keep PostgreSQL and Redis on separate private VMs. Keep functions outside the database network. Expose one public HTTPS entry point for the shop and API/Admin. Separate downloadable catalog assets from private original images, processing results, and quote PDFs.
- Use the PDF's $225 working target and $75 reserve against the $300 trial ceiling. Credit available today, domain control, quotas and sender access remain team-specific inputs. Record their status in 07–09. Do not count a pricing estimate as an account balance.
- End every cloud session with the G6 teardown. Keep only the G6 persistent inventory between sessions.

## Decisions needed before milestone 4

The "Needed before" column is the deadline for each row.
The stock Admin upload provider (I5) and the email delivery mode (N2) are needed during milestone 3.
The team makes these decisions. The plan lists the options and does not choose one.
Record each answer and its date in the owning brief and in G1 ([#58](https://github.com/yegeb/b2b-starter/issues/58)).

| Decision | Options | Needed before | Affected tasks |
| --- | --- | --- | --- |
| HTTPS domain | (a) A domain that the team already controls. (b) A new domain for the project. Its cost is outside the trial credit (PDF §3.4). (c) A hostname from an IP-based wildcard DNS service. Nobody has tested it with Google-managed certificates, so it needs a pilot. The G6 teardown releases the address, so this hostname changes in each session. Each session then needs a new certificate and a new storefront build. K4 needs two hostnames, one for the shop and one for API/Admin, under the selected option. | G1 and the first K4 session | G1, G6, K4, D1 |
| Stock Admin upload provider | (a) A custom Medusa file provider that uses the Cloud Storage client library and the API workload identity. Its signed download URLs need permission to sign as that identity. (b) `@medusajs/file-s3` against the Cloud Storage XML API, with an HMAC key in Secret Manager. It needs a pilot for multipart upload streams, ACL headers and signed URLs. (c) Keep `file-local`. Stock uploads then stay on the disk of one pod and disappear when its container restarts. This choice is a deviation from the PDF. | I5, in milestone 3 | I5, G3 |
| Email delivery mode | (a) The 04 proposal: a capture transport for local and load tests, and provider test addresses for one deployed smoke test. (b) A capture transport only, also in the deployed system. The function writes the rendered message and its receipt to a private bucket. No external account is necessary. (c) A real provider with a verified sender domain, with its external cost and sender setup. | N2. Decided on 30 November 2026: option (b). | N2, N4, P3 |
| Team split and GCP account owner | Name the account owner for billing, budgets and Terraform apply. Name the project role of the partner. Name the person who runs the D2 reproduction, and the presentation speakers. | G1 | G1, G2, D2, D5 |
| Deadlines | Record the report, video and presentation dates and the length of the presentation slot. Set the GitHub milestone due dates from them. | G1 | All milestones, D5 |
| Trial start and credit | Record the trial start date, its expiry, the remaining credit and whether the account used a trial before. | G1 | G1, P4 |

## How to close a brief

1. Read the cited sources and upstream briefs. Record the inspected commit, package version, official document link and consultation date.
2. Trace the named inputs to their outputs. Mark each conclusion **observed in source**, **observed at runtime**, **proposed**, or **blocked**. For a blocker, name the missing input, its owner, and affected task IDs.
3. Update the brief's task table. Keep one independently checkable outcome per ID. Record the owner, dependencies, files or resources, action, fixture, expected result, and evidence location. Keep task IDs stable.
4. Record the selected interface and any rejected alternative that materially affects cost, correctness, or course coverage. Bring any change to the PDF target to the team. Record an accepted change in the [deviation register](10-integration.md#deviations-from-the-architecture-pdf) with the test that showed the need.
5. Add the check result, command or user action, date and evidence link to the brief. Use synthetic data. Keep secrets outside reports and logs. Advance the index to the next session once the reviewer can reproduce the finding or identify its precise blocker.

Keep the roadmap and findings here. During implementation, link the resulting deployment assets, test results, release revision, and report figures from the owning brief. Use the release sequence as the shared backlog.
