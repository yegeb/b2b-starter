# Balance of d7896c1-fsp26-hpa-plateau-u960-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 8 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## measure (None users)

Window 2026-12-08T14:35:18.430Z to 2026-12-08T14:42:18.430Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 84.8 % | allocatable CPU |
| PostgreSQL VM | 78.0 % | vCPU |
| node qkl6 | 73.7 % | allocatable CPU |
| node 4jtt | 68.4 % | allocatable CPU |
| node bg2n | 68.2 % | allocatable CPU |
| node 85mq | 67.8 % | allocatable CPU |
| node kvv7 | 67.5 % | allocatable CPU |
| generator VM | 53.8 % | vCPU |
| Redis VM | 50.5 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 4jtt | 68.4 % | 2.682 | 3.92 | 22.2 % | 2.494 | 4 api |
| 85mq | 67.8 % | 2.657 | 3.92 | 23.8 % | 2.522 | 3 api, 1 storefront |
| bg2n | 68.2 % | 2.674 | 3.92 | 22.1 % | 2.512 | 4 api |
| hlh7 | 84.8 % | 3.324 | 3.92 | 26.2 % | 3.056 | 3 api, 1 storefront, 1 worker |
| kvv7 | 67.5 % | 2.646 | 3.92 | 21.5 % | 2.459 | 4 api |
| qkl6 | 73.7 % | 2.888 | 3.92 | 21.2 % | 2.687 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7db544969d-4qzpn | 4jtt | 10.726 | 4.4 % | 0.626 | 58.3 |
| api-7db544969d-6jzgb | qkl6 | 11.113 | 4.6 % | 0.656 | 59.1 |
| api-7db544969d-7ks5x | kvv7 | 10.831 | 4.5 % | 0.609 | 56.2 |
| api-7db544969d-844b4 | bg2n | 11.2 | 4.6 % | 0.625 | 55.8 |
| api-7db544969d-952kl | hlh7 | 11.14 | 4.6 % | 0.68 | 61 |
| api-7db544969d-9l2x4 | kvv7 | 11.263 | 4.6 % | 0.61 | 54.2 |
| api-7db544969d-fcl2v | 85mq | 11.243 | 4.6 % | 0.679 | 60.4 |
| api-7db544969d-fnwlz | hlh7 | 10.983 | 4.5 % | 0.668 | 60.8 |
| api-7db544969d-hmndf | kvv7 | 10.878 | 4.5 % | 0.609 | 56 |
| api-7db544969d-hvlff | bg2n | 11.392 | 4.7 % | 0.645 | 56.6 |
| api-7db544969d-mcvrz | qkl6 | 11.198 | 4.6 % | 0.672 | 60 |
| api-7db544969d-mgwd7 | kvv7 | 11.217 | 4.6 % | 0.631 | 56.2 |
| api-7db544969d-mxcs5 | 85mq | 10.556 | 4.3 % | 0.658 | 62.4 |
| api-7db544969d-nmxxz | bg2n | 10.633 | 4.4 % | 0.617 | 58 |
| api-7db544969d-ppb6k | 85mq | 10.953 | 4.5 % | 0.67 | 61.2 |
| api-7db544969d-pw5gz | 4jtt | 11.26 | 4.6 % | 0.63 | 55.9 |
| api-7db544969d-rdvwc | bg2n | 10.854 | 4.5 % | 0.626 | 57.7 |
| api-7db544969d-szpsv | 4jtt | 11.423 | 4.7 % | 0.619 | 54.2 |
| api-7db544969d-w2plj | 4jtt | 11.125 | 4.6 % | 0.62 | 55.7 |
| api-7db544969d-xnwmd | qkl6 | 11.157 | 4.6 % | 0.706 | 63.3 |
| api-7db544969d-xxjk2 | qkl6 | 10.742 | 4.4 % | 0.652 | 60.7 |
| api-7db544969d-z9p5r | hlh7 | 11.299 | 4.7 % | 0.672 | 59.5 |
