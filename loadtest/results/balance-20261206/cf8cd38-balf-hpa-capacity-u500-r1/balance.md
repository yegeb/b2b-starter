# Balance of cf8cd38-balf-hpa-capacity-u500-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL e2-standard-4; Redis e2-small; generator e2-standard-2

## step-50 (50 users)

Window 2026-12-06T19:31:11.752Z to 2026-12-06T19:35:11.752Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node 2whp | 20.6 % | allocatable CPU |
| Redis VM | 19.4 % | reserved vCPU |
| node elcl | 18.4 % | allocatable CPU |
| PostgreSQL VM | 15.1 % | vCPU |
| generator VM | 13.1 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 2whp | 20.6 % | 0.809 | 3.92 | 16.1 % | 0.654 | 3 api, 1 storefront |
| 76xx (part of the window) | 19.0 % | 0.82 | 3.92 | 16.8 % | 0.584 | 4 api |
| elcl | 18.4 % | 0.723 | 3.92 | 19.1 % | 0.599 | 3 api, 1 storefront, 1 worker |
| lkbj (part of the window) | 9.7 % | 0.48 | 3.92 | 8.1 % | 0.16 | 1 api, 3 api-headroom |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-5qj8b | elcl | 2.838 | 10.6 % | 0.168 | 59.1 |
| api-7c5bd64f78-9bfp8 | lkbj | 1.785 | 6.6 % | 0.159 | 89.1 |
| api-7c5bd64f78-9dzw5 | elcl | 2.601 | 9.7 % | 0.17 | 65.4 |
| api-7c5bd64f78-9p4zb | 2whp | 1.984 | 7.4 % | 0.177 | 89.4 |
| api-7c5bd64f78-b546g (part of the window) | lkbj | 0.8 | 0.1 % | 0.108 | 135.4 |
| api-7c5bd64f78-dd7qb | 76xx | 2.208 | 8.2 % | 0.162 | 73.4 |
| api-7c5bd64f78-pqwcs | elcl | 2.7 | 10.0 % | 0.156 | 57.7 |
| api-7c5bd64f78-qcck4 (part of the window) | lkbj | 0.5 | 0.1 % | 0.093 | 185.7 |
| api-7c5bd64f78-s56zz | 76xx | 1.789 | 6.7 % | 0.133 | 74.6 |
| api-7c5bd64f78-t988s | 2whp | 3.611 | 13.4 % | 0.184 | 50.8 |
| api-7c5bd64f78-tn2kz | 2whp | 3.402 | 12.6 % | 0.21 | 61.7 |
| api-7c5bd64f78-w9n4t | 76xx | 2.32 | 8.6 % | 0.147 | 63.5 |
| api-7c5bd64f78-z56ns (part of the window) | lkbj | 1.617 | 0.3 % | 0.149 | 92 |
| api-7c5bd64f78-z8w4m | 76xx | 1.52 | 5.7 % | 0.141 | 92.8 |

## step-100 (100 users)

Window 2026-12-06T19:36:11.752Z to 2026-12-06T19:40:11.752Z.

| Resource | CPU | Of |
| --- | --- | --- |
| Redis VM | 26.9 % | reserved vCPU |
| PostgreSQL VM | 24.7 % | vCPU |
| node lkbj | 22.5 % | allocatable CPU |
| node elcl | 20.0 % | allocatable CPU |
| node 76xx | 19.4 % | allocatable CPU |
| node 2whp | 19.3 % | allocatable CPU |
| generator VM | 16.1 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 2whp | 19.3 % | 0.757 | 3.92 | 16.8 % | 0.625 | 3 api, 1 storefront |
| 76xx | 19.4 % | 0.762 | 3.92 | 18.4 % | 0.649 | 4 api |
| elcl | 20.0 % | 0.785 | 3.92 | 19.4 % | 0.65 | 3 api, 1 storefront, 1 worker |
| j7fz (part of the window) | 20.1 % | 0.861 | 3.92 | 16.9 % | 0.611 | 4 api |
| jwjs (part of the window) | 13.0 % | 0.608 | 3.92 | 7.2 % | 0.225 | 1 api, 3 api-headroom |
| lkbj | 22.5 % | 0.884 | 3.92 | 17.8 % | 0.741 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-4p8vv (part of the window) | jwjs | 0.65 | 0.1 % | 0.152 | 233.2 |
| api-7c5bd64f78-5qj8b | elcl | 2.742 | 5.4 % | 0.138 | 50.2 |
| api-7c5bd64f78-9bfp8 | lkbj | 3.413 | 6.7 % | 0.177 | 51.9 |
| api-7c5bd64f78-9dzw5 | elcl | 3.562 | 7.0 % | 0.183 | 51.4 |
| api-7c5bd64f78-9p4zb | 2whp | 2.394 | 4.7 % | 0.156 | 65.2 |
| api-7c5bd64f78-b546g | lkbj | 2.903 | 5.7 % | 0.182 | 62.6 |
| api-7c5bd64f78-clx5k | j7fz | 2.17 | 4.3 % | 0.158 | 72.9 |
| api-7c5bd64f78-dd7qb | 76xx | 3.58 | 7.1 % | 0.176 | 49.1 |
| api-7c5bd64f78-fz7rl | j7fz | 2.027 | 4.0 % | 0.159 | 78.3 |
| api-7c5bd64f78-jsccl (part of the window) | jwjs | 1.667 | 0.1 % | 0.171 | 102.5 |
| api-7c5bd64f78-pqwcs | elcl | 2.894 | 5.7 % | 0.168 | 58 |
| api-7c5bd64f78-qcck4 | lkbj | 2.847 | 5.6 % | 0.196 | 68.9 |
| api-7c5bd64f78-qvl9n | j7fz | 1.79 | 3.5 % | 0.15 | 84 |
| api-7c5bd64f78-s56zz | 76xx | 2.752 | 5.4 % | 0.14 | 50.9 |
| api-7c5bd64f78-szk8h | j7fz | 1.917 | 3.8 % | 0.143 | 74.8 |
| api-7c5bd64f78-t988s | 2whp | 1.613 | 3.2 % | 0.14 | 86.9 |
| api-7c5bd64f78-tn2kz | 2whp | 3.077 | 6.1 % | 0.198 | 64.5 |
| api-7c5bd64f78-tqmhm | jwjs | 2.081 | 4.1 % | 0.225 | 107.9 |
| api-7c5bd64f78-tzgn4 (part of the window) | jwjs | 0.717 | 0.1 % | 0.213 | 297.5 |
| api-7c5bd64f78-w9n4t | 76xx | 3.327 | 6.6 % | 0.15 | 45 |
| api-7c5bd64f78-z56ns | lkbj | 2.457 | 4.8 % | 0.186 | 75.7 |
| api-7c5bd64f78-z8w4m | 76xx | 3.019 | 6.0 % | 0.184 | 60.9 |

## step-150 (150 users)

Window 2026-12-06T19:41:11.752Z to 2026-12-06T19:45:11.752Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 35.3 % | vCPU |
| Redis VM | 31.1 % | reserved vCPU |
| node jwjs | 28.6 % | allocatable CPU |
| node 2whp | 23.1 % | allocatable CPU |
| node j7fz | 22.2 % | allocatable CPU |
| node lkbj | 22.0 % | allocatable CPU |
| node elcl | 21.5 % | allocatable CPU |
| node 76xx | 20.9 % | allocatable CPU |
| generator VM | 17.3 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 2whp | 23.1 % | 0.904 | 3.92 | 17.0 % | 0.755 | 3 api, 1 storefront |
| 76xx | 20.9 % | 0.82 | 3.92 | 18.7 % | 0.726 | 4 api |
| elcl | 21.5 % | 0.844 | 3.92 | 19.5 % | 0.713 | 3 api, 1 storefront, 1 worker |
| j7fz | 22.2 % | 0.87 | 3.92 | 18.2 % | 0.757 | 4 api |
| jwjs | 28.6 % | 1.122 | 3.92 | 18.1 % | 0.943 | 4 api |
| lkbj | 22.0 % | 0.863 | 3.92 | 18.4 % | 0.759 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-4p8vv | jwjs | 2.53 | 3.5 % | 0.213 | 84.1 |
| api-7c5bd64f78-5qj8b | elcl | 2.324 | 3.2 % | 0.134 | 57.5 |
| api-7c5bd64f78-9bfp8 | lkbj | 3.016 | 4.2 % | 0.187 | 61.8 |
| api-7c5bd64f78-9dzw5 | elcl | 3.402 | 4.7 % | 0.178 | 52.5 |
| api-7c5bd64f78-9p4zb | 2whp | 3.727 | 5.2 % | 0.228 | 61.3 |
| api-7c5bd64f78-b546g | lkbj | 3.933 | 5.5 % | 0.207 | 52.6 |
| api-7c5bd64f78-clx5k | j7fz | 2.942 | 4.1 % | 0.173 | 58.8 |
| api-7c5bd64f78-dd7qb | 76xx | 2.921 | 4.1 % | 0.174 | 59.7 |
| api-7c5bd64f78-fz7rl | j7fz | 4.365 | 6.1 % | 0.187 | 42.9 |
| api-7c5bd64f78-jsccl | jwjs | 3.393 | 4.7 % | 0.257 | 75.8 |
| api-7c5bd64f78-pqwcs | elcl | 2.59 | 3.6 % | 0.187 | 72.3 |
| api-7c5bd64f78-qcck4 | lkbj | 2.609 | 3.6 % | 0.173 | 66.4 |
| api-7c5bd64f78-qvl9n | j7fz | 3.584 | 5.0 % | 0.185 | 51.5 |
| api-7c5bd64f78-s56zz | 76xx | 3.276 | 4.6 % | 0.178 | 54.3 |
| api-7c5bd64f78-szk8h | j7fz | 4.356 | 6.1 % | 0.212 | 48.7 |
| api-7c5bd64f78-t988s | 2whp | 2.777 | 3.9 % | 0.184 | 66.1 |
| api-7c5bd64f78-tn2kz | 2whp | 2.914 | 4.1 % | 0.182 | 62.5 |
| api-7c5bd64f78-tqmhm | jwjs | 3.794 | 5.3 % | 0.237 | 62.4 |
| api-7c5bd64f78-tzgn4 | jwjs | 3.158 | 4.4 % | 0.237 | 74.9 |
| api-7c5bd64f78-w9n4t | 76xx | 3.522 | 4.9 % | 0.185 | 52.7 |
| api-7c5bd64f78-z56ns | lkbj | 2.826 | 3.9 % | 0.193 | 68.2 |
| api-7c5bd64f78-z8w4m | 76xx | 3.83 | 5.3 % | 0.189 | 49.2 |

## recovery (50 users)

Window 2026-12-06T19:45:11.752Z to 2026-12-06T19:51:11.752Z.

| Resource | CPU | Of |
| --- | --- | --- |
| Redis VM | 18.8 % | reserved vCPU |
| PostgreSQL VM | 15.7 % | vCPU |
| node 2whp | 13.7 % | allocatable CPU |
| node jwjs | 13.4 % | allocatable CPU |
| generator VM | 13.3 % | vCPU |
| node elcl | 13.3 % | allocatable CPU |
| node j7fz | 12.4 % | allocatable CPU |
| node lkbj | 11.9 % | allocatable CPU |
| node 76xx | 11.8 % | allocatable CPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 2whp | 13.7 % | 0.539 | 3.92 | 15.0 % | 0.401 | 3 api, 1 storefront |
| 76xx | 11.8 % | 0.463 | 3.92 | 15.8 % | 0.366 | 4 api |
| elcl | 13.3 % | 0.522 | 3.92 | 16.9 % | 0.407 | 3 api, 1 storefront, 1 worker |
| j7fz | 12.4 % | 0.486 | 3.92 | 15.6 % | 0.395 | 4 api |
| jwjs | 13.4 % | 0.525 | 3.92 | 17.1 % | 0.409 | 4 api |
| lkbj | 11.9 % | 0.467 | 3.92 | 15.9 % | 0.378 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-4p8vv | jwjs | 0.898 | 3.4 % | 0.096 | 107.4 |
| api-7c5bd64f78-5qj8b | elcl | 1.041 | 4.0 % | 0.084 | 80.7 |
| api-7c5bd64f78-9bfp8 | lkbj | 1.638 | 5.9 % | 0.107 | 65.2 |
| api-7c5bd64f78-9dzw5 | elcl | 1.568 | 6.0 % | 0.115 | 73.5 |
| api-7c5bd64f78-9p4zb | 2whp | 1.551 | 5.9 % | 0.103 | 66.7 |
| api-7c5bd64f78-b546g | lkbj | 0.983 | 3.5 % | 0.099 | 101.1 |
| api-7c5bd64f78-clx5k | j7fz | 1.001 | 3.6 % | 0.1 | 99.8 |
| api-7c5bd64f78-dd7qb | 76xx | 1.628 | 6.2 % | 0.1 | 61.4 |
| api-7c5bd64f78-fz7rl | j7fz | 1.425 | 5.5 % | 0.103 | 72.2 |
| api-7c5bd64f78-jsccl | jwjs | 0.861 | 3.2 % | 0.105 | 121.5 |
| api-7c5bd64f78-pqwcs | elcl | 1.309 | 5.0 % | 0.087 | 66.6 |
| api-7c5bd64f78-qcck4 | lkbj | 0.686 | 2.6 % | 0.077 | 112.3 |
| api-7c5bd64f78-qvl9n | j7fz | 1.14 | 4.4 % | 0.093 | 81.2 |
| api-7c5bd64f78-s56zz | 76xx | 0.95 | 3.6 % | 0.083 | 87.7 |
| api-7c5bd64f78-szk8h | j7fz | 1.69 | 6.5 % | 0.099 | 58.9 |
| api-7c5bd64f78-t988s | 2whp | 1.38 | 5.3 % | 0.099 | 71.7 |
| api-7c5bd64f78-tn2kz | 2whp | 1.356 | 5.2 % | 0.112 | 82.4 |
| api-7c5bd64f78-tqmhm | jwjs | 1.56 | 5.8 % | 0.126 | 80.8 |
| api-7c5bd64f78-tzgn4 | jwjs | 0.574 | 2.1 % | 0.082 | 142.9 |
| api-7c5bd64f78-w9n4t | 76xx | 1.396 | 5.3 % | 0.096 | 68.7 |
| api-7c5bd64f78-z56ns | lkbj | 0.762 | 2.9 % | 0.095 | 124.1 |
| api-7c5bd64f78-z8w4m | 76xx | 1.066 | 4.0 % | 0.087 | 81.6 |
