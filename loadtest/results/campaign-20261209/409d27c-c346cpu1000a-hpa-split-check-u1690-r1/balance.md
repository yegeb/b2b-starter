# Balance of 409d27c-c346cpu1000a-hpa-split-check-u1690-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-1040 (1040 users)

Window 2026-12-09T20:49:22.868Z to 2026-12-09T20:52:34.868Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 76.5 % | allocatable CPU |
| node 3nh9 | 74.1 % | allocatable CPU |
| node t1mv | 73.2 % | allocatable CPU |
| node qbl3 | 71.8 % | allocatable CPU |
| node vk9q | 69.6 % | allocatable CPU |
| PostgreSQL VM | 65.5 % | vCPU |
| node gttm | 65.0 % | allocatable CPU |
| generator VM | 43.2 % | vCPU |
| Redis VM | 39.8 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 74.1 % | 2.903 | 3.92 | 17.7 % | 2.701 | 3 api |
| gttm | 65.0 % | 2.55 | 3.92 | 20.6 % | 2.406 | 2 api, 1 storefront |
| n2dg | 76.5 % | 2.998 | 3.92 | 24.0 % | 2.82 | 2 api, 1 storefront, 1 worker |
| qbl3 | 71.8 % | 2.813 | 3.92 | 17.8 % | 2.686 | 3 api |
| t1mv | 73.2 % | 2.867 | 3.92 | 17.8 % | 2.715 | 3 api |
| vk9q | 69.6 % | 2.727 | 3.92 | 17.8 % | 2.496 | 3 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-68fd4957cf-5sjll | n2dg | 16.158 | 6.1 % | 0.967 | 59.8 |
| api-68fd4957cf-76ggp | t1mv | 16.568 | 6.2 % | 0.862 | 52 |
| api-68fd4957cf-7k8nh | vk9q | 15.748 | 6.0 % | 0.811 | 51.5 |
| api-68fd4957cf-8vqqx | qbl3 | 16.929 | 6.4 % | 0.882 | 52.1 |
| api-68fd4957cf-cv6wp | vk9q | 16.946 | 6.4 % | 0.818 | 48.3 |
| api-68fd4957cf-dgvdq | 3nh9 | 15.664 | 5.9 % | 0.906 | 57.8 |
| api-68fd4957cf-gv2z4 | qbl3 | 16.732 | 6.3 % | 0.91 | 54.4 |
| api-68fd4957cf-hgs7j | gttm | 17.715 | 6.7 % | 0.892 | 50.3 |
| api-68fd4957cf-lg7xq | gttm | 16.394 | 6.2 % | 0.895 | 54.6 |
| api-68fd4957cf-ngb5v | vk9q | 16.875 | 6.4 % | 0.868 | 51.4 |
| api-68fd4957cf-q58zj | t1mv | 15.744 | 5.9 % | 0.878 | 55.8 |
| api-68fd4957cf-rrj7d | t1mv | 16.651 | 6.3 % | 0.975 | 58.6 |
| api-68fd4957cf-vtkt6 | 3nh9 | 17.548 | 6.6 % | 0.93 | 53 |
| api-68fd4957cf-ww8r9 | qbl3 | 17.076 | 6.5 % | 0.895 | 52.4 |
| api-68fd4957cf-xxbt5 | 3nh9 | 16.072 | 6.1 % | 0.865 | 53.8 |
| api-68fd4957cf-z8cdm | n2dg | 16.064 | 6.1 % | 0.926 | 57.6 |

## step-1300 (1300 users)

Window 2026-12-09T20:53:56.868Z to 2026-12-09T20:57:34.868Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node 3nh9 | 83.4 % | allocatable CPU |
| node n2dg | 83.2 % | allocatable CPU |
| node t1mv | 81.2 % | allocatable CPU |
| node qbl3 | 81.1 % | allocatable CPU |
| node vk9q | 76.2 % | allocatable CPU |
| PostgreSQL VM | 74.2 % | vCPU |
| node gttm | 69.3 % | allocatable CPU |
| generator VM | 47.1 % | vCPU |
| Redis VM | 43.3 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 83.4 % | 3.268 | 3.92 | 18.7 % | 3.069 | 3 api |
| gttm | 69.3 % | 2.717 | 3.92 | 21.6 % | 2.628 | 2 api, 1 storefront |
| n2dg | 83.2 % | 3.261 | 3.92 | 24.9 % | 3.046 | 2 api, 1 storefront, 1 worker |
| qbl3 | 81.1 % | 3.18 | 3.92 | 18.7 % | 2.94 | 3 api |
| t1mv | 81.2 % | 3.182 | 3.92 | 18.7 % | 2.962 | 3 api |
| vk9q | 76.2 % | 2.986 | 3.92 | 18.6 % | 2.787 | 3 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-68fd4957cf-5sjll | n2dg | 17.398 | 5.9 % | 1 | 57.5 |
| api-68fd4957cf-76ggp | t1mv | 18.803 | 6.3 % | 0.993 | 52.8 |
| api-68fd4957cf-7k8nh | vk9q | 18.027 | 6.1 % | 0.89 | 49.4 |
| api-68fd4957cf-8vqqx | qbl3 | 19.181 | 6.5 % | 0.955 | 49.8 |
| api-68fd4957cf-cv6wp | vk9q | 18.514 | 6.2 % | 0.95 | 51.3 |
| api-68fd4957cf-dgvdq | 3nh9 | 18.57 | 6.3 % | 0.991 | 53.3 |
| api-68fd4957cf-gv2z4 | qbl3 | 19.393 | 6.5 % | 0.978 | 50.4 |
| api-68fd4957cf-hgs7j | gttm | 18.501 | 6.2 % | 0.926 | 50 |
| api-68fd4957cf-lg7xq | gttm | 19.285 | 6.5 % | 1.045 | 54.2 |
| api-68fd4957cf-ngb5v | vk9q | 17.838 | 6.0 % | 0.947 | 53.1 |
| api-68fd4957cf-q58zj | t1mv | 18.012 | 6.1 % | 0.977 | 54.2 |
| api-68fd4957cf-rrj7d | t1mv | 17.639 | 5.9 % | 0.992 | 56.3 |
| api-68fd4957cf-vtkt6 | 3nh9 | 18.941 | 6.4 % | 1.066 | 56.3 |
| api-68fd4957cf-ww8r9 | qbl3 | 19.901 | 6.7 % | 1.007 | 50.6 |
| api-68fd4957cf-xxbt5 | 3nh9 | 19.044 | 6.4 % | 1.013 | 53.2 |
| api-68fd4957cf-z8cdm | n2dg | 17.791 | 6.0 % | 1.027 | 57.7 |

## step-1431 (1431 users)

Window 2026-12-09T20:58:34.868Z to 2026-12-09T21:02:34.868Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 84.8 % | allocatable CPU |
| node 3nh9 | 84.2 % | allocatable CPU |
| node qbl3 | 81.6 % | allocatable CPU |
| node t1mv | 81.0 % | allocatable CPU |
| node vk9q | 79.4 % | allocatable CPU |
| PostgreSQL VM | 75.4 % | vCPU |
| node gttm | 70.5 % | allocatable CPU |
| generator VM | 45.4 % | vCPU |
| Redis VM | 38.9 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 84.2 % | 3.302 | 3.92 | 19.2 % | 3.132 | 3 api |
| gttm | 70.5 % | 2.766 | 3.92 | 22.1 % | 2.583 | 2 api, 1 storefront |
| n2dg | 84.8 % | 3.325 | 3.92 | 25.6 % | 3.069 | 2 api, 1 storefront, 1 worker |
| qbl3 | 81.6 % | 3.199 | 3.92 | 19.2 % | 3.007 | 3 api |
| t1mv | 81.0 % | 3.174 | 3.92 | 19.1 % | 3.092 | 3 api |
| vk9q | 79.4 % | 3.113 | 3.92 | 19.2 % | 3.016 | 3 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-68fd4957cf-5sjll | n2dg | 18.045 | 6.0 % | 1.072 | 59.4 |
| api-68fd4957cf-76ggp | t1mv | 17.949 | 6.0 % | 1.046 | 58.3 |
| api-68fd4957cf-7k8nh | vk9q | 18.807 | 6.3 % | 0.998 | 53.1 |
| api-68fd4957cf-8vqqx | qbl3 | 19.129 | 6.4 % | 1.014 | 53 |
| api-68fd4957cf-cv6wp | vk9q | 18.45 | 6.2 % | 1.001 | 54.3 |
| api-68fd4957cf-dgvdq | 3nh9 | 19.317 | 6.5 % | 1.064 | 55.1 |
| api-68fd4957cf-gv2z4 | qbl3 | 17.98 | 6.0 % | 0.986 | 54.8 |
| api-68fd4957cf-hgs7j | gttm | 18.512 | 6.2 % | 0.951 | 51.4 |
| api-68fd4957cf-lg7xq | gttm | 20.001 | 6.7 % | 1.018 | 50.9 |
| api-68fd4957cf-ngb5v | vk9q | 20.145 | 6.7 % | 1.016 | 50.4 |
| api-68fd4957cf-q58zj | t1mv | 17.068 | 5.7 % | 1.016 | 59.5 |
| api-68fd4957cf-rrj7d | t1mv | 17.37 | 5.8 % | 1.029 | 59.2 |
| api-68fd4957cf-vtkt6 | 3nh9 | 18.653 | 6.2 % | 1.067 | 57.2 |
| api-68fd4957cf-ww8r9 | qbl3 | 19.992 | 6.7 % | 1.007 | 50.3 |
| api-68fd4957cf-xxbt5 | 3nh9 | 18.292 | 6.1 % | 1.002 | 54.8 |
| api-68fd4957cf-z8cdm | n2dg | 19.169 | 6.4 % | 0.999 | 52.1 |
