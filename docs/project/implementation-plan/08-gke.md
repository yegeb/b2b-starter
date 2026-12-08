# 08 · Build, GKE workloads and one HTTPS entry point

**Assignment.** Infrastructure owns deployment. Backend and frontend supply tested commands and build inputs from A5 and R2–R3. Use architecture §§2.1 and 3.1. Release the backend before the storefront when static generation needs a seeded API.

| Owner | Resources | Boundary |
| --- | --- | --- |
| Terraform | Zonal Standard GKE cluster, node pool, Artifact Registry, Cloud Build access, external address and certificate prerequisites | Place the cluster and data VMs in the selected zone. Cap nodes at two. Specify 50 GiB per node disk. |
| Kubernetes manifests | Migration Job, three Deployments, API and storefront ClusterIP Services, API HPA, Gateway, hostname routes, health policies and workload service accounts | Give the worker no public Service. Use one immutable backend image digest for server and worker modes. |
| GKE Gateway controller | Generated forwarding rule, proxy, URL map, backends and health checks for this Gateway | Check one HTTPS entry point. Do not define the same generated resources in Terraform. |

## First release and repeat releases

**Observed at runtime, 19 November 2026.** A5 built both packages against a seeded API. The offline Next build then failed during collection-page data collection. Pull requests [#100](https://github.com/yegeb/b2b-starter/pull/100) and [#115](https://github.com/yegeb/b2b-starter/pull/115) fixed that build on 26 November 2026. The `Storefront build regression check` job now builds the storefront with the API unavailable and available on each pull request. [A5 build evidence](../a5-build-evidence.md) The API and worker can share `.medusa/server`, including `public/admin/index.html`. Package the resolved production dependencies with that directory. Start it from that directory with `medusa start`. Start Next from its workspace with `next start -p 8000`. The build defines the public API URL and channel key used by the storefront. [A5 results](01-application.md) · [Medusa production artifact](https://docs.medusajs.com/learn/build)

1. Build and record the backend digest. Apply the cluster foundation, workload identities and secrets references.
2. Run the versioned migration Job with that digest. Wait for completion. Block the rollout on failure. Deploy API and worker separately.
3. Create the Gateway with the API hostname first. Confirm health, TLS, seeded region, sales channel and key. The storefront image build needs a reachable API address from its build executor.
4. Build the shop against that HTTPS API. Roll out its digest, Service and hostname route on the same Gateway. Check an authenticated buyer and merchant in separate browser sessions.
5. For a repeat release, check old-app/schema compatibility before migration. Keep the previous digests available. Warm the API before allowing traffic or rebuilding Next. Use one migration Job per release digest.

**Routing decision.** Target `gke-l7-global-external-managed`, one reserved global address and port 443. Terraform owns Certificate Manager DNS authorization, certificate and certificate map for both hostnames. Reference the map via the Gateway's `networking.gke.io/certmap` annotation. Use one HTTPRoute per hostname. The HTTPS domain is a team decision in [Decisions needed before milestone 4](README.md#decisions-needed-before-milestone-4). GKE Gateway does not infer load-balancer health checks from pod readiness. Define HealthCheckPolicy objects against both Services. Test Medusa `/health` and a stable unauthenticated shop path returning 200. Check `Programmed` for Gateway and `Accepted`/`ResolvedRefs` per route. Verify the node pool can schedule one rolling surge or use an explicitly tested rollout policy. [Gateway TLS](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/secure-gateway) · [Gateway health checks](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/deploying-gateways)

| ID | Depends on | Task and acceptance evidence |
| --- | --- | --- |
| K1 | A5, R2, G2 registry | Build the backend image and verify the storefront image recipe against a seeded test API. K4 builds the release storefront digest with the live API hostname and channel key. Keep runtime secrets out of image layers. Run each artifact with its production start command. Record digests and required build-time public values. |
| K2 | G2 network, G1 quota | Create one zonal cluster with one e2-standard-2 node for normal use. Measure allocatable CPU/memory after system workloads. Budget requests for store, API, worker, migration and rollout surge. Check peak scheduling on at most two nodes, including required redundancy during updates. Reprice if the baseline cannot fit. |
| K3 | K1 backend image, K2, R3, G3, G4 | Run migrations with the release job. Require a successful job before rolling out API and worker with separate identities, config, startup/readiness probes and resource requests. Verify job success, healthy replicas, worker consumption and restart. Repeat the release on existing data. |
| K4 | K3, A5, G1 domain control | Provision the single shared HTTPS Gateway and two hostname routes. Use a supported certificate method for the chosen GatewayClass. Send API/Admin to Medusa and shop to Next.js. Establish DNS and certificate readiness. Seed the publishable key, finish the storefront build and roll it out. Verify both hostnames, CORS, login cookies, Admin assets, catalog and quote detail through the public entry point. |
| K5 | K4, R2 | Configure API CPU requests and HPA bounds that fit K2. Keep storefront and worker fixed. Verify metrics availability. Run a controlled ramp and capture HPA conditions, actual replica counts, pending pods and a return to baseline. Save a fixed-replica manifest or overlay for comparison. |

## K1 release images

**Status, 2 December 2026.** K1 is done for local evidence. The images are not pushed yet: K3 pushes them after G2 creates the registry. Issue [#63](https://github.com/yegeb/b2b-starter/issues/63).

The repository [`Dockerfile`](../../../Dockerfile) has two release targets.
Both runtime stages start from `node:24.23.0-bookworm-slim`, pinned by digest, and run as the unprivileged `node` user.
They used `node:22.23.5-bookworm-slim` until the Node.js 24 change of [#312](https://github.com/yegeb/b2b-starter/issues/312).
They hold the production build and its runtime dependencies only, not the workspace sources, tests or development dependencies.
They also remove `npm`, `yarn` and `corepack`, which no process needs at run time.

| Target | Contents | Start command | Health check |
| --- | --- | --- | --- |
| `backend` | `.medusa/server`, with the Admin assets, and the production dependencies from `pnpm deploy --prod` without the Admin build dependencies | API: `MEDUSA_WORKER_MODE=server`, `medusa start`. Worker: `MEDUSA_WORKER_MODE=worker`, `medusa start`. Release job: `medusa db:migrate`. | `GET /health` returns 200 on port 9000 for the API and the worker. |
| `storefront` | The Next.js standalone server with the dependencies that the build traced, `.next/static` and `public`. The `node` user owns `.next`, including an empty `.next/cache`, because Next.js writes regenerated pages and its data cache there. | `node start-standalone.js`. It runs the environment check of `next.config.js`, then the standalone `server.js` on port 8000 (`PORT=8000`, `HOSTNAME=0.0.0.0`). | `GET /gb` or `GET /robots.txt` returns 200 on port 8000. |

The image build sets `NEXT_OUTPUT_STANDALONE=1`, which selects `output: "standalone"` in [`next.config.js`](../../../apps/storefront/next.config.js).
Other builds keep the default output, so `next start` for development and the browser tests does not change.

**Build.** Run `node scripts/build-release-images.mjs backend storefront`.
The script builds linux/amd64 images with `docker buildx`, because the GKE nodes are x86-64.
It names them `us-central1-docker.pkg.dev/b2b-starter-48a/b2b-starter/<target>:<commit>`.
`RELEASE_REGION`, `RELEASE_PROJECT`, `RELEASE_REPOSITORY`, `RELEASE_REGISTRY` and `RELEASE_TAG` change the name.
The script loads each image into the local engine and checks it. With `RELEASE_PUSH=1`, it then pushes that checked image with `docker push`, for K3, and records the registry digest.
It writes the digest, size, revision and public build values of each image to `release-images.json`.
Image attestations are off, so each recorded digest is one plain linux/amd64 manifest. Automatic vulnerability scanning stays off.

The script stops a release that would be wrong:

| Condition | Result | Override |
| --- | --- | --- |
| `RELEASE_PUSH=1` from a checkout with uncommitted changes | Exit 2 before any build | `RELEASE_ALLOW_DIRTY=1` |
| The public API URL does not answer `/store/regions` with the publishable key, or no region serves the default country | Exit 1 before the storefront build | `RELEASE_SKIP_API_PROBE=1` |
| The API stays busy (HTTP 429, 502, 503 or 504), or does not answer, for `RELEASE_API_PROBE_TIMEOUT_SECONDS` (default 180) | Exit 1 before the storefront build. Before that, the probe tries again and waits as `Retry-After` tells it to. | `RELEASE_SKIP_API_PROBE=1` |

The script ignores `MEDUSA_BACKEND_URL`, `RELEASE_BUILD_NETWORK` and `RELEASE_ALLOW_STATIC_PATH_FAILURES` and prints a notice: the storefront build does not read the API.

**Build-time public values.** The deployment uses one hostname, `https://b2b-starter-48a.site`, with path routing.
The storefront build does not read the API: catalog pages render on their first request and then come from the cache.
The live API load or state therefore cannot fail the build.

| Value | Meaning | K4 value |
| --- | --- | --- |
| `NEXT_PUBLIC_MEDUSA_BACKEND_URL` | Public API URL used by the browser | `https://b2b-starter-48a.site` |
| `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` | Publishable key of the seeded sales channel. It is a browser value, not a secret. | Key from the release database |
| `NEXT_PUBLIC_BASE_URL` | Public storefront URL for canonical URLs and the sitemap | `https://b2b-starter-48a.site` |
| `NEXT_PUBLIC_DEFAULT_REGION` | Default country code, `gb` when unset | `gb` |
| `MEDUSA_BACKEND_URL` | Run-time value only: each Deployment sets it to the in-cluster API Service. The build does not use it. | Not set for the build |

The Gateway sends these path prefixes to the Medusa API Service and every other path to the storefront Service:

| Prefix | Serves |
| --- | --- |
| `/store` | Store API, including the custom company, approval, quote and search routes |
| `/admin` | Admin API, including the custom routes |
| `/auth` | Customer and Admin user authentication |
| `/app` | Admin dashboard and its assets |
| `/hooks` | Medusa webhook routes, such as payment webhooks |
| `/health` | API health check |
| `/static` | Files of the local File Module provider. The release uses Cloud Storage, so it serves nothing, but Medusa registers it. |
| `/cloud`, `/rbac` | Medusa Cloud sign-in and role routes. This deployment does not use them, but Medusa 2.22.7 registers them. |

The storefront owns `/`, the country paths such as `/gb/store` and its own `/api` routes.
No storefront path starts with one of the API prefixes.
With one origin, `STORE_CORS`, `ADMIN_CORS` and `AUTH_CORS` are `https://b2b-starter-48a.site`.
The other plan rows that name two hostnames (the K4 row and the routing decision) change in a separate documentation update.

No secret is a build argument or an image layer.
`DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `COOKIE_SECRET` and `REVALIDATE_SECRET` come from the container environment at run time.
`.dockerignore` keeps `.env` files, keys, uploads, data dumps, tests and other applications out of the build context.

**Local verification, 2 December 2026, commit `05966b6`.** The images were built for linux/amd64 on an arm64 Mac and run under emulation.
The local stack was PostgreSQL 16, Redis 7 with a generated password, fake-gcs-server 1.56.1 with its public host set, and the Pub/Sub emulator.
Every password and secret was generated at run time.

| Image | Digest | Size |
| --- | --- | --- |
| `backend:05966b6286bc` | `sha256:afa11d3d8b48fd9b96e5ef562744bdca6c34fb8d9d78f80cff3a2d3bb72f6cd9` | 199.5 MB compressed, 1.31 GB unpacked |
| `storefront:05966b6286bc` | `sha256:4d928edfbae9eb0cd46297220f0b927417c85817685de6d14527ff85dc02ea1f` | 108.4 MB compressed, 460 MB unpacked (57 MB of traced dependencies, 44 MB of `.next`) |

The first storefront image, with the whole production dependency tree and `next start`, was 274.8 MB compressed.

| Check | Result |
| --- | --- |
| `medusa db:migrate` on an empty database | Exit 0. The seed created eight products, the Europe region and the publishable key. |
| `medusa db:migrate` again on that data | Exit 0 in 21 s. Still eight products. |
| `medusa exec ./src/scripts/demo-fixtures.js` | Exit 0. The demo accounts were created. |
| API, `MEDUSA_WORKER_MODE=server` | `/health` 200 within 9 s. `/app` and an Admin asset 200. The merchant logged in and uploaded a stock image, which reached the catalog bucket of the emulator. |
| Worker, `MEDUSA_WORKER_MODE=worker` | `/health` 200. `/app` and `/store/regions` 404. It connected to Redis and the Pub/Sub emulator. It processed the `product.updated` event of an Admin edit on the API. The API processed no event. |
| Storefront build against the seeded API | The API probe passed. 56 prerendered product pages. No static path failure. |
| Storefront, `node start-standalone.js` | `/gb`, `/gb/store`, a product page, `/sitemap.xml` and `/robots.txt` 200. Ready within 3 s. |
| Storefront without `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` | The environment check stops the start with exit 1. |
| Storefront cache directory | `.next`, `.next/cache` and `.next/server` belong to `node`. The `node` user created `.next/cache/fetch-cache` and a file in it. While serving, the server wrote regenerated pages to `.next/server/route-cache` with no permission error. |
| `RELEASE_PUSH=1` to a local registry | One build. The pushed digest, the digest of the loaded and checked image and the digest in the registry were the same. |
| Catalog browser check (`scripts/verify-local-preview.mjs`) | Passed: eight products, and the Laptops filter leaves the laptop. |
| Build script checks | A wrong publishable key (HTTP 400) and an unserved default region `us` each stop the build with exit 1. A build that cannot reach the API fails with exit 1 and names the collection, category and product pages. `RELEASE_PUSH=1` with an uncommitted file exits 2. |
| Process user, tools and stop | All three run as `node`. No `npm`, `npx`, `yarn`, `yarnpkg` or `corepack` in either image. `docker stop` ended the API and worker with exit 0 and the storefront with exit 143 (SIGTERM), each within 1 s. |
| Secrets in the images | No secret variable in the image configuration or the storefront build history. |

The storefront exits at once on SIGTERM and does not drain open requests.
K3 and K4 add a short `preStop` delay and a matching `terminationGracePeriodSeconds`, so the Gateway stops routing before the process exits.

**Smaller backend image, 3 December 2026, issue [#180](https://github.com/yegeb/b2b-starter/issues/180).**
The production dependencies hold the Admin build tools, because the Medusa packages declare them as dependencies.
`medusa build` bundles the Admin, so `medusa start` only serves the built files with `serve()` of `@medusajs/admin-bundler`.
That function loads `express`, `compression` and `@medusajs/admin-shared`, and not Vite.
After `pnpm deploy --prod`, [`prune-runtime-dependencies.mjs`](../../../apps/backend/scripts/prune-runtime-dependencies.mjs) walks the pnpm store from the backend dependencies.
It does not enter the Admin build packages (`vite`, `@vitejs/plugin-react`, `@medusajs/admin-vite-plugin`, `@medusajs/dashboard`, `tailwindcss`, `postcss`, `autoprefixer`) or the Admin extension libraries (`@medusajs/ui`, `@medusajs/icons`, `@medusajs/js-sdk`, `@medusajs/admin-sdk`, `@tanstack/react-query`, `react-hook-form`, `@hookform/resolvers`, `react-i18next`, `react-router-dom`).
It deletes every store entry that the walk does not reach, with the links and commands that point to them.
These include esbuild, rollup, TypeScript and the glibc and musl builds of `@swc/core`, which no runtime package depends on.
The script stops the build when a listed package is no longer installed.
The walk follows only the declared and peer dependencies of each store entry.
So the script also stops the build when another kept package *declares* a listed package as a dependency and is not in its reviewed list of exceptions.
The root `.npmrc` sets `shamefully-hoist=true`, so a package can also load an undeclared ("phantom") dependency through the hoisted links, and the walk does not see that import.
Issue [#202](https://github.com/yegeb/b2b-starter/issues/202) added a static check for these imports.
Before the script deletes anything, it reads the JavaScript files of the kept packages and of `.medusa/server`.
It stops the build when a `require()`, `require.resolve()`, `import()` or `import ... from` names a package that resolves now and does not resolve after the deletion.
Its second reviewed list holds the files that can do this, each with the packages it can import and the reason that the runtime does not load them.
On Medusa 2.22.7 these are the built Admin files, the Admin extensions of plugins, the Tailwind CSS setup of the Admin bundler, the TypeScript build tools, the ts-node block of the `medusa` command and the Flow type generator of the Relay compiler.
The check does not see a package name that the code builds at run time.
The build then checks that the `serve()` copy that `@medusajs/medusa` resolves loads from the pruned dependencies and finds the Admin files.

The image no longer holds the Admin development server, so it cannot run with `NODE_ENV=development`.
That mode already failed before this change, because the `node` user cannot create `/app/.medusa`.
Issue [#195](https://github.com/yegeb/b2b-starter/issues/195) tracks the local container preview, which uses that mode.
After pruning, the only platform-specific package left is `@msgpackr-extract/msgpackr-extract-linux-x64`, so `pnpm.supportedArchitectures` is not needed.

| Backend image, linux/amd64 | Compressed | Unpacked | `/app/node_modules` | pnpm store entries |
| --- | --- | --- | --- | --- |
| Before, `c7d3a00` | 199.5 MB | 1.31 GB | 815 MiB | 1044 |
| After, this change on `c7d3a00` | 128.4 MB | 866 MB | 456 MiB | 817 |

Compressed is the content size of `docker image inspect` on the containerd image store.
Unpacked is the disk usage of `docker image ls --tree`.
The `node_modules` value is `du -sm`.
The script deleted 227 store entries (276.4 MB of files), 188 links and 18 commands, such as `vite`, `tsc` and `esbuild`.
Since issue #202, it also deletes the 5 commands in the `node_modules/.bin` folders of `@medusajs/admin-bundler` and `@medusajs/types` that pointed to deleted packages, and it checks the imports in 22,586 files in about 9 seconds.
`node_modules/.modules.yaml` still names the deleted packages, but only pnpm reads that file, and the image does not contain pnpm.

Both images ran against the same local stack.
It had PostgreSQL 16, Redis 7 with a generated password, the Pub/Sub emulator, and fake-gcs-server 1.56.1 with its public host set.
Each image used a new database.
The check generated every password and secret at run time.
A preload hook recorded each package that the API, the worker, `medusa db:migrate` and `medusa exec` resolved.

| Check, after image | Result |
| --- | --- |
| `medusa db:migrate` on an empty database | Exit 0 in 24 s. The seed created eight products. |
| `medusa exec ./src/scripts/demo-fixtures.js` | Exit 0. The script created the demo companies, employees and merchant. |
| API, `MEDUSA_WORKER_MODE=server` | `/health` 200 within 8 s. `/app` and an Admin asset 200. `/store/regions` with the publishable key 200, and `/store/products` lists eight products. |
| Admin in a browser | The demo merchant logged in. The Products, Companies, Quotes, Approvals and Draft Orders pages loaded with no console error. Products listed the eight products and Companies the two demo companies. A local proxy set `X-Forwarded-Proto: https`, as the Gateway does, because the production session cookie is `Secure`. |
| Admin API | A product edit returned 200. A stock image upload returned 200 and reached the catalog bucket of the emulator. |
| Worker, `MEDUSA_WORKER_MODE=worker` | `/health` 200. `/app` and `/store/regions` 404. It processed the `product.updated` event of the edit. The API processed no event. |
| Loaded packages | The four processes resolved the same 474 store entries from both images. None of them is a deleted entry. No log has a module resolution error. |
| Process user and stop | The API and the worker run as `node`. `docker stop --time 10` ended each with exit 0 within 1 s. |

**CI evidence.** The `Linux container build networking check` job builds both images with the build script on a Linux engine.
It runs the release migration, the API and the worker with Redis, checks the role routes, builds the storefront, checks that it holds no prerendered product page and runs the catalog browser check.
It then checks that both images run as `node`, that `node` can write `.next/cache` in the storefront image, and that the API and the worker exit with status 0 within 10 s of `docker stop --time 10`.
`summary.json` in its uploaded logs records the digest and size of both images.

## K2 results, observed 2 December 2026

The session root (`infra/terraform/session/`) creates the zonal Standard cluster `b2b-gke` in `us-central1-a` with GKE 1.36.4-gke.2377000 on the Regular channel.
It has private nodes, Workload Identity, Dataplane V2, the Gateway API, the Secret Manager add-on and system and workload logging without managed Prometheus.
The node pool `b2b-pool` has e2-standard-2 nodes with a 50 GiB balanced boot disk, autoscaling from one to four nodes (two until #69) and surge upgrades with `maxSurge 1`, `maxUnavailable 0`.
GKE creates no default node pool. The Filestore CSI driver is off, because no workload uses it and its node agent took node capacity.

| Measurement on one node | CPU | Memory |
| --- | ---: | ---: |
| Capacity | 2000m | 7.76 GiB |
| Allocatable | 1930m | 5.88 GiB |
| System requests (kube-system) | 825m | 1.44 GiB |
| Left for workloads | 1105m | 4.44 GiB |

**Request budget.** Storefront 250m / 512Mi, API 300m / 768Mi, worker 200m / 512Mi and migration Job 200m / 512Mi.
K3 sets these requests, or measures the workloads and changes the budget with this check.
`infra/scripts/k2-capacity-check.sh` runs pause containers with these requests and exits nonzero when a step schedules differently. It passed all six assertions on 2 December 2026:

| Step | Node 1 CPU requests | Node 2 | Result |
| --- | ---: | --- | --- |
| Baseline: one storefront, API and worker | 1575m (81%) | None | Scheduled on one node |
| Baseline and the migration Job | 1775m (91%) | None | Scheduled on one node |
| API rollout with one surge pod | 1875m (97%) during the surge, computed | None | Finished on one node |
| Five API replicas | 1685m (87%) | 1819m (94%) | Cluster autoscaler added node 2. All scheduled |
| Six API replicas | Unchanged | Unchanged | The sixth stays Pending: `max node group size reached` |

The baseline release therefore runs on one node, and the cap of two nodes allows at most five API replicas.
For K5, set the HPA maximum to four, so one surge pod of a rollout still fits at the peak.
No repricing is necessary: the measured baseline matches the PDF's one-node assumption.
The autoscaler removes the second node about ten minutes after the load ends. The P4 ledger books second-node hours.

### K3 inputs from the foundation

- **Data port NetworkPolicy (review finding S2).** Done in K3, as the K3 results below record. The firewall lets the whole pods range reach PostgreSQL 5432 and Redis 6379. K3 adds a default-deny egress NetworkPolicy in namespace `b2b` that allows those ports only from the API, worker and migration pods. Dataplane V2 enforces it. Acceptance includes a refused connection to both ports from a storefront pod.
- **TLS settings.** Mount `b2b-ca-cert` as a file and set `DATABASE_CA_CERT_FILE` and `REDIS_CA_CERT_FILE` to its path in the API, worker and migration Job. `b2b-redis-url` uses `rediss://`.
- **Cluster access.** The control plane has no public IP endpoint. Deploy with credentials from `gcloud container clusters get-credentials b2b-gke --zone us-central1-a --dns-endpoint`.

## K3 results, observed 2 December 2026

**Status.** K3 is done. Issue [#65](https://github.com/yegeb/b2b-starter/issues/65).
The manifests are in [`infra/kubernetes/`](../../../infra/kubernetes), and the [infrastructure README](../../../infra/README.md#backend-release-k3) holds the release procedure.
`infra/scripts/deploy-release.sh` renders the manifests with the persistent Terraform outputs, runs the migration Job of the image digest and rolls out the API and then the worker only after the Job succeeds.
`infra/kubernetes/release.env` records the digest of the current release, and `session-recreate.sh` deploys it in each new session.

| Item | Setting |
| --- | --- |
| Identities | Kubernetes service accounts `api`, `worker` and `migration`, each annotated with its own Google service account. No pod mounts a Kubernetes API token |
| Configuration | The GKE Secret Manager add-on mounts the secrets of each identity as files. A start script exports them and stops when one is missing or empty. The CA certificate is a file that `DATABASE_CA_CERT_FILE` and `REDIS_CA_CERT_FILE` name. Buckets, topics and the three CORS values (`https://b2b-starter-48a.site`) are in a ConfigMap. No Kubernetes Secret holds a value |
| Migration Job | `migrate-<first 12 digits of the digest>`, as `b2b_owner`, without Redis. No retry, deadline 900 s. It has only the migration URL and the CA certificate, and makes a random JWT and cookie secret at start, because Medusa needs them to load its configuration |
| Requests | API 300m / 768Mi, worker 200m / 512Mi, migration Job 200m / 512Mi, as the K2 budget. Memory limits 1536Mi, 1Gi and 1Gi. No CPU limit |
| Probes | Startup (up to 180 s), readiness and liveness on `/health` for the API and the worker |
| New nodes | API: `/ready` fails until the node has run for 300 s (`B2B_READY_MIN_NODE_UPTIME_SECONDS`). For the first minutes of a new node, the load balancer cannot connect to its pods on some connections, although the health check passes (#336) |
| Shutdown | API: 60 s `preStop` sleep and a 90 s grace period (#323: the load balancer still sends requests to a detached pod for up to about a minute). Worker: 30 s grace period. Rollouts with `maxSurge 1`, `maxUnavailable 0`, the API before the worker |
| Pod security | Namespace `b2b` enforces Pod Security `restricted`. The containers run as `node` with a read-only root filesystem and no capability. `HOME=/tmp`, because the Medusa CLI writes `$HOME/.config` |
| Network policies | Default deny in and out. DNS for all pods. PostgreSQL 5432 for the API, the worker and the migration Job. Redis 6379, HTTPS to public addresses and the GKE metadata server for the API and the worker. Port 9000 of the API from storefront pods and the Google load balancer ranges |

**Bug found in the first release.** The first migration Job failed with `ERR_TLS_CERT_ALTNAME_INVALID: Host: localhost. is not in the cert's altnames: IP Address:10.10.0.10`.
For an IP host, `pg` 8.16.3 gives `tls.connect` no host, so Node.js checked the certificate against `localhost`. A certificate from the team CA that named `localhost` would have passed.
The deploy script stopped the release, and no API or worker started.
Issue [#183](https://github.com/yegeb/b2b-starter/issues/183) fixes it: [`database-tls.ts`](../../../apps/backend/src/utils/database-tls.ts) checks the certificate against the host of `DATABASE_URL`.
A new unit test connects the application's `pg` client to a TLS server with a certificate for `127.0.0.1` only. Without the fix it fails with the same error and accepts a certificate that names `localhost`. With the fix it passes.

| Release, 2 December 2026 (UTC) | Image | Result |
| --- | --- | --- |
| 1, 20:07 | `backend:ede5ad5aa4fa`, `sha256:a059cc6f…` | Migration Job failed (#183). Release stopped before the API and the worker |
| 2, 20:20, empty database | `backend:6694adace1d1`, `sha256:9ac024dd…` | Job succeeded in 81 s: 211 migrations, the seed and the links. API and worker ready 20 s after their rollout started |
| 3, 20:27, repeat on existing data | `backend:39d7ade4eb5e`, `sha256:9072e2a0…` | Job succeeded in 33 s. Eight products, one region, one publishable key and the check marker of release 2 unchanged. The earlier API pod served until the new pod was ready |

`infra/scripts/verify-release.sh` passed 25 of 25 checks after release 2 and again after release 3.
After the review fixes it passed 27 of 27 on release 3, with the two checks of the check user removal:

| Check | Result |
| --- | --- |
| Migration Job of the deployed digest | Succeeded |
| API and worker | 1/1 ready on the release digest, with service accounts `api` and `worker`. The metadata server gives the pods `b2b-api@…` and `b2b-worker@…`. No Service selects the worker |
| PostgreSQL and Redis from the API and the worker | Connected |
| PostgreSQL and Redis from a pod with the storefront label and from a pod without a component label | Timed out, all four |
| Worker consumption | An Admin product update gave `Processing product.updated` in the worker log and nothing in the API log |
| Worker restart | With the worker scaled to zero, the API emitted an event. The new worker processed it after it started |
| API restart | `/health` and the Admin session token worked after `rollout restart`, and the worker processed an event from the new API pod |
| Check user | The script removed the three check users of the three runs, and the sign-in of the last one failed |

The check signs in to the Admin with a new user and a random password, which goes to the API pod on stdin.
Medusa does not let a user delete itself, so the script removes every check user from the database through the API pod at the end, also after a failure.
It also restores the earlier replica count of the worker when a failure stops it during the restart check.

**Independent security review.** It found no high-severity issue. Fixed: the check password left the Kubernetes API request, the check users are removed, the worker is restored after a failure, cluster values are no longer shell code in the checks, and `DATABASE_URL` with `ssl`, `sslcert`, `sslkey` or `sslrootcert` is refused like `sslmode`, because `pg` lets each of them replace the verified TLS options.
The HTTPS egress rule of the API and the worker allows every public address, not only Google APIs. K4 narrows it before the Gateway is public ([#185](https://github.com/yegeb/b2b-starter/issues/185)).

**Second review, of head `44e78a0`.** It approved with fixes, verified in the session of 3 December (below):

- `verify-identities.sh` failed once the K3 namespace existed, because Pod Security `restricted` refused its probe pods and the default-deny policy blocked them. Its pods now have a restricted security context and the label `b2b-starter/check=g3`, and a temporary network policy lets only them reach DNS, HTTPS and the metadata server. The script removes both at exit.
- The firewall lets the whole pods range reach the data VMs, so the network policies of `b2b` protect only that namespace. Every application workload, the K4 storefront included, runs in `b2b`. The release also applies a default-deny egress policy to namespace `default`, and `verify-release.sh` fails when a namespace other than the GKE system namespaces has no default-deny egress policy. `verify-data-services.sh` and `k2-capacity-check.sh` make namespaces without one, so run `verify-release.sh` after them, when they have deleted their namespace.
- `verify-release.sh` fails when it cannot read the logs, keeps its full output in `output.txt` of the session record, and the scripts print the `gcloud` error when the cluster credentials fail.
- With one replica, a node drain stops the API. K5 adds a PodDisruptionBudget with `maxUnavailable: 1` together with the HPA: it never blocks the drain of a single replica, and it keeps one pod serving when the API has two or more. A budget of `minAvailable: 1` would block the drain at one replica.

**Session of 3 December 2026.** The recreate deployed release 3 again and created the `default-deny-egress` policy in `default`.
The first `verify-identities.sh` run failed every allow check: no pod in `b2b` could resolve a name.
GKE runs NodeLocal DNSCache, and Dataplane V2 sends the DNS queries of a pod to the `node-local-dns` pod of its node, which `allow-dns` did not allow.
The API and the worker therefore could not reach Cloud Storage, Pub/Sub or the IAM API. The K3 checks connected by IP address only, so they did not show it.
`allow-dns` and the probe policy now also allow `node-local-dns`, and `verify-release.sh` checks that the API and the worker resolve `storage.googleapis.com`.

| Check, after the fix | Result |
| --- | --- |
| `verify-identities.sh` in the restricted namespace | 54 of 54 passed, no PodSecurity warning. Afterwards no `g3-*` pod or `g3-probe-egress` policy remained, and the three service accounts kept their annotations |
| `verify-release.sh` | 30 of 30 passed, with the namespace check and the two name resolution checks |
| A pod in a new namespace `guard-probe` without a policy | Reached PostgreSQL 10.10.0.10:5432 (`open`), the risk that the guard reports |
| A pod in `default` | Timed out on 10.10.0.10:5432 |
| `verify-release.sh` with `guard-probe` present | `FAIL every application namespace denies egress by default (missing: guard-probe )` |
| `verify-release.sh` after deleting `guard-probe` | Passed |

**Measured use, one node.** Requests on the node were 1345m CPU (69 %) and 2.8 GiB memory (47 %) with the API, the worker and the two check pods.
At rest the API used about 160m CPU and 250 MiB, and the worker about 50m and 215 MiB. Each process used up to about 0.9 CPU for its first minute.
Memory is well under the requests, so the K2 budget stays.

## K4 results, observed 3 December 2026

**Edge root.** `infra/terraform/edge` has its own state prefix, so a persistent or session plan from another branch cannot remove these resources.
The teardown keeps all of them.

| Resource | Name | State |
| --- | --- | --- |
| Global external address of the Gateway | `b2b-gateway`, 136.68.239.28 | Applied on 2 December. About USD 0.24 per day while no forwarding rule uses it |
| Certificate Manager DNS authorization | `b2b-starter-48a-site` | Applied on 2 December |
| Google-managed certificate, certificate map and map entry | `b2b-starter-48a-site`, map `b2b-gateway` | Applied on 3 December at 05:49 UTC. `ACTIVE` within a minute, issued by Google Trust Services, valid until 3 March 2027 |
| Private Cloud DNS zone `googleapis.com` for `b2b-vpc` | `googleapis-private` | Applied on 3 December |

The teardown reads the kept address from the `gateway_address_name` output of the edge root and fails when that output or an address list fails.

The domain needs two records at the registrar: `A @ 136.68.239.28` and `CNAME _acme-challenge` to the target of the DNS authorization (`terraform output dns_records`).
Certificate Manager issues and renews the certificate through the CNAME, without a load balancer.

**Gateway.** `infra/kubernetes/gateway.yaml` has one Gateway of class `gke-l7-global-external-managed` on the named address `b2b-gateway`, with the certificate map in the `networking.gke.io/certmap` annotation.
It has one HTTPS listener only: a listener on port 80 would add a second forwarding rule.
One HTTPRoute sends the prefixes above to the API Service and every other path to the storefront Service.
A `HealthCheckPolicy` for each Service checks `/health` on the API and `/robots.txt` on the storefront.
`deploy-release.sh` applies them after the workloads and waits until the Gateway is programmed.
The storefront Service is part of `gateway.yaml`: in the first run it was part of the storefront manifest, and the route of the backend-only release named a missing Service, so the Gateway reported `GWCER102: services b2b/storefront not found`.
The load balancer answered about 3 minutes after the Gateway was programmed.

**Storefront.** `infra/kubernetes/storefront.yaml` runs the standalone server in namespace `b2b` with `HOSTNAME=0.0.0.0`, port 8000, a 15 s `preStop` sleep and 45 s of grace.
At run time it calls the API through the in-cluster Service.
Its network policies allow only the load balancer ranges in and the API on port 9000 out.
Since [issue 317](https://github.com/yegeb/b2b-starter/issues/317), its service account has the Google identity `b2b-storefront`, which reads only `b2b-revalidate-secret`.
The pods mount that secret and accept `POST /api/revalidate` only with it.
The worker sends that request to each ready pod through the headless `storefront-pods` Service when the catalog or a price changes, and a network policy admits the worker on port 8000.
`deploy-release.sh` rolls it out when `STOREFRONT_IMAGE` is set, so the first release can make the API public for the storefront build.

**HTTPS egress of the API and the worker (#185).** Choice: Private Google Access through `private.googleapis.com`.
The private zone resolves every `*.googleapis.com` name in `b2b-vpc` to 199.36.153.8/30, and the network policy allows HTTPS to that range only.
The other options were the `restricted.googleapis.com` range, which serves only the APIs that VPC Service Controls supports and needs a perimeter to add protection, and FQDN network policies, which need GKE Enterprise.
The application calls only Cloud Storage, Pub/Sub, IAM Credentials and Secret Manager, which all have `googleapis.com` names.
The nodes and the data VMs use the same zone and reach the range through the subnet's Private Google Access.
`verify-release.sh` checks the name resolution, a connection to `storage.googleapis.com:443` and a timed-out connection to a public address outside Google.

**Release.** Backend `39d7ade4eb5e@sha256:9072e2a0…` (release 3), storefront `b169969eb03c@sha256:52c9c139…` (first `dfc78cdb787d@sha256:412bf505…`, rebuilt for the review's header fix), built against `https://b2b-starter-48a.site` with the publishable key of the database and pushed. The build found the default region through the public API and had no static path failure.

| Check | Result |
| --- | --- |
| `verify-public.sh` | 50 of 50 passed after the review fixes: certificate and chain, port 80 closed, TLS 1.2 and 1.3 accepted and TLS 1.0 and 1.1 refused, HSTS on the API and shop paths, the storefront headers, the API and storefront paths, CORS for the public origin only, a merchant session and a buyer session through the public URL, and a buyer quote read through the Store API, the storefront quote page and the Admin API. Both session cookies are `Secure` and `HttpOnly`. The check accounts, their quote and its draft order were removed |
| `verify-release.sh` | 36 of 36 passed, with the egress checks: the API and the worker resolve `storage.googleapis.com` to 199.36.153.8/30, reach it on 443 and time out on 1.1.1.1:443 |
| `verify-identities.sh` | 54 of 54 passed with the narrowed egress |
| Browser | The shop home page renders over HTTPS with the catalog. The only console error is the Vercel Web Analytics script, which does not exist outside Vercel ([#188](https://github.com/yegeb/b2b-starter/issues/188)) |

**Security review of the K4 PR.** It found that the load balancer accepted TLS 1.0 and 1.1, because the Google default SSL policy allows them.
The edge root now has the SSL policy `b2b-gateway-tls` (profile MODERN, TLS 1.2 or later), and a `GCPGatewayPolicy` attaches it to the Gateway.
Both rules of the route set `Strict-Transport-Security: max-age=31536000`. Port 80 still has no listener: a redirect would need a second forwarding rule.
The storefront sends no `x-powered-by` header and allows framing by its own origin only.
The edge root takes its project from the persistent root, and `prevent_destroy` guards the address, the DNS authorization, the certificate and the map.
The teardown looks up the cluster and the kept address before it destroys anything, and stops when a lookup fails.
A checkout with `core.autocrlf=true` wrote `release.env` with CRLF line endings, and `deploy-release.sh` refused the image names. `.gitattributes` now keeps LF for `infra/kubernetes/*`.
`verify-public.sh` also checks the TLS versions, the headers and a buyer quote through the Store API, the storefront quote page and the Admin API.

**Follow-up of the security re-review ([#190](https://github.com/yegeb/b2b-starter/issues/190)).** The TLS check counted a missing `Protocol version` line as a refusal.
A local `openssl` that cannot offer TLS 1.0 or 1.1 passed the check without a server refusal.
`verify-public.sh` now counts a version as refused only when the server sends the `protocol_version` alert (`tls_outcome` in `lib.sh`, tested by `test-tls-outcome.sh` in CI).
It also checks that the HTTPS proxy of the Gateway uses the SSL policy `b2b-gateway-tls` and that the policy requires TLS 1.2.
The cleanup left the cart and line item of the check buyer, and a run that stopped after the quote creation left its draft order.
The cleanup now deletes each draft order of a check customer through the Admin API with the check Admin session.
It prints the ID of each draft order that it cannot delete.
The same transaction that removes the check accounts removes their carts, with the rows of every table that holds a `cart_id`.
On 3 December 2026, `verify-public.sh` passed 53 of 53 checks against the live site.
A copy that stopped after the quote creation left no check user, customer, cart, quote or draft order.
The new cleanup also removed two check carts that earlier runs left.

**Files bucket CORS ([#193](https://github.com/yegeb/b2b-starter/issues/193)).** The first K4 apply left `files_bucket_cors_origins` empty, so the files bucket had no CORS rule and the browser preflight of the Admin product import upload got no `Access-Control-Allow-Origin` header.
The persistent root now sets `https://b2b-starter-48a.site` as the default, with `PUT`, `Content-Type` and a maximum age of 3600 s.
On 3 December the saved plan changed only the CORS block of `b2b-starter-48a-files`, the apply changed 1 resource and the repeat plan showed no changes.
A preflight from the public origin now gets that origin, `PUT` and `Content-Type`. A preflight from another origin gets no CORS header.
`verify-public.sh` checks both answers. It also imports one draft check product as the Admin import dialog does: a signed upload URL, a `PUT` of the CSV with the public origin, the import and its confirmation. It then deletes the product and the CSV.

Known limits, accepted:

- The storefront root filesystem stays writable, because Next.js writes regenerated pages under `.next`. The image gives the `node` user only that directory.
- `verify-public.sh` does not request `/hooks`, `/static` or `/cloud`. They reach the API, which answers 404 for paths it does not serve.
- The GKE Gateway controller creates the firewall rule `gkegw1-…-l7-b2b-vpc-global`, which allows the Google load balancer ranges to every VM of `b2b-vpc` on all TCP ports, the data VMs included. Only Google proxies use those ranges, and no backend points at the data VMs.
- The storefront cookie `_medusa_cache_id` has no `Secure`, `HttpOnly` or `SameSite` attribute. It is a cache key, not a credential.
- `/auth` has no rate limit. Cloud Armor would add one, but the PDF excludes paid security services.

**Known limit of the namespace guard.** `verify-release.sh` proves that each application namespace has a default-deny egress policy, not that its pods cannot reach PostgreSQL and Redis.
Network policies add up, so a namespace with default-deny and a second policy that allows egress to the data VMs still passes.
Only `b2b` and `default` hold workloads, and their policies are reviewed.
The data port probes of `verify-release.sh` prove the block inside `b2b` only.

## K5 · Autoscaling, verified 3 December 2026

The HPA, the disruption budget and both scaling modes were deployed on the K3 cluster after K4 and checked with two ramps through `https://b2b-starter-48a.site`.

**Autoscaling.** `infra/kubernetes/api-autoscaling.yaml` scales only the API, from one to four replicas on CPU use, at 70 % of the 300m request.
The maximum of four comes from the K2 check: the two-node cap fits five API replicas, and the fifth place is for the surge pod of a rollout.
Scale-up adds at most one pod a minute, so a ramp shows each step. Scale-down waits five minutes of lower use and then removes one pod a minute.
With no traffic the API used 4m CPU and 191 MiB on 3 December (`kubectl top`), far below the target. The 160m of K3 was the first minutes after the start.
The storefront and the worker keep one replica each.
The API Deployment has no `replicas` field, so a release keeps the count that the HPA set.

**PodDisruptionBudget.** `maxUnavailable: 1` on the API pods, in `api.yaml`, so it applies in both modes. It never blocks a drain. With one API pod, a drain or a cluster autoscaler scale-down of that pod's node stops the API until the new pod passes its startup probe, because an eviction makes no surge pod.

**Fixed replicas for comparison.** `B2B_API_SCALING=fixed B2B_API_REPLICAS=<1-4> infra/scripts/deploy-release.sh` removes the HPA and runs that many API pods. The count has no default, and the script refuses `B2B_API_REPLICAS` without `B2B_API_SCALING=fixed`. A later release without the variables applies the HPA again. P2 compares the HPA with four fixed pods, and optionally with one ([P2 arms](09-evaluation.md#experiment-design)).

**Ramp.** `infra/scripts/k5-ramp.sh` first waits, for at most 25 minutes, until the API runs its baseline pod count (the HPA minimum or the fixed count), all ready, on the baseline node count, and stops when it does not. The baseline node count is one, or two for three or four fixed pods. It then checks that the metrics API is available, that the metrics server reports the API pods and that the HPA reads their CPU use.
It then sends `GET /store/products` through the public URL with 2, 4, 8 and 16 parallel clients for three minutes each (`K5_STEPS`, `K5_STEP_SECONDS`).
Every 15 s it records the HPA's current and desired replicas and CPU use, the ready API replicas, the Pending pods and the nodes.
After the load it waits for the same baseline again, at most 25 minutes, because the cluster autoscaler removes the second node about ten minutes after the load ends.
The scale-out check compares the peak during the load with the ready pods at its start, and the run fails when two samples, or the load start or the settle end and the nearest sample, are more than 60 s apart.
A switch from four fixed pods to the HPA needs about 18 to 20 minutes before the one-node baseline: five minutes of HPA stabilization, three minutes to remove three pods and about ten minutes for the cluster autoscaler under the earlier `BALANCED` profile; about 3 to 4 minutes with `OPTIMIZE_UTILIZATION` ([#211](https://github.com/yegeb/b2b-starter/issues/211)), so about 12 minutes. Budget that wait in each P2 pair, or raise `K5_SETTLE_SECONDS`.
It writes `samples.csv`, the HPA description before, at the peak and after, the Pending pods and events at the peak, the request results per step and `summary.txt` to `k5-ramp-<time>` in the session record.
Run it once with the HPA and once with fixed replicas for the comparison.
The P5 load generator is a separate tool; this ramp only checks the scaling behaviour.

**Results.** Both ramps used the backend `9072e2a04cde` and the storefront `b169969eb03c` of the K4 release, with 2, 4, 8 and 16 clients for three minutes each.

| Mode | Clients | Requests | Errors | p50 ms | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| HPA, 1 to 4 | 2 | 982 | 0 | 338 | 554 |
| HPA, 1 to 4 | 4 | 1,932 | 2 | 346 | 546 |
| HPA, 1 to 4 | 8 | 3,739 | 1 | 357 | 593 |
| HPA, 1 to 4 | 16 | 5,104 | 6 | 491 | 1,071 |
| Fixed, 2 | 2 | 1,011 | 0 | 337 | 512 |
| Fixed, 2 | 4 | 1,604 | 4 | 369 | 990 |
| Fixed, 2 | 8 | 2,382 | 2 | 538 | 1,044 |
| Fixed, 2 | 16 | 2,577 | 6 | 1,097 | 1,917 |

- **HPA.** The metrics API was available and the HPA read the API CPU use (`ScalingActive=True`). At two clients the API used 235 % of its request, and the HPA added one pod a minute: two replicas at 08:50Z, four desired at 08:52Z and four ready at 08:54Z. The third pod was Pending from 08:50:23Z until the cluster autoscaler added a second node at 08:51:02Z. While that node started, the samples show up to eight Pending pods in all namespaces, for about two minutes. The HPA never went above four.
- **Return to the baseline.** The load ended at 09:00:44Z. After the five-minute stabilization window the HPA removed one pod a minute and reached one replica at about 09:09Z. The cluster autoscaler removed the second node at about 09:23Z, and the cluster was back at one API replica on one node at 09:24:17Z.
- **Fixed replicas.** `B2B_API_SCALING=fixed B2B_API_REPLICAS=2` removed the HPA and ran two API pods. They stayed at two on one node through the ramp. At 16 clients they served half the requests of the HPA run with twice its median latency.
- **PodDisruptionBudget.** With two API pods, an eviction of the first pod was allowed and an eviction of the second was refused with HTTP 429 (`Cannot evict pod as it would violate the pod's disruption budget`). The budget allowed one disruption again when the replacement was ready.
- **Back to the HPA.** A release without the variables applied the HPA again. It kept the two fixed pods for its five-minute scale-down window and then scaled to one. `verify-release.sh` (36 of 36) and `verify-public.sh` (50 of 50) passed afterwards.
- **Errors.** Every failed request was an HTTP 503 with `backend_connection_closed_before_data_sent_to_client` in the load balancer log, in both modes, also without any scaling. It is the keep-alive race between the load balancer, which keeps backend connections for up to 600 s, and Node.js, which closes idle connections after 5 s. [#196](https://github.com/yegeb/b2b-starter/issues/196) fixed it; see below.
- **Cost.** The second node ran from 08:51Z to about 09:23Z, about 32 minutes. Another node joined at 09:40:56Z, during the eviction check and the return to the HPA, with only the worker and the per-node system pods. The cluster autoscaler kept it while a `verify-release.sh` probe pod ran on it (`no.scale.down.node.pod.not.backed.by.controller`) and while the worker had no room on the first node (`no.scale.down.node.no.place.to.move.pods`), and removed it at 10:13:19Z, after about 32 minutes. The P4 ledger records both. The one-node baseline depends on this consolidation, and the ramp's baseline gate fails after 25 minutes when it does not happen.
- **Scale-out without load.** After the restart check of `verify-release.sh` at 09:50:59Z, the HPA went to three pods with no ramp running and back to one by about 09:59Z. Medusa start-up and the check traffic pass the 210m target. The events show `HpaProfilePerformance`: GKE's performance profile for the HPA is active on this cluster, so it reacts faster than the upstream defaults.
- **Comparison basis.** At 2 clients one API pod already used 167 to 235 % of its request, and four pods stayed at 165 to 245 %, so both nodes were saturated and the HPA ran at four pods from the 4-client step on. The throughput difference above is mostly two nodes against one. P2 therefore compares the HPA with four fixed pods ([P2 arms](09-evaluation.md#experiment-design)).

The ramp records are `k5-ramp-20261203T084831Z` (HPA) and `k5-ramp-20261203T092643Z` (fixed) in the session record directory.

**Short ramps after the review fixes.** Two short ramps checked the baseline gate and the scale-out from the load start, with the final `k5-ramp.sh`:

- Four fixed pods, 4 clients for 60 s (`k5-ramp-20261203T102216Z`): the run started at its baseline of four pods on two nodes, kept it through the load and passed.
- HPA, 2 clients for 120 s (`k5-ramp-20261203T104759Z`): after the switch from four fixed pods, the gate waited until the API was at one pod on one node. At the load start one pod was ready. The HPA went to two pods at 10:49Z and three at 10:50Z, and the third pod waited for a second node. After the load the HPA was back at one pod at 10:58Z, and the second node was removed at 11:13:40Z. The largest gap between samples was 21 s, and no request failed.

**Keep-alive fix, 3 December 2026 ([#196](https://github.com/yegeb/b2b-starter/issues/196)).** The global external Application Load Balancer reuses an idle backend connection for up to 600 s, and Node.js closes one after 5 s.
The API containers load `--require=/app/src/preload/http-keep-alive.js` through `NODE_OPTIONS`, which the entrypoint sets from `B2B_SERVER_NODE_OPTIONS` for `medusa start` only. The module, `apps/backend/src/preload/http-keep-alive.ts`, makes every HTTP server of the process set `keepAliveTimeout` to 620 s and `headersTimeout` to 621 s before it listens, because Medusa has no setting for them.
The storefront sets `KEEP_ALIVE_TIMEOUT=620000`, which the Next.js standalone server reads.
In Node.js 22 the `headersTimeout` timer starts at the first byte of a request, so idle time does not count against it; it is raised above the keep-alive timeout only as Google recommends.

- Release: backend and storefront `2d56f5497b2e` (backend `sha256:ecf897eb…`, storefront `sha256:58a05c68…`). The storefront image also ships the #188 fix: the store page no longer requests the Vercel analytics script.
- In both pods, a connection left idle for 10 s served a second request, and both servers send `Keep-Alive: timeout=620`.
- A full HPA ramp (2, 4, 8 and 16 clients for three minutes each, `k5-ramp-20261203T121926Z`) sent 12,090 requests with no error, against 9 of 11,757 before the fix. The load balancer log of the load interval holds 12,090 requests, all HTTP 200, and no 5xx response.
- The ramp failed its return to the baseline: the API was back at one pod, but the cluster stayed on two nodes for more than 25 minutes, because the worker sat on the second node ([#211](https://github.com/yegeb/b2b-starter/issues/211), fixed below).
- Afterwards `verify-release.sh` passed 36 of 36 and `verify-public.sh` 63 of 63, with the first live run of its Admin product import check.

**Connection limit, 4 December 2026 ([#69](https://github.com/yegeb/b2b-starter/issues/69)).** The first P2 run of the HPA (25 users) showed that the long keep-alive time pins the storefront to the first API pod.
The storefront calls the API through the ClusterIP Service, which picks a pod per connection, and it keeps its connections open.
With all four API pods ready, the first pod served 2,288 of 2,291 storefront calls and ran at one full CPU core with a 95th percentile of 9 to 19 s, while the three added pods served only load balancer traffic at 200 to 500 millicores.
Four requests on that pod passed the 30 s load balancer timeout and got HTTP 504.
The preload module now also sends `Connection: close` on the 50th response of a connection, and Node.js closes the connection after that response.
The client then opens a new connection, which can go to a new pod.
The client knows of the close before it sends another request, so the #196 race does not come back.
Node.js `server.maxRequestsPerSocket` is not used: Node.js 22 sends the header but keeps the connection open and answers a further request with HTTP 503.

**Node spread, 5 December 2026 ([#69](https://github.com/yegeb/b2b-starter/issues/69)).** The fixed run with four API pods (25 users) showed that the scheduler can put three API pods on one node.
Each API pod requests 300 millicores but uses 500 to 700 millicores under this load, so three pods, the worker and the system pods fit the requests of one `e2-standard-2` node but need more CPU than it has.
That node ran out of CPU: its pods took 8 to 30 s for cart writes, and five requests passed the 30 s load balancer timeout and got HTTP 504.
The fourth pod, alone on the other node, stayed below 2.6 s.
The API Deployment now has a topology spread constraint on `kubernetes.io/hostname` with `maxSkew: 1` and `whenUnsatisfiable: DoNotSchedule`.
Four pods on two nodes run two on each node.
One node still runs all pods of the baseline, and an API pod that no node with room can take stays Pending, so the cluster autoscaler still adds a node for the HPA.
The rule counts only the pods of the current ReplicaSet (`matchLabelKeys: [pod-template-hash]`) and skips nodes with a taint that the pod does not tolerate (`nodeTaintsPolicy: Honor`), such as a node that the autoscaler is removing.
The CPU request stays at 300 millicores, so the HPA target and the earlier P2 runs stay comparable.

**Cart write cost, 5 December 2026 ([#69](https://github.com/yegeb/b2b-starter/issues/69)).** The P2 runs showed slow cart writes: `POST /store/carts/{id}/shipping-methods` had a median of 3.8 s at 25 users, and the API process CPU was the limit.
A local profile replayed the `cart` journey of the load test against one API process in server mode, with PostgreSQL, Redis and a worker.
The cost is in the Medusa 2.22.7 cart workflows, not in the B2B code:

- One `shipping-methods` call sends about 165 queries and loads the full cart 7 times, because `addShippingMethodToCartWorkflow` runs the core refresh workflows for items, prices, taxes, promotions, shipping methods and the payment collection.
  That route has no B2B hook.
- MikroORM and the query builders take about 40 % of the CPU samples, Medusa Query and its utilities about 16 %, the workflow orchestration and checkpoints about 15 %, and garbage collection about 5 %.
  The functions of the B2B code take less than 0.1 % of the samples.
- With the three B2B cart validation hooks removed, the queries of `line-items` and `complete` dropped by 2 and 12, and the CPU did not change.

The API now starts Node.js with `--max-semi-space-size=64`.
The cart writes allocate many short-lived objects, and the larger young generation makes fewer collections.
In the local benchmark the API CPU per cart journey went down by about 6 %.
The pull request has the measurements.
An API pod uses about 320 MiB of its 1536 MiB limit, and the young generation can use up to 192 MiB more.

The Medusa Caching Module with a Redis provider removed about another 7 % of the CPU and about 8 % of the queries in the same benchmark.
It is not turned on.
It needs the `caching` feature flag, and it caches the variant data that the add-to-cart inventory check reads.
A stock change is then visible to that check only after the event of the change clears the cache.
The remaining cost belongs to the Medusa core workflows, so the capacity for 25 users comes from the CPU of the API pods and the node spread above.

**Capacity, 5 December 2026 ([#69](https://github.com/yegeb/b2b-starter/issues/69)).** The P2 runs of that day used all the CPU of two e2-standard-2 nodes.
The API used 2.1 to 2.9 CPU cores in every run, and the busiest node ran at 98 to 106 % of its allocatable CPU.
Throughput stayed at 9 to 12 requests per second from 25 to 100 users. The added users only waited, and requests passed the 30 s load balancer timeout:

| Run | Journeys ok | Load balancer 504 | Request p95 |
| --- | --- | --- | --- |
| Four fixed API pods, 25 users | 849 of 849 | 0 | 7.8 s |
| HPA, 25 users | 517 of 537 | 20, during the scale-up | 12.7 s |
| HPA, 50 users | 626 of 897 | 269 | 30.0 s |
| HPA, 100 users | 553 of 1468 | 911 | 30.0 s |

The data VMs were not the limit: PostgreSQL (e2-medium) used 27 to 43 % CPU and Redis (e2-small) 10 to 15 %.
The generator used less than 15 % CPU.
The HPA now scales the API from one to eight pods, and the node pool from one to four nodes.
The API CPU request is now 450m instead of 300m, closer to the 500 to 700m that a pod used under load.
An e2-standard-2 node has 1930m allocatable, and the system pods on every node request 613m, so 1317m remain: room for two API pods but not three.
Before, three 300m API pods fitted on one node, so eight pods could run 3/3/2 on three nodes without any Pending pod, and the cluster autoscaler would not add the fourth node.
The node that also runs the storefront (250m), the worker (200m) and the cluster's single system pods (206m) takes one API pod, so four nodes hold seven API pods.
The eighth runs only when the storefront and the worker are on another node, and otherwise stays Pending at the node cap.
The baseline node keeps room for the migration Job: 1719m with one API pod, plus 200m.
The HPA target is 47 % of 450m (about 212m), the same trigger as the earlier 70 % of 300m.
`test-manifests.sh` checks these numbers.
A rollout keeps every pod below four replicas (`maxUnavailable: 25%` rounds down) and may stop one old pod from four replicas on.
At the one-pod baseline the surge pod does not fit next to the old one, so a release adds a second node for some minutes, and the cluster autoscaler removes it afterwards.
With `maxUnavailable: 0` and the spread rule, a rollout of four pods on two full nodes waited forever for room for its surge pod: the cluster autoscaler could not add a node at the two-node cap.
**Exception to the two-node budget of PDF section 3.1.** PDF section 3.1 plans at most two nodes.
The runs above show that two nodes do not serve 25 users without errors under the HPA, and 50 or 100 users at all, while the data VMs and the generator had spare capacity.
The cap of four nodes is an exception to that budget, accepted for P2 on 5 December 2026.
The baseline stays one node, so the cost rises only while the load needs the nodes.
Compute list prices in `us-central1`, with a 50 GiB balanced disk per node:

| Node pool | One node (baseline) | All nodes |
| --- | --- | --- |
| One or two e2-standard-2 (before) | USD 0.074 per hour | USD 0.148 per hour |
| One to four e2-standard-2 (now) | USD 0.074 per hour | USD 0.296 per hour |
| One or two e2-standard-4 (not chosen) | USD 0.141 per hour | USD 0.282 per hour |

Two e2-standard-4 nodes cost about the same at the peak, but double the cost of the baseline.
The quota holds the new peak: four nodes, the two data VMs and the Locust VM need 14 vCPU, against `CPUS_ALL_REGIONS` 32 and `us-central1` `CPUS` 200 and `E2_CPUS` 24 (6, 6 and 0 in use before the runs), and 4 of the 24 `us-central1` `INSTANCES` and 90 of the 500 GB `SSD_TOTAL_GB` were in use.

**Trial-maximum sizing profile ([#238](https://github.com/yegeb/b2b-starter/issues/238)).** The defaults above stay.
For one measurement session, the `trial-max` profile uses the 32 vCPU of the trial quota: one to six e2-standard-4 nodes, two storefront pods, three to twenty API pods at a 700m request, a PostgreSQL VM of 4 vCPU, and five PostgreSQL connections for each API and worker process, so the 150 connections of the VM hold the peak.
Its files, capacity arithmetic, quota table, hourly cost and the runbook to switch to it and back are in [Sizing profiles](../../../infra/README.md#sizing-profiles).

**Consolidation after a scale-out, 3 December 2026 ([#211](https://github.com/yegeb/b2b-starter/issues/211)).** With the default `BALANCED` autoscaling profile the cluster twice kept a second node long after the API was back at one pod: node `-xgsw` for 32 minutes, and node `-6tck` from about 12:35Z to 13:41:15Z, 66 minutes.
The cluster autoscaler visibility log shows several blockers, each in its own interval:

- `no.scale.down.node.no.place.to.move.pods` for the second node, from 12:51Z to 13:26Z, while it held only the worker (200m, 512Mi), a second `konnectivity-agent` replica and DaemonSet pods. By requests the first node had room (1485m of 1930m CPU, 47 % of memory). The worker has no affinity, spread constraint, init container, local storage or PDB, and the `konnectivity-agent` spread is `ScheduleAnyway`, so the log does not show what failed in the autoscaler's simulation.
- `no.scale.down.node.pod.not.enough.pdb` while an API pod was not ready: the API budget allowed no disruption.
- `no.scale.down.node.pod.not.backed.by.controller` while the `verify-release.sh` probe pods ran.
- `no.scale.down.node.pod.kube.system.unmovable` (a `kube-dns` replica without a PDB) when the autoscaler chose the first node as the one to remove.

Each restart made it worse: the default scheduler scores the least allocated node highest, so the `verify-release.sh` restart check and each release put the worker back on the near-empty second node.
The session root now sets the GKE autoscaling profile `OPTIMIZE_UTILIZATION` (`cluster_autoscaling.autoscaling_profile`). GKE then schedules pods on the most allocated node that fits and removes unneeded nodes sooner. Node auto-provisioning stays off, and the node pool keeps its bounds of one and two nodes. The plan changed the cluster in place (0 to add, 1 to change, 0 to destroy), and the apply took about 11 minutes with the workloads running.

- A full HPA ramp (`k5-ramp-20261203T135633Z`, 2 to 16 clients) scaled the API from 1 to 4 pods with no failed request. The load ended at 14:08:51Z, the HPA was back at one pod at about 14:17:42Z, and the cluster was back on one node at 14:20:41Z: 12 minutes after the load and 3 minutes after the HPA. Before the change the same return took 14 minutes after the HPA in the best case.
- A `verify-release.sh` run then restarted the worker and the API. Its probe pods, the restart surge and the HPA's second pod did not fit on one node, so the autoscaler added node `-jnhx` at 14:49:23Z. The HPA was back at one pod at about 14:56Z, and the autoscaler removed the node at 14:57:47Z, evicting the worker, the second API pod and the `konnectivity-agent` replica. The cluster was on one node at 15:00:42Z, about 4 minutes after the HPA.
- The scaling mode preflight of `loadtest/run_load.py` passed in HPA mode before the ramp and after each return.
- Expect the one-node baseline about 5 minutes after the HPA reaches its minimum. `k5-ramp.sh` and the preflight still check it before every run.
- `verify-release.sh` started its port-forward through the `k` shell function, so its cleanup stopped a subshell and left `kubectl` forwarding the port. A run at 13:16Z left one, and the next run failed its `/health` check on the taken port. The script now starts `kubectl` itself in the background, and a run leaves no port-forward.

**kube-dns budget, 5 December 2026 ([#69](https://github.com/yegeb/b2b-starter/issues/69)).** With the trial-max node pool the cluster stayed on two nodes for more than 20 minutes after a scale-out.
The cluster autoscaler reported `no.scale.down.node.pod.kube.system.unmovable` for a `kube-dns` replica on each node: the kube-dns autoscaler runs two replicas on two or more nodes, and GKE creates no disruption budget for them, so no node could drain.
The release now applies a budget of one unavailable `kube-dns` pod, as GKE documents for this case.
It is now in [`kube-system-pdbs.yaml`](../../../infra/kubernetes/kube-system-pdbs.yaml).
The autoscaler then moves one replica at a time, and the other keeps answering.
After the release of `243bf7c` at 19:23Z, the cluster stayed on two nodes again: the autoscaler named, in turn, the single pods of `event-exporter-gke`, `kube-dns-autoscaler`, `metrics-server`, `l7-default-backend` and `antrea-controller-horizontal-autoscaler` as unmovable.
The file now holds a budget of one unavailable pod for each GKE system Deployment that can sit on a node: `kube-dns`, `kube-dns-autoscaler`, `konnectivity-agent`, `konnectivity-agent-autoscaler`, `metrics-server`, `event-exporter`, `l7-default-backend` and the `antrea-controller` autoscaler.
A single-pod Deployment is then away for about a minute while its pod restarts on the other node.
The HPA keeps its last decision while `metrics-server` restarts.
`verify-release.sh` now fails when a `kube-system` pod that is not a DaemonSet or static pod has no budget or two budgets: a GKE upgrade can add a system Deployment, and with two budgets every eviction of the pod is refused.
Runtime result on the trial-max cluster, read-only: from 20:30Z the autoscaler named no `kube.system.unmovable` pod, only `not.enough.pdb` while a budgeted pod restarted, and it removed a node at 20:30:52Z.
Every non-DaemonSet `kube-system` pod had exactly one budget, and the new check passed when run on its own against the cluster.

**API headroom, 6 December 2026 ([#69](https://github.com/yegeb/b2b-starter/issues/69)).** On release `e91fac4` with trial-max, the 100-user step failed 101 of 3780 journeys and the 100-user ramp (one user every 3 s) 17 of 9718, all with load balancer 504 answers while the HPA scaled out, and none after.
The rehearsal scenario `mix-write-heavy` on `0a29688` failed 5 of 3020 journeys the same way in its first minute: 140 users arrived within 28 s on 5 warm pods.
A new API pod serves about two minutes after the HPA asks for it on a new node (node 45 s, secret mount 30 s, image pull 20 s, Medusa 20 s), and about 30 s on a node with room.
The trial-max profile now keeps four placeholder pods of the API's request and image at priority -1 ([`api-headroom.yaml`](../../../infra/kubernetes/api-headroom.yaml)), so the first new API pods preempt them and start on a running node with the image, and the HPA can add eight pods every 15 s.
The baseline is two nodes, and the load test preflight expects the headroom node.

**Headroom re-pack, 7 and 8 December 2026 ([#301](https://github.com/yegeb/b2b-starter/issues/301)).** After the load runs of 6 and 7 December the trial-max cluster rested on three nodes.
On 7 December at 13:48Z (read-only) node `-g27v` held one API pod and the three placeholders, 3819m of 3920m, and the autoscaler reported `NoCandidates` from 13:10Z. At 22:43Z node `-tw4b` held the same layout.
The placeholders now prefer a storefront node, and the CronJob of [`api-headroom-repack.yaml`](../../../infra/kubernetes/api-headroom-repack.yaml) moves a placeholder that runs on another node when a storefront node has room for it.
Runtime result on 8 December, release `60fd3cef32ad` with this change:

- A manual run of the Job reached the control plane through its network policy and decided `keep` (the placeholders were on the storefront nodes). `verify-public.sh` passed 63 of 63.
- Scale-out and scale-in without load: at 04:05:22Z the API HPA minimum went from 3 to 12, and 12 API pods were ready on 5 nodes at 04:07Z. At 04:10:30Z the minimum went back to 3, with no other manual change.
- At 04:13:45Z the HPA was at 3 pods, and node `-vbkx` held one API pod and two placeholders without a storefront pod (74 % CPU by the autoscaler's count), a smaller form of the #301 layout.
- At 04:14:12Z the autoscaler marked storefront node `-nmw6` as a deletion candidate (taint `DeletionCandidateOfClusterAutoscaler:PreferNoSchedule`).
- At 04:15:01Z the Job evicted the two placeholders of `-vbkx` (HTTP 201) for the room on `-8jkt` and `-nmw6`. One replacement started on `-8jkt`. The scheduler avoided the candidate `-nmw6`, so the other started on `-vbkx` again.
- The autoscaler removed `-442z` and `-wwq2` (empty) and then `-nmw6`, and the storefront pod of `-nmw6` moved to `-vbkx`: 4 nodes at 04:15:36Z, 3 at 04:16:13Z and 2 at 04:19:49Z, about 9.5 minutes after the minimum went back to 3. No node was drained by hand.
- The autoscaler had chosen `-nmw6` before the Job ran, so this run does not show that the Job was necessary. It shows that the Job runs in the cluster and evicts as planned, and that an eviction during a scale-down does no harm.
  The layout of 6 and 7 December (three placeholders and one API pod on a node at 97 %) did not occur in this cycle.
- After this run the Job counts no room on a node with an autoscaler taint and leaves the placeholders on such a node. The tests cover the layout of 04:15Z. This change has not run in the cluster yet.
- The cycle cost about 0.53 t2d node-hours above the two resting nodes, about USD 0.09. No load test ran.

**Server preloads, 5 December 2026 ([#248](https://github.com/yegeb/b2b-starter/issues/248)).** The release of `243bf7c` failed one check of `verify-release.sh`: `worker acts as Google service account`.
`kubectl exec` runs a command with the environment of the container, so with `NODE_OPTIONS` in the container spec every `kubectl exec ... node` also loaded the probes preload of #254.
That copy failed on the taken port 9001 and printed `Probe server stopped: listen EADDRINUSE` into the output that the check compared.
In a container whose server had stopped, it would also have answered the probes in its place.
The containers now set the server flags in `B2B_SERVER_NODE_OPTIONS`, and the entrypoint exports them as `NODE_OPTIONS` only for `medusa start`.

**Release of 4 December 2026.** Backend and storefront `6e8cea8168e2`, built from commit `6e8cea8` (backend `sha256:2d349e76…`, release `2d349e769e92`; storefront `sha256:6d66f4ae…`).
It ships the Admin address display fix ([#197](https://github.com/yegeb/b2b-starter/issues/197)) and the store form field fix ([#210](https://github.com/yegeb/b2b-starter/issues/210)).
The previous release `2d56f5497b2e` stays in Artifact Registry and in the git history of `release.env`.

- Before the release, the session continued on the cluster of 3 December after the interrupted teardown ([#218](https://github.com/yegeb/b2b-starter/issues/218)). `deploy-release.sh` applied the Gateway again, and the load balancer answered about 4 minutes later.
- `deploy-release.sh` ran the migration Job `migrate-2d349e769e92` to completion, then rolled out the API, the worker and the storefront.
- `verify-release.sh` passed 36 of 36 and `verify-public.sh` 63 of 63.
- In the browser, the store page and a category page have an id, a name and a label on every form field, and the console has no messages. The "Sort by:" label now wraps onto two lines in the sidebar ([#223](https://github.com/yegeb/b2b-starter/issues/223)).
- The deployed Admin bundle contains the address helper of #197 and no longer joins the address parts with a template string. No Admin user was created in production for a visual check; the screenshots of #215 show the fix in a local Admin.

**Recovery and evidence.** Keep previous image digests, resource requests, successful release job and migration compatibility notes. Test a failing readiness probe with an isolated release. Restore the prior application version if its schema remains compatible. Record DNS answers, certificate state, routing status, pod placement and worker isolation. [GKE Gateway](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/deploying-gateways) · [Horizontal autoscaling](https://cloud.google.com/kubernetes-engine/docs/concepts/horizontalpodautoscaler) · [Cluster autoscaler](https://cloud.google.com/kubernetes-engine/docs/concepts/cluster-autoscaler)
