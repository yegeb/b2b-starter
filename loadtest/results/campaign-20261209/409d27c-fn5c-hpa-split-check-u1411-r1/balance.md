# Balance of 409d27c-fn5c-hpa-split-check-u1411-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 5 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-868 (868 users)

Window 2026-12-09T15:58:38.968Z to 2026-12-09T16:02:03.968Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 77.5 % | allocatable CPU |
| node qbl3 | 75.0 % | allocatable CPU |
| node bqkg | 73.5 % | allocatable CPU |
| node vk9q | 70.3 % | allocatable CPU |
| node n2dg | 69.1 % | allocatable CPU |
| PostgreSQL VM | 57.9 % | vCPU |
| Redis VM | 42.9 % | reserved vCPU |
| generator VM | 40.9 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 73.5 % | 2.882 | 3.92 | 21.9 % | 2.693 | 4 api |
| gttm | 77.5 % | 3.038 | 3.92 | 26.1 % | 2.811 | 3 api, 1 storefront, 1 worker |
| n2dg | 69.1 % | 2.71 | 3.92 | 24.6 % | 2.551 | 3 api, 1 storefront |
| qbl3 | 75.0 % | 2.942 | 3.92 | 21.4 % | 2.779 | 4 api |
| vk9q | 70.3 % | 2.757 | 3.92 | 20.8 % | 2.554 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2v9qz | bqkg | 12.743 | 5.6 % | 0.654 | 51.3 |
| api-845d479c8c-5hz6h | vk9q | 13.075 | 5.7 % | 0.658 | 50.3 |
| api-845d479c8c-622xk | bqkg | 11.748 | 5.2 % | 0.667 | 56.8 |
| api-845d479c8c-6tc7m | bqkg | 13.21 | 5.8 % | 0.718 | 54.4 |
| api-845d479c8c-8sjdr | vk9q | 13.491 | 5.9 % | 0.639 | 47.4 |
| api-845d479c8c-9cxnp | n2dg | 11.624 | 5.1 % | 0.662 | 56.9 |
| api-845d479c8c-b2plr | gttm | 12.697 | 5.6 % | 0.689 | 54.3 |
| api-845d479c8c-dg5vp | vk9q | 12.906 | 5.7 % | 0.633 | 49.1 |
| api-845d479c8c-dntgw | qbl3 | 13.758 | 6.0 % | 0.738 | 53.6 |
| api-845d479c8c-f65lg | n2dg | 12.212 | 5.4 % | 0.71 | 58.2 |
| api-845d479c8c-gsf6s | gttm | 12.41 | 5.5 % | 0.71 | 57.2 |
| api-845d479c8c-k9vrm | n2dg | 11.752 | 5.2 % | 0.681 | 57.9 |
| api-845d479c8c-krlzt | qbl3 | 13.128 | 5.8 % | 0.699 | 53.3 |
| api-845d479c8c-msmfp | qbl3 | 12.73 | 5.6 % | 0.683 | 53.7 |
| api-845d479c8c-sbc8m | bqkg | 13.292 | 5.8 % | 0.654 | 49.2 |
| api-845d479c8c-shlp6 | qbl3 | 12.108 | 5.3 % | 0.659 | 54.4 |
| api-845d479c8c-v6hdh | vk9q | 11.76 | 5.2 % | 0.624 | 53.1 |
| api-845d479c8c-xlg5h | gttm | 13.099 | 5.8 % | 0.677 | 51.7 |

## step-1085 (1085 users)

Window 2026-12-09T16:03:17.968Z to 2026-12-09T16:07:03.968Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 88.2 % | allocatable CPU |
| node qbl3 | 86.4 % | allocatable CPU |
| node bqkg | 86.1 % | allocatable CPU |
| node n2dg | 84.7 % | allocatable CPU |
| node vk9q | 84.1 % | allocatable CPU |
| PostgreSQL VM | 67.3 % | vCPU |
| generator VM | 46.9 % | vCPU |
| Redis VM | 40.5 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 86.1 % | 3.375 | 3.92 | 22.8 % | 3.15 | 4 api |
| gttm | 88.2 % | 3.459 | 3.92 | 27.3 % | 3.409 | 3 api, 1 storefront, 1 worker |
| n2dg | 84.7 % | 3.32 | 3.92 | 25.7 % | 3.081 | 3 api, 1 storefront |
| qbl3 | 86.4 % | 3.386 | 3.92 | 22.6 % | 3.185 | 4 api |
| vk9q | 84.1 % | 3.297 | 3.92 | 21.9 % | 3.091 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2v9qz | bqkg | 15.537 | 5.8 % | 0.784 | 50.4 |
| api-845d479c8c-5hz6h | vk9q | 15.166 | 5.7 % | 0.794 | 52.3 |
| api-845d479c8c-622xk | bqkg | 16.26 | 6.0 % | 0.821 | 50.5 |
| api-845d479c8c-6tc7m | bqkg | 15.05 | 5.6 % | 0.79 | 52.5 |
| api-845d479c8c-8sjdr | vk9q | 14.742 | 5.5 % | 0.74 | 50.2 |
| api-845d479c8c-9cxnp | n2dg | 14.947 | 5.6 % | 0.837 | 56 |
| api-845d479c8c-b2plr | gttm | 15.029 | 5.6 % | 0.82 | 54.6 |
| api-845d479c8c-dg5vp | vk9q | 14.973 | 5.6 % | 0.775 | 51.7 |
| api-845d479c8c-dntgw | qbl3 | 14.476 | 5.4 % | 0.824 | 56.9 |
| api-845d479c8c-f65lg | n2dg | 15.555 | 5.8 % | 0.837 | 53.8 |
| api-845d479c8c-gsf6s | gttm | 15.001 | 5.6 % | 0.854 | 56.9 |
| api-845d479c8c-k9vrm | n2dg | 14.909 | 5.5 % | 0.812 | 54.5 |
| api-845d479c8c-krlzt | qbl3 | 13.671 | 5.1 % | 0.784 | 57.3 |
| api-845d479c8c-msmfp | qbl3 | 14.068 | 5.2 % | 0.782 | 55.6 |
| api-845d479c8c-sbc8m | bqkg | 13.892 | 5.2 % | 0.756 | 54.4 |
| api-845d479c8c-shlp6 | qbl3 | 14.974 | 5.6 % | 0.796 | 53.1 |
| api-845d479c8c-v6hdh | vk9q | 15.211 | 5.7 % | 0.783 | 51.4 |
| api-845d479c8c-xlg5h | gttm | 15.132 | 5.6 % | 0.827 | 54.7 |

## step-1194 (1194 users)

Window 2026-12-09T16:08:03.968Z to 2026-12-09T16:12:03.968Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 95.5 % | allocatable CPU |
| node qbl3 | 93.7 % | allocatable CPU |
| node vk9q | 91.0 % | allocatable CPU |
| node n2dg | 88.6 % | allocatable CPU |
| node bqkg | 87.0 % | allocatable CPU |
| PostgreSQL VM | 72.1 % | vCPU |
| generator VM | 47.7 % | vCPU |
| Redis VM | 40.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 87.0 % | 3.411 | 3.92 | 23.5 % | 3.443 | 4 api |
| gttm | 95.5 % | 3.744 | 3.92 | 27.9 % | 3.385 | 3 api, 1 storefront, 1 worker |
| n2dg | 88.6 % | 3.472 | 3.92 | 26.2 % | 3.269 | 3 api, 1 storefront |
| qbl3 | 93.7 % | 3.674 | 3.92 | 23.2 % | 3.451 | 4 api |
| vk9q | 91.0 % | 3.567 | 3.92 | 22.6 % | 3.309 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2v9qz | bqkg | 15.548 | 5.4 % | 0.829 | 53.3 |
| api-845d479c8c-5hz6h | vk9q | 16.352 | 5.7 % | 0.833 | 51 |
| api-845d479c8c-622xk | bqkg | 15.541 | 5.4 % | 0.838 | 53.9 |
| api-845d479c8c-6tc7m | bqkg | 16.784 | 5.9 % | 0.879 | 52.4 |
| api-845d479c8c-8sjdr | vk9q | 15.291 | 5.3 % | 0.802 | 52.5 |
| api-845d479c8c-9cxnp | n2dg | 16.212 | 5.7 % | 0.909 | 56.1 |
| api-845d479c8c-b2plr | gttm | 15.146 | 5.3 % | 0.776 | 51.2 |
| api-845d479c8c-dg5vp | vk9q | 16.337 | 5.7 % | 0.826 | 50.6 |
| api-845d479c8c-dntgw | qbl3 | 17.374 | 6.1 % | 0.891 | 51.3 |
| api-845d479c8c-f65lg | n2dg | 14.551 | 5.1 % | 0.888 | 61 |
| api-845d479c8c-gsf6s | gttm | 16.363 | 5.7 % | 0.849 | 51.9 |
| api-845d479c8c-k9vrm | n2dg | 15.679 | 5.5 % | 0.834 | 53.2 |
| api-845d479c8c-krlzt | qbl3 | 15.678 | 5.5 % | 0.839 | 53.5 |
| api-845d479c8c-msmfp | qbl3 | 15.756 | 5.5 % | 0.864 | 54.8 |
| api-845d479c8c-sbc8m | bqkg | 15.774 | 5.5 % | 0.898 | 56.9 |
| api-845d479c8c-shlp6 | qbl3 | 15.324 | 5.4 % | 0.857 | 56 |
| api-845d479c8c-v6hdh | vk9q | 15.778 | 5.5 % | 0.847 | 53.7 |
| api-845d479c8c-xlg5h | gttm | 16.234 | 5.7 % | 0.82 | 50.5 |

## step-1302 (1302 users)

Window 2026-12-09T16:13:03.968Z to 2026-12-09T16:17:03.968Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 64.0 % | allocatable CPU |
| node bqkg | 59.8 % | allocatable CPU |
| node vk9q | 58.9 % | allocatable CPU |
| node qbl3 | 58.4 % | allocatable CPU |
| PostgreSQL VM | 56.6 % | vCPU |
| node n2dg | 55.1 % | allocatable CPU |
| generator VM | 37.9 % | vCPU |
| Redis VM | 24.4 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| bqkg | 59.8 % | 2.343 | 3.92 | 20.7 % | 2.122 | 4 api |
| gttm | 64.0 % | 2.507 | 3.92 | 25.3 % | 2.293 | 3 api, 1 storefront, 1 worker |
| n2dg | 55.1 % | 2.158 | 3.92 | 24.4 % | 1.951 | 3 api, 1 storefront |
| qbl3 | 58.4 % | 2.291 | 3.92 | 21.6 % | 2.117 | 4 api |
| vk9q | 58.9 % | 2.309 | 3.92 | 21.2 % | 2.075 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2v9qz | bqkg | 9.195 | 5.7 % | 0.507 | 55.1 |
| api-845d479c8c-5hz6h | vk9q | 9.411 | 5.8 % | 0.494 | 52.5 |
| api-845d479c8c-622xk | bqkg | 8.639 | 5.4 % | 0.524 | 60.7 |
| api-845d479c8c-6tc7m | bqkg | 8.81 | 5.5 % | 0.543 | 61.7 |
| api-845d479c8c-8sjdr | vk9q | 8.907 | 5.5 % | 0.514 | 57.7 |
| api-845d479c8c-9cxnp | n2dg | 8.43 | 5.2 % | 0.476 | 56.4 |
| api-845d479c8c-b2plr | gttm | 8.376 | 5.2 % | 0.537 | 64.1 |
| api-845d479c8c-dg5vp | vk9q | 8.723 | 5.4 % | 0.518 | 59.4 |
| api-845d479c8c-dntgw | qbl3 | 9.483 | 5.9 % | 0.534 | 56.3 |
| api-845d479c8c-f65lg | n2dg | 9.606 | 6.0 % | 0.561 | 58.4 |
| api-845d479c8c-gsf6s | gttm | 9.445 | 5.9 % | 0.58 | 61.4 |
| api-845d479c8c-k9vrm | n2dg | 8.349 | 5.2 % | 0.496 | 59.4 |
| api-845d479c8c-krlzt | qbl3 | 9.072 | 5.6 % | 0.526 | 58 |
| api-845d479c8c-msmfp | qbl3 | 9.283 | 5.8 % | 0.512 | 55.1 |
| api-845d479c8c-sbc8m | bqkg | 8.678 | 5.4 % | 0.548 | 63.1 |
| api-845d479c8c-shlp6 | qbl3 | 8.962 | 5.6 % | 0.545 | 60.8 |
| api-845d479c8c-v6hdh | vk9q | 8.718 | 5.4 % | 0.548 | 62.9 |
| api-845d479c8c-xlg5h | gttm | 8.849 | 5.5 % | 0.53 | 59.8 |
