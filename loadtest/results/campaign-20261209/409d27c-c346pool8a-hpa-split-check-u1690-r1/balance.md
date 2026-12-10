# Balance of 409d27c-c346pool8a-hpa-split-check-u1690-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-1040 (1040 users)

Window 2026-12-09T21:40:17.365Z to 2026-12-09T21:43:29.365Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 87.0 % | allocatable CPU |
| node 3nh9 | 79.9 % | allocatable CPU |
| node qbl3 | 78.5 % | allocatable CPU |
| node t1mv | 75.3 % | allocatable CPU |
| node gttm | 74.3 % | allocatable CPU |
| PostgreSQL VM | 70.2 % | vCPU |
| node n2dg | 64.8 % | allocatable CPU |
| generator VM | 47.3 % | vCPU |
| Redis VM | 39.4 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 79.9 % | 3.132 | 3.92 | 21.0 % | 3.013 | 4 api |
| gttm | 74.3 % | 2.913 | 3.92 | 24.3 % | 2.71 | 3 api, 1 storefront |
| n2dg | 64.8 % | 2.539 | 3.92 | 23.5 % | 2.214 | 2 api, 1 storefront, 1 worker |
| qbl3 | 78.5 % | 3.076 | 3.92 | 21.0 % | 2.913 | 4 api |
| t1mv | 75.3 % | 2.952 | 3.92 | 21.3 % | 2.729 | 4 api |
| vk9q | 87.0 % | 3.411 | 3.92 | 21.1 % | 3.199 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-986796474-2pq2x | gttm | 12.345 | 4.6 % | 0.705 | 57.1 |
| api-986796474-48nmt | t1mv | 13.476 | 5.0 % | 0.745 | 55.3 |
| api-986796474-599m2 | 3nh9 | 12.435 | 4.6 % | 0.73 | 58.7 |
| api-986796474-7zxlc | t1mv | 12.436 | 4.6 % | 0.684 | 55 |
| api-986796474-999v5 | vk9q | 12.307 | 4.6 % | 0.809 | 65.7 |
| api-986796474-9mj4v | t1mv | 11.768 | 4.4 % | 0.635 | 53.9 |
| api-986796474-bx866 | vk9q | 12.666 | 4.7 % | 0.793 | 62.6 |
| api-986796474-dsbl2 | vk9q | 12.634 | 4.7 % | 0.794 | 62.9 |
| api-986796474-fjqwt | 3nh9 | 12.557 | 4.7 % | 0.783 | 62.4 |
| api-986796474-fp4qn | qbl3 | 12.791 | 4.8 % | 0.722 | 56.4 |
| api-986796474-fsv98 | qbl3 | 13.871 | 5.2 % | 0.765 | 55.2 |
| api-986796474-hwb2l | n2dg | 13.735 | 5.1 % | 0.722 | 52.6 |
| api-986796474-j8vj2 | t1mv | 12.256 | 4.6 % | 0.664 | 54.2 |
| api-986796474-jdksl | gttm | 13.064 | 4.9 % | 0.728 | 55.8 |
| api-986796474-ktgmb | 3nh9 | 12.565 | 4.7 % | 0.714 | 56.9 |
| api-986796474-ls6gf | 3nh9 | 13.112 | 4.9 % | 0.785 | 59.9 |
| api-986796474-mtbc7 | qbl3 | 13.95 | 5.2 % | 0.726 | 52 |
| api-986796474-qvtd6 | vk9q | 11.972 | 4.5 % | 0.803 | 67 |
| api-986796474-rh8zf | qbl3 | 13.037 | 4.9 % | 0.7 | 53.7 |
| api-986796474-xczh4 | n2dg | 13.072 | 4.9 % | 0.664 | 50.8 |
| api-986796474-zchxt | gttm | 11.901 | 4.4 % | 0.669 | 56.2 |

## step-1300 (1300 users)

Window 2026-12-09T21:44:51.365Z to 2026-12-09T21:48:29.365Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 95.8 % | allocatable CPU |
| node 3nh9 | 91.1 % | allocatable CPU |
| node t1mv | 89.6 % | allocatable CPU |
| node qbl3 | 86.6 % | allocatable CPU |
| PostgreSQL VM | 86.2 % | vCPU |
| node gttm | 84.8 % | allocatable CPU |
| node n2dg | 73.5 % | allocatable CPU |
| generator VM | 52.5 % | vCPU |
| Redis VM | 41.3 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 91.1 % | 3.57 | 3.92 | 22.1 % | 3.355 | 4 api |
| gttm | 84.8 % | 3.323 | 3.92 | 25.6 % | 3.135 | 3 api, 1 storefront |
| n2dg | 73.5 % | 2.881 | 3.92 | 24.4 % | 2.703 | 2 api, 1 storefront, 1 worker |
| qbl3 | 86.6 % | 3.393 | 3.92 | 22.6 % | 3.195 | 4 api |
| t1mv | 89.6 % | 3.513 | 3.92 | 22.4 % | 3.386 | 4 api |
| vk9q | 95.8 % | 3.757 | 3.92 | 22.3 % | 3.587 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-986796474-2pq2x | gttm | 15.007 | 4.8 % | 0.823 | 54.8 |
| api-986796474-48nmt | t1mv | 16.3 | 5.3 % | 0.855 | 52.5 |
| api-986796474-599m2 | 3nh9 | 14.193 | 4.6 % | 0.851 | 60 |
| api-986796474-7zxlc | t1mv | 15.128 | 4.9 % | 0.904 | 59.8 |
| api-986796474-999v5 | vk9q | 14.043 | 4.5 % | 0.896 | 63.8 |
| api-986796474-9mj4v | t1mv | 13.671 | 4.4 % | 0.816 | 59.7 |
| api-986796474-bx866 | vk9q | 14.739 | 4.8 % | 0.919 | 62.3 |
| api-986796474-dsbl2 | vk9q | 13.769 | 4.5 % | 0.856 | 62.2 |
| api-986796474-fjqwt | 3nh9 | 13.69 | 4.4 % | 0.815 | 59.6 |
| api-986796474-fp4qn | qbl3 | 14.044 | 4.5 % | 0.792 | 56.4 |
| api-986796474-fsv98 | qbl3 | 14.823 | 4.8 % | 0.797 | 53.8 |
| api-986796474-hwb2l | n2dg | 14.468 | 4.7 % | 0.795 | 55 |
| api-986796474-j8vj2 | t1mv | 14.444 | 4.7 % | 0.811 | 56.1 |
| api-986796474-jdksl | gttm | 14.395 | 4.7 % | 0.783 | 54.4 |
| api-986796474-ktgmb | 3nh9 | 15.561 | 5.0 % | 0.862 | 55.4 |
| api-986796474-ls6gf | 3nh9 | 14.951 | 4.8 % | 0.827 | 55.3 |
| api-986796474-mtbc7 | qbl3 | 14.367 | 4.7 % | 0.825 | 57.4 |
| api-986796474-qvtd6 | vk9q | 14.336 | 4.6 % | 0.916 | 63.9 |
| api-986796474-rh8zf | qbl3 | 14.875 | 4.8 % | 0.781 | 52.5 |
| api-986796474-xczh4 | n2dg | 15.912 | 5.2 % | 0.893 | 56.1 |
| api-986796474-zchxt | gttm | 16.514 | 5.3 % | 0.829 | 50.2 |

## step-1431 (1431 users)

Window 2026-12-09T21:49:29.365Z to 2026-12-09T21:53:29.365Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 101.7 % | allocatable CPU |
| node t1mv | 95.3 % | allocatable CPU |
| node 3nh9 | 93.7 % | allocatable CPU |
| node qbl3 | 90.6 % | allocatable CPU |
| node gttm | 90.3 % | allocatable CPU |
| PostgreSQL VM | 90.2 % | vCPU |
| node n2dg | 75.5 % | allocatable CPU |
| generator VM | 51.9 % | vCPU |
| Redis VM | 41.8 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 93.7 % | 3.672 | 3.92 | 22.9 % | 3.512 | 4 api |
| gttm | 90.3 % | 3.541 | 3.92 | 26.2 % | 3.295 | 3 api, 1 storefront |
| n2dg | 75.5 % | 2.959 | 3.92 | 25.1 % | 2.723 | 2 api, 1 storefront, 1 worker |
| qbl3 | 90.6 % | 3.552 | 3.92 | 23.3 % | 3.311 | 4 api |
| t1mv | 95.3 % | 3.737 | 3.92 | 23.0 % | 3.522 | 4 api |
| vk9q | 101.7 % | 3.985 | 3.92 | 22.9 % | 3.715 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-986796474-2pq2x | gttm | 15.235 | 4.7 % | 0.85 | 55.8 |
| api-986796474-48nmt | t1mv | 15.098 | 4.7 % | 0.87 | 57.6 |
| api-986796474-599m2 | 3nh9 | 15.467 | 4.8 % | 0.858 | 55.5 |
| api-986796474-7zxlc | t1mv | 16.388 | 5.1 % | 0.941 | 57.4 |
| api-986796474-999v5 | vk9q | 15.188 | 4.7 % | 0.933 | 61.4 |
| api-986796474-9mj4v | t1mv | 15.178 | 4.7 % | 0.878 | 57.9 |
| api-986796474-bx866 | vk9q | 15.23 | 4.7 % | 0.941 | 61.8 |
| api-986796474-dsbl2 | vk9q | 14.058 | 4.4 % | 0.92 | 65.4 |
| api-986796474-fjqwt | 3nh9 | 15.715 | 4.9 % | 0.859 | 54.7 |
| api-986796474-fp4qn | qbl3 | 13.942 | 4.3 % | 0.808 | 58 |
| api-986796474-fsv98 | qbl3 | 15.327 | 4.8 % | 0.828 | 54 |
| api-986796474-hwb2l | n2dg | 15.266 | 4.7 % | 0.833 | 54.6 |
| api-986796474-j8vj2 | t1mv | 15.019 | 4.7 % | 0.832 | 55.4 |
| api-986796474-jdksl | gttm | 17.256 | 5.4 % | 0.912 | 52.9 |
| api-986796474-ktgmb | 3nh9 | 15.627 | 4.9 % | 0.898 | 57.5 |
| api-986796474-ls6gf | 3nh9 | 14.721 | 4.6 % | 0.896 | 60.9 |
| api-986796474-mtbc7 | qbl3 | 15.057 | 4.7 % | 0.795 | 52.8 |
| api-986796474-qvtd6 | vk9q | 14.914 | 4.6 % | 0.921 | 61.7 |
| api-986796474-rh8zf | qbl3 | 15.839 | 4.9 % | 0.881 | 55.6 |
| api-986796474-xczh4 | n2dg | 14.608 | 4.5 % | 0.836 | 57.2 |
| api-986796474-zchxt | gttm | 16.751 | 5.2 % | 0.886 | 52.9 |

## step-1560 (1560 users)

Window 2026-12-09T21:54:29.365Z to 2026-12-09T21:58:29.365Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 97.7 % | allocatable CPU |
| node t1mv | 94.3 % | allocatable CPU |
| node 3nh9 | 92.5 % | allocatable CPU |
| PostgreSQL VM | 91.0 % | vCPU |
| node qbl3 | 89.9 % | allocatable CPU |
| node gttm | 87.0 % | allocatable CPU |
| node n2dg | 71.6 % | allocatable CPU |
| generator VM | 56.5 % | vCPU |
| Redis VM | 42.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 92.5 % | 3.626 | 3.92 | 23.2 % | 3.431 | 4 api |
| gttm | 87.0 % | 3.41 | 3.92 | 26.7 % | 3.175 | 3 api, 1 storefront |
| n2dg | 71.6 % | 2.806 | 3.92 | 25.3 % | 2.651 | 2 api, 1 storefront, 1 worker |
| qbl3 | 89.9 % | 3.524 | 3.92 | 23.6 % | 3.378 | 4 api |
| t1mv | 94.3 % | 3.697 | 3.92 | 23.1 % | 3.473 | 4 api |
| vk9q | 97.7 % | 3.829 | 3.92 | 23.1 % | 3.638 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-986796474-2pq2x | gttm | 14.304 | 4.6 % | 0.836 | 58.4 |
| api-986796474-48nmt | t1mv | 15.504 | 4.9 % | 0.868 | 56 |
| api-986796474-599m2 | 3nh9 | 14.746 | 4.7 % | 0.811 | 55 |
| api-986796474-7zxlc | t1mv | 15.495 | 4.9 % | 0.887 | 57.3 |
| api-986796474-999v5 | vk9q | 15.232 | 4.9 % | 0.904 | 59.4 |
| api-986796474-9mj4v | t1mv | 15.079 | 4.8 % | 0.862 | 57.2 |
| api-986796474-bx866 | vk9q | 14.895 | 4.8 % | 0.898 | 60.3 |
| api-986796474-dsbl2 | vk9q | 14.664 | 4.7 % | 0.934 | 63.7 |
| api-986796474-fjqwt | 3nh9 | 15.668 | 5.0 % | 0.898 | 57.3 |
| api-986796474-fp4qn | qbl3 | 15.118 | 4.8 % | 0.869 | 57.5 |
| api-986796474-fsv98 | qbl3 | 15.247 | 4.9 % | 0.87 | 57 |
| api-986796474-hwb2l | n2dg | 15.148 | 4.8 % | 0.828 | 54.7 |
| api-986796474-j8vj2 | t1mv | 15.502 | 4.9 % | 0.856 | 55.2 |
| api-986796474-jdksl | gttm | 15.351 | 4.9 % | 0.829 | 54 |
| api-986796474-ktgmb | 3nh9 | 14.563 | 4.6 % | 0.87 | 59.8 |
| api-986796474-ls6gf | 3nh9 | 13.902 | 4.4 % | 0.853 | 61.3 |
| api-986796474-mtbc7 | qbl3 | 14.517 | 4.6 % | 0.834 | 57.4 |
| api-986796474-qvtd6 | vk9q | 13.45 | 4.3 % | 0.902 | 67 |
| api-986796474-rh8zf | qbl3 | 14.583 | 4.7 % | 0.806 | 55.3 |
| api-986796474-xczh4 | n2dg | 15.401 | 4.9 % | 0.819 | 53.2 |
| api-986796474-zchxt | gttm | 15.33 | 4.9 % | 0.84 | 54.8 |
