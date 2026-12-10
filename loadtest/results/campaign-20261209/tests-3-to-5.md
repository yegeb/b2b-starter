# Final deployment campaign, tests 3 to 5

The measurements ran on 9 and 10 December 2026 in Turkey time. The backend release was `409d27c01a70`. The storefront release was `f312fc4c8c7b`. The measurement layout used six fixed `t2d-standard-4` nodes, a `c2d-standard-4` PostgreSQL VM, an `e2-standard-2` Redis VM, and an `e2-standard-2` Locust VM. The total was 32 vCPU.

Each arm used a fresh 1,694-slot batch and two Locust workers. The `split-check` scenario used C = 1,300. Each measured arm started with three ready API pods. Tests 3 to 5 held the live CPU target at 26% for comparison with arm 0. [#346](https://github.com/yegeb/b2b-starter/issues/346) · [Arm 0](409d27c-spb4-hpa-split-check-u1690-r1)

| Test | Run | Highest passing step | Decision |
| --- | --- | ---: | --- |
| 3 · 700m, HPA max 24 | [c346cpu700b](409d27c-c346cpu700b-hpa-split-check-u1690-r1) | 1,560 | Passed a higher step than 800m. The rollout placed 22 API pods. The runner timed out during shutdown. |
| 3 · 1000m, HPA max 18 | [c346cpu1000a](409d27c-c346cpu1000a-hpa-split-check-u1690-r1) | 1,300 | Read p95 reached 2,214 ms at 1,431. The rollout placed 16 API pods. |
| 4 · Pool 8, 200 max connections | [c346pool8a](409d27c-c346pool8a-hpa-split-check-u1690-r1) | 1,431 | Keep pool 5. Pool 8 raised p95 read and write and PostgreSQL CPU per request at 1,431. |
| 5 · Round robin | [c346rr1](409d27c-c346rr1-hpa-split-check-u1690-r1) | 1,300 | Keep `LEAST_REQUEST`. Round robin failed both latency limits at 1,431. |

## Test 3 evidence

The 700m arm passed 1,560 users at 436.6 req/s with read and write p95 of 1,782 and 3,218 ms. Arm 0 failed that step at 412.9 req/s. The 700m arm ran 22 ready API pods and two Pending pods. The 1000m arm ran 16 ready API pods and two Pending pods.

The 700m runner timed out during the ramp-down. The two worker files captured the requests and the journal. The master start log and the pinned scenario supplied the measured window boundaries. Shifting those windows by two seconds in either direction preserved all step verdicts. The outcome check matched all 53,459 journal orders to the backend exactly once. Its report also records the missing Locust exit code and a one-cart tally difference. The 1000m arm reconciled all 31,948 orders. [Test 3 results](https://github.com/yegeb/b2b-starter/issues/346#issuecomment-7565954207)

## Test 4 evidence

All 42,439 orders reconciled. Both PostgreSQL snapshots reached READY before their corresponding restart. Both restarts preserved the checked data counts and the persistence token. The PostgreSQL success checks and both snapshot records are in the run folder. The experiment restored the pool to 5 and PostgreSQL to 150 max connections. [Test 4 results](https://github.com/yegeb/b2b-starter/issues/346#issuecomment-7567639306)

## Test 5 evidence

The policy and both managed backends reported round robin before load began. The pre-load probes used the same three ready API pods. With the delayed logs included, their request shares changed from 32.1%, 34.1%, and 33.9% to 31.0%, 36.4%, and 32.6%. The run folder includes the probe counts and the per-pod and per-node measured request shares. All 32,064 orders reconciled. The policy and both backends returned to `LEAST_REQUEST` after the arm. [Test 5 results](https://github.com/yegeb/b2b-starter/issues/346#issuecomment-7568789113)

## Combined confirmation

The [combined run](409d27c-c346confirm700-hpa-split-check-u1690-r1) used 700m, HPA max 22, the merged 40% HPA target, pool size 5, and `LEAST_REQUEST`. It passed 1,560 users at 426.3 req/s with read and write p95 of 1,889 and 3,618 ms. Arm 0 failed that step at 412.9 req/s. The confirmation failed the read SLO at 1,690 users.

All 53,073 journal orders existed exactly once. The evaluator accepted the order reconciliation and completed measurements. At the HPA cap, all samples had zero Pending API pods. The 22 ready pods ran in a 4, 4, 4, 4, 3, 3 distribution during the scored steps. The node CPU coefficient of variation at 1,560 was 0.040.

The trial-max profile selects 700m with HPA max 22. With the 40% target from [#347](https://github.com/yegeb/b2b-starter/pull/347), the CPU scale point is 280m per API pod.
