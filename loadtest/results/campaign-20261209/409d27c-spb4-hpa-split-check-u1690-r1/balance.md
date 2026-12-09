# Balance of 409d27c-spb4-hpa-split-check-u1690-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-1040 (1040 users)

Window 2026-12-09T04:15:28.795Z to 2026-12-09T04:19:28.795Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node 94z9 | 84.3 % | allocatable CPU |
| node g6bt | 80.4 % | allocatable CPU |
| node 42fg | 79.4 % | allocatable CPU |
| node g47v | 72.6 % | allocatable CPU |
| PostgreSQL VM | 68.4 % | vCPU |
| node 847n | 61.3 % | allocatable CPU |
| node bfh9 | 53.6 % | allocatable CPU |
| generator VM | 47.3 % | vCPU |
| Redis VM | 35.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 42fg | 79.4 % | 3.113 | 3.92 | 21.1 % | 2.985 | 4 api |
| 847n | 61.3 % | 2.402 | 3.92 | 17.8 % | 2.209 | 3 api |
| 94z9 | 84.3 % | 3.307 | 3.92 | 25.2 % | 3.049 | 3 api, 1 storefront, 1 worker |
| bfh9 | 53.6 % | 2.102 | 3.92 | 18.0 % | 2.028 | 3 api |
| g47v | 72.6 % | 2.845 | 3.92 | 23.3 % | 2.689 | 3 api, 1 storefront |
| g6bt | 80.4 % | 3.151 | 3.92 | 21.5 % | 2.966 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6575895dd9-475pr | g47v | 13.352 | 5.0 % | 0.718 | 53.8 |
| api-6575895dd9-49rsx | bfh9 | 13.819 | 5.1 % | 0.676 | 48.9 |
| api-6575895dd9-4ctv7 | g47v | 13.706 | 5.1 % | 0.721 | 52.6 |
| api-6575895dd9-5bqrn | 42fg | 13.481 | 5.0 % | 0.732 | 54.3 |
| api-6575895dd9-6nc8l | 42fg | 13.841 | 5.1 % | 0.751 | 54.2 |
| api-6575895dd9-8c2z2 | bfh9 | 13.661 | 5.1 % | 0.687 | 50.3 |
| api-6575895dd9-bqdt6 | 94z9 | 12.808 | 4.8 % | 0.742 | 57.9 |
| api-6575895dd9-c87sp | bfh9 | 12.993 | 4.8 % | 0.665 | 51.2 |
| api-6575895dd9-d4kjf | g6bt | 13.02 | 4.8 % | 0.747 | 57.4 |
| api-6575895dd9-dqx4z | 847n | 13.818 | 5.1 % | 0.727 | 52.6 |
| api-6575895dd9-fpdrq | g6bt | 14.452 | 5.4 % | 0.755 | 52.3 |
| api-6575895dd9-kbmpm | 847n | 13.505 | 5.0 % | 0.735 | 54.4 |
| api-6575895dd9-lbwdw | g6bt | 13.749 | 5.1 % | 0.731 | 53.2 |
| api-6575895dd9-p9hmz | 42fg | 12.367 | 4.6 % | 0.732 | 59.2 |
| api-6575895dd9-rqr9b | 42fg | 14.089 | 5.2 % | 0.772 | 54.8 |
| api-6575895dd9-rtcjq | 94z9 | 12.933 | 4.8 % | 0.727 | 56.2 |
| api-6575895dd9-x2xkw | 94z9 | 12.847 | 4.8 % | 0.734 | 57.1 |
| api-6575895dd9-xqfk4 | 847n | 14.621 | 5.4 % | 0.747 | 51.1 |
| api-6575895dd9-zffv4 | g47v | 12.697 | 4.7 % | 0.69 | 54.3 |
| api-6575895dd9-zkv2w | g6bt | 13.562 | 5.0 % | 0.733 | 54.1 |

## step-1300 (1300 users)

Window 2026-12-09T04:20:28.795Z to 2026-12-09T04:24:28.795Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node 94z9 | 97.9 % | allocatable CPU |
| node g6bt | 94.2 % | allocatable CPU |
| node 42fg | 90.4 % | allocatable CPU |
| node g47v | 86.2 % | allocatable CPU |
| PostgreSQL VM | 80.2 % | vCPU |
| node bfh9 | 66.0 % | allocatable CPU |
| node 847n | 63.8 % | allocatable CPU |
| generator VM | 51.3 % | vCPU |
| Redis VM | 38.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 42fg | 90.4 % | 3.544 | 3.92 | 22.5 % | 3.299 | 4 api |
| 847n | 63.8 % | 2.502 | 3.92 | 19.0 % | 2.447 | 3 api |
| 94z9 | 97.9 % | 3.837 | 3.92 | 26.4 % | 3.624 | 3 api, 1 storefront, 1 worker |
| bfh9 | 66.0 % | 2.588 | 3.92 | 19.1 % | 2.421 | 3 api |
| g47v | 86.2 % | 3.38 | 3.92 | 24.6 % | 3.181 | 3 api, 1 storefront |
| g6bt | 94.2 % | 3.693 | 3.92 | 22.7 % | 3.472 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6575895dd9-475pr | g47v | 16.479 | 5.3 % | 0.879 | 53.3 |
| api-6575895dd9-49rsx | bfh9 | 16.028 | 5.1 % | 0.794 | 49.6 |
| api-6575895dd9-4ctv7 | g47v | 15.576 | 5.0 % | 0.863 | 55.4 |
| api-6575895dd9-5bqrn | 42fg | 15.193 | 4.9 % | 0.837 | 55.1 |
| api-6575895dd9-6nc8l | 42fg | 15.001 | 4.8 % | 0.827 | 55.1 |
| api-6575895dd9-8c2z2 | bfh9 | 15.999 | 5.1 % | 0.82 | 51.3 |
| api-6575895dd9-bqdt6 | 94z9 | 14.919 | 4.8 % | 0.867 | 58.1 |
| api-6575895dd9-c87sp | bfh9 | 15.679 | 5.0 % | 0.806 | 51.4 |
| api-6575895dd9-d4kjf | g6bt | 15.197 | 4.9 % | 0.851 | 56 |
| api-6575895dd9-dqx4z | 847n | 14.854 | 4.8 % | 0.802 | 54 |
| api-6575895dd9-fpdrq | g6bt | 16.365 | 5.2 % | 0.868 | 53 |
| api-6575895dd9-kbmpm | 847n | 15.116 | 4.8 % | 0.801 | 53 |
| api-6575895dd9-lbwdw | g6bt | 15.371 | 4.9 % | 0.896 | 58.3 |
| api-6575895dd9-p9hmz | 42fg | 15.602 | 5.0 % | 0.829 | 53.1 |
| api-6575895dd9-rqr9b | 42fg | 15.686 | 5.0 % | 0.807 | 51.4 |
| api-6575895dd9-rtcjq | 94z9 | 15.65 | 5.0 % | 0.884 | 56.5 |
| api-6575895dd9-x2xkw | 94z9 | 15.423 | 4.9 % | 0.868 | 56.3 |
| api-6575895dd9-xqfk4 | 847n | 16.099 | 5.2 % | 0.844 | 52.4 |
| api-6575895dd9-zffv4 | g47v | 16.313 | 5.2 % | 0.817 | 50.1 |
| api-6575895dd9-zkv2w | g6bt | 15.806 | 5.1 % | 0.858 | 54.3 |

## step-1431 (1431 users)

Window 2026-12-09T04:25:28.795Z to 2026-12-09T04:29:28.795Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node 94z9 | 100.0 % | allocatable CPU |
| node 42fg | 98.1 % | allocatable CPU |
| node g6bt | 96.5 % | allocatable CPU |
| node g47v | 89.6 % | allocatable CPU |
| PostgreSQL VM | 86.0 % | vCPU |
| node 847n | 72.8 % | allocatable CPU |
| node bfh9 | 69.3 % | allocatable CPU |
| generator VM | 52.1 % | vCPU |
| Redis VM | 39.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 42fg | 98.1 % | 3.844 | 3.92 | 23.0 % | 3.626 | 4 api |
| 847n | 72.8 % | 2.855 | 3.92 | 19.3 % | 2.668 | 3 api |
| 94z9 | 100.0 % | 3.92 | 3.92 | 27.2 % | 3.702 | 3 api, 1 storefront, 1 worker |
| bfh9 | 69.3 % | 2.716 | 3.92 | 19.6 % | 2.498 | 3 api |
| g47v | 89.6 % | 3.511 | 3.92 | 25.3 % | 3.302 | 3 api, 1 storefront |
| g6bt | 96.5 % | 3.784 | 3.92 | 23.3 % | 3.497 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6575895dd9-475pr | g47v | 16.901 | 5.2 % | 0.897 | 53.1 |
| api-6575895dd9-49rsx | bfh9 | 16.895 | 5.2 % | 0.828 | 49 |
| api-6575895dd9-4ctv7 | g47v | 16.766 | 5.1 % | 0.879 | 52.5 |
| api-6575895dd9-5bqrn | 42fg | 15.67 | 4.8 % | 0.92 | 58.7 |
| api-6575895dd9-6nc8l | 42fg | 15.977 | 4.9 % | 0.919 | 57.5 |
| api-6575895dd9-8c2z2 | bfh9 | 16.686 | 5.1 % | 0.826 | 49.5 |
| api-6575895dd9-bqdt6 | 94z9 | 16.473 | 5.0 % | 0.886 | 53.8 |
| api-6575895dd9-c87sp | bfh9 | 16.628 | 5.1 % | 0.843 | 50.7 |
| api-6575895dd9-d4kjf | g6bt | 16.052 | 4.9 % | 0.869 | 54.2 |
| api-6575895dd9-dqx4z | 847n | 15.574 | 4.8 % | 0.86 | 55.2 |
| api-6575895dd9-fpdrq | g6bt | 16.604 | 5.1 % | 0.88 | 53 |
| api-6575895dd9-kbmpm | 847n | 16.249 | 5.0 % | 0.885 | 54.5 |
| api-6575895dd9-lbwdw | g6bt | 16.046 | 4.9 % | 0.867 | 54 |
| api-6575895dd9-p9hmz | 42fg | 15.006 | 4.6 % | 0.867 | 57.7 |
| api-6575895dd9-rqr9b | 42fg | 15.906 | 4.9 % | 0.921 | 57.9 |
| api-6575895dd9-rtcjq | 94z9 | 15.913 | 4.9 % | 0.912 | 57.3 |
| api-6575895dd9-x2xkw | 94z9 | 15.768 | 4.8 % | 0.889 | 56.4 |
| api-6575895dd9-xqfk4 | 847n | 18.291 | 5.6 % | 0.923 | 50.5 |
| api-6575895dd9-zffv4 | g47v | 17.481 | 5.3 % | 0.86 | 49.2 |
| api-6575895dd9-zkv2w | g6bt | 16.032 | 4.9 % | 0.881 | 55 |

## step-1560 (1560 users)

Window 2026-12-09T04:30:28.795Z to 2026-12-09T04:34:28.795Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node 94z9 | 101.0 % | allocatable CPU |
| node 42fg | 100.4 % | allocatable CPU |
| node g6bt | 99.0 % | allocatable CPU |
| node g47v | 86.0 % | allocatable CPU |
| PostgreSQL VM | 85.4 % | vCPU |
| node 847n | 75.6 % | allocatable CPU |
| node bfh9 | 67.9 % | allocatable CPU |
| generator VM | 54.3 % | vCPU |
| Redis VM | 39.9 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 42fg | 100.4 % | 3.935 | 3.92 | 23.3 % | 3.656 | 4 api |
| 847n | 75.6 % | 2.963 | 3.92 | 19.7 % | 2.796 | 3 api |
| 94z9 | 101.0 % | 3.958 | 3.92 | 27.7 % | 3.757 | 3 api, 1 storefront, 1 worker |
| bfh9 | 67.9 % | 2.662 | 3.92 | 19.9 % | 2.451 | 3 api |
| g47v | 86.0 % | 3.372 | 3.92 | 25.8 % | 3.213 | 3 api, 1 storefront |
| g6bt | 99.0 % | 3.882 | 3.92 | 23.8 % | 3.745 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6575895dd9-475pr | g47v | 16.626 | 5.1 % | 0.854 | 51.4 |
| api-6575895dd9-49rsx | bfh9 | 16.622 | 5.1 % | 0.834 | 50.2 |
| api-6575895dd9-4ctv7 | g47v | 16.854 | 5.1 % | 0.86 | 51 |
| api-6575895dd9-5bqrn | 42fg | 15.428 | 4.7 % | 0.926 | 60 |
| api-6575895dd9-6nc8l | 42fg | 16.05 | 4.9 % | 0.886 | 55.2 |
| api-6575895dd9-8c2z2 | bfh9 | 16.048 | 4.9 % | 0.802 | 50 |
| api-6575895dd9-bqdt6 | 94z9 | 16.163 | 4.9 % | 0.911 | 56.4 |
| api-6575895dd9-c87sp | bfh9 | 16.243 | 5.0 % | 0.814 | 50.1 |
| api-6575895dd9-d4kjf | g6bt | 16.389 | 5.0 % | 0.935 | 57.1 |
| api-6575895dd9-dqx4z | 847n | 17.082 | 5.2 % | 0.953 | 55.8 |
| api-6575895dd9-fpdrq | g6bt | 16.042 | 4.9 % | 0.942 | 58.7 |
| api-6575895dd9-kbmpm | 847n | 15.97 | 4.9 % | 0.88 | 55.1 |
| api-6575895dd9-lbwdw | g6bt | 16.623 | 5.1 % | 0.921 | 55.4 |
| api-6575895dd9-p9hmz | 42fg | 16.549 | 5.0 % | 0.921 | 55.7 |
| api-6575895dd9-rqr9b | 42fg | 16.091 | 4.9 % | 0.923 | 57.4 |
| api-6575895dd9-rtcjq | 94z9 | 16.19 | 4.9 % | 0.915 | 56.5 |
| api-6575895dd9-x2xkw | 94z9 | 16.284 | 5.0 % | 0.911 | 55.9 |
| api-6575895dd9-xqfk4 | 847n | 18.032 | 5.5 % | 0.963 | 53.4 |
| api-6575895dd9-zffv4 | g47v | 16.714 | 5.1 % | 0.847 | 50.7 |
| api-6575895dd9-zkv2w | g6bt | 16.263 | 5.0 % | 0.946 | 58.2 |
