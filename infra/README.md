# Infrastructure

This directory holds the Terraform roots and the operator scripts of the Google Cloud deployment in project `b2b-starter-48a`, region `us-central1`, zone `us-central1-a`.
The tasks, the decisions and the recorded results are in [07 · Foundation](../docs/project/implementation-plan/07-foundation.md), [08 · GKE](../docs/project/implementation-plan/08-gke.md) and [09 · Evaluation](../docs/project/implementation-plan/09-evaluation.md).

## Layout

| Path | Content | Scope |
| --- | --- | --- |
| `terraform/bootstrap/` | Project budget with five alerts, required APIs and the Terraform state bucket (G2) | Persistent |
| `terraform/persistent/` | VPC, subnet, firewall rules, service accounts and grants, buckets, topics, registry, secret containers, PostgreSQL and Redis VMs with their data disks (G2, G3, G4) | Persistent |
| `terraform/persistent/templates/` | Startup scripts of the data VMs | Persistent |
| [`terraform/functions/`](terraform/functions/README.md) | Three Cloud Run functions and their Eventarc triggers (I2, N4, Q5) | Persistent |
| `terraform/session/` | Cloud Router, Cloud NAT, the GKE cluster and its node pool (K2) | Session |
| `scripts/bootstrap.sh` | Applies the bootstrap root, moves its state into the state bucket on the first run and removes the default network | |
| `scripts/seed-secrets.sh` | Adds the first version of each secret: generated passwords, the team CA certificate, the PostgreSQL and Redis TLS material and the connection strings | |
| `scripts/session-recreate.sh` | Starts a cloud session (G6) | |
| `scripts/session-teardown.sh` | Ends a cloud session (G6) | |
| `scripts/verify-identities.sh` | Identity and project default checks (G3) | |
| `scripts/verify-control-plane.sh` | Checks that the GKE control plane has no public IP access (G2) | |
| `scripts/verify-data-services.sh` | PostgreSQL and Redis TLS, role and network checks from the cluster (G4) | |
| `scripts/verify-session-persistence.sh` | Writes and checks a synthetic row, key and object across a session cycle (G6) | |
| `scripts/check-static.sh`, `scripts/test-startup-fail-closed.sh` | Formatting, validation, script lint and the fail-closed test of the startup scripts, without cloud access. CI runs them | |
| `scripts/k2-capacity-check.sh` | Request budget and two-node peak scheduling check (K2) | |

All roots keep their state in `gs://b2b-starter-48a-tfstate`, under the prefixes `bootstrap`, `persistent` and `session`.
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

The recreate applies the session root, starts both data VMs, waits until both report ready, writes the `kubectl` credentials and checks that a repeat plan of both roots shows no changes.
The teardown deletes every Gateway and route, waits until the Gateway controller deletes its load-balancer resources, destroys the session root and stops both data VMs.
It then checks that only the persistent inventory remains and exits with an error if it finds a session resource.
Both scripts write the inventory, the start and stop times and the elapsed time to `~/.local/state/b2b-starter-48a/sessions` for the P4 ledger.
Set `B2B_SESSION_LOG_DIR` to change that directory.

If Terraform reports `http2: client connection lost` on an unreliable network, set `GODEBUG=http2client=0` and run the command again.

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
Do not add `sslmode` to a database URL. The Redis URL uses `rediss://`, because Redis accepts only TLS.
K3 adds a NetworkPolicy that lets only the API, worker and migration pods reach ports 5432 and 6379 ([08 · K3 input](../docs/project/implementation-plan/08-gke.md#k3-inputs-from-the-foundation)).

The default Compute Engine and App Engine service accounts have no project role.
Every deploy names a dedicated account:

- The function tasks (I2, N4, Q5) set `service_config.service_account_email` to the `b2b-fn-*` runtime account, `event_trigger.service_account_email` to the `b2b-trg-*` trigger account and `build_config.service_account` to `b2b-build`.
  They grant `roles/run.invoker` on each function service to its trigger account, and the build account the access that the function build needs on its source and image repositories.
- Cloud Build runs (K1) use `--service-account` with `b2b-build`, which can push to the `b2b-starter` repository and write logs.
