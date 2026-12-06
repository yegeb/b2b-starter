<p align="center">
  <a href="https://www.medusajs.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://user-images.githubusercontent.com/59018053/229103275-b5e482bb-4601-46e6-8142-244f531cebdb.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://user-images.githubusercontent.com/59018053/229103726-e5b529a3-9b3f-4970-8a1f-c6af37f087bf.svg">
    <img alt="Medusa logo" src="https://user-images.githubusercontent.com/59018053/229103726-e5b529a3-9b3f-4970-8a1f-c6af37f087bf.svg">
    </picture>
  </a>
</p>
<h1 align="center">
  Medusa B2B Starter
</h1>

<h4 align="center">
  <a href="https://docs.medusajs.com">Documentation</a> |
  <a href="https://www.medusajs.com">Website</a>
</h4>

<p align="center">
  Building blocks for digital commerce
</p>
<p align="center">
  <a href="https://github.com/medusajs/medusa/blob/develop/LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Medusa is released under the MIT license." />
  </a>
  <a href="https://github.com/medusajs/medusa/blob/develop/CONTRIBUTING.md">
    <img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PRs welcome!" />
  </a>
  <a href="https://discord.gg/xpCwq3Kfn8">
    <img src="https://img.shields.io/badge/chat-on%20discord-7289DA.svg" alt="Discord Chat" />
  </a>
  <a href="https://twitter.com/intent/follow?screen_name=medusajs">
    <img src="https://img.shields.io/twitter/follow/medusajs.svg?label=Follow%20@medusajs" alt="Follow @medusajs" />
  </a>
</p>

# Medusa B2B Starter

An official Medusa starter for B2B ecommerce, built with [Medusa](https://medusajs.com) and [Next.js 15](https://nextjs.org). It covers common business-to-business requirements out of the box and is designed to be customized and extended.

## Features

- **Company management** — Create and manage companies, invite employees, and assign roles
- **Spending limits** — Set per-employee spending limits with configurable reset frequencies
- **Approval workflows** — Require admin or sales manager approval before orders are placed
- **Quote management** — Allow customers and merchants to negotiate quotes with messaging
- **Order editing** — Adjust order items, pricing, and totals after placement
- **Bulk add-to-cart** — Add multiple products to the cart at once
- **Promotions** — Manual and automatic promotion support with free shipping progress
- **Full ecommerce** — Products, collections, cart, checkout, and order history

## Getting Started

For an isolated local container demo, see [Local container preview](./docs/local-container-preview.md).
To deploy the CMPE 48A system to Google Cloud, see [Deploy to Google Cloud](#deploy-to-google-cloud).

### Deploy with Medusa Cloud

The fastest way to get started is deploying with [Medusa Cloud](https://cloud.medusajs.com):

1. [Create a Medusa Cloud account](https://cloud.medusajs.com)
2. Deploy this starter directly from your dashboard

### Local Installation

> **Prerequisites:**
>
> - [Node.js](https://nodejs.org/) v22.23.4+
> - [PostgreSQL](https://www.postgresql.org/) v15+
> - [pnpm](https://pnpm.io/) v9 (pinned to `pnpm@9.15.0` via `packageManager`)

1. Clone the repository and install dependencies:

```bash
git clone https://github.com/medusajs/b2b-starter.git
cd b2b-starter
pnpm install
```

2. Set up environment variables for the backend:

```bash
cp apps/backend/.env.template apps/backend/.env
```

3. Set the database URL in `apps/backend/.env`:

```bash
# Replace with actual database URL, make sure the database exists.
DATABASE_URL=postgres://postgres:@localhost:5432/medusa-b2b-starter
```

4. Keep the Cloud Storage emulator settings of the template in `apps/backend/.env`:

```bash
CLOUD_STORAGE_EMULATOR_HOST=127.0.0.1:4443
CLOUD_STORAGE_CATALOG_BUCKET=b2b-catalog
CLOUD_STORAGE_FILES_BUCKET=b2b-files
```

The backend stores product images that you upload in the Admin, and product imports and exports, in these buckets.
`pnpm dev` starts the [fake-gcs-server](https://github.com/fsouza/fake-gcs-server) emulator in Docker, in the `b2b-dev-storage-emulator` container, and creates the buckets before the backend starts.
The emulator keeps its objects in the `b2b-dev-storage` Docker volume, so uploaded images stay after a restart.
Without Docker, the backend starts with a warning, and every file upload fails.

5. Run migrations:

```bash
cd apps/backend
pnpm medusa db:migrate
```

6. Add admin user:

```bash
cd apps/backend
pnpm medusa user -e admin@test.com -p supersecret
```

7. Start Medusa backend:

```bash
cd apps/backend
pnpm dev
```

8. Open the admin dashboard at `localhost:9000/app` and log in. Retrieve your publishable API key at Settings > Publishable API key.

9. Set up environment variables for the storefront:

```bash
cp apps/storefront/.env.template apps/storefront/.env.local
```

10. Update `apps/storefront/.env.local` with your Medusa publishable API key:

```bash
NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=pk_6c3...
```

11. Start storefront:

```bash
cd apps/storefront
pnpm dev
```

The storefront runs on `http://localhost:8000`.

You can also run the following command from the root to start both backend and storefront:

```bash
pnpm dev
```

## Deploy to Google Cloud

This procedure deploys the CMPE 48A system to project `b2b-starter-48a`, region `us-central1`, zone `us-central1-a`, behind `https://b2b-starter-48a.site`.
The scripts, Terraform roots and manifests that it names are at the same commit as this README.
Each step links the detailed document of its area. Those documents give the options, the failure behavior and the recorded results.
The [architecture PDF](docs/project/tentative-cloud-architecture.pdf) is the target design, and the [deviation register](docs/project/implementation-plan/10-integration.md#deviations-from-the-architecture-pdf) records each change to it.

Steps 3 to 6 make the first deployment, once per project.
If the project already has the persistent and edge roots, do steps 1 and 2, start the session with [`session-recreate.sh`](infra/scripts/session-recreate.sh) as the end of step 6 describes, and continue at step 7.
Set `B2B_SKIP_RELEASE=1` for that recreate when step 7 builds new images.
Do not apply the step 4 plan with `workload_identity_bindings=false` on an existing project: it deletes the Workload Identity bindings that the workloads need.

### 1. Tools

| Tool | Version | Used by |
| --- | --- | --- |
| [Terraform](https://developer.hashicorp.com/terraform/install) | 1.14 or later, earlier than 2.0 (`required_version` of each root) | All Terraform roots |
| [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) with the `gke-gcloud-auth-plugin` component | Current release | All scripts |
| `kubectl` | A version that the GKE control plane supports | Release, checks and teardown |
| Docker with `buildx` | An engine that builds `linux/amd64` images | [`scripts/build-release-images.mjs`](scripts/build-release-images.mjs) |
| Node.js | 22.23.4 or later (`engines` in [`package.json`](package.json)) | Image build script |
| pnpm | 9.15.0 (`packageManager` in [`package.json`](package.json)) | Local builds and tests |
| Python | 3.11 or later | [`infra/scripts/package-functions.py`](infra/scripts/package-functions.py), the time helpers of the teardown and the backup check, `verify-identities.sh`, `verify-control-plane.sh` and [`loadtest/`](loadtest/README.md#install), which pins Locust 2.47.0 |
| `bash`, `curl`, `jq`, `openssl`, `envsubst` (GNU gettext) | Any current release | [`infra/scripts/`](infra/scripts) |

### 2. Project and DNS prerequisites

1. Get a Google Cloud project with billing. The Terraform roots, the scripts and the manifests name project `b2b-starter-48a` and its state bucket. A different project needs changes in those files.
2. Sign in with a project Owner account. To create the budget, the account also needs a billing account role that can create budgets, such as Billing Account Costs Manager.

   ```sh
   gcloud auth login
   gcloud auth application-default login
   gcloud config set project b2b-starter-48a
   gcloud auth configure-docker us-central1-docker.pkg.dev
   ```

   The last command lets `docker push` use your gcloud credentials for Artifact Registry. The image build script does no authentication of its own.

3. Control a domain at a registrar. The edge root uses `b2b-starter-48a.site` (variable `domain` of [`infra/terraform/edge/variables.tf`](infra/terraform/edge/variables.tf)). Step 5 gives the two DNS records to add.

### 3. State bootstrap and budget alerts

Apply the bootstrap root first, so that the budget and its alerts exist before every other billable resource:

```sh
infra/scripts/bootstrap.sh
```

[`bootstrap.sh`](infra/scripts/bootstrap.sh) applies [`infra/terraform/bootstrap`](infra/terraform/bootstrap): the project budget with five alerts, the required APIs and the state bucket `gs://b2b-starter-48a-tfstate`.
It moves the bootstrap state into that bucket and deletes the `default` network after you type the project ID.
All other roots keep their state in the same bucket.
See [First deployment, step 1](infra/README.md#first-deployment).

### 4. Persistent infrastructure and secrets

1. Plan and apply the persistent root without the Workload Identity bindings, because the identity pool exists only after the first cluster:

   ```sh
   terraform -chdir=infra/terraform/persistent init
   terraform -chdir=infra/terraform/persistent plan -var workload_identity_bindings=false
   terraform -chdir=infra/terraform/persistent apply -var workload_identity_bindings=false
   ```

   [`infra/terraform/persistent`](infra/terraform/persistent) makes the VPC, the firewall rules, the service accounts and their grants.
   It also makes the buckets, the Pub/Sub topics, the Artifact Registry repository and the Secret Manager secret containers.
   It also makes the PostgreSQL and Redis VMs with their data disks, and a schedule that snapshots both data disks every 4 hours.

2. Add the first version of each secret:

   ```sh
   infra/scripts/seed-secrets.sh
   ```

   [`seed-secrets.sh`](infra/scripts/seed-secrets.sh) generates the passwords, the team CA, the PostgreSQL and Redis TLS material and the connection strings, and writes them to Secret Manager only.
   It keeps the CA private key in `~/.config/b2b-starter-48a/team-ca`. Keep an offline copy of that directory with the account owner.
   No Terraform output, state file or Kubernetes Secret holds a secret value.

### 5. Edge and DNS

Apply the edge root ([`infra/terraform/edge`](infra/terraform/edge)).
It holds the global address of the Gateway, the DNS authorization, the Google-managed certificate and its map.
It also holds the TLS policy and the private `googleapis.com` zone.

```sh
terraform -chdir=infra/terraform/edge init
terraform -chdir=infra/terraform/edge plan
terraform -chdir=infra/terraform/edge apply
terraform -chdir=infra/terraform/edge output dns_records
```

Add the two records that `dns_records` prints at the registrar: `A @` to the Gateway address and `CNAME _acme-challenge` to the DNS authorization target.
Certificate Manager issues and renews the certificate through the CNAME record.
The edge resources stay between sessions, so the address and the records do not change.
See [Public entry point (K4)](infra/README.md#public-entry-point-k4).

### 6. First session

1. Apply the session root ([`infra/terraform/session`](infra/terraform/session)): Cloud Router, Cloud NAT, the GKE cluster and its node pool.
   Then apply the persistent root again with the Workload Identity bindings:

   ```sh
   terraform -chdir=infra/terraform/session init
   terraform -chdir=infra/terraform/session apply
   terraform -chdir=infra/terraform/persistent apply
   ```

2. Restart the data VMs through the recreate script, so that their startup scripts run again with Cloud NAT in place:

   ```sh
   gcloud compute instances stop b2b-postgres b2b-redis --zone us-central1-a
   B2B_SKIP_RELEASE=1 infra/scripts/session-recreate.sh
   ```

   `B2B_SKIP_RELEASE=1` starts the session without workloads, because step 7 builds the first images.
   See [First deployment, steps 4 to 7](infra/README.md#first-deployment).

From the second session on, start each session with [`session-recreate.sh`](infra/scripts/session-recreate.sh) alone.
It applies the session root, starts both data VMs and waits until both report ready.
It writes the `kubectl` credentials and checks that a repeat plan of the persistent and session roots shows no changes.
Then it deploys the release that [`infra/kubernetes/release.env`](infra/kubernetes/release.env) records.

### 7. Backend image, migration and seed

1. Build and push the backend image from a clean checkout:

   ```sh
   RELEASE_PUSH=1 node scripts/build-release-images.mjs backend
   ```

   The script builds a `linux/amd64` image with the [`Dockerfile`](Dockerfile), checks it, pushes it to `us-central1-docker.pkg.dev/b2b-starter-48a/b2b-starter` and prints the image with its registry digest.
   It also writes them to `release-images.json` in a new temporary directory, which its last line names. Set `RELEASE_OUTPUT_DIR` to choose the directory.
   See [K1 release images](docs/project/implementation-plan/08-gke.md#k1-release-images).

2. Write the image with its digest to [`infra/kubernetes/release.env`](infra/kubernetes/release.env) as `BACKEND_IMAGE=<registry>/backend:<tag>@sha256:<digest>`.
   Do not commit it yet. Step 8 builds the storefront image from the same commit, and the image build accepts a checkout whose only change is `release.env`.
   On a new database, also delete the `STOREFRONT_IMAGE` line. An earlier storefront image holds the publishable key of an earlier database, and `deploy-release.sh` deploys every image that `release.env` names.

3. Deploy the release and check it:

   ```sh
   infra/scripts/deploy-release.sh
   infra/scripts/verify-release.sh
   ```

   [`deploy-release.sh`](infra/scripts/deploy-release.sh) renders the manifests in [`infra/kubernetes/`](infra/kubernetes) with the persistent Terraform outputs and applies them.
   It runs the migration Job ([`migration-job.yaml`](infra/kubernetes/migration-job.yaml)), which runs `medusa db:migrate`, and waits for it.
   The migration also runs the seed [`initial-data-seed.ts`](apps/backend/src/migration-scripts/initial-data-seed.ts). It creates the parts of the demo store that do not exist yet.
   These are the sales channel, the publishable key, the store, the region, the stock location, the shipping options and the catalog.
   After the Job succeeds, the script rolls out the API ([`api.yaml`](infra/kubernetes/api.yaml)) and the worker ([`worker.yaml`](infra/kubernetes/worker.yaml)), applies the API autoscaler (step 11) and applies the Gateway ([`gateway.yaml`](infra/kubernetes/gateway.yaml)).
   The API paths then answer at `https://b2b-starter-48a.site`. The shop paths fail until step 8.
   On a new Gateway, the load balancer can need a few minutes after the Gateway is programmed. Until then, the TLS connection fails or the URL answers 502.
   Before step 8, wait until `curl https://b2b-starter-48a.site/health` returns HTTP 200.
   See [Backend release (K3)](infra/README.md#backend-release-k3).

4. Create an Admin user for the operator. Type a new password at the prompt. The command sends it to the pod on stdin, so it is not in a process list or in the shell history:

   ```sh
   read -rs ADMIN_PASSWORD
   printf '%s\n' "$ADMIN_PASSWORD" | kubectl -n b2b exec -i deployment/api -- /opt/b2b/entrypoint.sh \
     /bin/sh -c 'IFS= read -r p; exec medusa user -e "$1" -p "$p"' sh <admin email>
   unset ADMIN_PASSWORD
   ```

### 8. Storefront image

The storefront image holds the public URL and the publishable key.
Its build does not read the API: the storefront renders each catalog page on its first request and then serves it from its cache.
Build it after step 7.

1. Sign in to the Admin at `https://b2b-starter-48a.site/app` and copy the publishable key from **Settings > Publishable API Keys**. The key is a browser value, not a secret.
2. Build and push the image:

   ```sh
   NEXT_PUBLIC_MEDUSA_BACKEND_URL=https://b2b-starter-48a.site \
   NEXT_PUBLIC_BASE_URL=https://b2b-starter-48a.site \
   NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=<publishable key> \
   RELEASE_PUSH=1 node scripts/build-release-images.mjs storefront
   ```

   The script stops before the build when the public API does not answer with that key, or when no region serves the default country `gb`.
   When the API is busy, the script tries again for up to 180 seconds (`RELEASE_API_PROBE_TIMEOUT_SECONDS`) before it stops.
3. Write the image to [`release.env`](infra/kubernetes/release.env) as `STOREFRONT_IMAGE=<registry>/storefront:<tag>@sha256:<digest>`, commit `release.env` with both images and deploy again:

   ```sh
   infra/scripts/deploy-release.sh
   ```

   The script rolls out the storefront ([`storefront.yaml`](infra/kubernetes/storefront.yaml)). A Job that already succeeded for the backend digest does not run again.

### 9. Cloud functions

[`infra/terraform/functions`](infra/terraform/functions/README.md) deploys the notification, quote document and image functions with their Eventarc triggers.
Build the source archive from the release checkout, then review and apply a saved plan:

```sh
python3 infra/scripts/package-functions.py /tmp/b2b-functions.zip
terraform -chdir=infra/terraform/functions init
terraform -chdir=infra/terraform/functions plan \
  -var source_archive=/tmp/b2b-functions.zip -var pubsub_triggers_enabled=true \
  -out=/tmp/b2b-functions.plan
terraform -chdir=infra/terraform/functions apply /tmp/b2b-functions.plan
infra/scripts/function-ack-deadlines.sh
```

After every apply of this root, [`function-ack-deadlines.sh`](infra/scripts/function-ack-deadlines.sh) sets the push acknowledgement deadlines of the trigger subscriptions above the function timeouts ([Retries](infra/terraform/functions/README.md#retries)).
The functions stay between sessions.
To pause and resume the Pub/Sub consumers for a measurement run, use [`function-triggers.sh`](infra/scripts/function-triggers.sh).
See [Cloud functions](infra/terraform/functions/README.md) for the instance caps, the trigger pause and the cloud checks.

The deployed P3 run checked the image result reconciliation (I4) with real object generations.
Each published image had one result object and two derivatives, and the two rejected images had no derivative.
In the replacement pair, the older upload became `superseded` and the worker did not publish its result, and the newer upload published.
The older result arrived before the newer one, so this run did not deliver a late older result.
The late older result, the worker restart and the storefront thumbnail were checked locally only ([I4 evidence](docs/project/implementation-plan/06-images.md)).
See [P3 reconciliation evidence](loadtest/results/README.md#reconciliation-of-the-full-run).

### 10. Health checks

Run the checks in a running session:

| Script | Checks |
| --- | --- |
| [`verify-identities.sh`](infra/scripts/verify-identities.sh) | Least-privilege service accounts and project defaults (G3) |
| [`verify-control-plane.sh`](infra/scripts/verify-control-plane.sh) | The GKE control plane has no public IP access (G2) |
| [`verify-data-services.sh`](infra/scripts/verify-data-services.sh) | PostgreSQL and Redis TLS, roles and network access from the cluster (G4) |
| [`verify-release.sh`](infra/scripts/verify-release.sh) | Migration Job, replicas, identities, data ports, network policies, worker consumption and restart (K3). Run it after `verify-data-services.sh` |
| [`verify-public.sh`](infra/scripts/verify-public.sh) | Certificate, TLS versions, HSTS, path routing, CORS, merchant and buyer sessions, and an Admin product import through `https://b2b-starter-48a.site` (K4) |
| [`verify-session-persistence.sh`](infra/scripts/verify-session-persistence.sh) | A synthetic row, Redis key and object survive a teardown and a recreate (G6). Run `write` before the teardown and `check` after the next recreate |
| [`backup-restore-check.sh`](infra/scripts/backup-restore-check.sh) | A synthetic company row and waiting job restore from data disk snapshots to an isolated VM, and writes after the snapshot are absent (G5). It deletes every restore resource and synthetic record |

The API answers `GET https://b2b-starter-48a.site/health` with HTTP 200.
The checks that sign in make their own synthetic users with generated passwords and delete them at the end.

### 11. Autoscaling

The API scales with a HorizontalPodAutoscaler, [`api-autoscaling.yaml`](infra/kubernetes/api-autoscaling.yaml): one to eight pods at 47 % of the 450m CPU request (about 212m), on one to four nodes with at most two API pods each.
The storefront and the worker keep one pod each.
A PodDisruptionBudget in [`api.yaml`](infra/kubernetes/api.yaml) allows one unavailable API pod in both modes.

1. `deploy-release.sh` applies the autoscaler by default (steps 7 and 8).
2. For the fixed configuration of a P2 comparison, remove the autoscaler and run a fixed number of API pods, 1 to 4:

   ```sh
   B2B_API_SCALING=fixed B2B_API_REPLICAS=4 infra/scripts/deploy-release.sh
   ```

   P2 compares the autoscaler with four fixed pods, which need two nodes even at rest, and optionally with one.
   A later release without these variables applies the autoscaler again. It keeps the fixed count for its five-minute scale-down window.
   Start every measured run only after the baseline: the API at its baseline pod count on the baseline node count. `k5-ramp.sh` checks it before its load.
3. Check the scaling with a stepped load through the public URL:

   ```sh
   infra/scripts/k5-ramp.sh
   ```

   It waits for the baseline, sends 2, 4, 8 and 16 parallel clients for three minutes each, samples the autoscaler, the pods and the nodes, and waits for the return to the baseline. It writes its record to `k5-ramp-<time>` in the session record directory. Run it once in each mode.

See [K5 · Autoscaling](docs/project/implementation-plan/08-gke.md#k5--autoscaling-verified-3-december-2026) for the bounds, the measured ramps and the eviction check.

### 12. Workload generator and telemetry

The [Locust tests](loadtest/README.md) send the storefront and API requests of buyers, approvers and merchants to the public URL.

1. Install the pinned Locust in a virtual environment ([Install](loadtest/README.md#install)).
2. Create a fixture batch with [`seed_fixtures.py`](loadtest/seed_fixtures.py) ([Fixtures](loadtest/README.md#fixtures)). Keep the output file outside the repository.
3. Run a calibration or a measurement with [`run_load.py`](loadtest/run_load.py), and check the outcomes with [`check_outcomes.py`](loadtest/check_outcomes.py) ([Run](loadtest/README.md#run)).
4. Sample the cluster with `run_load.py --sample-cluster` and export the VM, cluster and function series of each run with [`export_telemetry.py`](loadtest/export_telemetry.py) ([Telemetry](loadtest/README.md#telemetry)).
5. Compare the fixed and autoscaling runs with [`loadtest/analysis/`](loadtest/analysis/README.md).

Run the generator on the P5 VM `b2b-locust`, an optional VM of the session root.
[`locust.md`](infra/terraform/session/locust.md) gives the saved plan with `-var enable_locust=true`, the access roles, the install on the VM and the copy of the run directories to the workstation.
While the VM exists, start each session with `B2B_ENABLE_LOCUST=1 infra/scripts/session-recreate.sh`. Without that variable, the recreate stops before the apply when its plan deletes the VM.
Copy the run directories off the VM before the teardown, which deletes the VM and its disk.
Run `export_telemetry.py` on the workstation, because the VM cannot read Cloud Monitoring.
Keep the generator location the same in all compared runs.

### 13. Session shutdown

End every session with the teardown:

```sh
infra/scripts/session-teardown.sh
```

[`session-teardown.sh`](infra/scripts/session-teardown.sh) deletes every Gateway and route and waits until the Gateway controller deletes its load-balancer resources too.
It then removes the network endpoint group annotations of the Services and waits until those groups are deleted.
Run it again after an interruption: it continues from the state that the earlier run left.
It then destroys the session root and stops both data VMs.
It exits with an error if a session resource remains or if a data disk has no snapshot from the last 5 hours.
The persistent, edge and functions roots stay, with the state bucket, the images, the buckets, the secrets and the stopped VMs with their disks.

| After the teardown | Resources |
| --- | --- |
| Billing stops | The GKE cluster, its nodes and their disks, Cloud NAT and the Cloud Router, the load balancer that the Gateway made, the Locust VM with its disk, and the compute of both data VMs |
| Billing continues | The boot and data disks of both data VMs and their snapshots, the Secret Manager secret versions, the objects of every bucket, the Artifact Registry images, and the unattached global address of the Gateway, about USD 0.01 per hour |
| Free or nearly free at rest | The private DNS zone, the certificate and its map, the Pub/Sub topics without traffic, the functions at zero instances, the service accounts, the VPC and the firewall rules |

[P4](docs/project/implementation-plan/09-evaluation.md#p4-ledger-and-forecast) gives the rates of the retained resources.
Both session scripts write the inventory and the start and stop times to `~/.local/state/b2b-starter-48a/sessions` for the cost ledger ([P4](docs/project/implementation-plan/09-evaluation.md#p4-ledger-and-forecast)).
See [Each cloud session](infra/README.md#each-cloud-session) and [Session teardown and recreate (G6)](docs/project/implementation-plan/07-foundation.md#session-teardown-and-recreate-g6).

### Known gaps

- **Single-zone data (G5, [#62](https://github.com/yegeb/b2b-starter/issues/62)):** the schedule `b2b-data-snapshots` snapshots both data disks every 4 hours and keeps the snapshots for 3 days, so a restore can lose about 4 hours of writes: 4 hours plus the start delay of the schedule, at most 5 hours, which the teardown checks. The snapshots hold the PostgreSQL role password verifiers, so keep snapshot access with the project owners. The PostgreSQL TLS key stays on the boot disk ([#214](https://github.com/yegeb/b2b-starter/issues/214)). Recovery into the production role is manual. See [G5](docs/project/implementation-plan/07-foundation.md#g5--backup-and-isolated-restore) for the restore time, cost and limits.

## Project Structure

```text
apps/
├── backend/      # Medusa v2 app: custom modules (company, quote, approval), API routes, workflows, admin extensions
├── e2e/          # Playwright browser regression tests against a seeded backend (see apps/e2e/README.md)
├── functions/    # Event-triggered functions (shared Pub/Sub trigger, product image function) with versioned fixtures
└── storefront/   # Next.js 15 App Router storefront
infra/            # Terraform roots, Kubernetes manifests and operator scripts of the Google Cloud deployment
loadtest/         # Locust tests, telemetry export and comparison charts
```

The repo is a pnpm workspace orchestrated by [Turborepo](https://turborepo.com). Root scripts (`dev`, `build`, `lint`, `test:integration:http`) run in each app.

## Configuration

### Backend (`apps/backend/.env`)

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string. Optional for one process: unset or empty keeps in-memory sessions, events, workflows and locks. When set, all four use Redis. Required when you run more than one backend process. |
| `JWT_SECRET` | Secret used to sign JWT tokens |
| `COOKIE_SECRET` | Secret used to sign session cookies |
| `STORE_CORS` / `ADMIN_CORS` / `AUTH_CORS` | Allowed origins for the store, admin, and auth APIs |
| `CLOUD_STORAGE_CATALOG_BUCKET` / `CLOUD_STORAGE_FILES_BUCKET` | Public catalog bucket for product images uploaded in the Admin, and private bucket for the other File Module files, such as product imports and exports. Set both, or leave both empty to turn file uploads off. |
| `CLOUD_STORAGE_ORIGINALS_BUCKET` / `CLOUD_STORAGE_IMAGE_RESULTS_BUCKET` | Private bucket of the merchant image originals, and private bucket of the image function results. The worker publishes the processed images of the current upload of a product from the catalog bucket. Leave either empty to turn that part off. |
| `CLOUD_STORAGE_EMULATOR_HOST` | `host:port` of a local Cloud Storage emulator. `pnpm dev` starts one when its host is `127.0.0.1` or `localhost`. Unset: Cloud Storage with Application Default Credentials. |

### Storefront (`apps/storefront/.env.local`)

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_MEDUSA_BACKEND_URL` | URL of the Medusa backend |
| `MEDUSA_BACKEND_URL` | Optional server-side backend URL, used instead of the public URL on the server |
| `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` | Publishable API key (required) |
| `NEXT_PUBLIC_BASE_URL` | Public URL of the storefront |
| `NEXT_PUBLIC_DEFAULT_REGION` | Default region code (e.g. `us`) |
| `NEXT_PUBLIC_MEDUSA_PAYMENTS_PUBLISHABLE_KEY` | Medusa Payments publishable key (optional) |
| `NEXT_PUBLIC_MEDUSA_PAYMENTS_ACCOUNT_ID` | Medusa Payments account ID (optional) |
| `NEXT_PUBLIC_ADYEN_CLIENT_KEY` | Adyen client key (optional), when the Adyen payment provider is registered in the backend |
| `NEXT_PUBLIC_ADYEN_ENVIRONMENT` | Adyen environment, `test` or `live` (optional) |
| `REVALIDATE_SECRET` | Secret for on-demand cache revalidation |

## Building with AI Agents

- [`AGENTS.md`](./AGENTS.md): commands, structure, where to find things, and conventions for coding agents.
- Package docs: installed `@medusajs/*` packages ship an `AGENTS.md` in `node_modules/@medusajs/<pkg>/` (Medusa releases after v2.21.2).
- [Medusa agent skills](https://docs.medusajs.com/learn/introduction/build-with-llms-ai/agentic-skills) for backend, admin, and storefront work.
- Docs MCP server: `claude mcp add --transport http medusa https://docs.medusajs.com/mcp`
- Medusa Cloud MCP server (Cloud users): `claude mcp add --transport http medusa-cloud https://cloud.medusajs.com/mcp`

## Resources

- [Medusa Documentation](https://docs.medusajs.com)
- [Medusa B2B Commerce Recipe](https://docs.medusajs.com/resources/recipes/b2b)
- [Build with LLMs and AI](https://docs.medusajs.com/learn/introduction/build-with-llms-ai)
- [Medusa docs for LLMs (llms.txt)](https://docs.medusajs.com/llms.txt)
- [Next.js Documentation](https://nextjs.org/docs)
- [Discord Community](https://discord.gg/xpCwq3Kfn8)

## License

Licensed under the [MIT License](./LICENSE).
