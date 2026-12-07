# Balance of cf8cd38-dbca-hpa-mix-write-heavy-u301-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 7 x t2d-standard-4; PostgreSQL e2-standard-4; Redis e2-small; generator e2-standard-2

## measure (None users)

Window 2026-12-07T16:19:57.267Z to 2026-12-07T16:26:57.267Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 93.2 % | vCPU |
| node tdwd | 72.4 % | allocatable CPU |
| Redis VM | 72.4 % | reserved vCPU |
| node 78dg | 65.8 % | allocatable CPU |
| node xncb | 64.6 % | allocatable CPU |
| node txsp | 62.5 % | allocatable CPU |
| node kp6k | 56.7 % | allocatable CPU |
| generator VM | 22.5 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 78dg | 65.8 % | 2.581 | 3.92 | 19.2 % | 2.452 | 4 api |
| kp6k | 56.7 % | 2.224 | 3.92 | 18.6 % | 2.055 | 3 api, 1 storefront |
| tdwd | 72.4 % | 2.839 | 3.92 | 19.9 % | 2.692 | 4 api |
| txsp | 62.5 % | 2.45 | 3.92 | 19.9 % | 2.326 | 3 api, 1 storefront, 1 worker |
| xncb | 64.6 % | 2.531 | 3.92 | 19.0 % | 2.455 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-68f79 | xncb | 8.553 | 5.5 % | 0.608 | 71.1 |
| api-7c5bd64f78-bl5qz | tdwd | 8.428 | 5.4 % | 0.659 | 78.2 |
| api-7c5bd64f78-g5bxb | 78dg | 9.552 | 6.1 % | 0.641 | 67.2 |
| api-7c5bd64f78-glmrh | xncb | 8.46 | 5.4 % | 0.611 | 72.3 |
| api-7c5bd64f78-htjpd | kp6k | 8.375 | 5.3 % | 0.6 | 71.7 |
| api-7c5bd64f78-jffmw | txsp | 8.309 | 5.3 % | 0.615 | 74 |
| api-7c5bd64f78-k9w7n | xncb | 8.952 | 5.7 % | 0.621 | 69.4 |
| api-7c5bd64f78-lpvzr | 78dg | 8.825 | 5.6 % | 0.606 | 68.7 |
| api-7c5bd64f78-m4xdb | kp6k | 8.742 | 5.6 % | 0.587 | 67.1 |
| api-7c5bd64f78-mh6nd | txsp | 8.148 | 5.2 % | 0.619 | 76 |
| api-7c5bd64f78-plbr8 | tdwd | 8.637 | 5.5 % | 0.677 | 78.4 |
| api-7c5bd64f78-qbtm7 | txsp | 8.722 | 5.6 % | 0.641 | 73.5 |
| api-7c5bd64f78-v52gc | kp6k | 9.366 | 6.0 % | 0.624 | 66.6 |
| api-7c5bd64f78-vhvtb | xncb | 8.691 | 5.5 % | 0.614 | 70.6 |
| api-7c5bd64f78-w74md | 78dg | 8.871 | 5.7 % | 0.589 | 66.4 |
| api-7c5bd64f78-wg7sp | tdwd | 9.336 | 6.0 % | 0.687 | 73.5 |
| api-7c5bd64f78-wkkmt | tdwd | 8.418 | 5.4 % | 0.669 | 79.4 |
| api-7c5bd64f78-xqv6l | 78dg | 8.336 | 5.3 % | 0.615 | 73.8 |
