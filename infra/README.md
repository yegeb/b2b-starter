# Infrastructure

This directory holds the Terraform roots and the operator scripts of the Google Cloud deployment in project `b2b-starter-48a`, region `us-central1`, zone `us-central1-a`.
The tasks, the decisions and the recorded results are in [07 · Foundation](../docs/project/implementation-plan/07-foundation.md), [08 · GKE](../docs/project/implementation-plan/08-gke.md) and [09 · Evaluation](../docs/project/implementation-plan/09-evaluation.md).

## Layout

| Path | Content | Scope |
| --- | --- | --- |
| `terraform/bootstrap/` | Project budget with five alerts, required APIs and the Terraform state bucket (G2) | Persistent |
| `terraform/persistent/` | VPC, subnet, firewall rules, service accounts and grants, buckets, topics, registry, secret containers, PostgreSQL and Redis VMs with their data disks, the snapshot schedule of the data disks and the egress deny rule of the restore VM (G2, G3, G4, G5) | Persistent |
| `terraform/persistent/templates/` | Startup scripts of the data VMs | Persistent |
| [`terraform/functions/`](terraform/functions/README.md) | Three Cloud Run functions and their Eventarc triggers (I2, N4, Q5) | Persistent |
| `terraform/session/` | Cloud Router, Cloud NAT, the GKE cluster and its node pool (K2) | Session |
| `terraform/edge/` | Global address of the Gateway, Certificate Manager DNS authorization, managed certificate and certificate map, and the private `googleapis.com` zone (K4) | Persistent |
| `scripts/bootstrap.sh` | Applies the bootstrap root, moves its state into the state bucket on the first run and removes the default network | |
| `scripts/seed-secrets.sh` | Adds the first version of each secret: generated passwords, the team CA certificate, the PostgreSQL and Redis TLS material and the connection strings | |
| `scripts/session-recreate.sh` | Starts a cloud session (G6) | |
| `scripts/session-teardown.sh` | Ends a cloud session (G6) | |
| `scripts/verify-identities.sh` | Identity and project default checks (G3) | |
| `scripts/verify-control-plane.sh` | Checks that the GKE control plane has no public IP access (G2) | |
| `scripts/verify-data-services.sh` | PostgreSQL and Redis TLS, role and network checks from the cluster (G4) | |
| `scripts/verify-session-persistence.sh` | Writes and checks a synthetic row, key and object across a session cycle (G6) | |
| `scripts/backup-restore-check.sh`, `scripts/restore-vm-startup.sh` | Restores data disk snapshots to a temporary isolated VM and compares a synthetic company row and waiting job (G5) | |
| `scripts/check-static.sh`, `scripts/test-startup-fail-closed.sh` | Formatting, validation, script lint and the fail-closed test of the startup scripts, without cloud access. They also need `shellcheck`, Ruby and Python 3. CI runs them | |
| `scripts/k2-capacity-check.sh` | Request budget and two-node peak scheduling check (K2) | |
| `kubernetes/` | Manifests of namespace `b2b`: service accounts, Secret Manager mounts, network policies, configuration, the migration Job, the API and the worker (K3), the storefront and the Gateway with its route and health checks (K4), and the API autoscaler and disruption budget (K5). `release.env` records the image digests of the current release | Session |
| `scripts/deploy-release.sh` | Renders the manifests, runs the migration Job, rolls out the API, the worker and the storefront, applies the API autoscaler or a fixed API replica count, and applies the Gateway (K3, K4, K5) | |
| `scripts/verify-public.sh` | Public checks through `https://b2b-starter-48a.site`: certificate, path routing, CORS, merchant and buyer sessions (K4) | |
| `scripts/k5-ramp.sh` | Controlled load ramp on the API with a record of HPA conditions, replicas, Pending pods and nodes, and the return to the baseline (K5) | |
| `scripts/verify-release.sh` | Release checks: Job, replicas, identities, data ports, worker consumption and restart (K3) | |
| `scripts/test-manifests.sh` | Render and entrypoint test of the manifests, without cloud access. CI runs it | |

All roots keep their state in `gs://b2b-starter-48a-tfstate`, under the prefixes `bootstrap`, `persistent`, `session`, `functions` and `edge`.
The session root reads the persistent outputs from that bucket and changes no persistent resource.
No Terraform output or state holds a secret value.

## Prerequisites

1. Install Terraform 1.14 or later, the Google Cloud CLI, `kubectl` and the `gke-gcloud-auth-plugin` component.
2. Sign in with a project Owner account: `gcloud auth login` and `gcloud auth application-default login`.
3. Set the project: `gcloud config set project b2b-starter-48a`.
4. To apply the bootstrap root, you also need a role on the billing account that can create budgets, such as Billing Account Costs Manager.

## First deployment

Do these steps once, in this order.
The budget exists before every other billable resource.

1. Apply the bootstrap root:

   ```sh
   infra/scripts/bootstrap.sh
   ```

   The script works only on `b2b-starter-48a`.
   It stops when `B2B_PROJECT_ID` or the active gcloud project names another project, and every `gcloud` command in it names the project.
   It then removes the auto-mode `default` network that a new project gets, with its firewall rules that allow SSH, RDP and ICMP from `0.0.0.0/0`.
   Before the deletion it lists the rules and asks you to type the project ID.
   Without a terminal, set `B2B_CONFIRM_DEFAULT_NETWORK_REMOVAL=b2b-starter-48a` to confirm; any other value keeps the network.
   To remove them by hand, run:

   ```sh
   gcloud compute firewall-rules delete default-allow-icmp default-allow-internal default-allow-rdp default-allow-ssh --project b2b-starter-48a
   gcloud compute networks delete default --project b2b-starter-48a
   ```

2. Apply the persistent root without the Workload Identity bindings, because the identity pool exists only after the first cluster:

   ```sh
   terraform -chdir=infra/terraform/persistent init
   terraform -chdir=infra/terraform/persistent apply -var workload_identity_bindings=false
   ```

3. Add the secret versions:

   ```sh
   infra/scripts/seed-secrets.sh
   ```

   The script keeps the team CA private key in `~/.config/b2b-starter-48a/team-ca`.
   Keep a copy of that directory offline with the account owner.

4. Apply the session root:

   ```sh
   terraform -chdir=infra/terraform/session init
   terraform -chdir=infra/terraform/session apply
   ```

5. Apply the persistent root again with the Workload Identity bindings:

   ```sh
   terraform -chdir=infra/terraform/persistent apply
   ```

6. Restart the data VMs through the recreate script:

   ```sh
   gcloud compute instances stop b2b-postgres b2b-redis --zone us-central1-a
   infra/scripts/session-recreate.sh
   ```

   The VMs booted in step 2, before Cloud NAT existed. Their startup scripts retry package installation for about five minutes and then stop.
   This restart runs both startup scripts again with Cloud NAT in place.
   Each VM sets the guest attribute `b2b/ready` to the Unix time at which its service accepts connections, and the recreate waits for a value from this start.
   It also checks that a repeat plan of both roots shows no changes.

7. Run the checks:

   ```sh
   infra/scripts/verify-identities.sh
   infra/scripts/verify-data-services.sh
   ```

## Each cloud session

Start every session with the recreate script and end it with the teardown script.

```sh
infra/scripts/session-recreate.sh
# work
infra/scripts/session-teardown.sh
```

The session cluster uses the GKE autoscaling profile `OPTIMIZE_UTILIZATION`, so it returns to one node within minutes after a scale-out (#211).
The recreate applies the session root, starts both data VMs, waits until both report ready, writes the `kubectl` credentials and checks that a repeat plan of both roots shows no changes.
It then deploys the release that `kubernetes/release.env` records, as the next section describes. Set `B2B_SKIP_RELEASE=1` to start a session without the workloads.
The teardown deletes every Gateway and route, waits until the Gateway controller deletes its load-balancer resources and the network endpoint groups, destroys the session root and stops both data VMs.
After an interruption, run the same script again. The recreate also continues a session whose data VMs still run.
It then checks that only the persistent inventory remains and exits with an error if it finds a session resource.
Before it deletes anything, it checks that each data disk has a snapshot from the last 5 hours (G5). A stale backup does not stop the teardown, but the script exits with an error.
The edge root (`terraform/edge`) stays too: the Gateway address, the DNS authorization and the certificate. The teardown reads the kept address from that root.
Both scripts write the inventory, the start and stop times and the elapsed time to `~/.local/state/b2b-starter-48a/sessions` for the P4 ledger.
Set `B2B_SESSION_LOG_DIR` to change that directory.

An evaluation session can add the temporary Locust VM (P5) to the session root, as [`terraform/session/locust.md`](terraform/session/locust.md) describes.
While it exists, start the session with `B2B_ENABLE_LOCUST=1`.
Without that variable, the recreate stops before the apply when its plan deletes the VM.
The teardown deletes the VM and records its hours.

If Terraform reports `http2: client connection lost` on an unreliable network, set `GODEBUG=http2client=0` and run the command again.

## Backend release (K3)

A release deploys one backend image, by digest, as three workloads in namespace `b2b`: the migration Job, the API (`MEDUSA_WORKER_MODE=server`) and the worker (`MEDUSA_WORKER_MODE=worker`).

1. Build and push the image from a clean commit:

   ```sh
   RELEASE_PUSH=1 node scripts/build-release-images.mjs backend
   ```

   The script prints the registry digest and writes it to `release-images.json`.
2. Write the image with its digest to `infra/kubernetes/release.env`, as `BACKEND_IMAGE=<registry>/backend:<tag>@sha256:<digest>`.
   Commit it after the storefront image of the same release is built ([Public entry point](#public-entry-point-k4)): the image build accepts a checkout whose only change is `release.env`.
3. Deploy it in a running session:

   ```sh
   infra/scripts/deploy-release.sh
   infra/scripts/verify-release.sh
   ```

`deploy-release.sh` renders the manifests in `kubernetes/` with the persistent Terraform outputs and applies them.
It runs the Job `migrate-<first 12 digits of the digest>`, which runs `medusa db:migrate` as the schema owner, and waits for it.
If the Job fails or runs longer than 15 minutes, the script stops: the API and the worker keep their earlier image.
After the Job succeeds, it rolls out the API and then the worker, one surge pod at a time.
A Job that already succeeded for the digest does not run again; `B2B_RERUN_MIGRATION=1` runs it again on the existing data.
The release applies the API autoscaler (`kubernetes/api-autoscaling.yaml`, one to eight replicas on CPU, on a node pool of one to four nodes) and a PodDisruptionBudget of one unavailable API pod. For a comparison run with a fixed count, run `B2B_API_SCALING=fixed B2B_API_REPLICAS=<1-4> infra/scripts/deploy-release.sh`; the next release without the variable applies the autoscaler again.
The pods read the Secret Manager files once, at start. After a secret rotation, restart them: `kubectl -n b2b rollout restart deployment/api deployment/worker`.
To return to the previous image, deploy its digest from the git history of `release.env`, or run `kubectl -n b2b rollout undo deployment/api` and the same for the worker.
Before a release, check that the earlier image works with the new schema, because the earlier pods serve while the Job migrates.
The script writes the rendered manifests, the Job log and the rollout state to `~/.local/state/b2b-starter-48a/sessions/release-<time>`.

Settings of the workloads:

| Setting | Source |
| --- | --- |
| `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `COOKIE_SECRET` | Secret Manager. The GKE Secret Manager add-on mounts each secret as a file, as the pod's own Google service account. The container command `/opt/b2b/entrypoint.sh` exports the files that `B2B_SECRETS` names and stops when one is missing or empty. No Kubernetes Secret holds a value |
| CA certificate | Secret `b2b-ca-cert`, mounted at `/var/run/b2b/secrets/ca.crt`. `DATABASE_CA_CERT_FILE` and `REDIS_CA_CERT_FILE` name it, so every PostgreSQL and Redis connection verifies the server certificate |
| Buckets, topics, `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS` | ConfigMap `backend-config`, from the `bucket_env` and `pubsub_env` outputs. The three CORS values are `https://b2b-starter-48a.site` |
| Migration Job | Only `b2b-database-migration-url` and the CA certificate. Medusa needs a JWT and a cookie secret to load its configuration, so the Job makes random ones at start: it serves no request |

| Workload | Service account | Requests | Memory limit | Probes and shutdown |
| --- | --- | --- | --- | --- |
| API | `api` → `b2b-api` | 450m, 768Mi | 1536Mi | Startup, readiness and liveness on `/health`. A 15 s `preStop` delay and a 45 s grace period. One to eight replicas (HPA) |
| Worker | `worker` → `b2b-worker` | 200m, 512Mi | 1Gi | The same probes on `/health`. A 30 s grace period. No Service |
| Migration Job | `migration` → `b2b-migration` | 200m, 512Mi | 1Gi | No retry. Deadline 900 s |

Every backend pod runs as the `node` user with a read-only root filesystem, no capability and no Kubernetes API token. The storefront pod also runs as `node` without a capability or a token; its root filesystem stays writable, because Next.js writes its cache under `.next`. Namespace `b2b` enforces the Pod Security Standard `restricted`.
`HOME` is `/tmp`, an `emptyDir`, because the Medusa CLI writes its settings under `$HOME/.config`.

The network policies of namespace `b2b` refuse every connection that they do not allow:

| Pods | Allowed |
| --- | --- |
| All | DNS to kube-dns and to the NodeLocal DNSCache pods (`node-local-dns`) |
| API, worker, migration Job | PostgreSQL, TCP 5432 |
| API, worker | Redis, TCP 6379. HTTPS to `private.googleapis.com`, `199.36.153.8/30`, only. The GKE metadata server (Workload Identity) |
| API, incoming | TCP 9000 from storefront pods and from the Google load balancer ranges `130.211.0.0/22` and `35.191.0.0/16` |
| Storefront | The API, TCP 9000. Incoming TCP 8000 from the Google load balancer ranges |

The VPC firewall lets the whole pods range reach the data VMs, so the policies of `b2b` protect that namespace only.
Every application workload runs in `b2b`, and the release applies a default-deny egress policy to namespace `default` (`kubernetes/namespace-guards.yaml`).
`verify-release.sh` fails when a namespace other than the GKE system namespaces has no default-deny egress policy.
Check scripts that make their own namespace, such as `verify-data-services.sh`, delete it at the end; run `verify-release.sh` after them.

The private Cloud DNS zone `googleapis.com` of the edge root resolves every Google API name in `b2b-vpc` to `private.googleapis.com`, which Private Google Access serves. The API and the worker therefore reach the Google APIs and no other public address ([#185](https://github.com/yegeb/b2b-starter/issues/185)).

`verify-release.sh` checks the release.
It signs in to the Admin with a new user, `k3-check-<time>@b2b-starter.invalid`, and a random password that it sends to the API pod on stdin.
Medusa does not let a user delete itself, so at the end, also after a failure, the script removes every `k3-check` user from the database through the API pod and checks that the sign-in fails.

## Public entry point (K4)

The shop and Medusa share one origin, `https://b2b-starter-48a.site`.
The edge root holds the parts that survive a session: the global address `b2b-gateway`, the Certificate Manager DNS authorization, the Google-managed certificate in the certificate map `b2b-gateway`, the SSL policy and the private `googleapis.com` zone. `prevent_destroy` guards the address, the authorization, the certificate and the map, because the registrar records depend on them.
The registrar has two records: `A @` to the address and `CNAME _acme-challenge` to the target of the DNS authorization (`terraform -chdir=infra/terraform/edge output dns_records`).
Certificate Manager renews the certificate through that CNAME.

`deploy-release.sh` applies the Gateway after the workloads.
A GKE Gateway of class `gke-l7-global-external-managed` makes a global external Application Load Balancer on the address, with an HTTPS listener only.
A `GCPGatewayPolicy` attaches the edge root's SSL policy `b2b-gateway-tls`, so the load balancer accepts TLS 1.2 or later only, and the route sets HSTS (`max-age=31536000`) on every response.
The API and the storefront keep idle connections open for 620 s, longer than the load balancer's 600 s, so the load balancer never sends a request on a connection that a backend is closing (#196).
The route sends `/store`, `/admin`, `/auth`, `/app`, `/hooks`, `/health`, `/static`, `/cloud` and `/rbac` to the API and every other path to the storefront.
Set `B2B_SKIP_GATEWAY=1` to keep a release private.

The storefront image holds the public values of the domain and the publishable key, so it is built after the API answers at the domain:

1. Deploy the backend release. The shop paths fail until the storefront exists; the API paths work.
   A new Gateway can need a few minutes after it is programmed before the load balancer answers. Wait until `/health` returns HTTP 200.
2. Build and push the storefront image with the public values (`08-gke.md`, K1) and the publishable key of the database.
3. Write it to `release.env` as `STOREFRONT_IMAGE=<registry>/storefront:<tag>@sha256:<digest>`, commit `release.env` with both images, deploy again and run `infra/scripts/verify-public.sh`.

`verify-public.sh` signs in with a new Admin user and registers a new customer, `k4-check-<time>@b2b-starter.invalid`, through the public URL.
At the end, also after a failure, it removes both with the quotes, carts and draft orders of the check customers.
If it cannot delete a draft order, it prints its ID: delete it with `DELETE /admin/draft-orders/<ID>` and an Admin session.

## Cluster access

The control plane has no public IP endpoint, and authorized networks allow no source address.
Operators reach the API server through the DNS-based endpoint, which requires a Google identity with IAM permission on the cluster:

```sh
gcloud container clusters get-credentials b2b-gke --zone us-central1-a --project b2b-starter-48a --dns-endpoint
```

Every script in `infra/scripts` writes its credentials this way.
`verify-control-plane.sh` checks that the IP endpoint stays closed from outside the VPC.

## Certificates

The team CA signs the PostgreSQL and Redis server certificates.
The current CA certificate has the subject `CN=b2b-starter PostgreSQL CA`, because it was created before Redis used TLS.
The name is only a label: the Redis certificate chains to the same CA, and renaming it would need a CA rotation.
A CA that `seed-secrets.sh` creates after a rotation has the subject `CN=b2b-starter team CA`.
The CA certificate is valid until 2 December 2027 and both server certificates until 31 May 2027.
To re-issue a server certificate before it expires, disable the current versions of its `-server-key` and `-server-cert` secrets, run `seed-secrets.sh`, and restart the VM in the next session.
To replace the CA, also disable the versions of `b2b-ca-cert`, move the old CA directory away, run `seed-secrets.sh`, and restart the workloads, so they read the new CA certificate.

## Handoff to the workloads (K1, K3, K4)

Read the values with `terraform -chdir=infra/terraform/persistent output`.

| Output | Use |
| --- | --- |
| `registry` | Docker repository of the release images |
| `kubernetes_service_accounts` | Namespace `b2b`, Kubernetes service accounts `api`, `worker` and `migration`, and the Google service account of each for the `iam.gke.io/gcp-service-account` annotation |
| `bucket_env`, `pubsub_env` | Application environment variables of the buckets and topics |
| `secret_names` | Secret Manager secrets. The cluster has the Secret Manager add-on for the CSI driver |
| `postgres_host`, `redis_host` | Private addresses of the data VMs |

The API and the worker read `b2b-database-url`, `b2b-redis-url`, `b2b-jwt-secret`, `b2b-cookie-secret` and `b2b-ca-cert`.
The migration Job reads `b2b-database-migration-url` and `b2b-ca-cert`.
Mount the CA certificate as a file and set both `DATABASE_CA_CERT_FILE` and `REDIS_CA_CERT_FILE` to its path.
Every database and Redis connection then verifies the server certificate ([database TLS](../apps/backend/src/utils/database-tls.ts), [Redis TLS](../apps/backend/src/utils/redis-config.ts)).
Do not add `ssl`, `sslmode`, `sslcert`, `sslkey` or `sslrootcert` to a database URL. The Redis URL uses `rediss://`, because Redis accepts only TLS.
The network policies of namespace `b2b` let only the API, worker and migration pods reach ports 5432 and 6379 ([Backend release](#backend-release-k3)).

The default Compute Engine and App Engine service accounts have no project role.
Every deploy names a dedicated account:

- The function tasks (I2, N4, Q5) set `service_config.service_account_email` to the `b2b-fn-*` runtime account, `event_trigger.service_account_email` to the `b2b-trg-*` trigger account and `build_config.service_account` to `b2b-build`.
  They grant `roles/run.invoker` on each function service to its trigger account, and the build account the access that the function build needs on its source and image repositories.
- Cloud Build runs (K1) use `--service-account` with `b2b-build`, which can push to the `b2b-starter` repository and write logs.
