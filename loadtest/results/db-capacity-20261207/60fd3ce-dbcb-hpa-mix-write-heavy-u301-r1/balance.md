# Balance of 60fd3ce-dbcb-hpa-mix-write-heavy-u301-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 5 x t2d-standard-4; PostgreSQL e2-standard-4; Redis e2-small; generator e2-standard-2

## measure (None users)

Window 2026-12-07T16:43:23.629Z to 2026-12-07T16:50:23.629Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 88.2 % | vCPU |
| Redis VM | 73.3 % | reserved vCPU |
| node 98n5 | 66.4 % | allocatable CPU |
| node sbbs | 66.2 % | allocatable CPU |
| node txsp | 65.9 % | allocatable CPU |
| node 78dg | 65.7 % | allocatable CPU |
| node kp6k | 53.7 % | allocatable CPU |
| generator VM | 23.0 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 78dg | 65.7 % | 2.576 | 3.92 | 19.4 % | 2.412 | 4 api |
| 98n5 | 66.4 % | 2.603 | 3.92 | 19.5 % | 2.49 | 4 api |
| kp6k | 53.7 % | 2.106 | 3.92 | 18.4 % | 1.988 | 3 api, 1 storefront |
| sbbs | 66.2 % | 2.593 | 3.92 | 19.4 % | 2.448 | 4 api |
| txsp | 65.9 % | 2.584 | 3.92 | 20.0 % | 2.379 | 3 api, 1 storefront, 1 worker |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6b8f648cdb-4fw2d | sbbs | 9.683 | 6.2 % | 0.653 | 67.4 |
| api-6b8f648cdb-7rfjc | txsp | 8.69 | 5.6 % | 0.644 | 74.1 |
| api-6b8f648cdb-7w444 | txsp | 6.945 | 4.5 % | 0.583 | 83.9 |
| api-6b8f648cdb-8p5tp | 78dg | 8.699 | 5.6 % | 0.59 | 67.8 |
| api-6b8f648cdb-9th5n | txsp | 8.808 | 5.7 % | 0.675 | 76.7 |
| api-6b8f648cdb-9x7xf | 78dg | 8.222 | 5.3 % | 0.586 | 71.3 |
| api-6b8f648cdb-blc4k | 98n5 | 8.551 | 5.5 % | 0.618 | 72.3 |
| api-6b8f648cdb-cl956 | 98n5 | 8.199 | 5.3 % | 0.617 | 75.2 |
| api-6b8f648cdb-dg7jf | sbbs | 9.761 | 6.3 % | 0.629 | 64.4 |
| api-6b8f648cdb-j5tqh | sbbs | 8.515 | 5.5 % | 0.596 | 69.9 |
| api-6b8f648cdb-lcl4j | 78dg | 10.234 | 6.6 % | 0.646 | 63.1 |
| api-6b8f648cdb-lpsl5 | 98n5 | 8.997 | 5.8 % | 0.642 | 71.4 |
| api-6b8f648cdb-mxg5v | sbbs | 8.476 | 5.5 % | 0.571 | 67.4 |
| api-6b8f648cdb-nfkjd | kp6k | 7.627 | 4.9 % | 0.587 | 76.9 |
| api-6b8f648cdb-p4nv6 | kp6k | 8.013 | 5.2 % | 0.583 | 72.8 |
| api-6b8f648cdb-s6sdd | kp6k | 8.561 | 5.5 % | 0.584 | 68.2 |
| api-6b8f648cdb-t6cl2 | 98n5 | 9.022 | 5.8 % | 0.613 | 67.9 |
| api-6b8f648cdb-zkdzp | 78dg | 8.641 | 5.5 % | 0.59 | 68.3 |
