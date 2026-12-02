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
Both runtime stages start from `node:22.23.5-bookworm-slim`, pinned by digest, and run as the unprivileged `node` user.
They hold the production build and its production dependencies only, not the workspace sources, tests or development dependencies.

| Target | Contents | Start command | Health check |
| --- | --- | --- | --- |
| `backend` | `.medusa/server`, with the Admin assets, and the production dependencies from `pnpm deploy --prod` | API: `MEDUSA_WORKER_MODE=server`, `medusa start`. Worker: `MEDUSA_WORKER_MODE=worker`, `medusa start`. Release job: `medusa db:migrate`. | `GET /health` returns 200 on port 9000 for the API and the worker. |
| `storefront` | `.next` without its build cache, `public`, `next.config.js` and the production dependencies | `next start -p 8000` | `GET /gb` or `GET /robots.txt` returns 200 on port 8000. |

**Build.** Run `node scripts/build-release-images.mjs backend storefront`.
The script builds linux/amd64 images with `docker buildx`, because the GKE nodes are x86-64.
It names them `us-central1-docker.pkg.dev/b2b-starter-48a/b2b-starter/<target>:<commit>`.
`RELEASE_REGION`, `RELEASE_PROJECT`, `RELEASE_REPOSITORY`, `RELEASE_REGISTRY` and `RELEASE_TAG` change the name.
The script loads the images into the local engine. `RELEASE_PUSH=1` pushes them instead, for K3.
It writes the digest, size, revision and public build values of each image to `release-images.json`.
Image attestations are off, so each recorded digest is one plain linux/amd64 manifest. Automatic vulnerability scanning stays off.

**Build-time public values.** The storefront build reaches the API to prerender the catalog, so build it after the API is seeded and reachable.

| Value | Meaning | K4 value |
| --- | --- | --- |
| `NEXT_PUBLIC_MEDUSA_BACKEND_URL` | Public API URL used by the browser | The HTTPS API hostname |
| `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` | Publishable key of the seeded sales channel. It is a browser value, not a secret. | Key from the release database |
| `NEXT_PUBLIC_BASE_URL` | Public storefront URL for canonical URLs and the sitemap | The HTTPS shop hostname |
| `NEXT_PUBLIC_DEFAULT_REGION` | Default country code, `gb` when unset | `gb` |
| `MEDUSA_BACKEND_URL` | API address for the build. At run time, each Deployment sets it to the in-cluster API Service. | The HTTPS API hostname |

No secret is a build argument or an image layer.
`DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `COOKIE_SECRET` and `REVALIDATE_SECRET` come from the container environment at run time.
`.dockerignore` keeps `.env` files, tests and other applications out of the build context.

**Local verification, 2 December 2026, commit `fc75e72`.** The images were built for linux/amd64 on an arm64 Mac and run under emulation.
The local stack was PostgreSQL 16, Redis 7 with a generated password, fake-gcs-server 1.56.1 with its public host set, and the Pub/Sub emulator.
Every password and secret was generated at run time.

| Image | Digest | Size |
| --- | --- | --- |
| `backend:fc75e72788ab` | `sha256:b0c177872ac590264ddf912f0d5658782c44e8a2f06011bb1ef8020206e270fa` | 199.5 MB compressed, 1.31 GB unpacked |
| `storefront:fc75e72788ab` | `sha256:693b40de598e52f84e2acc8d34abdec80d7b165fcbb5ead4e9f73f3819102508` | 274.8 MB compressed |

| Check | Result |
| --- | --- |
| `medusa db:migrate` on an empty database | Exit 0. The seed created eight products, the Europe region and the publishable key. |
| `medusa db:migrate` again on that data | Exit 0 in 34 s. Still eight products. |
| `medusa exec ./src/scripts/demo-fixtures.js` | Exit 0. The demo accounts were created. |
| API, `MEDUSA_WORKER_MODE=server` | `/health` 200 within 8 s. `/app` and an Admin asset 200. The merchant logged in and uploaded a stock image, which reached the catalog bucket of the emulator. |
| Worker, `MEDUSA_WORKER_MODE=worker` | `/health` 200. `/app` and `/store/regions` 404. It connected to Redis and the Pub/Sub emulator. It processed the `product.updated` event of an Admin edit on the API. The API processed no event. |
| Storefront build against the seeded API | 56 prerendered product pages. No static path failure. |
| Storefront, `next start -p 8000` | `/gb`, `/gb/store`, a product page, `/sitemap.xml` and `/robots.txt` 200. Ready within 3 s. |
| Catalog browser check (`scripts/verify-local-preview.mjs`) | Passed: eight products, and the Laptops filter leaves the laptop. |
| Process user and stop | All three run as `node`. `docker stop` ended the API and worker with exit 0 and the storefront with exit 143 (SIGTERM), each within 1 s. |
| Secrets in the images | No secret variable in the image configuration or the storefront build history. |

**CI evidence.** The `Linux container build networking check` job builds both images with the build script on a Linux engine.
It runs the release migration, the API and the worker with Redis, checks the role routes, builds the storefront against the loopback API and runs the catalog browser check.
`summary.json` in its uploaded logs records the digest and size of both images.

**Recovery and evidence.** Keep previous image digests, resource requests, successful release job and migration compatibility notes. Test a failing readiness probe with an isolated release. Restore the prior application version if its schema remains compatible. Record DNS answers, certificate state, routing status, pod placement and worker isolation. [GKE Gateway](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/deploying-gateways) · [Horizontal autoscaling](https://cloud.google.com/kubernetes-engine/docs/concepts/horizontalpodautoscaler) · [Cluster autoscaler](https://cloud.google.com/kubernetes-engine/docs/concepts/cluster-autoscaler)
