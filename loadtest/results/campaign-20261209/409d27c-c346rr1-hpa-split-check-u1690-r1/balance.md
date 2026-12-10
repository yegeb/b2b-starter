# Balance of 409d27c-c346rr1-hpa-split-check-u1690-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-1040 (1040 users)

Window 2026-12-09T22:41:32.734Z to 2026-12-09T22:44:44.734Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 86.0 % | allocatable CPU |
| node t1mv | 78.0 % | allocatable CPU |
| node 3nh9 | 76.0 % | allocatable CPU |
| node gttm | 74.3 % | allocatable CPU |
| node qbl3 | 72.8 % | allocatable CPU |
| PostgreSQL VM | 65.5 % | vCPU |
| node n2dg | 63.4 % | allocatable CPU |
| generator VM | 45.1 % | vCPU |
| Redis VM | 38.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 76.0 % | 2.979 | 3.92 | 21.7 % | 2.757 | 4 api |
| gttm | 74.3 % | 2.913 | 3.92 | 24.7 % | 2.678 | 3 api, 1 storefront |
| n2dg | 63.4 % | 2.486 | 3.92 | 23.6 % | 2.269 | 2 api, 1 storefront, 1 worker |
| qbl3 | 72.8 % | 2.855 | 3.92 | 21.8 % | 2.762 | 4 api |
| t1mv | 78.0 % | 3.059 | 3.92 | 21.8 % | 2.856 | 4 api |
| vk9q | 86.0 % | 3.37 | 3.92 | 21.7 % | 3.224 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5497b799c8-2fgbm | t1mv | 13.072 | 4.9 % | 0.725 | 55.5 |
| api-5497b799c8-2rh6x | t1mv | 13.111 | 4.9 % | 0.725 | 55.3 |
| api-5497b799c8-6k5tg | gttm | 12.729 | 4.7 % | 0.675 | 53 |
| api-5497b799c8-7hz6z | qbl3 | 13.707 | 5.1 % | 0.694 | 50.7 |
| api-5497b799c8-bv29v | 3nh9 | 12.151 | 4.5 % | 0.67 | 55.1 |
| api-5497b799c8-cfz8w | vk9q | 12.403 | 4.6 % | 0.801 | 64.5 |
| api-5497b799c8-df54j | qbl3 | 13.303 | 5.0 % | 0.693 | 52.1 |
| api-5497b799c8-fj6hn | gttm | 12.99 | 4.8 % | 0.68 | 52.3 |
| api-5497b799c8-hc8dp | vk9q | 12.413 | 4.6 % | 0.79 | 63.6 |
| api-5497b799c8-hw6s7 | qbl3 | 12.138 | 4.5 % | 0.693 | 57.1 |
| api-5497b799c8-jxzkn | vk9q | 12.58 | 4.7 % | 0.821 | 65.3 |
| api-5497b799c8-k6p4r | t1mv | 13.178 | 4.9 % | 0.673 | 51.1 |
| api-5497b799c8-mljfc | n2dg | 12.705 | 4.7 % | 0.707 | 55.6 |
| api-5497b799c8-n2crt | gttm | 13.048 | 4.8 % | 0.714 | 54.7 |
| api-5497b799c8-n7lfz | 3nh9 | 12.83 | 4.8 % | 0.703 | 54.8 |
| api-5497b799c8-p7flx | 3nh9 | 11.941 | 4.4 % | 0.711 | 59.6 |
| api-5497b799c8-r89jl | vk9q | 12.933 | 4.8 % | 0.813 | 62.9 |
| api-5497b799c8-shmxb | n2dg | 13.537 | 5.0 % | 0.72 | 53.2 |
| api-5497b799c8-ssz9b | qbl3 | 12.842 | 4.8 % | 0.682 | 53.1 |
| api-5497b799c8-x24gv | t1mv | 13.028 | 4.8 % | 0.734 | 56.3 |
| api-5497b799c8-zk4t7 | 3nh9 | 12.284 | 4.6 % | 0.672 | 54.7 |

## step-1300 (1300 users)

Window 2026-12-09T22:46:06.734Z to 2026-12-09T22:49:44.734Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 97.4 % | allocatable CPU |
| node t1mv | 95.8 % | allocatable CPU |
| node 3nh9 | 88.2 % | allocatable CPU |
| node qbl3 | 86.0 % | allocatable CPU |
| node gttm | 81.8 % | allocatable CPU |
| PostgreSQL VM | 75.6 % | vCPU |
| node n2dg | 69.0 % | allocatable CPU |
| generator VM | 49.6 % | vCPU |
| Redis VM | 39.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 88.2 % | 3.456 | 3.92 | 23.1 % | 3.257 | 4 api |
| gttm | 81.8 % | 3.206 | 3.92 | 26.1 % | 2.995 | 3 api, 1 storefront |
| n2dg | 69.0 % | 2.705 | 3.92 | 24.7 % | 2.503 | 2 api, 1 storefront, 1 worker |
| qbl3 | 86.0 % | 3.371 | 3.92 | 23.2 % | 3.136 | 4 api |
| t1mv | 95.8 % | 3.755 | 3.92 | 23.2 % | 3.454 | 4 api |
| vk9q | 97.4 % | 3.819 | 3.92 | 23.1 % | 3.605 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5497b799c8-2fgbm | t1mv | 14.729 | 4.8 % | 0.821 | 55.7 |
| api-5497b799c8-2rh6x | t1mv | 15.981 | 5.2 % | 0.864 | 54.1 |
| api-5497b799c8-6k5tg | gttm | 13.904 | 4.6 % | 0.787 | 56.6 |
| api-5497b799c8-7hz6z | qbl3 | 14.293 | 4.7 % | 0.804 | 56.2 |
| api-5497b799c8-bv29v | 3nh9 | 15.064 | 5.0 % | 0.819 | 54.4 |
| api-5497b799c8-cfz8w | vk9q | 14.804 | 4.9 % | 0.899 | 60.7 |
| api-5497b799c8-df54j | qbl3 | 14.203 | 4.7 % | 0.799 | 56.2 |
| api-5497b799c8-fj6hn | gttm | 13.916 | 4.6 % | 0.756 | 54.3 |
| api-5497b799c8-hc8dp | vk9q | 13.324 | 4.4 % | 0.896 | 67.2 |
| api-5497b799c8-hw6s7 | qbl3 | 14.97 | 4.9 % | 0.766 | 51.2 |
| api-5497b799c8-jxzkn | vk9q | 14.921 | 4.9 % | 0.914 | 61.3 |
| api-5497b799c8-k6p4r | t1mv | 14.481 | 4.8 % | 0.872 | 60.2 |
| api-5497b799c8-mljfc | n2dg | 14.598 | 4.8 % | 0.766 | 52.5 |
| api-5497b799c8-n2crt | gttm | 14.348 | 4.7 % | 0.78 | 54.3 |
| api-5497b799c8-n7lfz | 3nh9 | 14.398 | 4.7 % | 0.767 | 53.3 |
| api-5497b799c8-p7flx | 3nh9 | 14.46 | 4.8 % | 0.837 | 57.9 |
| api-5497b799c8-r89jl | vk9q | 14.405 | 4.7 % | 0.896 | 62.2 |
| api-5497b799c8-shmxb | n2dg | 14.744 | 4.8 % | 0.767 | 52 |
| api-5497b799c8-ssz9b | qbl3 | 14.217 | 4.7 % | 0.768 | 54 |
| api-5497b799c8-x24gv | t1mv | 14.831 | 4.9 % | 0.897 | 60.5 |
| api-5497b799c8-zk4t7 | 3nh9 | 13.817 | 4.5 % | 0.834 | 60.3 |

## step-1431 (1431 users)

Window 2026-12-09T22:50:44.734Z to 2026-12-09T22:54:44.734Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node t1mv | 101.0 % | allocatable CPU |
| node vk9q | 98.4 % | allocatable CPU |
| node 3nh9 | 83.6 % | allocatable CPU |
| node qbl3 | 83.0 % | allocatable CPU |
| node gttm | 76.7 % | allocatable CPU |
| PostgreSQL VM | 73.7 % | vCPU |
| node n2dg | 68.2 % | allocatable CPU |
| generator VM | 46.7 % | vCPU |
| Redis VM | 40.3 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 83.6 % | 3.278 | 3.92 | 23.9 % | 3.085 | 4 api |
| gttm | 76.7 % | 3.007 | 3.92 | 26.6 % | 2.934 | 3 api, 1 storefront |
| n2dg | 68.2 % | 2.673 | 3.92 | 25.2 % | 2.451 | 2 api, 1 storefront, 1 worker |
| qbl3 | 83.0 % | 3.254 | 3.92 | 23.8 % | 2.999 | 4 api |
| t1mv | 101.0 % | 3.96 | 3.92 | 23.6 % | 3.711 | 4 api |
| vk9q | 98.4 % | 3.856 | 3.92 | 23.6 % | 3.802 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5497b799c8-2fgbm | t1mv | 13.576 | 4.6 % | 0.942 | 69.4 |
| api-5497b799c8-2rh6x | t1mv | 13.644 | 4.7 % | 0.914 | 67 |
| api-5497b799c8-6k5tg | gttm | 13.644 | 4.7 % | 0.769 | 56.4 |
| api-5497b799c8-7hz6z | qbl3 | 13.584 | 4.6 % | 0.723 | 53.2 |
| api-5497b799c8-bv29v | 3nh9 | 12.896 | 4.4 % | 0.765 | 59.3 |
| api-5497b799c8-cfz8w | vk9q | 14.659 | 5.0 % | 0.969 | 66.1 |
| api-5497b799c8-df54j | qbl3 | 14.82 | 5.1 % | 0.767 | 51.8 |
| api-5497b799c8-fj6hn | gttm | 14.095 | 4.8 % | 0.771 | 54.7 |
| api-5497b799c8-hc8dp | vk9q | 13.524 | 4.6 % | 0.929 | 68.7 |
| api-5497b799c8-hw6s7 | qbl3 | 13.338 | 4.6 % | 0.732 | 54.9 |
| api-5497b799c8-jxzkn | vk9q | 14.328 | 4.9 % | 0.943 | 65.8 |
| api-5497b799c8-k6p4r | t1mv | 13.635 | 4.7 % | 0.905 | 66.3 |
| api-5497b799c8-mljfc | n2dg | 13.861 | 4.7 % | 0.759 | 54.8 |
| api-5497b799c8-n2crt | gttm | 13.877 | 4.8 % | 0.757 | 54.6 |
| api-5497b799c8-n7lfz | 3nh9 | 14.423 | 4.9 % | 0.77 | 53.4 |
| api-5497b799c8-p7flx | 3nh9 | 14.419 | 4.9 % | 0.787 | 54.6 |
| api-5497b799c8-r89jl | vk9q | 12.826 | 4.4 % | 0.962 | 75 |
| api-5497b799c8-shmxb | n2dg | 14.754 | 5.0 % | 0.765 | 51.8 |
| api-5497b799c8-ssz9b | qbl3 | 14.254 | 4.9 % | 0.776 | 54.5 |
| api-5497b799c8-x24gv | t1mv | 14.769 | 5.0 % | 0.951 | 64.4 |
| api-5497b799c8-zk4t7 | 3nh9 | 13.551 | 4.6 % | 0.763 | 56.3 |
