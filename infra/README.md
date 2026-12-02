# Infrastructure

This directory holds the Terraform roots and the operator scripts of the Google Cloud deployment in project `b2b-starter-48a`, region `us-central1`, zone `us-central1-a`.
The tasks, the decisions and the recorded results are in [07 · Foundation](../docs/project/implementation-plan/07-foundation.md), [08 · GKE](../docs/project/implementation-plan/08-gke.md) and [09 · Evaluation](../docs/project/implementation-plan/09-evaluation.md).

## Layout

| Path | Content | Scope |
| --- | --- | --- |
| `terraform/bootstrap/` | Project budget with five alerts, required APIs and the Terraform state bucket (G2) | Persistent |
| `terraform/persistent/` | VPC, subnet, firewall rules, service accounts and grants, buckets, topics, registry, secret containers, PostgreSQL and Redis VMs with their data disks (G2, G3, G4) | Persistent |
| `terraform/persistent/templates/` | Startup scripts of the data VMs | Persistent |
| `terraform/session/` | Cloud Router, Cloud NAT, the GKE cluster and its node pool (K2) | Session |
| `scripts/bootstrap.sh` | Applies the bootstrap root and moves its state into the state bucket on the first run | |
| `scripts/seed-secrets.sh` | Adds the first version of each secret: generated passwords, the PostgreSQL TLS material and the connection strings | |
| `scripts/session-recreate.sh` | Starts a cloud session (G6) | |
| `scripts/session-teardown.sh` | Ends a cloud session (G6) | |
| `scripts/verify-identities.sh` | Identity checks (G3) | |
| `scripts/verify-data-services.sh` | PostgreSQL TLS, role and Redis checks from the cluster (G4) | |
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

2. Apply the persistent root without the Workload Identity bindings, because the identity pool exists only after the first cluster:

   ```sh
   terraform -chdir=infra/terraform/persistent init
   terraform -chdir=infra/terraform/persistent apply -var workload_identity_bindings=false
   ```

3. Add the secret versions:

   ```sh
   infra/scripts/seed-secrets.sh
   ```

   The script keeps the team CA private key in `~/.config/b2b-starter-48a/postgres-ca`.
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

## Handoff to the workloads (K1, K3, K4)

Read the values with `terraform -chdir=infra/terraform/persistent output`.

| Output | Use |
| --- | --- |
| `registry` | Docker repository of the release images |
| `kubernetes_service_accounts` | Namespace `b2b`, Kubernetes service accounts `api`, `worker` and `migration`, and the Google service account of each for the `iam.gke.io/gcp-service-account` annotation |
| `bucket_env`, `pubsub_env` | Application environment variables of the buckets and topics |
| `secret_names` | Secret Manager secrets. The cluster has the Secret Manager add-on for the CSI driver |
| `postgres_host`, `redis_host` | Private addresses of the data VMs |

The API and the worker read `b2b-database-url`, `b2b-redis-url`, `b2b-jwt-secret`, `b2b-cookie-secret` and `b2b-postgres-ca-cert`.
The migration Job reads `b2b-database-migration-url` and `b2b-postgres-ca-cert`.
Mount the CA certificate as a file and set `DATABASE_CA_CERT_FILE` to its path, so every database connection verifies the server certificate ([database TLS](../apps/backend/src/utils/database-tls.ts)).
Do not add `sslmode` to a database URL.
The function tasks (I2, N4, Q5) define the functions and their triggers and grant `roles/run.invoker` on each function service to its trigger identity.
