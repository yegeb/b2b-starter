# Balance of d7896c1-fsovb-hpa-overload-u1800-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-600 (600 users)

Window 2026-12-08T16:20:57.843Z to 2026-12-08T16:24:57.843Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node htxb | 84.4 % | allocatable CPU |
| node rvpt | 78.3 % | allocatable CPU |
| node qkl6 | 69.3 % | allocatable CPU |
| node q8r5 | 61.5 % | allocatable CPU |
| PostgreSQL VM | 48.2 % | vCPU |
| Redis VM | 39.1 % | reserved vCPU |
| generator VM | 32.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| htxb | 84.4 % | 3.283 | 3.92 | 19.8 % | 3.11 | 4 api |
| q8r5 | 61.5 % | 2.41 | 3.92 | 17.9 % | 2.215 | 3 api |
| qkl6 | 69.3 % | 2.717 | 3.92 | 22.8 % | 2.501 | 3 api, 1 storefront |
| rvpt | 78.3 % | 3.07 | 3.92 | 22.2 % | 2.856 | 3 api, 1 storefront, 1 worker |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7db544969d-77vhv | q8r5 | 11.798 | 7.5 % | 0.715 | 60.6 |
| api-7db544969d-7w7dd | htxb | 11.916 | 7.6 % | 0.765 | 64.2 |
| api-7db544969d-8dlm2 | q8r5 | 12.409 | 7.9 % | 0.756 | 60.9 |
| api-7db544969d-bxjxs | htxb | 11.598 | 7.4 % | 0.762 | 65.7 |
| api-7db544969d-kf7xq | rvpt | 12.116 | 7.7 % | 0.731 | 60.4 |
| api-7db544969d-kvfw4 | htxb | 12.693 | 8.1 % | 0.809 | 63.7 |
| api-7db544969d-lktbj | rvpt | 11.805 | 7.5 % | 0.701 | 59.3 |
| api-7db544969d-mz86d | rvpt | 12.24 | 7.8 % | 0.748 | 61.1 |
| api-7db544969d-pvgmh | qkl6 | 12.126 | 7.7 % | 0.764 | 63 |
| api-7db544969d-scf95 | q8r5 | 12.454 | 7.9 % | 0.745 | 59.8 |
| api-7db544969d-trxx5 | htxb | 11.18 | 7.1 % | 0.774 | 69.2 |
| api-7db544969d-xxjk2 | qkl6 | 12.299 | 7.8 % | 0.721 | 58.6 |
| api-7db544969d-z6pz7 | qkl6 | 12.146 | 7.8 % | 0.698 | 57.5 |

## step-1800 (1800 users)

Window 2026-12-08T16:25:57.843Z to 2026-12-08T16:29:57.843Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node htxb | 95.6 % | allocatable CPU |
| node rvpt | 92.6 % | allocatable CPU |
| node qkl6 | 86.9 % | allocatable CPU |
| node q8r5 | 81.4 % | allocatable CPU |
| generator VM | 56.7 % | vCPU |
| PostgreSQL VM | 54.3 % | vCPU |
| Redis VM | 37.4 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| htxb | 95.6 % | 3.747 | 3.92 | 20.4 % | 3.475 | 4 api |
| q8r5 | 81.4 % | 3.189 | 3.92 | 18.2 % | 2.937 | 3 api |
| qkl6 | 86.9 % | 3.406 | 3.92 | 23.5 % | 3.145 | 3 api, 1 storefront |
| rvpt | 92.6 % | 3.631 | 3.92 | 23.6 % | 3.399 | 3 api, 1 storefront, 1 worker |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7db544969d-77vhv | q8r5 | 15.346 | 8.5 % | 0.951 | 62 |
| api-7db544969d-7w7dd | htxb | 12.235 | 6.8 % | 0.855 | 69.9 |
| api-7db544969d-8dlm2 | q8r5 | 15.036 | 8.3 % | 0.975 | 64.9 |
| api-7db544969d-bxjxs | htxb | 12.395 | 6.8 % | 0.869 | 70.1 |
| api-7db544969d-kf7xq | rvpt | 13.995 | 7.7 % | 0.908 | 64.9 |
| api-7db544969d-kvfw4 | htxb | 12.445 | 6.9 % | 0.862 | 69.3 |
| api-7db544969d-lktbj | rvpt | 14.934 | 8.2 % | 0.853 | 57.1 |
| api-7db544969d-mz86d | rvpt | 13.499 | 7.5 % | 0.877 | 65 |
| api-7db544969d-pvgmh | qkl6 | 14.196 | 7.8 % | 0.895 | 63 |
| api-7db544969d-scf95 | q8r5 | 15.037 | 8.3 % | 1.011 | 67.2 |
| api-7db544969d-trxx5 | htxb | 12.265 | 6.8 % | 0.889 | 72.5 |
| api-7db544969d-xxjk2 | qkl6 | 14.828 | 8.2 % | 0.876 | 59.1 |
| api-7db544969d-z6pz7 | qkl6 | 14.982 | 8.3 % | 0.962 | 64.2 |

## recovery (600 users)

Window 2026-12-08T16:29:57.843Z to 2026-12-08T16:35:57.843Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node htxb | 97.0 % | allocatable CPU |
| node rvpt | 91.0 % | allocatable CPU |
| node qkl6 | 82.9 % | allocatable CPU |
| node q8r5 | 76.6 % | allocatable CPU |
| PostgreSQL VM | 58.7 % | vCPU |
| Redis VM | 42.4 % | reserved vCPU |
| generator VM | 41.0 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| htxb | 97.0 % | 3.801 | 3.92 | 21.9 % | 3.587 | 4 api |
| q8r5 | 76.6 % | 3.004 | 3.92 | 19.2 % | 2.815 | 3 api |
| qkl6 | 82.9 % | 3.248 | 3.92 | 25.6 % | 3.047 | 3 api, 1 storefront |
| rvpt | 91.0 % | 3.567 | 3.92 | 26.4 % | 3.353 | 3 api, 1 storefront, 1 worker |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7db544969d-77vhv | q8r5 | 14.755 | 8.1 % | 0.945 | 64 |
| api-7db544969d-7w7dd | htxb | 13.38 | 7.3 % | 0.914 | 68.3 |
| api-7db544969d-8dlm2 | q8r5 | 14.19 | 7.8 % | 0.926 | 65.3 |
| api-7db544969d-bxjxs | htxb | 13.374 | 7.3 % | 0.885 | 66.2 |
| api-7db544969d-kf7xq | rvpt | 14.248 | 7.8 % | 0.853 | 59.8 |
| api-7db544969d-kvfw4 | htxb | 13.354 | 7.3 % | 0.917 | 68.7 |
| api-7db544969d-lktbj | rvpt | 13.554 | 7.4 % | 0.845 | 62.4 |
| api-7db544969d-mz86d | rvpt | 14.847 | 8.1 % | 0.852 | 57.4 |
| api-7db544969d-pvgmh | qkl6 | 13.628 | 7.4 % | 0.865 | 63.4 |
| api-7db544969d-scf95 | q8r5 | 14.684 | 8.0 % | 0.944 | 64.3 |
| api-7db544969d-trxx5 | htxb | 13.698 | 7.5 % | 0.871 | 63.6 |
| api-7db544969d-xxjk2 | qkl6 | 14.389 | 7.9 % | 0.89 | 61.8 |
| api-7db544969d-z6pz7 | qkl6 | 15.027 | 8.2 % | 0.899 | 59.8 |
