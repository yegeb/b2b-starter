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

**Decision update, 2 December 2026: Redis also uses verified TLS.**
A security review of the milestone 4 pull request found that Redis carried the password, sessions, locks and workflow state in plaintext.
Redis now listens only for TLS (`port 0`, `tls-port 6379`) with a server certificate from the same team CA.
Clients send the password over TLS and verify the server certificate: `REDIS_CA_CERT_FILE` gives every Medusa Redis client the CA and `rejectUnauthorized: true`, and `REDIS_URL` uses `rediss://`.
Version 1 of `b2b-redis-url`, the earlier `redis://` URL, is disabled. Every reader uses `latest`, which is version 2 with `rediss://`.
The CA certificate keeps the subject `CN=b2b-starter PostgreSQL CA` from before this change. It signs both server certificates; a CA from a later rotation is named `CN=b2b-starter team CA`.

## Session teardown and recreate (G6)

Section 3.4 of the PDF tells the team to delete the cluster, unused load-balancer resources, addresses and NAT between scheduled sessions.
It also tells the team to stop the data VMs when they are not in use.
It requires backups and a resource inventory before any deletion.
G6 turns that rule into versioned scripts.
Keep persistent and session resources in separate Terraform roots that share the G2 state bucket, so a session teardown cannot change a persistent resource.

| Scope | Resources | Charges between sessions |
| --- | --- | --- |
| Persistent | Terraform state bucket and Artifact Registry images. Every Cloud Storage bucket and its objects. Both data VMs, stopped, with their disks and backups. The two Pub/Sub topics, the three functions and their triggers. Secret Manager secrets, service accounts and IAM bindings. VPC, subnet and firewall rules. The billing budget. The edge root: the reserved global address of the Gateway, the certificate, its map and DNS authorization, the SSL policy and the private `googleapis.com` zone. | Storage, disk, snapshot, secret version, DNS zone and unattached address charges continue. The unattached address bills about USD 0.01 per hour. A stopped VM bills no compute. Record each charge in P4. |
| Session | GKE cluster and node pool with their node disks. The Gateway, routes and health-check policies, with the load-balancer resources that the controller generates. Cloud Router and Cloud NAT with its address. The P5 Locust VM. | None after teardown. |

The edge root keeps the global address between sessions (K4), so the DNS records do not change at a recreate.
A DNS-authorized certificate does not depend on the address.
With a domain that the team controls, the hostname and the seeded publishable key stay the same.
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
| G5 ([#62](https://github.com/yegeb/b2b-starter/issues/62)) | G3, G4, R3 | Schedule database backup, Redis persistence and recovery. Restore to isolated resources using a synthetic business record and pending job. Compare IDs and recovered state. Record elapsed restore time, data-loss window, retained disk cost and recovery limitations of single-zone VMs. |
| G6 ([#125](https://github.com/yegeb/b2b-starter/issues/125)) | G2 and K2 for the first run, K4 for the full run | Write versioned teardown and recreate scripts for the session resources in the G6 table. Teardown records the inventory and stop time for P4 and checks for a current G5 backup once G5 exists. It then deletes the Gateway and routes, waits for the controller cleanup, destroys the session root and stops both data VMs. Recreate applies the session root, starts the data VMs, deploys the recorded digests, updates DNS and runs the K4 smoke checks. Run both after K2 and again after K4. After teardown, check that only persistent resources remain. After recreate, check that a synthetic quote, order and uploaded image survive and that a repeat plan on both roots shows no changes. Record the elapsed teardown and recreate times. |

## Milestone 4 results

The [infrastructure README](../../../infra/README.md) holds the procedure.
The Terraform roots are under `infra/terraform/` and the operator scripts under `infra/scripts/`.
Results below are runtime observations in project `b2b-starter-48a` unless a line says otherwise.
Raw plan, apply and check outputs are attached to the milestone 4 pull request.

### G1 · Account, quota and baseline cost, observed 2 December 2026

| Item | Observation | Source |
| --- | --- | --- |
| Project | `b2b-starter-48a`, number 798208087393, created 2 December 2026, active, billing enabled | `gcloud projects describe`, `gcloud billing projects describe` |
| Billing account | Owned by the team partner. It bills in Turkish lira (TRY). It already has spend from earlier use, so every budget filters on this project only | `gcloud billing accounts describe` |
| Trial credit and expiry | About USD 255 and 22 days left, which ends the trial about 24 December 2026. The trial cannot be extended. Reported by the team on 2 December 2026. The Billing API does not expose the credit balance, so the account owner checks it in the console after each session | Team report |
| IAM | Both team members are project Owners. The operator also holds Billing Account Costs Manager, which can create budgets | `gcloud projects get-iam-policy` |
| Organization policies | None. The project has no organization | `gcloud resource-manager org-policies list` |
| Zone | `us-central1-a`. All four `us-central1` zones are UP and offer e2-small, e2-medium and e2-standard-2 | `gcloud compute zones list`, `machine-types list` |
| CPU quota | `CPUS_ALL_REGIONS` 32, `us-central1` `CPUS` 200 and `E2_CPUS` 24, all unused before the work | `compute regions describe`, `project-info describe` |
| Other quota | `us-central1`: `INSTANCES` 24, `IN_USE_ADDRESSES` 8, `STATIC_ADDRESSES` 8, `DISKS_TOTAL_GB` 4096, `SSD_TOTAL_GB` 500. Global: `IN_USE_ADDRESSES` 8, `STATIC_ADDRESSES` 8, `GLOBAL_EXTERNAL_MANAGED_FORWARDING_RULES` 15, `SSL_CERTIFICATES` 10 | Same |
| Plan peak against quota | Two e2-standard-2 nodes (4 vCPU), the e2-medium and e2-small data VMs (2 vCPU each) and the e2-standard-2 Locust VM (2 vCPU) need 10 vCPU at once. That fits all three CPU limits. With the four-node cap of #69, the peak is 14 vCPU, 200 GiB node disks and still fits Disks peak at 100 GiB node disks, 60 GiB data VM disks and 10 GiB Locust disk. Addresses peak at one NAT address and one global address. No resize is necessary | Calculation |
| Network ranges | Subnet `10.10.0.0/24`, pods `10.20.0.0/20`, Services `10.30.0.0/22`. `b2b-vpc` is the only network of the project: the auto-mode `default` network and its four default firewall rules are removed | `persistent/variables.tf` |
| Public catalog delivery | Permitted: no organization policy blocks `allUsers`, and public access prevention is inherited on the catalog bucket only | Terraform plan |
| Domain and DNS | One hostname, `b2b-starter-48a.site`, with path routing, as the [K1 section](08-gke.md#k1-release-images) records. DNS records and the certificate are K4 work. Owner: team. Affected tasks: K4, G6 DNS update, D1 | K1 record |

Unit prices on 2 December 2026, read from the Cloud Billing Catalog API in USD for `us-central1`: E2 core USD 0.021812 per hour, E2 RAM USD 0.002924 per GiB-hour, standard persistent disk USD 0.04 per GiB-month, balanced persistent disk USD 0.10 per GiB-month, zonal GKE cluster management USD 0.10 per hour.
An e2-standard-2 therefore costs USD 0.0670 per hour, an e2-medium USD 0.0335 and an e2-small USD 0.0168, as the PDF assumed.
The baseline forecast and the session ledger are in [09 · P4](09-evaluation.md#p4-ledger-and-forecast).

### G2 · Terraform foundation, network and budget

The bootstrap root created the budget before every other billable resource: the apply log shows the budget complete before the first API or the state bucket.
Budget `b2b-starter-48a trial spend` filters on project 798208087393 only, counts usage before credits (`EXCLUDE_ALL_CREDITS`) and covers a cumulative period from 1 December 2026.
The billing account bills in TRY, and a budget must use the account currency.
The amount is 12,709 TRY, that is USD 250 at the European Central Bank rate of 1 December 2026 (50.833 TRY per USD), rounded up.
Its five thresholds at 20, 40, 60, 80 and 100 percent are the USD 50, 100, 150, 200 and 250 alerts of PDF §3.4.
Google converts at its own daily rate, so an alert can fire a little before or after the exact USD amount.
Alerts go to the billing account administrators and users and to the project Owners, so both team members receive them without an address in the repository.
A repeat plan of the bootstrap root showed no changes.

The state bucket `b2b-starter-48a-tfstate` has uniform access, enforced public access prevention, object versioning and a rule that deletes noncurrent versions after 30 days or beyond five.
The persistent root created the VPC `b2b-vpc`, the subnet with Private Google Access and no flow logs, three firewall rules, 13 service accounts, six buckets, two topics, the Docker repository `b2b-starter`, 13 secret containers and both data VMs.
The secret containers have `prevent_destroy`, so a targeted destroy cannot delete the CA certificate or a password.
The session root created the Cloud Router, Cloud NAT with one automatic address and no logging, and the cluster.
Repeat plans of the persistent and session roots showed no changes on 2 December 2026.
`terraform fmt -check -recursive` and `terraform validate` pass for all three roots.

| Source | Destination | Port | Rule | Observed |
| --- | --- | --- | --- | --- |
| GKE pods `10.20.0.0/20` | PostgreSQL VM | TCP 5432 | `b2b-allow-postgres-from-pods` | Allowed (G4) |
| GKE pods `10.20.0.0/20` | Redis VM | TCP 6379 | `b2b-allow-redis-from-pods` | Allowed (G4) |
| GKE node address in `10.10.0.0/24` (host-network pod) | PostgreSQL and Redis VMs | TCP 5432, 6379 | None, implied deny | Denied, connection timed out (G4) |
| IAP range `35.235.240.0/20` | Data VMs and the P5 Locust VM | TCP 22 | `b2b-allow-ssh-from-iap` | Rule in plan |
| Nodes and data VMs | Internet | Any | Cloud NAT | Package installs on both VMs succeeded |

No VM and no node has an external address.

**Control plane.** The cluster has no public IP endpoint (`enablePrivateEndpoint`), and authorized networks are on with no entry and without Google Cloud public ranges.
Operators use the DNS-based endpoint, which accepts only callers with a Google identity and IAM permission on the cluster: `gcloud container clusters get-credentials b2b-gke --zone us-central1-a --dns-endpoint`.
`infra/scripts/verify-control-plane.sh` passed 7 of 7 checks on 2 December 2026: kubectl worked through the DNS endpoint, and kubectl with credentials for the IP endpoint (`https://10.10.0.15`) could not reach it from the operator's machine.

**Project defaults.** Terraform removes project Editor from the default Compute Engine and App Engine service accounts (`google_project_default_service_accounts` with `DEPRIVILEGE`) and sets project metadata `enable-oslogin=TRUE`.
Its `restore_policy` is `NONE`, so a destroy of that resource keeps the accounts without Editor.
`bootstrap.sh` removes the auto-mode `default` network and its four firewall rules, which allowed SSH, RDP and ICMP from `0.0.0.0/0`. No resource of this project uses that network.
The script works only on `b2b-starter-48a`: it stops when `B2B_PROJECT_ID` or the active gcloud project names another project, every `gcloud` command names the project, and it asks for the project ID before the deletion.
`infra/scripts/test-bootstrap-project-guard.sh` runs it with stub commands in six cases and checks that it never touches another project and deletes only after confirmation. The earlier script failed all six cases. CI runs the test.
On 2 December 2026 a team member ran the deletion by hand ([infra README](../../../infra/README.md#first-deployment)), because the tool policy of the operator's machine refused it.
At 18:24 UTC `gcloud compute networks list` showed only `b2b-vpc`, `gcloud compute networks describe default` failed, and the only firewall rules were the three `b2b-vpc` rules.

### G3 · Identities

Each actor has its own service account.
Grants are on the named bucket, topic, secret or service account, except the log and metric writer roles and the Eventarc event receiver role, which exist only at project level.

| Actor | Resource and permitted operation |
| --- | --- |
| API (`b2b-api`, KSA `b2b/api`) | Originals: create and read. Catalog and files: create, read, replace and delete. Quote documents: read. Sign blobs as itself for V4 signed URLs (I5), through the custom role `b2bSignBlob` that holds only `iam.serviceAccounts.signBlob`. Secrets: runtime database URL, Redis URL, JWT and cookie secrets, CA certificate |
| Worker (`b2b-worker`, KSA `b2b/worker`) | Publish to `notifications` and `quote-documents`. Read originals, image results and catalog objects (I1, I4). The same runtime secrets as the API |
| Migration Job (`b2b-migration`, KSA `b2b/migration`) | Secrets: migration database URL and CA certificate |
| Image function (`b2b-fn-image`) | Originals: read. Catalog and image results: create and read |
| Quote document function (`b2b-fn-quote-document`) | Quote documents: create, read, replace and delete |
| Notification function (`b2b-fn-notification`) | Notifications: create, read, replace and delete. No secret |
| Trigger identities (`b2b-trg-*`) | Eventarc event receiver. I2, N4 and Q5 grant `run.invoker` on each function |
| PostgreSQL VM (`b2b-postgres`) | Its TLS key and certificate and both role passwords. Log and metric writer |
| Redis VM (`b2b-redis`) | The Redis password, its TLS key and certificate and the CA certificate. Log and metric writer |
| GKE nodes (`b2b-gke-node`) | Pull from the `b2b-starter` repository. `roles/container.defaultNodeServiceAccount`, the single node role that GKE documents |
| Build (`b2b-build`) | Push to the `b2b-starter` repository. Log writer. Cloud Build runs (K1) and function builds (I2, N4, Q5) name it explicitly |
| Default Compute Engine and App Engine accounts | No project role. Editor removed |
| Cloud Storage service agent | Pub/Sub publisher, for object-finalized delivery to Eventarc |

`infra/scripts/verify-identities.sh` passed 51 of 51 identity checks on 2 December 2026, on the first cluster and on each recreated cluster.
Pods that run as the api, worker and migration Kubernetes service accounts did 31 live operations, each permitted or denied as the table says.
For example, the API signed a blob as itself and could not sign as the worker, and the worker published to both topics and could not create an original.
The IAM Policy Troubleshooter answered 20 questions about the function, trigger, VM and node identities.
The Troubleshooter reads an empty policy for Pub/Sub topics, so only the live pod checks test the topic boundary.
No check printed a credential or a secret value.
After the review fixes, its project default checks found no service account with `roles/editor` or `roles/owner` and project metadata `enable-oslogin=TRUE`.
The same checks, run with `gcloud` after the default network removal at 18:24 UTC, also found no `default` network.

### G4 · PostgreSQL and Redis VMs

Both VMs run Debian 12 in `us-central1-a`, with a 10 GiB standard boot disk and a balanced data disk: 30 GiB for PostgreSQL and 10 GiB for Redis.
The four disks total 60 GiB, inside the 70 GiB allowance.
On 9 December 2026 the PostgreSQL data disk grew to 40 GiB, after the load runs had filled it and PostgreSQL stopped ([#346](https://github.com/yegeb/b2b-starter/issues/346)); the four disks now use the whole 70 GiB allowance.
The startup script formats the data disk once, mounts it by UUID, keeps the PostgreSQL data and configuration on it, installs the service and the Ops Agent on the first boot and applies the versioned configuration on every boot.
It writes the PostgreSQL server certificate and key from Secret Manager to `/etc/ssl/b2b` on the boot disk on every boot, so the data disk and its snapshots hold no TLS key (G5, [#214](https://github.com/yegeb/b2b-starter/issues/214)).
It sets the guest attribute `b2b/ready` to the time at which the service accepts connections. The attribute survives a stop and start, so the G6 recreate waits for a value newer than its own start.
PostgreSQL 15 accepts only TLS connections from the pods range with a password, on database `medusa`.
`b2b_owner` owns the schema for migrations and `b2b_app` has data manipulation rights on present and future tables and sequences.
Neither role is a superuser or can create databases or roles.
`seed-secrets.sh` issued the server certificate for `10.10.0.10` from a team CA.
The CA private key stays on the operator's machine outside the repository, and clients receive only the CA certificate.
Redis 7 accepts only TLS 1.2 or 1.3 on port 6379, requires a password, keeps an append-only file with `everysec` fsync and uses `noeviction`, because Medusa keeps locks and workflow state in it.
A second Redis server on the same VM holds the cache of the Medusa Caching Module (#305).
It accepts only TLS on port 6380 with the same certificate and password, keeps no data on disk, and has its own `maxmemory` (`redis_cache_maxmemory_mb`, 256 MiB by default) with `noeviction`, so the cache never takes memory from locks, workflow state, events or sessions.
Both startup scripts read every secret before they change the disk or the service. A failed or empty read stops the script, and the ready attribute stays 0.
`infra/scripts/test-startup-fail-closed.sh` runs both rendered scripts with stub commands that fail or return empty values: all four cases stop without a change. The same test fails on the earlier templates, which formatted the disk before they read a secret. CI runs it.
`seed-secrets.sh` also reads each password into a variable and stops when the read fails or the value is empty, before it builds a connection string.
`seed-secrets.sh` also stops when it cannot list the versions of a secret, so a failed lookup never generates a password that replaces one in use.
`infra/scripts/test-seed-secrets-fail-closed.sh` checks the three failures and the normal run with stub commands. The earlier script stored the three URLs with an empty password after a failed or empty read, and replaced the owner password after a failed lookup. CI runs the test.

`apps/backend/src/utils/database-tls.ts` implements the TLS decision above.
`DATABASE_CA_CERT_FILE` names the CA certificate. When it is set, Medusa passes `{ ca, rejectUnauthorized: true }` to both database loaders and refuses a `DATABASE_URL` with `sslmode`, because the `pg` client lets that parameter replace the TLS options.
When it is unset, Medusa keeps its own behavior.
Ten unit tests cover the setting.

`infra/scripts/verify-data-services.sh` passed 17 of 17 checks from pods on 2 December 2026, before Redis TLS.
After the review fixes it passed 26 of 26:

| Check | Result |
| --- | --- |
| Runtime role with `sslmode=verify-full` and the team CA | Connected, `pg_stat_ssl` reports TLS for the session |
| Client without TLS | Refused: `pg_hba.conf rejects connection ... no encryption` |
| libpq client that trusts another CA | Refused: `certificate verify failed` |
| Node.js `pg` with the application TLS options and the team CA | Connected |
| Node.js `pg` with the application TLS options and another CA | Refused: `unable to verify the first certificate` |
| Node.js `pg` when the certificate does not name the host | Refused: `does not match certificate's altnames` |
| Node.js `ioredis` with the application TLS options and the team CA | `PONG` |
| Node.js `ioredis` with another CA, and when the certificate does not name the host | Refused: `self-signed certificate in certificate chain`, `does not match certificate's altnames` |
| Wrong password, and `postgres` over the network | Refused |
| Owner creates a table, runtime role inserts and reads a row | Done |
| Runtime role creates a table or a database | Refused: `permission denied for schema public`, `permission denied to create database` |
| `redis-cli --tls` with the team CA and the password | `PONG` |
| Plaintext `redis-cli` with the password | Refused: `I/O error` |
| `redis-cli --tls` that trusts another CA | Refused: `certificate verify failed` |
| `redis-cli --tls` without the password | Refused: `NOAUTH Authentication required` |
| Redis settings | `port 0`, `appendonly yes`, `noeviction` |
| PostgreSQL and Redis ports from a pod on the node network | Connection timed out |

### G6 · Session teardown and recreate

`infra/scripts/session-teardown.sh` and `infra/scripts/session-recreate.sh` implement the G6 table.
The persistent root and the session root share the state bucket and keep separate state, so the teardown cannot change a persistent resource.
The teardown has no Gateway to delete before K4. It already deletes every Gateway and route and waits for the `gkegw` load-balancer resources to disappear before it destroys the cluster.
It destroys the cluster only after an inventory with no failed list request finds none: a failed request counts as not clean, and `infra/scripts/test-gateway-leftovers.sh` checks this in CI.
The Gateway controller adds the annotation `cloud.google.com/neg` to the Services of the route and keeps it after the Gateway is deleted, so the `k8s1` network endpoint groups stay.
After the `gkegw` resources are gone, the teardown removes that annotation from every Service and waits until the NEG controller deletes the groups ([#218](https://github.com/yegeb/b2b-starter/issues/218)).
A run after an interruption continues from the state that the earlier run left.
The recreate accepts a data VM whose `b2b/ready` time is from its current boot, so it also continues a session whose VMs still run.
`infra/scripts/test-session-resume.sh` checks both paths in CI.
The teardown checks for a current data disk backup before it deletes anything ([G5](#g5--backup-and-isolated-restore)).
K3 added the release step to the recreate. K4 adds the DNS and smoke steps.

| Run, 2 December 2026 (UTC) | Elapsed | Result |
| --- | ---: | --- |
| Teardown 1, 14:14–14:26 | 708 s | Only the persistent inventory remained |
| Recreate 1, 14:26–14:36 | Interrupted, then 76 s | The session root applied. An edit of the running script stopped it, and the rerun showed two faults: the VMs reported ready from the previous boot, and the persistent plan showed the edited startup templates. Both are fixed |
| Teardown 2, 14:43–14:54 | 672 s | Only the persistent inventory remained |
| Recreate 2, 14:54–15:04 | 583 s | VMs ready 81 s after the start. Repeat plans of both roots: no changes |
| Teardown 3, 15:05–15:17 | 713 s | Only the persistent inventory remained |
| Recreate 3, 15:40–15:50 | 573 s | Repeat plans of both roots: no changes. The K2 capacity check with its assertions ran in this session |
| Teardown 4, 15:54–16:06 | 679 s | Only the persistent inventory remained |
| Recreate 4, 16:18–16:29, after the security review fixes | 580 s | First boot of Redis with TLS and first cluster without a public endpoint. VMs ready 90 s after the start. Repeat plans of both roots: no changes. The G3, G4, control plane and persistence checks ran in this session |
| Teardown 5, 16:39–16:51, the end of the day | 708 s | Only the persistent inventory remained |

**Interrupted teardown, 3 December 2026.** The first teardown with a Gateway started at 21:00 UTC.
The `gkegw` resources were gone by 21:04, but the API and storefront network endpoint groups stayed, and a host restart stopped the script at 21:10, before the destroy.
On 4 December the session continued on the running cluster: `deploy-release.sh` applied the Gateway again, and `verify-public.sh` (63 of 63) and `verify-release.sh` (36 of 36) passed.
A test Service showed that the NEG controller deletes a group about 20 seconds after its annotation is removed.

`infra/scripts/verify-session-persistence.sh` wrote a token to a PostgreSQL row, a Redis key and a private bucket object before teardown 1.
After recreates 1, 2 and 4, on a new cluster and restarted VMs, all three still held the token. Recreate 4 also switched Redis to TLS, and the key survived it.
The G3 and G4 checks passed again on the recreated cluster.
K4 extends the probe with a synthetic quote, order and uploaded image.

**Persistent inventory after a teardown.**
Both data VMs stopped, their 10 GiB standard boot disks and the 30 GiB and 10 GiB balanced data disks, the two reserved internal addresses, the VPC, subnet and three firewall rules, the 13 service accounts and their grants, the six application buckets and the state bucket, the two topics, the `b2b-starter` Docker repository, the 13 secrets, the custom role `b2bSignBlob` and the budget.
It costs about USD 0.19 per day, mostly disks ([P4](09-evaluation.md#p4-ledger-and-forecast)).
Nothing in the session root remains: no cluster, node disk, Cloud Router, NAT address, external address or forwarding rule.

Since 2 and 3 December the K4 edge root (`infra/terraform/edge`) also stays between sessions, at catalog prices of 3 December 2026:

| Edge resource | USD per day | Note |
| --- | ---: | --- |
| Global external address `b2b-gateway`, unattached | about 0.24 | USD 0.01 per hour while no forwarding rule uses it. About USD 19 if kept for the rest of the term (about 80 days), a quarter of the USD 75 reserve of the PDF estimate. During a session the forwarding rule uses it |
| Private Cloud DNS zone `googleapis-private` | about 0.007 | USD 0.20 per managed zone per month, plus USD 0.40 per million queries |
| Google-managed certificate, map, map entry, DNS authorization, SSL policy | 0 | Certificate Manager charges no certificate below 100 |

The team keeps the address, so the registrar A record stays valid between sessions. The P4 ledger records the actual charges.

### G5 · Backup and isolated restore

**Backups.** The persistent root has the snapshot schedule `b2b-data-snapshots` ([`backups.tf`](../../../infra/terraform/persistent/backups.tf)), applied on 3 December 2026.
It snapshots `b2b-postgres-data` and `b2b-redis-data` every 4 hours from 00:00 UTC and keeps each snapshot for 3 days, at most 18 for each disk.
The snapshots are regional (`us-central1`), so a restore can use another zone of the region.
They stay when their source disk is deleted.
The schedule also runs while the teardown keeps the VMs stopped, and a snapshot of a stopped disk is a clean copy.
This statement comes from the Compute Engine documentation: no snapshot of a stopped data disk exists yet.
A snapshot of a running disk is crash consistent.
PostgreSQL replays its write-ahead log from the same disk, and Redis loads its append-only file.
G4 already writes that file on the data disk (`appendonly yes`, `appendfsync everysec`), so G5 changes no setting of either VM.

**Deviation: no logical PostgreSQL dump.**
A scheduled dump to a bucket needs a new identity, a new bucket and a change to the running PostgreSQL VM.
The snapshots already hold the complete database, and 3 days of snapshots also cover a logical error found within that time.
A logical dump would add portability to another PostgreSQL version, which this term does not need.

**Teardown check.** [`session-teardown.sh`](../../../infra/scripts/session-teardown.sh) checks before it deletes anything that each data disk has a snapshot younger than 5 hours: the interval plus one hour.
It reads the interval from the persistent output `backup_interval_hours`, so the limit follows a change of the schedule.
A stale or missing backup, a failed list request, or an interval that it cannot read does not stop the teardown, because the session resources cost more than a short delay.
The summary records `data_disk_backup_current=no` and the script exits 1.
`infra/scripts/test-backup-age.sh` checks the age logic and the interval read with a stub `gcloud` and a stub `terraform` in CI.

**Restore check.** [`backup-restore-check.sh`](../../../infra/scripts/backup-restore-check.sh) runs in a session and takes about 4 minutes:

1. Over IAP SSH, it writes a synthetic company row (`comp_g5_<time>_before`) to PostgreSQL and a synthetic waiting job (`g5-<time>-before`) to Redis.
   The job uses the BullMQ key layout, a job hash and the wait list of the queue `g5-restore-check-<time>` of this run, which no worker consumes.
2. It takes one snapshot of each data disk (`on-demand`, the default) or waits for the next scheduled snapshot (`scheduled`).
   In `scheduled` mode the first row stays in the live database, and in the Admin company list, until that snapshot: up to about 4 hours.
   The row bypasses the company module workflow. Do not run that mode during a demonstration.
3. It writes a second row and job. They mark the data-loss window: a restore must not hold them.
4. It creates the VM `g5-restore-<time>` in `us-central1-b` with two disks made from the snapshots.
   The VM boots the image of the data VMs, the persistent output `vm_image`, so the restore finds the PostgreSQL version of the snapshot.
   Each run names its own VM and disks, so two runs never delete each other's resources.
   [`restore-vm-startup.sh`](../../../infra/scripts/restore-vm-startup.sh) starts the restored PostgreSQL and Redis and reports through guest attributes.
5. It compares the restored IDs and values with the values that the live stores returned.
   `pg_dumpall` reads every restored table, and `pg_amcheck --heapallindexed` checks every table and B-tree index.
   It also counts the key files on the restored PostgreSQL disk and fails unless there is none.
6. It deletes the VM, its disks, its on-demand snapshots and the four synthetic live records.
   It then lists each of them again and exits 1 if one remains or if a list request or a record delete fails.

**The snapshots hold secrets.** The PostgreSQL startup script keeps `/etc/postgresql` on the data disk.
So every snapshot and every restored disk holds the password verifiers of every role.
Access to the snapshots, or the permission to make a disk from one, equals access to them.
Only the two project owners have that access. Keep the Compute Engine snapshot and disk permissions with them.

**The server TLS key is on the boot disk** ([#214](https://github.com/yegeb/b2b-starter/issues/214)).
Until 3 December 2026 at 18:43 UTC the startup script wrote the key to `/etc/postgresql/15/main/tls` on the data disk.
It now writes the key and the certificate to `/etc/ssl/b2b` on the boot disk on every boot, and it removes the old directory with `shred`.
The data disk is mounted with `discard`, so the freed blocks are unmapped.
On 3 December at 18:42 UTC the saved persistent plan updated only the startup script metadata of `b2b-postgres`, in place: no replacement and no disk change.
At 18:43 UTC a re-run of the startup script restarted PostgreSQL once, and the data disk then held no key file.
After it, `verify-data-services.sh`, `verify-release.sh` and `verify-public.sh` passed: clients still verify the server certificate.
Restore run 9 below found no key file on a disk made from a new snapshot.
The check counts files. It does not scan the freed blocks of the disk.
The scheduled snapshots made before 18:43 UTC still hold the key until they expire, 3 days later.
The key was not rotated. A new server certificate and key, issued as the [infrastructure README](../../../infra/README.md) describes, would make the key in those snapshots useless.

The restore VM is isolated from the cluster and from Secret Manager:

| Control | Restore VM |
| --- | --- |
| Network tags | Only `b2b-g5-restore`. No ingress rule names it. The persistent rule `b2b-deny-g5-restore-private-egress` denies its egress to `10.0.0.0/8`, `172.16.0.0/12` and `192.168.0.0/16`, so it reaches only the internet through Cloud NAT. The check fails unless a connection to the kubelet port of a GKE node times out |
| Service account | None, so it cannot read Secret Manager or call a Google API |
| External address | None. It uses Cloud NAT to install the packages |
| Listeners | PostgreSQL with `listen_addresses=''` and Redis with `port 0`, each on a local Unix socket only. The check reads the TCP listeners from the VM and fails on port 5432 or 6379 |

The GKE Gateway controller created the firewall rule `gkegw1-u90d-l7-b2b-vpc-global`.
It has no target tag and allows all TCP ports from the Google front-end ranges `130.211.0.0/22` and `35.191.0.0/16` to every VM of the network, the data VMs included.
The restored stores have no TCP listener, so it does not reach them. It does reach the SSH port of the restore VM.
On the live data VMs, `pg_hba.conf` rejects these sources and Redis requires TLS and the password.

| Run, 3 December 2026 (UTC) | Snapshot | Restore | Result |
| --- | ---: | ---: | --- |
| 1, on demand, 11:26 | 51 s | Not run | A bash 3.2 parse error stopped the script after the snapshots. The cleanup removed the snapshots and the live records. Fixed |
| 2, on demand, 11:29 | 44 s | 97 s | PostgreSQL did not start: `pg_ctl` could not write its log to `/var/log`. Fixed. The cleanup removed every restore resource |
| 3, on demand, 11:34 | 50 s | 100 s | All 8 checks passed. Every restore resource and live record was removed |
| 4, scheduled, 11:40 | 12:12, from the schedule | Not run | The script did not find the scheduled snapshot: Compute Engine rejects a filter regular expression with `/` or `$`. The teardown backup check had the same fault. Both now compare the disk name in the script. The run was stopped, and its synthetic records were removed by hand |
| 5, on demand, 12:42, after the review fixes | 32 s | 103 s | All 8 checks passed. PostgreSQL logged `automatic recovery in progress` and `redo done`. Every restore resource and live record was removed |
| 6, on demand, 13:05, with a queue for each run | 46 s | 98 s | All 8 checks passed. Every restore resource and live record was removed |
| 7, scheduled, 15:45 | 16:12, from the schedule | 99 s | All 8 checks passed on the 16:00 scheduled snapshots. PostgreSQL logged `automatic recovery in progress` and `redo done`. Every restore resource and live record was removed |
| 8, on demand, 16:46, with the egress deny rule | 44 s | 103 s | All 10 checks passed. New checks: `pg_dumpall` read every restored table, Redis logged the load of its append-only file, and a connection to `10.10.0.22:10250` (a GKE node) timed out. The packages still installed through Cloud NAT. Every restore resource and live record was removed |
| 9, on demand, 18:58, after the TLS key moved to the boot disk ([#214](https://github.com/yegeb/b2b-starter/issues/214)) | 38 s | 150 s | All 12 checks passed. New checks: `pg_amcheck --heapallindexed` found no damaged table or index, and the restored PostgreSQL disk held no key file. The VM booted `debian-12` from the `vm_image` output and started its startup script 69 s after the create request. Every restore resource and live record was removed |

Run 3 in detail, in seconds from the VM create request:

| Step | Elapsed |
| --- | ---: |
| VM created with both restored disks | 30 |
| Startup script running, both disks mounted | 63 |
| PostgreSQL 15 and Redis packages installed | 92 |
| PostgreSQL accepts connections after crash recovery | 92 |
| Redis loaded its append-only file (1,040 keys) | 98 |
| Both stores checked | 99 |

The restored company row had the same ID, name, email and `created_at` as the live row.
The restored job had the same ID and queue name and the same wait-list position.
The row and the job written 50–60 seconds after the snapshot were absent.

**Data-loss window.** A restore loses every write after the snapshot that it uses.
With the 4-hour schedule, a running session can lose up to 4 hours of writes, plus the start delay of the schedule.
The 12:00 and 16:00 UTC snapshots of 3 December both started 12 minutes and 13 seconds after the hour.
Between sessions the VMs are stopped, so the first snapshot after a teardown holds every write.
The two disks are not snapshotted at the same time: in run 3 the Redis snapshot started 2.1 seconds after the PostgreSQL snapshot.
A restored Redis can therefore hold a job for a workflow that PostgreSQL does not have, or the opposite.
Reconcile business state before replaying effects, as [02](02-runtime.md) requires.
Run 3 did not measure a recovery into the production role.

**Retained cost**, at the catalog prices of 3 December 2026:

| Item | USD per month |
| --- | ---: |
| Data disks: 30 GiB and 10 GiB balanced at USD 0.10 per GiB | 4.00 |
| Boot disks: two 10 GiB standard at USD 0.04 per GiB | 0.80 |
| Snapshots: regional standard at USD 0.05 per GiB. The first full snapshots stored 12.0 MB and 0.8 MB. Later snapshots store only the changed blocks. 18 full copies of each would be 0.23 GB | Below 0.02 |
| One restore check: an e2-small VM and 50 GiB of disks for about 3 minutes | Below 0.01 per run |

The first incremental snapshot after the 12:12 scheduled one stored 0.87 MB for PostgreSQL and 0.62 MB for Redis.

**Limits of single-zone VMs.**

- Both data VMs, their disks and the GKE cluster are in `us-central1-a`. A zone outage stops the whole application, and nothing fails over.
- Recovery is manual. The regional snapshots can make new data disks in another zone, as the check did in `us-central1-b`, but the persistent root names one zone for the VMs and disks. A recovery into the production role changes `zone` in both roots and replaces the VMs and disks.
- The reserved internal addresses are regional, so a VM in another zone can keep them, and the server certificates stay valid.
- A disk failure or a deleted disk loses the writes since the last snapshot: up to 4 hours during a session.
- One snapshot schedule covers two disks without a shared point in time. The two stores can disagree by the seconds between their snapshots.
- A regional outage loses the snapshots too. A multi-regional location costs USD 0.065 instead of 0.05 per GiB and is not used.

**Handoff.** Give 08 the VPC, ranges, identities, registry, private endpoints, release credentials reference, and secret names. Give 09 the billable inventory, the G6 session inventory and actual start/stop timestamps. [Terraform GCS backend](https://developer.hashicorp.com/terraform/language/backend/gcs) · [GKE workload identities](https://cloud.google.com/kubernetes-engine/docs/concepts/workload-identity) · [Cloud NAT](https://cloud.google.com/nat/docs/overview) · [Pricing calculator](https://cloud.google.com/products/calculator)
