# Balance of 409d27c-fn5b-hpa-split-check-u1131-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 4 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-696 (696 users)

Window 2026-12-09T14:40:12.911Z to 2026-12-09T14:43:49.911Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node qbl3 | 78.9 % | allocatable CPU |
| node gttm | 76.0 % | allocatable CPU |
| node bqkg | 73.9 % | allocatable CPU |
| node n2dg | 69.3 % | allocatable CPU |
| PostgreSQL VM | 43.4 % | vCPU |
| generator VM | 37.7 % | vCPU |
| Redis VM | 32.9 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 73.9 % | 2.896 | 3.92 | 21.6 % | 2.757 | 4 api |
| gttm | 76.0 % | 2.981 | 3.92 | 25.7 % | 2.759 | 3 api, 1 storefront, 1 worker |
| n2dg | 69.3 % | 2.718 | 3.92 | 23.9 % | 2.471 | 3 api, 1 storefront |
| qbl3 | 78.9 % | 3.092 | 3.92 | 21.3 % | 2.879 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-622xk | bqkg | 12.753 | 7.0 % | 0.669 | 52.4 |
| api-845d479c8c-6x5bp | bqkg | 12.019 | 6.6 % | 0.72 | 59.9 |
| api-845d479c8c-7wjpb | gttm | 12.829 | 7.1 % | 0.72 | 56.2 |
| api-845d479c8c-9rs8v | qbl3 | 12.872 | 7.1 % | 0.732 | 56.8 |
| api-845d479c8c-d2967 | qbl3 | 12.589 | 7.0 % | 0.696 | 55.3 |
| api-845d479c8c-drlsn | gttm | 12.504 | 6.9 % | 0.698 | 55.8 |
| api-845d479c8c-f65lg | n2dg | 12.898 | 7.1 % | 0.714 | 55.4 |
| api-845d479c8c-gsf6s | gttm | 13.428 | 7.4 % | 0.708 | 52.7 |
| api-845d479c8c-hpsfn | bqkg | 13.852 | 7.7 % | 0.716 | 51.7 |
| api-845d479c8c-m84lg | n2dg | 13.649 | 7.5 % | 0.705 | 51.6 |
| api-845d479c8c-mpm4p | qbl3 | 12.926 | 7.1 % | 0.743 | 57.5 |
| api-845d479c8c-mv9cw | bqkg | 12.76 | 7.0 % | 0.653 | 51.2 |
| api-845d479c8c-p7k5k | qbl3 | 13.977 | 7.7 % | 0.708 | 50.7 |
| api-845d479c8c-w2j4d | n2dg | 11.974 | 6.6 % | 0.642 | 53.6 |

## step-870 (870 users)

Window 2026-12-09T14:44:54.911Z to 2026-12-09T14:48:49.911Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node qbl3 | 92.2 % | allocatable CPU |
| node gttm | 88.2 % | allocatable CPU |
| node bqkg | 87.1 % | allocatable CPU |
| node n2dg | 81.2 % | allocatable CPU |
| PostgreSQL VM | 52.3 % | vCPU |
| generator VM | 41.8 % | vCPU |
| Redis VM | 34.8 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 87.1 % | 3.413 | 3.92 | 22.4 % | 3.406 | 4 api |
| gttm | 88.2 % | 3.46 | 3.92 | 26.6 % | 3.237 | 3 api, 1 storefront, 1 worker |
| n2dg | 81.2 % | 3.182 | 3.92 | 24.8 % | 3.052 | 3 api, 1 storefront |
| qbl3 | 92.2 % | 3.616 | 3.92 | 22.3 % | 3.443 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-622xk | bqkg | 14.641 | 6.8 % | 0.871 | 59.5 |
| api-845d479c8c-6x5bp | bqkg | 14.41 | 6.7 % | 0.815 | 56.5 |
| api-845d479c8c-7wjpb | gttm | 15.229 | 7.1 % | 0.854 | 56.1 |
| api-845d479c8c-9rs8v | qbl3 | 15.646 | 7.3 % | 0.841 | 53.8 |
| api-845d479c8c-d2967 | qbl3 | 16.428 | 7.7 % | 0.897 | 54.6 |
| api-845d479c8c-drlsn | gttm | 14.707 | 6.9 % | 0.784 | 53.3 |
| api-845d479c8c-f65lg | n2dg | 15.625 | 7.3 % | 0.844 | 54 |
| api-845d479c8c-gsf6s | gttm | 15.98 | 7.5 % | 0.86 | 53.8 |
| api-845d479c8c-hpsfn | bqkg | 15.308 | 7.1 % | 0.905 | 59.1 |
| api-845d479c8c-m84lg | n2dg | 15.031 | 7.0 % | 0.827 | 55 |
| api-845d479c8c-mpm4p | qbl3 | 15.602 | 7.3 % | 0.854 | 54.8 |
| api-845d479c8c-mv9cw | bqkg | 15.304 | 7.1 % | 0.814 | 53.2 |
| api-845d479c8c-p7k5k | qbl3 | 15.026 | 7.0 % | 0.85 | 56.6 |
| api-845d479c8c-w2j4d | n2dg | 15.498 | 7.2 % | 0.909 | 58.7 |

## step-958 (958 users)

Window 2026-12-09T14:49:49.911Z to 2026-12-09T14:53:49.911Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node bqkg | 100.6 % | allocatable CPU |
| node qbl3 | 93.3 % | allocatable CPU |
| node n2dg | 91.8 % | allocatable CPU |
| node gttm | 86.4 % | allocatable CPU |
| PostgreSQL VM | 53.9 % | vCPU |
| generator VM | 42.7 % | vCPU |
| Redis VM | 34.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 100.6 % | 3.944 | 3.92 | 22.9 % | 3.683 | 4 api |
| gttm | 86.4 % | 3.385 | 3.92 | 27.2 % | 3.282 | 3 api, 1 storefront, 1 worker |
| n2dg | 91.8 % | 3.598 | 3.92 | 25.4 % | 3.377 | 3 api, 1 storefront |
| qbl3 | 93.3 % | 3.659 | 3.92 | 22.9 % | 3.397 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-622xk | bqkg | 15.76 | 7.2 % | 0.891 | 56.6 |
| api-845d479c8c-6x5bp | bqkg | 15.198 | 6.9 % | 0.917 | 60.3 |
| api-845d479c8c-7wjpb | gttm | 15.621 | 7.1 % | 0.841 | 53.8 |
| api-845d479c8c-9rs8v | qbl3 | 14.732 | 6.7 % | 0.79 | 53.7 |
| api-845d479c8c-d2967 | qbl3 | 14.974 | 6.8 % | 0.864 | 57.7 |
| api-845d479c8c-drlsn | gttm | 15.081 | 6.9 % | 0.833 | 55.3 |
| api-845d479c8c-f65lg | n2dg | 15.265 | 7.0 % | 0.953 | 62.4 |
| api-845d479c8c-gsf6s | gttm | 15.92 | 7.3 % | 0.854 | 53.6 |
| api-845d479c8c-hpsfn | bqkg | 16.441 | 7.5 % | 0.97 | 59 |
| api-845d479c8c-m84lg | n2dg | 15.429 | 7.0 % | 0.929 | 60.2 |
| api-845d479c8c-mpm4p | qbl3 | 15.639 | 7.1 % | 0.882 | 56.4 |
| api-845d479c8c-mv9cw | bqkg | 16.247 | 7.4 % | 0.905 | 55.7 |
| api-845d479c8c-p7k5k | qbl3 | 16.901 | 7.7 % | 0.86 | 50.9 |
| api-845d479c8c-w2j4d | n2dg | 15.793 | 7.2 % | 0.932 | 59 |

## step-1044 (1044 users)

Window 2026-12-09T14:54:49.911Z to 2026-12-09T14:58:49.911Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node qbl3 | 98.8 % | allocatable CPU |
| node bqkg | 97.3 % | allocatable CPU |
| node n2dg | 95.1 % | allocatable CPU |
| node gttm | 94.4 % | allocatable CPU |
| PostgreSQL VM | 56.5 % | vCPU |
| generator VM | 45.2 % | vCPU |
| Redis VM | 33.5 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 97.3 % | 3.815 | 3.92 | 23.2 % | 3.604 | 4 api |
| gttm | 94.4 % | 3.702 | 3.92 | 27.6 % | 3.441 | 3 api, 1 storefront, 1 worker |
| n2dg | 95.1 % | 3.727 | 3.92 | 25.9 % | 3.49 | 3 api, 1 storefront |
| qbl3 | 98.8 % | 3.873 | 3.92 | 23.3 % | 3.607 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-622xk | bqkg | 15.919 | 7.0 % | 0.929 | 58.3 |
| api-845d479c8c-6x5bp | bqkg | 16.491 | 7.2 % | 0.914 | 55.4 |
| api-845d479c8c-7wjpb | gttm | 16.768 | 7.4 % | 0.915 | 54.6 |
| api-845d479c8c-9rs8v | qbl3 | 15.935 | 7.0 % | 0.894 | 56.1 |
| api-845d479c8c-d2967 | qbl3 | 17.171 | 7.5 % | 0.89 | 51.8 |
| api-845d479c8c-drlsn | gttm | 16.293 | 7.2 % | 0.892 | 54.7 |
| api-845d479c8c-f65lg | n2dg | 15.634 | 6.9 % | 0.995 | 63.7 |
| api-845d479c8c-gsf6s | gttm | 16.53 | 7.3 % | 0.892 | 54 |
| api-845d479c8c-hpsfn | bqkg | 16.796 | 7.4 % | 0.893 | 53.2 |
| api-845d479c8c-m84lg | n2dg | 15.846 | 7.0 % | 0.982 | 62 |
| api-845d479c8c-mpm4p | qbl3 | 16.147 | 7.1 % | 0.902 | 55.9 |
| api-845d479c8c-mv9cw | bqkg | 15.686 | 6.9 % | 0.868 | 55.3 |
| api-845d479c8c-p7k5k | qbl3 | 16.534 | 7.3 % | 0.921 | 55.7 |
| api-845d479c8c-w2j4d | n2dg | 15.85 | 7.0 % | 0.969 | 61.1 |

## step-1131 (1131 users)

Window 2026-12-09T14:59:49.911Z to 2026-12-09T15:03:49.911Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node bqkg | 101.2 % | allocatable CPU |
| node qbl3 | 98.3 % | allocatable CPU |
| node gttm | 98.2 % | allocatable CPU |
| node n2dg | 93.2 % | allocatable CPU |
| PostgreSQL VM | 58.9 % | vCPU |
| generator VM | 42.3 % | vCPU |
| Redis VM | 36.1 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 101.2 % | 3.969 | 3.92 | 23.6 % | 3.686 | 4 api |
| gttm | 98.2 % | 3.851 | 3.92 | 27.9 % | 3.629 | 3 api, 1 storefront, 1 worker |
| n2dg | 93.2 % | 3.653 | 3.92 | 26.3 % | 3.384 | 3 api, 1 storefront |
| qbl3 | 98.3 % | 3.852 | 3.92 | 23.4 % | 3.685 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-622xk | bqkg | 16.448 | 7.0 % | 0.909 | 55.3 |
| api-845d479c8c-6x5bp | bqkg | 16.937 | 7.2 % | 0.924 | 54.5 |
| api-845d479c8c-7wjpb | gttm | 16.929 | 7.2 % | 0.94 | 55.6 |
| api-845d479c8c-9rs8v | qbl3 | 16.896 | 7.2 % | 0.907 | 53.7 |
| api-845d479c8c-d2967 | qbl3 | 16.273 | 6.9 % | 0.894 | 55 |
| api-845d479c8c-drlsn | gttm | 16.528 | 7.0 % | 0.949 | 57.4 |
| api-845d479c8c-f65lg | n2dg | 15.75 | 6.7 % | 0.925 | 58.7 |
| api-845d479c8c-gsf6s | gttm | 17.934 | 7.6 % | 0.921 | 51.4 |
| api-845d479c8c-hpsfn | bqkg | 16.976 | 7.2 % | 0.919 | 54.1 |
| api-845d479c8c-m84lg | n2dg | 16.607 | 7.0 % | 1 | 60.2 |
| api-845d479c8c-mpm4p | qbl3 | 16.401 | 7.0 % | 0.933 | 56.9 |
| api-845d479c8c-mv9cw | bqkg | 17.74 | 7.5 % | 0.934 | 52.6 |
| api-845d479c8c-p7k5k | qbl3 | 16.54 | 7.0 % | 0.95 | 57.5 |
| api-845d479c8c-w2j4d | n2dg | 18.04 | 7.6 % | 0.935 | 51.8 |
