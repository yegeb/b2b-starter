# 07 · Terraform, private network and data services

**Assignment.** Infrastructure owns this brief. Use the permission requirements from 02–06 and architecture §§2–3. Verify team-specific prerequisites before scheduling a cloud session. Do not put secret values in Terraform outputs or the cost worksheet.

| Inventory | Proposed ownership and boundary | Proof to retain |
| --- | --- | --- |
| Project, state, APIs | Team confirms project, billing status, trial expiry and remaining credit. Bootstrap restricted remote Terraform state separately. Terraform enables required services and pins provider versions. | Redacted project checklist, quota headroom, state access policy, provider lockfile and repeatable plan. |
| VPC, subnet, routes | Terraform owns regional subnet, pod/service ranges, Private Google Access, router/NAT and firewall rules. One zone for nodes and data VMs. Private data hosts have no external IP. | Source/destination/port matrix, route inspection and allowed/denied connection results. |
| Service identities | Use workload identities for API and worker. Separate function runtime, trigger, build and release identities. Restrict database and migration credentials separately. | Actor → resource → permitted operation matrix and one successful and one denied test for each sensitive storage boundary. |
| Compute and disks | PostgreSQL on e2-medium and Redis on e2-small, each with persistent data disk. Confirm boot plus data disks fit the 70 GiB aggregate allowance. Set mount persistence, service startup and versioned configuration. The P5 Locust VM is session-scoped and has its own 10 GiB boot disk. | Disk inventory, daemon status after VM restart, private connection and preserved fixture. |
| Managed resources | Terraform owns storage buckets, two topics, function resources, triggers, secrets metadata, registry and budget alerts. Assign generated service resources to their owning controller. | Terraform plan reviewed for duplicate resources, public access and secret handling. Inventory resources retained between sessions, as the G6 table below lists. |

## Provisioning and access decisions

**Documentation checked on 19 November 2026.** The Terraform GCS backend requires an existing bucket and supports locking. Bootstrap that bucket before initializing the environment root. Restrict state readers and enable versioning with a costed retention policy. Separate enduring state, data disks and backups from session-scoped compute. Store secret names in state. Supply runtime secret values through a separate authorized channel. For Standard GKE, enable Workload Identity Federation on the cluster and the GKE metadata server on the node pool. [GCS backend](https://developer.hashicorp.com/terraform/language/backend/gcs) · [GKE workload identities](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/workload-identity)

| Initiator | Destination | Proposed access and proof for G3–G4 |
| --- | --- | --- |
| API, worker | PostgreSQL TCP 5432 and Redis TCP 6379 on private VM addresses | Scope the firewall to actual GKE source ranges after verifying packet source. Use workload egress policy, data-service authentication and separate DB grants. Use verified TLS to PostgreSQL, as the G4 decision below states. Test from an API pod and a storefront pod. |
| Migration Job | PostgreSQL | Use schema-owner credentials only in the Job. Grant application role DML on existing and future tables and sequences. Repeat migration plus application insert under separate roles. |
| API / worker | Storage and messaging APIs over TLS | API creates originals, writes stock uploads and private File Module objects through the I5 provider, and reads quote/status objects. Worker reads image results, consumes internal jobs and publishes only to the two topics. Scope identity grants to the named resources. |
| Function identities | Named bucket or secret | Image reads originals and writes derivatives/results. PDF creates documents and reads metadata for replay. Notification accesses its sender secret and receipt objects. Keep the function subnets/connectors out of the plan. |
| Build, trigger and deployment identities | Registry, build sources, trigger destination or GKE | Separate image push, workload deployment and function invocation. For storage delivery verify the Storage service agent's Pub/Sub publishing grant. Record the generated Eventarc transport in inventory. |

**Function ownership.** Define one `google_cloudfunctions2_function` per handler. Its `event_trigger` owns trigger configuration. Bind the notification and PDF functions to their respective topics. Bind the image function to `google.cloud.storage.object.v1.finalized` filtered by the originals bucket. Set a dedicated trigger identity and runtime identity for each function. Pin a supported runtime and use a source archive named by digest. In the reviewed plan, count three functions, two application topics and one originals filter. Retain generated transport resources in the billing inventory. [Google's Pub/Sub Terraform sample](https://docs.cloud.google.com/functions/docs/samples/functions-v2-full) · [Storage Terraform sample](https://docs.cloud.google.com/functions/docs/samples/functions-v2-basic-gcs)

**Open for the team account owner.** G1 needs observed billing credit and expiry, one available zone, non-overlapping ranges, permitted public catalog delivery, existing domain and DNS authority. Record dated answers here before provisioning. Verify quota for both nodes, both data VMs and the generator running together. Start G1 with the PDF estimate. P4 consumes the resulting inventory and account evidence. No account balance, provisioned private connectivity or restored backup has been observed.
The domain, the account owner and the trial credit are team decisions. See [Decisions needed before milestone 4](README.md#decisions-needed-before-milestone-4).

**PostgreSQL TLS, observed in source on 29 November 2026.**
In Medusa 2.22.7, the module database loader in `@medusajs/utils` turns TLS off for a URL that contains `localhost`, `127.0.0.1` or `sslmode=disable`.
For any other URL, it uses TLS with `rejectUnauthorized: false`, so the client encrypts the connection but does not verify the server certificate.
The shared connection loader in `@medusajs/framework` reads its TLS setting from `projectConfig.databaseDriverOptions` and turns TLS off when that option has none.
The application config does not set `databaseDriverOptions`, so the two loaders can choose different TLS settings for the same remote URL.
The [A5 build evidence](../a5-build-evidence.md) records that a container hostname without `sslmode=disable` made Medusa attempt TLS.
[Application config](../../../apps/backend/medusa-config.ts)

**Decision for G4.** Enable TLS on the PostgreSQL VM and verify the server certificate in every client.
In `pg_hba.conf`, accept only TLS connections from the GKE ranges.
Issue the server certificate from a team CA.
Keep the CA private key offline with the account owner.
Deliver the server key through Secret Manager, never through Terraform state, and give clients only the CA certificate.
Set `databaseDriverOptions` explicitly for the API, the worker and the migration Job, with the CA certificate and `rejectUnauthorized: true`.
Read the CA certificate from an optional setting.
When that setting is unset, keep the current behavior, so local development and the CI suites do not change.
Rejected alternatives: `sslmode=disable` relies on the private network alone, and TLS without verification does not authenticate the server.
The private network, the firewall rules and password authentication stay in place.

## Session teardown and recreate (G6)

Section 3.4 of the PDF tells the team to delete the cluster, unused load-balancer resources, addresses and NAT between scheduled sessions.
It also tells the team to stop the data VMs when they are not in use.
It requires backups and a resource inventory before any deletion.
G6 turns that rule into versioned scripts.
Keep persistent and session resources in separate Terraform roots that share the G2 state bucket, so a session teardown cannot change a persistent resource.

| Scope | Resources | Charges between sessions |
| --- | --- | --- |
| Persistent | Terraform state bucket and Artifact Registry images. Every Cloud Storage bucket and its objects. Both data VMs, stopped, with their disks and backups. The two Pub/Sub topics, the three functions and their triggers. Secret Manager secrets, service accounts and IAM bindings. VPC, subnet and firewall rules. The billing budget, the certificate and its DNS authorization, and the DNS zone if the team uses Cloud DNS. | Storage, disk, snapshot, secret version and DNS zone charges continue. A stopped VM bills no compute. Record each charge in P4. |
| Session | GKE cluster and node pool with their node disks. The Gateway, routes and health-check policies, with the load-balancer resources that the controller generates. The reserved global address. Cloud Router and Cloud NAT with its address. The P5 Locust VM. | None after teardown. |

The global address changes at each recreate, so the recreate step updates the DNS records for both hostnames.
A DNS-authorized certificate does not depend on the address.
With a domain that the team controls, the hostnames and the seeded publishable key stay the same.
A recreate can then deploy the recorded storefront digest without a new build.
Delete the Gateway and its routes before the cluster.
Then wait until the controller deletes the forwarding rule, proxy, URL map, backend services, health checks and network endpoint groups.
If the team deletes the cluster first, these resources can remain in the project and continue to bill.

| ID | Depends on | Infrastructure task and verification |
| --- | --- | --- |
| G1 | Index budget and 02–06 access matrix | Record available trial credit and expiration, zone capacity, organization policies, domain control, quota for VMs/IPs/GKE/functions and IAM prerequisites. Produce the baseline cost worksheet before deployment. Mark unknowns with owner and affected task. |
| G2 | G1 | Define Terraform bootstrap, version constraints, state access and service enablement. Create the billing budget with alerts at $50, $100, $150, $200 and $250 (PDF §3.4) before any other billable resource. Check the budget, its five thresholds and its recipients. Define the VPC, subnet, egress and firewall rules, including SSH through IAP TCP forwarding for P5. Split persistent and session resources into the two roots that G6 uses. Provision the registry, topic and bucket resources, and secret containers before binding G3 access. Run `terraform fmt -check`, `terraform validate` and a reviewed plan. After provisioning, a repeat plan should show no unintended changes. |
| G3 | G2, K2, E2, N2, Q2, I1, I5 | Bind identities per topic, bucket and secret. API accesses originals, stock uploads, private File Module objects and quote downloads. Worker publishes events and reads image results. Notification writes its captured messages and private receipts and reads no secret (N2 delivery decision). Image and PDF functions receive only their required object permissions. Validate each identity without printing credentials. |
| G4 | G2, K2, R1 | Configure PostgreSQL and Redis startup and data disks. Limit data ports to authorized application sources. Use authenticated connections, restricted runtime grants and a separate migration role. Enable PostgreSQL TLS as the decision above states. Verify authorized connections from a workload and denied access from an unrelated source. Verify that the server refuses a client without TLS and that the application refuses a server certificate from another CA. Install the Ops Agent on both VMs for P6, with metric and log writer roles only. |
| G5 | G3, G4, R3 | Schedule database backup, Redis persistence and recovery. Restore to isolated resources using a synthetic business record and pending job. Compare IDs and recovered state. Record elapsed restore time, data-loss window, retained disk cost and recovery limitations of single-zone VMs. |
| G6 ([#125](https://github.com/yegeb/b2b-starter/issues/125)) | G2 and K2 for the first run, K4 for the full run | Write versioned teardown and recreate scripts for the session resources in the G6 table. Teardown records the inventory and stop time for P4 and checks for a current G5 backup once G5 exists. It then deletes the Gateway and routes, waits for the controller cleanup, destroys the session root and stops both data VMs. Recreate applies the session root, starts the data VMs, deploys the recorded digests, updates DNS and runs the K4 smoke checks. Run both after K2 and again after K4. After teardown, check that only persistent resources remain. After recreate, check that a synthetic quote, order and uploaded image survive and that a repeat plan on both roots shows no changes. Record the elapsed teardown and recreate times. |

**Handoff.** Give 08 the VPC, ranges, identities, registry, private endpoints, release credentials reference, and secret names. Give 09 the billable inventory, the G6 session inventory and actual start/stop timestamps. [Terraform GCS backend](https://developer.hashicorp.com/terraform/language/backend/gcs) · [GKE workload identities](https://cloud.google.com/kubernetes-engine/docs/concepts/workload-identity) · [Cloud NAT](https://cloud.google.com/nat/docs/overview) · [Pricing calculator](https://cloud.google.com/products/calculator)
