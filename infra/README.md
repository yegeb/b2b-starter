# Infrastructure

This directory holds the Terraform roots and the operator scripts of the Google Cloud deployment in project `b2b-starter-48a`, region `us-central1`, zone `us-central1-a`.
The tasks, the decisions and the recorded results are in [07 · Foundation](../docs/project/implementation-plan/07-foundation.md), [08 · GKE](../docs/project/implementation-plan/08-gke.md) and [09 · Evaluation](../docs/project/implementation-plan/09-evaluation.md).

## Layout

| Path | Content | Scope |
| --- | --- | --- |
| `terraform/bootstrap/` | Project budget with five alerts, required APIs and the Terraform state bucket (G2) | Persistent |
| `terraform/persistent/` | VPC, subnet, firewall rules, service accounts and grants, buckets, topics, registry, secret containers, PostgreSQL and Redis VMs with their data disks, the snapshot schedule of the data disks, the egress deny rule of the restore VM (G2, G3, G4, G5) and the [shared Redis alerts](#shared-redis-alerts) | Persistent |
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
| `kubernetes/` | Manifests of namespace `b2b`: service accounts, Secret Manager mounts, network policies, configuration, the migration Job, the API and the worker (K3), the storefront and the Gateway with its route and health checks (K4), and the API autoscaler and disruption budget (K5). `release.env` records the image digests of the current release. `sizing/` holds the API and storefront values of each [sizing profile](#sizing-profiles) | Session |
| `scripts/deploy-release.sh` | Renders the manifests, runs the migration Job, rolls out the API, the worker and the storefront, applies the storefront autoscaler or its fixed count, applies the API autoscaler or a fixed API replica count, and applies the Gateway (K3, K4, K5) | |
| `scripts/verify-public.sh` | Public checks through `https://b2b-starter-48a.site`: certificate, path routing, CORS, merchant and buyer sessions (K4) | |
| `scripts/k5-ramp.sh` | Controlled load ramp on the API with a record of HPA conditions, replicas, Pending pods and nodes, and the return to the baseline (K5) | |
| `scripts/verify-release.sh` | Release checks: Job, replicas, identities, data ports, worker consumption and restart (K3), kube-system disruption budgets | |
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

## Sizing profiles

Two sizing profiles exist ([#69](https://github.com/yegeb/b2b-starter/issues/69)).
`default` is the normal sizing.
`trial-max` is for one measurement session that uses the CPU quota of the trial project, 32 vCPU in `CPUS_ALL_REGIONS`.
`B2B_SIZING=trial-max` selects it in `session-recreate.sh` and `deploy-release.sh`.
The defaults of the Terraform variables and `kubernetes/sizing/default.env` hold the default profile.
The trial-max profile is in three files:

| File | Values |
| --- | --- |
| `terraform/session/sizing/trial-max.tfvars` | Node pool of six t2d-standard-4 nodes (#294), all six kept for measurements (`fixed_node_pool = true`, #341). Cloud NAT: 4096 ports for each VM and a 30 s TIME_WAIT |
| `terraform/persistent/sizing/trial-max.tfvars` | PostgreSQL VM c2d-standard-4 (4 vCPU, 16 GB, #309), `shared_buffers` 4GB, `effective_cache_size` 12GB. `max_connections` stays 150. Redis VM e2-standard-2 (2 dedicated vCPU, 8 GB, #309) |
| `kubernetes/sizing/trial-max.env` | Storefront HPA two to three pods at 160 % of a 500m request, API CPU request 800m, API HPA three to twenty-two pods at 40 %, sixteen pods every 15 s up and eight a minute down, three placeholder pods of API headroom, the node spread of the API pods as a preference, five PostgreSQL connections for each API and worker process |

| Setting | default | trial-max |
| --- | --- | --- |
| Nodes | 1 to 4 e2-standard-2 | 6 t2d-standard-4, kept for measurements (#341); 1 to 6 in the resting layout |
| API pods (HPA) | 1 to 8 | 3 to 22 |
| Storefront pods, CPU request | 1, 250m | 2 to 3 (HPA at 160 %, `storefront-autoscaling.yaml`), 500m |
| API CPU request, HPA target | 450m, 47 % (212m) | 800m, 40 % (320m) |
| HPA step | 1 pod a minute | 16 pods every 15 s up, 8 a minute down |
| API headroom (placeholder pods, `api-headroom.yaml`) | none | 3 (the API slots of the second baseline node) |
| API node spread (`API_NODE_SPREAD`, `api.yaml`) | hard (`DoNotSchedule`) | preference (`ScheduleAnyway`) |
| PostgreSQL VM | e2-medium, `max_connections` 150, `shared_buffers` 1GB | c2d-standard-4, `max_connections` 150, `shared_buffers` 4GB |
| PostgreSQL pool of each API and worker process (`DATABASE_POOL_MAX`) | 10 | 5 |
| Redis VM | e2-small | e2-standard-2 |
| Locust VM | e2-standard-2 | unchanged |
| Cloud NAT ports for each VM, TIME_WAIT | 1024, 120 s | 4096, 30 s |

### Capacity arithmetic

GKE reserves part of the CPU of each node: an e2-standard-2 node has 1930m allocatable (measured on 5 December 2026), and an e2-standard-4 or a t2d-standard-4 node has 3920m by the same rule (both measured on 6 December, with the same 613m of system pods).
The system pods on every node request 613m, and the cluster's single system pods request 206m on one node (with two or more nodes, the second kube-dns pod requests 110m on another).
An API pod uses 500 to 700m under load on average, and a busy one 0.86 to 1.1 cores.
One Node.js process uses at most about 1.1 cores.

The trial-max values balance the node pool ([#294](https://github.com/yegeb/b2b-starter/issues/294)).
In the capacity run `f-cap` of 6 December (release 94a8c5e, 300 realistic users, about 75 HTTP requests a second at the plateau), the busiest node ran at 100 % CPU while the six nodes averaged 72.5 % and the coolest had 1.26 cores of pod work.
The HPA stayed at its maximum of 20 from 100 users on, the 700m request let one node take four API pods next to the storefront and the worker, and the four placeholders kept the slots of another node.

- A t2d-standard-4 node keeps 3920m - 613m = 3307m for workloads, as an e2-standard-4 node does.
  Four 800m API pods (3200m) fill it: one Node.js process for each vCPU.
  Nothing else that the release runs fits in the 107m left: the storefront (500m), the worker (200m) and a kube-dns pod (110m) each leave that node with three API pods.
- 800m is about the use of an API pod when every node is busy: about 19 cores for the API (95 % of the 23.5 allocatable cores, less about 1.8 cores of system use, 1.1 to 1.5 cores of storefront and 0.3 of the worker) over 22 pods is 0.86 cores a pod.
  A request that leaves three pods on a node would need more than the 1.1 cores that one process can use.
- The two storefront pods run on two nodes (a hard spread), and the worker prefers a storefront node.
  Six nodes then hold 3 + 3 + 4 + 4 + 4 + 4 = 22 API pods, the HPA maximum.
  At the maximum every slot runs an API pod, so the layout is the same whatever order the pods start in, and the placeholders wait without a node.
  When the worker or a kube-dns pod is on a third node, that node takes three API pods and one API pod waits without a node.
- The baseline pods use two of the six nodes.
  The first holds the HPA minimum of three API pods, a storefront pod and the single system pods: 613m + 206m + 3 x 800m + 500m = 3719m of 3920m.
  The second holds the other storefront pod, the worker and the three placeholders: 613m + 500m + 200m + 3 x 800m = 3713m.
  A load step then starts on three warm pods, and the new pods of the scale-out start on other nodes, not next to the pods that serve.
  With a minimum of one, the 50-user step of 5 December failed 18 of 2492 journeys while two new pods started next to the one serving pod (#69).
  The migration Job (200m) fits next to the first.
- The nodes are t2d-standard-4: the vCPU, memory and allocatable CPU of e2-standard-4, but every node is an AMD Milan machine with one physical core for each vCPU.
  E2 places each VM on any CPU platform, and the API needs a different CPU time for each request on each: in the balanced e2 run `cf8cd38-bal2-hpa-u420-r1` it needed 107 to 121 ms on an AMD Rome node and 124 to 150 ms on the Intel Broadwell nodes, so equal request shares left the nodes between 77 % and 103 % busy.
  On t2d-standard-4 the same requests needed 45 to 65 ms, and the busiest node stayed within 1.13 times the mean of the nodes.
  The 800m request is a packing value: it places four API pods on a node, and at the HPA maximum each API pod then has the CPU of one vCPU.
  The node pool uses the T2D quota of 24 vCPU, and the other machines stay E2, so the project still uses 32 vCPU.
  A t2d-standard-4 node costs about USD 0.169 an hour, against about 0.134 for e2-standard-4.
- The HPA scales at 40 % of 800m, 320m ([#346](https://github.com/yegeb/b2b-starter/issues/346)).
  In the target sweep of 9 December, stepped from rest to 150, 300, 450, 600 and 900 users, 26 % (208m, the trigger of the default profile) asked for the maximum of 22 pods within a minute even at 150 users.
  40 % reached 20 ready pods after about six minutes, kept the p95 of 26 % within the noise at every step, and used 6 % fewer API pod-minutes.
  60 % used 25 % fewer pod-minutes but raised the write p95 by 5 to 10 % at 300 to 600 users.
  The runs are in [`loadtest/results/campaign-20261209`](../loadtest/results/campaign-20261209).
  A new pod serves about two minutes after the HPA asks for it: about 45 s for a new node, 30 s for the retried secret mount on that node, 20 s for the image pull and 20 s for Medusa to start.
  At four pods a minute, the 100-user ramp of 5 December (one user every 3 s) failed 17 of 9718 journeys while the ready pods lagged the load, and twenty pods served only six minutes after the start (#69).
  At eight pods a minute the HPA asked for its maximum about two minutes after the load starts, and the cluster autoscaler added two nodes in each round.
  At eight pods every 15 s the step still capped the first increase of the 200-user approval run (#313), so the HPA now adds up to sixteen pods every 15 s (#315): it can go from the three warm pods to 19 on one reading and to the maximum of 22 on the next.
  The step does not change the first two minutes, when only the three warm pods serve.
  10 of the 17 failed journeys of the ramp, and 68 of the 101 of the 100-user step, sent their failed request in that time.
- The API headroom shortens those two minutes ([`api-headroom.yaml`](kubernetes/api-headroom.yaml)).
  Three placeholder pods of the API's request and image keep the second baseline node up, with the backend image on it.
  Their priority is -1, so a pending API pod preempts them at once and starts on that node in about 20 s, the start of Medusa.
  The evicted placeholders then start on another of the six nodes, the room for the next pods, or wait when the API pods fill the nodes.
  The HPA can add pods every 15 s, at each reading of the CPU.
  The load test preflight expects that node when the headroom has pods, and all the nodes of a pool that keeps its cap (`loadtest/b2b_load/preflight.py`).
  At the peak the six nodes hold the twenty-two API pods, and the placeholders stay pending: the API pods have the higher priority.
- After a peak the placeholders go back to the storefront nodes, so a node pool that may shrink rests on two nodes ([#301](https://github.com/yegeb/b2b-starter/issues/301)).
  On 6 December the HPA removed API pods from any node, and the preempted placeholders came back on the first free slots: one API pod and the three placeholders on a third node, 3819m of 3920m.
  The cluster autoscaler removes only a node below its utilization threshold, so it kept that node (about USD 4 a day) until a person drained it.
  The placeholders now prefer a storefront node, as the worker does.
  A preference does not move a running pod, so the CronJob of [`api-headroom-repack.yaml`](kubernetes/api-headroom-repack.yaml) runs [`api-headroom-repack.mjs`](kubernetes/api-headroom-repack.mjs) every five minutes.
  It evicts each placeholder on a node without a storefront pod while a storefront node has room for it, and the new placeholder starts on the storefront node.
  The emptied node then falls below the threshold, and the autoscaler removes it and moves any API pod left on it.
  The Job changes nothing while a pod of the release is pending, so during a scale-out the placeholders on the new nodes keep the room for the next API pods.
  It counts no room on a node that the autoscaler plans to remove or drains (taint `DeletionCandidateOfClusterAutoscaler` or `ToBeDeletedByClusterAutoscaler`), because the scheduler avoids that node, and it leaves the placeholders on such a node, because they leave with it.
  It is the only pod of the release with a Kubernetes token: it may list the pods and the nodes and evict pods in `b2b`, and its network policy lets it reach the control plane only.
  Its priority is below the autoscaler's cutoff, so the autoscaler never adds a node for it.
  `deploy-release.sh` applies it when the profile keeps headroom and removes it otherwise.
- For measurements the node pool keeps its six nodes ([#341](https://github.com/yegeb/b2b-starter/issues/341)): with `fixed_node_pool = true` the autoscaler minimum is the cap, so the cluster autoscaler never removes a node.
  At the cap the project uses its whole quota, and the autoscaler does not count a node that it drains toward the cap.
  In the two overload runs of 8 December the next load started while the autoscaler still drained one and then two nodes of a scale-down; it asked for new nodes, and they failed with `scale.up.error.quota.exceeded` because the drained VMs still held their vCPU.
  The node pool then waited in a backoff of about 20 and 30 minutes (15:46:56 to 16:07 and 16:20 to 16:50 UTC), and 5 and 9 API pods stayed pending, so the second overload ran on four nodes.
  A smaller cap that leaves room for one new node would lose a sixth of the node CPU, and a drain of two nodes would still exceed it.
  With six nodes from the start a new API pod also waits for no node, and not for the 300 s that `/ready` gives a new node ([#336](https://github.com/yegeb/b2b-starter/issues/336)).
  A running pool does not grow when its minimum rises, so `session-recreate.sh` resizes it to the minimum.
  `test-manifests.sh` refuses a profile whose cap leaves less than one node of quota free unless its pool is fixed.
  Six resting nodes cost about USD 20 a day more than the two-node rest, so the fixed pool is for measurement days only.
  After the measurements, return to the resting layout with one command:

  ```sh
  B2B_SIZING=trial-max B2B_FIXED_NODE_POOL=0 B2B_ENABLE_LOCUST=1 B2B_SKIP_RELEASE=1 infra/scripts/session-recreate.sh
  ```

  It lowers the autoscaler minimum to one node and restores the surge upgrade, changes nothing else, and keeps the release that runs.
  The autoscaler then removes the unused nodes, and the cluster rests on the two baseline nodes after about 10 to 20 minutes.
  Drop `B2B_ENABLE_LOCUST=1` once the Locust VM is removed ([locust.md](terraform/session/locust.md)).
  Run no load test in the resting layout: a scale-up during a drain can exceed the quota again.
  `B2B_FIXED_NODE_POOL=1`, or the same command without the variable, fixes the pool again.
- The storefront HPA ([`storefront-autoscaling.yaml`](kubernetes/storefront-autoscaling.yaml)) adds a third pod when the two use about 0.8 cores each, near the 1.08 to 1.15 cores that two pods reached at 500 storefront users in the stress-storefront run of 6 December.
  In the mixed runs each pod used 0.41 to 0.57 cores, so the storefront keeps two pods and the API keeps their slots.
  The storefront's priority (1000) is above the API's, so at the API's maximum a third storefront pod takes the slot of one API pod.
- The load balancer sends each request to the less busy of two random pods (`LEAST_REQUEST` in the `GCPTrafficDistributionPolicy` of [`gateway.yaml`](kubernetes/gateway.yaml)), not in round robin.
  A pod that answers slower keeps more requests open and gets fewer new ones.
  The storefront's own calls reach the API through the ClusterIP Service, one pod for each connection.

The default profile keeps its values: its node pool is too small for the two-node baseline, and it keeps a slot free at its HPA maximum.

Each Medusa process has one PostgreSQL connection pool, which all its modules share.
`DATABASE_POOL_MAX` in the ConfigMap `backend-config` sets its size (`apps/backend/src/utils/database-pool.ts`); without it, knex allows ten connections.
The profile sets it for the API and the worker. The migration Job reads no ConfigMap and keeps ten.

| Connections at the peak | default | trial-max |
| --- | ---: | ---: |
| API pods at the HPA maximum and one surge pod | 9 x 10 = 90 | 23 x 5 = 115 |
| Worker and its surge pod | 2 x 10 = 20 | 2 x 5 = 10 |
| Migration Job | 10 | 10 |
| Reserved superuser connections | 3 | 3 |
| Total, of `max_connections` 150 | 123 | 138 |

Both leave more than ten connections for an operator, so `max_connections` stays 150, and the 16 GB VM uses its memory for 4GB of shared buffers.
An API pod runs one Node.js thread at most about 0.7 cores, so five connections cover its concurrent queries.
A local check on 5 December 2026 ran 40 concurrent clients that created carts, listed products and added line items for 60 s against one backend process.
With `DATABASE_POOL_MAX` 3 and 5, PostgreSQL showed at most 3 and 5 connections of the process (10 without the variable), and no request failed.
The host was shared with other work (load average up to 65), so the request rates of these runs do not compare the pool sizes.

The Locust VM keeps two connections to the Gateway address for each user, so 1,500 users need about 3,000 NAT ports to that address.
Nine VMs at the peak with 4096 ports each use 36,864 of the 64,512 ports of the one NAT address.
The 30 s TIME_WAIT frees the port of a closed connection sooner: the API closes a connection after 50 requests.

`infra/scripts/test-manifests.sh` checks this arithmetic for each profile, from the profile files: the vCPU sum, the API pods on a node, the baseline, the nodes at the cap, the HPA trigger, the connections with the pool of the profile and the NAT ports.
The `max_node_count` validation refuses more than 24 vCPU of nodes at the cap.

### PostgreSQL settings and statement statistics

The startup template of the PostgreSQL VM (`terraform/persistent/templates/postgres-startup.sh.tftpl`) sets these values in both profiles (#307):

| Setting | Value | Reason |
| --- | --- | --- |
| `shared_preload_libraries` | `pg_stat_statements` | Statement statistics, in the view `monitoring.pg_stat_statements` of the `medusa` database |
| `random_page_cost`, `effective_io_concurrency` | 1.1, 200 | The data disk is pd-balanced (SSD), and the data is mostly in memory |
| `jit` | off | An API request sends many short statements; compiling one costs more CPU than it saves |
| `checkpoint_timeout`, `max_wal_size` | 15min, 4GB | Fewer checkpoints write fewer full pages to the WAL; crash recovery replays at most about 15 minutes of WAL |
| `join_collapse_limit`, `from_collapse_limit` | 4, 4 | Medusa inlines the values of each statement, so PostgreSQL plans every call; the order, shipping option and promotion reads join 6 to 11 tables, and a search of every join order took longer than running them (#334) |
| `default_toast_compression` | lz4 | A cart completion writes its workflow execution (about 85 kB of JSON) twice; lz4 compresses it several times faster than pglz (#334) |
| `huge_pages` | try | About 115 backends map the shared buffers; 2 MB pages cut the page tables and TLB misses of each buffer access (#334) |

Before each start of PostgreSQL the template reserves the huge pages that PostgreSQL reports for its configuration (`postgres -C shared_memory_size_in_huge_pages`, 2109 pages for the trial-max values) and keeps the value in `/etc/sysctl.d/60-b2b-postgres-huge-pages.conf` for the next boot.
If the kernel cannot reserve them all, PostgreSQL starts on normal pages, and the startup log shows the pages in use.
`work_mem` keeps its default of 4MB: until 7 December no query wrote a temporary file (`temp_files` 0 in `pg_stat_database`).
`synchronous_commit` and `fsync` stay on, so no committed order can be lost.
The `monitoring` schema belongs to `postgres`, and the application roles have no access to it.
Read the statistics as the `postgres` operating system user, and reset them before a measured run:

```sh
gcloud compute ssh b2b-postgres --tunnel-through-iap --zone us-central1-a --project b2b-starter-48a -- \
  sudo -u postgres psql -d medusa -c "select monitoring.pg_stat_statements_reset()"
gcloud compute ssh b2b-postgres --tunnel-through-iap --zone us-central1-a --project b2b-starter-48a -- \
  sudo -u postgres psql -d medusa -c "select calls, round(total_exec_time) as ms, rows, left(query, 120) from monitoring.pg_stat_statements order by total_exec_time desc limit 10"
```

A change of the template reaches a running VM only when its startup script runs again.
After `terraform apply` of the persistent root, run `sudo google_metadata_script_runner startup` on the VM: it restarts PostgreSQL, so the database is unavailable for a few seconds.

### Quota at the trial-max peak

| Quota | Limit | Trial-max peak | Default peak |
| --- | ---: | --- | --- |
| `CPUS_ALL_REGIONS` | 32 | 32: six nodes 24, PostgreSQL 4, Redis 2, Locust 2 | 14 |
| `us-central1` `CPUS` | 200 | 32 | 14 |
| `us-central1` `E2_CPUS` | 24 | 0 expected: it showed 0 in use on 5 December with 6 E2 vCPUs running, so E2 vCPUs count only toward `CPUS`. Check it before the apply | 0 |
| `us-central1` `INSTANCES` | 24 | 9: six nodes, two data VMs, the Locust VM | 7 |
| `us-central1` `SSD_TOTAL_GB` (balanced disks) | 500 | 340 GB: six 50 GB node disks and the 30 GB and 10 GB data disks | 240 GB |
| Standard persistent disks | | unchanged: three 10 GB boot disks | unchanged |
| External addresses | | unchanged: the NAT address and the Gateway address. The nodes have no external address | unchanged |

The trial-max peak uses the full 32 vCPU, so nothing else may run then.
`CPUS_ALL_REGIONS` is the binding limit: a free-trial project cannot ask for more, so every profile must fit its 32 vCPU.
The six nodes also use the whole T2D quota of 24 vCPU, so a T2D data VM cannot run next to them.
`test-manifests.sh` checks both limits.
For measurements the node pool keeps its six nodes for the same reason: a new node during a drain would exceed the quota ([#341](https://github.com/yegeb/b2b-starter/issues/341)).
A surge upgrade has no quota for its extra node either, so the pool upgrades without one (`maxSurge 0`, `maxUnavailable 1`): GKE takes one node away at a time.
Start a run only when `gcloud container operations list --filter="status=RUNNING"` shows no upgrade.

### Cost per hour

Compute list prices in `us-central1`, with the 50 GB balanced disk of each node, as in [08-gke.md](../docs/project/implementation-plan/08-gke.md#k5--autoscaling-verified-3-december-2026).
The GKE cluster fee, Cloud NAT, the load balancer and the persistent disks of the data VMs are the same in both profiles.

| State | default | trial-max |
| --- | ---: | ---: |
| Idle: one node, the data VMs | USD 0.12 | USD 0.42 |
| Idle with the six fixed nodes of the measurement layout | | USD 1.27 |
| Peak: all nodes, the data VMs, the Locust VM | USD 0.41 | USD 1.37 |

The trial-max column uses USD 0.169 an hour for a t2d-standard-4 node, USD 0.182 for the c2d-standard-4 PostgreSQL VM and USD 0.067 for the e2-standard-2 Redis VM (0.017 for e2-small), the list prices of the Cloud Billing catalog on 7 December 2026.
With the USD 0.10 GKE cluster fee and the network the trial-max peak is about USD 1.50 per hour.
Switch back after the run: the trial-max idle cost is more than twice the default, and about ten times with the six fixed nodes; leave the measurement layout first (see the capacity arithmetic above).

### Switch to trial-max

1. Comment on [#230](https://github.com/yegeb/b2b-starter/issues/230) before any apply: the time window, the profile and that no other load test may run.
   Wait until no other run uses the cluster.
2. Check the quota:

   ```sh
   gcloud compute project-info describe --project=b2b-starter-48a --format=json |
     jq -r '.quotas[] | select(.metric == "CPUS_ALL_REGIONS") | "\(.metric) \(.limit) \(.usage)"'
   gcloud compute regions describe us-central1 --project=b2b-starter-48a --format=json |
     jq -r '.quotas[] | select(.metric | IN("CPUS", "E2_CPUS", "INSTANCES", "SSD_TOTAL_GB")) | "\(.metric) \(.limit) \(.usage)"'
   ```

   The `describe` commands accept no `--filter`, so `jq` selects the quotas.
   The usage must leave 26 vCPU free in `CPUS_ALL_REGIONS` before the session starts: 32 minus the 6 of the default idle state.
3. End the running session, if any, with `infra/scripts/session-teardown.sh`. The data VMs then stop.
4. Apply the persistent profile while the data VMs are stopped:

   ```sh
   terraform -chdir=infra/terraform/persistent plan -var-file=sizing/trial-max.tfvars -out=trial-max.tfplan
   terraform -chdir=infra/terraform/persistent apply trial-max.tfplan
   ```

   The plan must change only `google_compute_instance.postgres` and `google_compute_instance.redis` in place: the machine types and the startup scripts.
   It adds and destroys nothing. Each VM keeps its boot disk, its data disk and so its data.
   On a running VM, Terraform stops it, changes the type and starts it again (`allow_stopping_for_update`): PostgreSQL or Redis is then down for one to two minutes.
   To resize a data VM of a running session, follow [Resize the data VMs](#resize-the-data-vms) instead.
5. Start the session with the profile and the Locust VM:

   ```sh
   B2B_SIZING=trial-max B2B_ENABLE_LOCUST=1 infra/scripts/session-recreate.sh
   ```

   The recreate creates the node pool with six t2d-standard-4 nodes, starts the data VMs, checks that the repeat plans of both roots with the profile files show no changes and deploys the release with the trial-max API values.
   The startup scripts of the data VMs write the new settings at boot.

If a session already runs with the default profile, step 5 changes the running node pool instead.
Terraform updates the pool in place, and GKE replaces every node of it with a t2d-standard-4 node, one at a time.
The recreate then resizes the pool to its minimum of six nodes (the measurement layout).
Expect about five to ten minutes for each node.
GKE drains each old node, so its pods restart on the new node; the one API pod of the baseline is unavailable until its new pod is ready, about one minute.
Run this switch only while no load test runs.

### Resize the data VMs

Use this to change the type of a data VM while a session runs, for example the Redis VM of #309.
The data stays on the data disks (`b2b-postgres-data`, `b2b-redis-data`, `prevent_destroy`): Terraform neither replaces nor detaches them, and changes only the machine type and the startup script.
The API and the worker lose the resized service for one to two minutes, so run it only in an announced window without a load test.

1. Announce the window on #319, and check that no load test or release runs.
2. Check the quota (step 2 above): the new types must fit `CPUS_ALL_REGIONS` with the nodes that run.
3. Snapshot the data disk of each VM that changes, in addition to the scheduled snapshots:

   ```sh
   for d in b2b-postgres-data b2b-redis-data; do
     gcloud compute disks snapshot "$d" --zone us-central1-a --project b2b-starter-48a \
       --snapshot-names "$d-resize-$(date -u +%Y%m%d%H%M)"
   done
   ```

4. Record what must survive: run `infra/scripts/verify-session-persistence.sh write`, and count the rows of the main tables:

   ```sh
   gcloud compute ssh b2b-postgres --tunnel-through-iap --zone us-central1-a --project b2b-starter-48a -- \
     sudo -u postgres psql -d medusa -tAc "select (select count(*) from public.order), (select count(*) from cart), (select count(*) from company), (select count(*) from quote)"
   ```

5. Plan and apply the persistent root (step 4 above). Check that the plan changes only the instances that you resize, in place.
6. When `b2b/ready` of each resized VM shows a time after the start, check the services and the data:

   ```sh
   gcloud compute instances get-guest-attributes b2b-redis --zone us-central1-a --project b2b-starter-48a --query-path=b2b/ready
   infra/scripts/verify-data-services.sh
   infra/scripts/verify-session-persistence.sh check
   ```

   Count the rows again: the counts must be equal.
   The API and the worker reconnect by themselves. Run `infra/scripts/verify-release.sh`, and check the API and worker logs for errors after the resize.
7. Post `Free` on #319, with the cost of the window.

To return, apply the earlier profile in the same way. The snapshots of step 3 stay until you delete them.

### Verify

```sh
kubectl get nodes -L node.kubernetes.io/instance-type
kubectl get nodes -o jsonpath='{range .items[*]}{.metadata.name} {.status.allocatable.cpu}{"\n"}{end}'
kubectl describe nodes | grep -A6 'Allocated resources'
kubectl -n b2b get hpa
kubectl -n b2b get deployment api -o jsonpath='{.spec.template.spec.containers[0].resources.requests.cpu}{"\n"}'
kubectl -n b2b get configmap backend-config -o jsonpath='{.data.DATABASE_POOL_MAX}{"\n"}'
gcloud compute ssh b2b-postgres --tunnel-through-iap --zone us-central1-a --project b2b-starter-48a -- \
  sudo -u postgres psql -tAc "select current_setting('max_connections'), current_setting('shared_buffers')"
gcloud compute instances describe b2b-redis --zone us-central1-a --project b2b-starter-48a --format='value(machineType.basename())'
infra/scripts/verify-release.sh
```

Expect two t2d-standard-4 nodes with 3920m allocatable, three API pods, two storefront pods on different nodes and three placeholder pods, an HPA from 3 to 22 pods at 40 %, a storefront HPA from 2 to 3 pods at 160 %, an API request of 800m, a pool of 5, PostgreSQL `150|4GB`, and the Redis VM on e2-standard-2.
If the node has another allocatable CPU, or its system pods request more than 613m, correct the arithmetic and `test-manifests.sh` before the run.
If PostgreSQL still shows `150|1GB`, the VM booted before its new startup script: run `sudo google_metadata_script_runner startup` on it.

### Run

Measure as [the load test README](../loadtest/README.md) describes, with a realistic pace: `run_load.py hpa --wait-min 10 --wait-max 30 --async-triggers paused --sample-cluster`.
The user steps come from the scenario catalogue of `loadtest/`.
Stop at the first step with failed requests or journeys, or with a saturated generator, and spend at most 30 minutes of measurement in total.
Seed a fixture batch with at least as many slots as the largest step before the session.
Keep the notification and quote document triggers paused, and keep their backlog from reaching the functions, as for P2: the orders of a long run far exceed the notification cap of P3.

Generator sizing for about 1,500 users:

- **CPU.** Locust runs as one process, because the slot numbers count the users of one process, so it uses one core of the e2-standard-2 VM.
  A journey sends about seven requests (local calibration: 18.7 requests a second for 2.68 journeys a second), so a user that waits 10 to 30 s sends about 0.3 requests a second, and 1,500 users offer about 450 requests a second.
  The local runs used 2.5 % of a laptop core for 19 requests a second, so one e2 vCPU, about half as fast, gives roughly 350 to 400 requests a second.
  One process is therefore enough up to about 1,000 to 1,200 users at this pace.
  The capacity run `cf8cd38-balf2-hpa-capacity-u500-r1` confirms it: at 500 users and about 160 requests a second the Locust process used 28 to 31 % of one core and the VM 28 % of its two, so 1,000 users need about 60 % of a core and the e2-standard-2 VM stays (#309).
  The API is likely the limit first: the 5 December runs served 9 to 12 requests a second with 2.1 to 2.9 API cores, so twenty pods with about 13 cores serve roughly 50 to 70 requests a second, about 200 users at this pace.
  Read `generator_cpu.csv`: above 80 % of one core for the Locust process, the step measures the generator.
  For more users, run a second `run_load.py` on the same VM with its own fixture batch and output directory, so the two processes use both cores without a slot conflict.
  A larger Locust VM does not fit the 32 vCPU budget without one node less.
- **Spike runs.** Each new user signs in four accounts at start, so a fast spawn rate loads the API sign-in, not the generator.
- **Soak runs.** Locust keeps little memory for each user: 1,500 users fit easily in the 8 GB of the VM. Check the free space of its 10 GB disk before a long run.
- **Network.** The NAT ports of the profile hold 1,500 users (see above). Each extra process adds no ports: both share the VM's 4096.

### Switch back to the default

1. End the session: `infra/scripts/session-teardown.sh`.
   The teardown destroys the trial-max node pool and stops the data VMs.
2. Apply the persistent root without the profile file:

   ```sh
   terraform -chdir=infra/terraform/persistent plan -out=default.tfplan
   terraform -chdir=infra/terraform/persistent apply default.tfplan
   ```

   The plan must again change only `google_compute_instance.postgres` in place, back to e2-medium and the default settings.
3. Start the next session without `B2B_SIZING`.
   Its repeat plan reports a change of the persistent root when step 2 is missing.
4. Comment on [#230](https://github.com/yegeb/b2b-starter/issues/230) that the default sizing is back, with the measured results.

To return a running session to the default without a teardown, run step 2 and then `infra/scripts/session-recreate.sh` without `B2B_SIZING`: GKE replaces every node again, as above, and the release applies the default API values.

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
The release applies the API autoscaler (`kubernetes/api-autoscaling.yaml`, one to eight replicas on CPU, on a node pool of one to four nodes, or the values of the [sizing profile](#sizing-profiles)) and a PodDisruptionBudget of one unavailable API pod. For a comparison run with a fixed count, run `B2B_API_SCALING=fixed B2B_API_REPLICAS=<1-4> infra/scripts/deploy-release.sh`; the next release without the variable applies the autoscaler again.
The pods read the Secret Manager files once, at start. After a secret rotation, restart them: `kubectl -n b2b rollout restart deployment/api deployment/worker`.
To return to the previous image, deploy its digest from the git history of `release.env`, or run `kubectl -n b2b rollout undo deployment/api` and the same for the worker.
Before a release, check that the earlier image works with the new schema, because the earlier pods serve while the Job migrates.
The script writes the rendered manifests, the Job log and the rollout state to `~/.local/state/b2b-starter-48a/sessions/release-<time>`.

Settings of the workloads:

| Setting | Source |
| --- | --- |
| `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `COOKIE_SECRET` | Secret Manager. The GKE Secret Manager add-on mounts each secret as a file, as the pod's own Google service account. The container command `/opt/b2b/entrypoint.sh` exports the files that `B2B_SECRETS` names and stops when one is missing or empty. No Kubernetes Secret holds a value |
| `STOREFRONT_REVALIDATE_SECRET` of the worker | Secret `b2b-revalidate-secret`, exported by the entrypoint like the secrets above. The storefront pods mount the same secret and read it through `REVALIDATE_SECRET_FILE` |
| CA certificate | Secret `b2b-ca-cert`, mounted at `/var/run/b2b/secrets/ca.crt`. `DATABASE_CA_CERT_FILE` and `REDIS_CA_CERT_FILE` name it, so every PostgreSQL and Redis connection verifies the server certificate |
| Buckets, topics, `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS` | ConfigMap `backend-config`, from the `bucket_env` and `pubsub_env` outputs. The three CORS values are `https://b2b-starter-48a.site` |
| `CACHE_REDIS_PORT` | ConfigMap `backend-config`: `6380`, the cache Redis server of the Medusa Caching Module on the Redis VM (#305). The API and the worker connect to the host of `REDIS_URL` on that port with the same password and TLS. Set an empty `CACHE_REDIS_PORT` on the API and the worker to turn the cache off; `MEDUSA_FF_CACHING=false` keeps the module and its in-process clear of every event, which queues no event bus job (#338) |
| Migration Job | Only `b2b-database-migration-url` and the CA certificate. Medusa needs a JWT and a cookie secret to load its configuration, so the Job makes random ones at start: it serves no request |

| Workload | Service account | Requests | Memory limit | Probes and shutdown |
| --- | --- | --- | --- | --- |
| API | `api` → `b2b-api` | 450m (700m in trial-max), 768Mi | 1536Mi | Startup on Medusa's `/health`. Readiness (`/ready`) and liveness (`/live`) on port 9001, from a probe thread that reports the age of the main-thread heartbeat, so a busy pod stays in the load balancer (#248). On a node that has run for less than 300 s, `/ready` fails, because the load balancer cannot connect to some connections to a new node yet (#336). A 60 s `preStop` delay, because the load balancer still sends requests to a detached pod for up to about a minute (#323), and a 90 s grace period. One to eight replicas (HPA), three to twenty in trial-max |
| Worker | `worker` → `b2b-worker` | 200m, 512Mi | 1Gi | The same probes. A 30 s grace period. No Service |
| Migration Job | `migration` → `b2b-migration` | 200m, 512Mi | 1Gi | No retry. Deadline 900 s |

Every backend pod runs as the `node` user with a read-only root filesystem, no capability and no Kubernetes API token. The storefront pod also runs as `node` without a capability or a token; its root filesystem stays writable, because Next.js writes its cache under `.next`. Namespace `b2b` enforces the Pod Security Standard `restricted`.
`HOME` is `/tmp`, an `emptyDir`, because the Medusa CLI writes its settings under `$HOME/.config`.

The network policies of namespace `b2b` refuse every connection that they do not allow:

| Pods | Allowed |
| --- | --- |
| All | DNS to kube-dns and to the NodeLocal DNSCache pods (`node-local-dns`) |
| API, worker, migration Job | PostgreSQL, TCP 5432 |
| API, worker | Redis, TCP 6379, and the cache Redis, TCP 6380. HTTPS to `private.googleapis.com`, `199.36.153.8/30`, only. The GKE metadata server (Workload Identity) |
| Worker | Storefront pods, TCP 8000, for the catalog revalidation ([#317](https://github.com/yegeb/b2b-starter/issues/317)) |
| API, incoming | TCP 9000 from storefront pods and from the Google load balancer ranges `130.211.0.0/22` and `35.191.0.0/16`. TCP 9001 (probes) from the load balancer ranges |
| Storefront | The API, TCP 9000. Incoming TCP 8000 from the Google load balancer ranges and from the worker |

The VPC firewall lets the whole pods range reach the data VMs, so the policies of `b2b` protect that namespace only.
Every application workload runs in `b2b`, and the release applies a default-deny egress policy to namespace `default` (`kubernetes/namespace-guards.yaml`).
`verify-release.sh` fails when a namespace other than the GKE system namespaces has no default-deny egress policy.
It also fails when a `kube-system` pod that the cluster autoscaler must move has no disruption budget or more than one; add a budget to `kubernetes/kube-system-pdbs.yaml` for a new GKE system Deployment.
Check scripts that make their own namespace, such as `verify-data-services.sh`, delete it at the end; run `verify-release.sh` after them.

The private Cloud DNS zone `googleapis.com` of the edge root resolves every Google API name in `b2b-vpc` to `private.googleapis.com`, which Private Google Access serves. The API and the worker therefore reach the Google APIs and no other public address ([#185](https://github.com/yegeb/b2b-starter/issues/185)).

`verify-release.sh` checks the release.
The API and the worker must have every replica ready and updated, with no pod of an older revision.
The HPA and the cluster autoscaler can still move API pods after a load run, so the script waits up to `READY_WAIT_SECONDS` (default 300) for both workloads together before it fails this check.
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

## Shared Redis alerts

The shared Redis on port 6379 holds the sessions, events, workflows and locks, with a fixed `maxmemory` and `noeviction`.
When it is full, it refuses those writes and the API answers HTTP 500 (#338).
A backlog of the event bus queue fills it: in the final ceiling run the queue grew to 925,000 jobs and filled 1 GiB after 30 minutes.
Healthy runs stay below about 2,700 queued jobs and 12 MiB.

The timer `b2b-redis-metrics.timer` on the Redis VM writes two custom metrics to Cloud Monitoring once a minute:

| Metric | Value |
| --- | --- |
| `custom.googleapis.com/b2b/redis/memory_used_fraction` | `used_memory` of the shared Redis divided by its `maxmemory` |
| `custom.googleapis.com/b2b/redis/event_queue_jobs` | Jobs of the event bus queue that wait, wait by priority, wait for a retry or run |

Two alert policies of `terraform/persistent/monitoring.tf` watch them.
Each opens an incident when its value stays above the threshold for five minutes:

| Policy | Threshold | Variable |
| --- | --- | --- |
| `b2b: shared Redis memory above 50 % of maxmemory` | 50 % | `redis_memory_alert_percent` |
| `b2b: event bus backlog above 25000 jobs` | 25,000 jobs, about 28 MiB | `redis_event_queue_alert_jobs` |

The incidents appear in the Cloud Monitoring console.
To also get a notification, create a notification channel, for example an email channel, and pass its ID in `alert_notification_channels`.

To install the alerts, apply the policies and the startup script with the sizing file of the live profile, then run the startup script once on the running VM.
Without that file, the plan also changes the Redis VM to the default machine type.

```sh
terraform -chdir=infra/terraform/persistent apply -var-file=sizing/trial-max.tfvars \
  -target=google_monitoring_metric_descriptor.redis_memory_used_fraction \
  -target=google_monitoring_metric_descriptor.redis_event_queue_jobs \
  -target=google_monitoring_alert_policy.redis_memory \
  -target=google_monitoring_alert_policy.redis_event_queue \
  -target=google_compute_instance.redis
gcloud compute ssh b2b-redis --zone us-central1-a --project b2b-starter-48a --tunnel-through-iap -- sudo google_metadata_script_runner startup
```

The plan must change only the Redis VM metadata in place and create the descriptors and the policies.
The startup script restarts both Redis servers, so run it only when no load test or release runs.
Check the reporter on the VM with `systemctl status b2b-redis-metrics.timer` and `journalctl -u b2b-redis-metrics`, and its values in Metrics Explorer.

When an alert fires:

1. Read the queue depth and the memory: `python3 loadtest/sample_data.py --out <file> --duration 30`.
2. If the backlog grows, check that the worker runs and consumes: `kubectl -n b2b get pods -l app.kubernetes.io/component=worker` and `kubectl -n b2b logs deployment/worker`.
3. Stop the load test that drives the backlog, if one runs.
4. If the memory keeps growing towards `maxmemory`, scale the worker or stop the writers before the server refuses writes.
   Never delete queue keys or flush the shared Redis: it holds sessions, workflows and locks.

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
| `kubernetes_service_accounts` | Namespace `b2b`, Kubernetes service accounts `api`, `worker`, `migration` and `storefront`, and the Google service account of each for the `iam.gke.io/gcp-service-account` annotation |
| `bucket_env`, `pubsub_env` | Application environment variables of the buckets and topics |
| `secret_names` | Secret Manager secrets. The cluster has the Secret Manager add-on for the CSI driver |
| `postgres_host`, `redis_host` | Private addresses of the data VMs |

The API and the worker read `b2b-database-url`, `b2b-redis-url`, `b2b-jwt-secret`, `b2b-cookie-secret` and `b2b-ca-cert`.
The migration Job reads `b2b-database-migration-url` and `b2b-ca-cert`.
The worker and the storefront read `b2b-revalidate-secret`: the worker sends it to the catalog revalidation route of each storefront pod, which accepts only that secret ([issue 317](https://github.com/yegeb/b2b-starter/issues/317)).
`seed-secrets.sh` adds a random value to it, as for `b2b-jwt-secret`.
Apply the persistent root and run `seed-secrets.sh` before the first release that mounts it, or the storefront and worker pods wait for the missing secret.
Mount the CA certificate as a file and set both `DATABASE_CA_CERT_FILE` and `REDIS_CA_CERT_FILE` to its path.
Every database and Redis connection then verifies the server certificate ([database TLS](../apps/backend/src/utils/database-tls.ts), [Redis TLS](../apps/backend/src/utils/redis-config.ts)).
Do not add `ssl`, `sslmode`, `sslcert`, `sslkey` or `sslrootcert` to a database URL. The Redis URL uses `rediss://`, because Redis accepts only TLS.
The network policies of namespace `b2b` let only the API, worker and migration pods reach ports 5432, 6379 and 6380 ([Backend release](#backend-release-k3)).

The default Compute Engine and App Engine service accounts have no project role.
Every deploy names a dedicated account:

- The function tasks (I2, N4, Q5) set `service_config.service_account_email` to the `b2b-fn-*` runtime account, `event_trigger.service_account_email` to the `b2b-trg-*` trigger account and `build_config.service_account` to `b2b-build`.
  They grant `roles/run.invoker` on each function service to its trigger account, and the build account the access that the function build needs on its source and image repositories.
- Cloud Build runs (K1) use `--service-account` with `b2b-build`, which can push to the `b2b-starter` repository and write logs.
