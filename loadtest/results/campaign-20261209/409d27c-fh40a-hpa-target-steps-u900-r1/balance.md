# Balance of 409d27c-fh40a-hpa-target-steps-u900-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-150 (150 users)

Window 2026-12-09T10:55:27.576Z to 2026-12-09T10:59:27.576Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node bqkg | 22.5 % | allocatable CPU |
| node x783 | 19.4 % | allocatable CPU |
| generator VM | 18.9 % | vCPU |
| node gttm | 17.7 % | allocatable CPU |
| node qbl3 | 17.4 % | allocatable CPU |
| node n2dg | 16.9 % | allocatable CPU |
| node 5fmv | 16.6 % | allocatable CPU |
| Redis VM | 13.4 % | reserved vCPU |
| PostgreSQL VM | 10.5 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 16.6 % | 0.653 | 3.92 | 13.9 % | 0.523 | 3 api |
| bqkg | 22.5 % | 0.883 | 3.92 | 15.7 % | 0.744 | 4 api |
| gttm | 17.7 % | 0.692 | 3.92 | 19.4 % | 0.56 | 2 api, 1 api-headroom, 1 storefront, 1 worker |
| n2dg | 16.9 % | 0.664 | 3.92 | 16.6 % | 0.499 | 2 api, 1 api-headroom, 1 storefront |
| qbl3 | 17.4 % | 0.684 | 3.92 | 13.7 % | 0.562 | 3 api |
| x783 | 19.4 % | 0.759 | 3.92 | 13.8 % | 0.602 | 3 api, 1 api-headroom |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-24nfn | bqkg | 2.897 | 6.6 % | 0.195 | 67.3 |
| api-845d479c8c-2vqzp | x783 | 2.408 | 5.5 % | 0.202 | 83.7 |
| api-845d479c8c-5jjrr | n2dg | 2.378 | 5.4 % | 0.19 | 79.8 |
| api-845d479c8c-6k8kd | 5fmv | 2.717 | 6.2 % | 0.155 | 57.2 |
| api-845d479c8c-7zgv8 | qbl3 | 2.477 | 5.6 % | 0.165 | 66.8 |
| api-845d479c8c-gsf6s | gttm | 3.084 | 7.0 % | 0.194 | 63 |
| api-845d479c8c-jh6s5 | bqkg | 2.34 | 5.3 % | 0.177 | 75.6 |
| api-845d479c8c-lc5fx | qbl3 | 2.746 | 6.2 % | 0.214 | 77.9 |
| api-845d479c8c-lgcnl | x783 | 2.569 | 5.8 % | 0.208 | 80.9 |
| api-845d479c8c-qn9vf | gttm | 2.585 | 5.9 % | 0.18 | 69.8 |
| api-845d479c8c-s89cg | bqkg | 2.586 | 5.9 % | 0.182 | 70.2 |
| api-845d479c8c-smqgx | n2dg | 2.209 | 5.0 % | 0.185 | 83.7 |
| api-845d479c8c-tg9v6 | x783 | 2.126 | 4.8 % | 0.193 | 90.8 |
| api-845d479c8c-tqtgs | 5fmv | 3.095 | 7.0 % | 0.191 | 61.6 |
| api-845d479c8c-tqv26 | bqkg | 2.66 | 6.0 % | 0.19 | 71.6 |
| api-845d479c8c-ts9fh | qbl3 | 2.811 | 6.4 % | 0.183 | 65 |
| api-845d479c8c-wxf49 | 5fmv | 2.344 | 5.3 % | 0.178 | 75.8 |

## step-300 (300 users)

Window 2026-12-09T11:00:27.576Z to 2026-12-09T11:04:27.576Z.

| Resource | CPU | Of |
| --- | --- | --- |
| Redis VM | 30.4 % | reserved vCPU |
| node gttm | 29.8 % | allocatable CPU |
| node qbl3 | 28.6 % | allocatable CPU |
| node n2dg | 28.1 % | allocatable CPU |
| node 5fmv | 27.5 % | allocatable CPU |
| node bqkg | 27.2 % | allocatable CPU |
| generator VM | 24.1 % | vCPU |
| node x783 | 23.6 % | allocatable CPU |
| PostgreSQL VM | 19.2 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 27.5 % | 1.078 | 3.92 | 18.0 % | 0.949 | 4 api |
| bqkg | 27.2 % | 1.065 | 3.92 | 18.8 % | 0.943 | 4 api |
| gttm | 29.8 % | 1.17 | 3.92 | 22.8 % | 0.996 | 3 api, 1 storefront, 1 worker |
| n2dg | 28.1 % | 1.1 | 3.92 | 21.0 % | 0.987 | 3 api, 1 storefront |
| qbl3 | 28.6 % | 1.12 | 3.92 | 17.8 % | 0.993 | 4 api |
| x783 | 23.6 % | 0.927 | 3.92 | 15.2 % | 0.775 | 3 api, 1 api-headroom |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-24nfn | bqkg | 3.727 | 4.4 % | 0.214 | 57.4 |
| api-845d479c8c-2vqzp | x783 | 4.019 | 4.8 % | 0.253 | 62.9 |
| api-845d479c8c-5jjrr | n2dg | 4.12 | 4.9 % | 0.251 | 61 |
| api-845d479c8c-6k8kd | 5fmv | 3.681 | 4.3 % | 0.226 | 61.5 |
| api-845d479c8c-7zgv8 | qbl3 | 4.072 | 4.8 % | 0.251 | 61.5 |
| api-845d479c8c-9jgk5 | qbl3 | 3.981 | 4.7 % | 0.253 | 63.6 |
| api-845d479c8c-gsf6s | gttm | 4.549 | 5.4 % | 0.217 | 47.7 |
| api-845d479c8c-gv82x | gttm | 4.017 | 4.8 % | 0.244 | 60.8 |
| api-845d479c8c-jh6s5 | bqkg | 4.353 | 5.2 % | 0.262 | 60.3 |
| api-845d479c8c-lc5fx | qbl3 | 4.206 | 5.0 % | 0.252 | 59.8 |
| api-845d479c8c-lgcnl | x783 | 4.14 | 4.9 % | 0.252 | 61 |
| api-845d479c8c-mlwj7 | 5fmv | 4.024 | 4.8 % | 0.242 | 60.2 |
| api-845d479c8c-nmn8z (part of the window) | x783 | 0.5 | 0.1 % | 0.029 | 57.5 |
| api-845d479c8c-qn9vf | gttm | 4.171 | 4.9 % | 0.228 | 54.7 |
| api-845d479c8c-s89cg | bqkg | 3.879 | 4.6 % | 0.224 | 57.8 |
| api-845d479c8c-smqgx | n2dg | 4.209 | 5.0 % | 0.259 | 61.6 |
| api-845d479c8c-tg9v6 | x783 | 3.646 | 4.3 % | 0.269 | 73.9 |
| api-845d479c8c-tqtgs | 5fmv | 3.829 | 4.5 % | 0.244 | 63.7 |
| api-845d479c8c-tqv26 | bqkg | 4.309 | 5.1 % | 0.243 | 56.3 |
| api-845d479c8c-ts9fh | qbl3 | 3.963 | 4.7 % | 0.238 | 60 |
| api-845d479c8c-wxf49 | 5fmv | 4.214 | 5.0 % | 0.236 | 56.1 |
| api-845d479c8c-x46k4 | n2dg | 3.44 | 4.1 % | 0.268 | 77.8 |

## step-450 (450 users)

Window 2026-12-09T11:05:27.576Z to 2026-12-09T11:09:27.576Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 40.9 % | allocatable CPU |
| node n2dg | 39.5 % | allocatable CPU |
| node x783 | 39.4 % | allocatable CPU |
| node qbl3 | 35.8 % | allocatable CPU |
| node bqkg | 35.0 % | allocatable CPU |
| node 5fmv | 33.4 % | allocatable CPU |
| PostgreSQL VM | 29.1 % | vCPU |
| generator VM | 28.3 % | vCPU |
| Redis VM | 28.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 33.4 % | 1.31 | 3.92 | 19.5 % | 1.205 | 4 api |
| bqkg | 35.0 % | 1.37 | 3.92 | 19.2 % | 1.215 | 4 api |
| gttm | 40.9 % | 1.603 | 3.92 | 23.9 % | 1.424 | 3 api, 1 storefront, 1 worker |
| n2dg | 39.5 % | 1.548 | 3.92 | 21.9 % | 1.354 | 3 api, 1 storefront |
| qbl3 | 35.8 % | 1.403 | 3.92 | 19.2 % | 1.253 | 4 api |
| x783 | 39.4 % | 1.543 | 3.92 | 19.5 % | 1.355 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-24nfn | bqkg | 6.145 | 4.8 % | 0.314 | 51.1 |
| api-845d479c8c-2vqzp | x783 | 6.027 | 4.7 % | 0.333 | 55.2 |
| api-845d479c8c-5jjrr | n2dg | 6.263 | 4.9 % | 0.359 | 57.3 |
| api-845d479c8c-6k8kd | 5fmv | 5.375 | 4.2 % | 0.294 | 54.6 |
| api-845d479c8c-7zgv8 | qbl3 | 5.935 | 4.7 % | 0.342 | 57.6 |
| api-845d479c8c-9jgk5 | qbl3 | 5.963 | 4.7 % | 0.319 | 53.4 |
| api-845d479c8c-gsf6s | gttm | 6.23 | 4.9 % | 0.339 | 54.5 |
| api-845d479c8c-gv82x | gttm | 6.063 | 4.8 % | 0.348 | 57.3 |
| api-845d479c8c-jh6s5 | bqkg | 5.52 | 4.3 % | 0.303 | 54.9 |
| api-845d479c8c-lc5fx | qbl3 | 6.116 | 4.8 % | 0.311 | 50.8 |
| api-845d479c8c-lgcnl | x783 | 5.287 | 4.2 % | 0.313 | 59.2 |
| api-845d479c8c-mlwj7 | 5fmv | 5.626 | 4.4 % | 0.299 | 53.2 |
| api-845d479c8c-nmn8z | x783 | 6.162 | 4.8 % | 0.362 | 58.8 |
| api-845d479c8c-qn9vf | gttm | 5.529 | 4.3 % | 0.321 | 58 |
| api-845d479c8c-s89cg | bqkg | 5.205 | 4.1 % | 0.302 | 58.1 |
| api-845d479c8c-smqgx | n2dg | 5.936 | 4.7 % | 0.351 | 59.1 |
| api-845d479c8c-tg9v6 | x783 | 6.025 | 4.7 % | 0.347 | 57.6 |
| api-845d479c8c-tqtgs | 5fmv | 5.544 | 4.4 % | 0.308 | 55.5 |
| api-845d479c8c-tqv26 | bqkg | 5.374 | 4.2 % | 0.296 | 55.1 |
| api-845d479c8c-ts9fh | qbl3 | 5.255 | 4.1 % | 0.282 | 53.7 |
| api-845d479c8c-wxf49 | 5fmv | 5.667 | 4.5 % | 0.305 | 53.8 |
| api-845d479c8c-x46k4 | n2dg | 5.901 | 4.6 % | 0.341 | 57.8 |

## step-600 (600 users)

Window 2026-12-09T11:10:27.576Z to 2026-12-09T11:14:27.576Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node x783 | 47.5 % | allocatable CPU |
| node gttm | 47.0 % | allocatable CPU |
| node n2dg | 46.9 % | allocatable CPU |
| node qbl3 | 43.9 % | allocatable CPU |
| node 5fmv | 40.9 % | allocatable CPU |
| node bqkg | 39.9 % | allocatable CPU |
| PostgreSQL VM | 36.9 % | vCPU |
| generator VM | 32.4 % | vCPU |
| Redis VM | 26.5 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 40.9 % | 1.603 | 3.92 | 20.1 % | 1.489 | 4 api |
| bqkg | 39.9 % | 1.565 | 3.92 | 20.0 % | 1.499 | 4 api |
| gttm | 47.0 % | 1.841 | 3.92 | 24.4 % | 1.743 | 3 api, 1 storefront, 1 worker |
| n2dg | 46.9 % | 1.837 | 3.92 | 22.7 % | 1.619 | 3 api, 1 storefront |
| qbl3 | 43.9 % | 1.723 | 3.92 | 20.2 % | 1.563 | 4 api |
| x783 | 47.5 % | 1.862 | 3.92 | 20.2 % | 1.684 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-24nfn | bqkg | 6.658 | 4.2 % | 0.349 | 52.4 |
| api-845d479c8c-2vqzp | x783 | 7.602 | 4.8 % | 0.442 | 58.2 |
| api-845d479c8c-5jjrr | n2dg | 7.627 | 4.8 % | 0.429 | 56.3 |
| api-845d479c8c-6k8kd | 5fmv | 7.734 | 4.8 % | 0.386 | 49.9 |
| api-845d479c8c-7zgv8 | qbl3 | 6.514 | 4.1 % | 0.382 | 58.7 |
| api-845d479c8c-9jgk5 | qbl3 | 7.174 | 4.5 % | 0.387 | 54 |
| api-845d479c8c-gsf6s | gttm | 7.444 | 4.7 % | 0.421 | 56.5 |
| api-845d479c8c-gv82x | gttm | 6.597 | 4.1 % | 0.36 | 54.6 |
| api-845d479c8c-jh6s5 | bqkg | 7.2 | 4.5 % | 0.363 | 50.4 |
| api-845d479c8c-lc5fx | qbl3 | 7.69 | 4.8 % | 0.39 | 50.7 |
| api-845d479c8c-lgcnl | x783 | 7.909 | 5.0 % | 0.426 | 53.9 |
| api-845d479c8c-mlwj7 | 5fmv | 7.308 | 4.6 % | 0.345 | 47.3 |
| api-845d479c8c-nmn8z | x783 | 7.215 | 4.5 % | 0.417 | 57.8 |
| api-845d479c8c-qn9vf | gttm | 7.247 | 4.5 % | 0.406 | 56.1 |
| api-845d479c8c-s89cg | bqkg | 6.982 | 4.4 % | 0.399 | 57.2 |
| api-845d479c8c-smqgx | n2dg | 7.415 | 4.6 % | 0.405 | 54.6 |
| api-845d479c8c-tg9v6 | x783 | 6.894 | 4.3 % | 0.399 | 57.9 |
| api-845d479c8c-tqtgs | 5fmv | 7.576 | 4.7 % | 0.395 | 52.2 |
| api-845d479c8c-tqv26 | bqkg | 6.855 | 4.3 % | 0.388 | 56.6 |
| api-845d479c8c-ts9fh | qbl3 | 8.043 | 5.0 % | 0.403 | 50.1 |
| api-845d479c8c-wxf49 | 5fmv | 6.829 | 4.3 % | 0.362 | 53 |
| api-845d479c8c-x46k4 | n2dg | 7.395 | 4.6 % | 0.417 | 56.4 |

## step-900 (900 users)

Window 2026-12-09T11:15:57.576Z to 2026-12-09T11:19:27.576Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 70.3 % | allocatable CPU |
| node x783 | 68.5 % | allocatable CPU |
| node n2dg | 66.5 % | allocatable CPU |
| node bqkg | 63.0 % | allocatable CPU |
| node qbl3 | 62.2 % | allocatable CPU |
| node 5fmv | 60.9 % | allocatable CPU |
| PostgreSQL VM | 56.5 % | vCPU |
| generator VM | 40.0 % | vCPU |
| Redis VM | 32.2 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 60.9 % | 2.387 | 3.92 | 21.3 % | 2.242 | 4 api |
| bqkg | 63.0 % | 2.471 | 3.92 | 20.7 % | 2.257 | 4 api |
| gttm | 70.3 % | 2.756 | 3.92 | 25.2 % | 2.497 | 3 api, 1 storefront, 1 worker |
| n2dg | 66.5 % | 2.605 | 3.92 | 24.0 % | 2.382 | 3 api, 1 storefront |
| qbl3 | 62.2 % | 2.44 | 3.92 | 21.0 % | 2.295 | 4 api |
| x783 | 68.5 % | 2.684 | 3.92 | 21.1 % | 2.406 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-24nfn | bqkg | 10.649 | 4.5 % | 0.581 | 54.6 |
| api-845d479c8c-2vqzp | x783 | 10.864 | 4.6 % | 0.608 | 56 |
| api-845d479c8c-5jjrr | n2dg | 10.739 | 4.5 % | 0.638 | 59.4 |
| api-845d479c8c-6k8kd | 5fmv | 11.229 | 4.8 % | 0.561 | 50 |
| api-845d479c8c-7zgv8 | qbl3 | 11.095 | 4.7 % | 0.59 | 53.2 |
| api-845d479c8c-9jgk5 | qbl3 | 10.568 | 4.5 % | 0.546 | 51.7 |
| api-845d479c8c-gsf6s | gttm | 11.943 | 5.0 % | 0.61 | 51.1 |
| api-845d479c8c-gv82x | gttm | 9.815 | 4.2 % | 0.567 | 57.8 |
| api-845d479c8c-jh6s5 | bqkg | 11.32 | 4.8 % | 0.593 | 52.4 |
| api-845d479c8c-lc5fx | qbl3 | 11.617 | 4.9 % | 0.606 | 52.2 |
| api-845d479c8c-lgcnl | x783 | 10.767 | 4.5 % | 0.589 | 54.7 |
| api-845d479c8c-mlwj7 | 5fmv | 10.227 | 4.3 % | 0.528 | 51.6 |
| api-845d479c8c-nmn8z | x783 | 11.588 | 4.9 % | 0.635 | 54.8 |
| api-845d479c8c-qn9vf | gttm | 9.83 | 4.2 % | 0.557 | 56.7 |
| api-845d479c8c-s89cg | bqkg | 10.557 | 4.5 % | 0.536 | 50.8 |
| api-845d479c8c-smqgx | n2dg | 10.161 | 4.3 % | 0.595 | 58.5 |
| api-845d479c8c-tg9v6 | x783 | 10.929 | 4.6 % | 0.575 | 52.6 |
| api-845d479c8c-tqtgs | 5fmv | 11.115 | 4.7 % | 0.596 | 53.6 |
| api-845d479c8c-tqv26 | bqkg | 9.832 | 4.2 % | 0.547 | 55.7 |
| api-845d479c8c-ts9fh | qbl3 | 10.6 | 4.5 % | 0.553 | 52.1 |
| api-845d479c8c-wxf49 | 5fmv | 10.255 | 4.3 % | 0.557 | 54.3 |
| api-845d479c8c-x46k4 | n2dg | 10.731 | 4.5 % | 0.629 | 58.7 |
