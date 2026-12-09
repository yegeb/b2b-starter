# Balance of 409d27c-fh22a-hpa-target-steps-u900-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-150 (150 users)

Window 2026-12-09T13:07:56.208Z to 2026-12-09T13:11:56.208Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node x783 | 20.2 % | allocatable CPU |
| node n2dg | 19.6 % | allocatable CPU |
| node gttm | 18.8 % | allocatable CPU |
| node qbl3 | 18.2 % | allocatable CPU |
| generator VM | 17.7 % | vCPU |
| node 5fmv | 17.4 % | allocatable CPU |
| node bqkg | 17.1 % | allocatable CPU |
| Redis VM | 12.9 % | reserved vCPU |
| PostgreSQL VM | 10.3 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 17.4 % | 0.68 | 3.92 | 15.6 % | 0.561 | 4 api |
| bqkg | 17.1 % | 0.668 | 3.92 | 15.6 % | 0.562 | 4 api |
| gttm | 18.8 % | 0.738 | 3.92 | 21.9 % | 0.592 | 3 api, 1 storefront, 1 worker |
| n2dg | 19.6 % | 0.768 | 3.92 | 19.5 % | 0.598 | 3 api, 1 storefront |
| qbl3 | 18.2 % | 0.713 | 3.92 | 16.9 % | 0.591 | 4 api |
| x783 | 20.2 % | 0.79 | 3.92 | 15.2 % | 0.662 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-5htgr | 5fmv | 1.868 | 4.5 % | 0.146 | 78.2 |
| api-845d479c8c-622xk | bqkg | 1.968 | 4.8 % | 0.139 | 70.6 |
| api-845d479c8c-6scnw | gttm | 1.569 | 3.8 % | 0.15 | 95.6 |
| api-845d479c8c-7lw2p | n2dg | 1.867 | 4.5 % | 0.162 | 86.8 |
| api-845d479c8c-bqlm6 | bqkg | 1.677 | 4.1 % | 0.145 | 86.7 |
| api-845d479c8c-brzn9 | qbl3 | 1.744 | 4.3 % | 0.157 | 90.2 |
| api-845d479c8c-cfd7c | 5fmv | 1.981 | 4.8 % | 0.136 | 68.4 |
| api-845d479c8c-cwxnp | x783 | 1.561 | 3.8 % | 0.146 | 93.5 |
| api-845d479c8c-f8mb9 | n2dg | 1.721 | 4.2 % | 0.154 | 89.7 |
| api-845d479c8c-gsf6s | gttm | 1.665 | 4.1 % | 0.117 | 70 |
| api-845d479c8c-j2tzh | bqkg | 2.181 | 5.3 % | 0.153 | 70.3 |
| api-845d479c8c-jq66s | x783 | 1.911 | 4.7 % | 0.161 | 84.5 |
| api-845d479c8c-lc5fx | qbl3 | 1.751 | 4.3 % | 0.116 | 66 |
| api-845d479c8c-m2mjh | gttm | 2.034 | 5.0 % | 0.142 | 69.8 |
| api-845d479c8c-p4l9d | bqkg | 1.394 | 3.4 % | 0.124 | 88.9 |
| api-845d479c8c-p9grt | x783 | 2.042 | 5.0 % | 0.169 | 82.7 |
| api-845d479c8c-r252h | 5fmv | 1.896 | 4.6 % | 0.146 | 77 |
| api-845d479c8c-r68r4 | qbl3 | 1.912 | 4.7 % | 0.151 | 79 |
| api-845d479c8c-vfm45 | x783 | 1.789 | 4.4 % | 0.186 | 104 |
| api-845d479c8c-w4h7s | qbl3 | 2.599 | 6.3 % | 0.167 | 64.1 |
| api-845d479c8c-wf4jd | n2dg | 2.033 | 5.0 % | 0.165 | 81.2 |
| api-845d479c8c-zgkdd | 5fmv | 1.861 | 4.5 % | 0.134 | 71.8 |

## step-300 (300 users)

Window 2026-12-09T13:12:56.208Z to 2026-12-09T13:16:56.208Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 28.2 % | allocatable CPU |
| node x783 | 27.9 % | allocatable CPU |
| node qbl3 | 27.4 % | allocatable CPU |
| node n2dg | 27.1 % | allocatable CPU |
| node bqkg | 25.7 % | allocatable CPU |
| node 5fmv | 25.7 % | allocatable CPU |
| generator VM | 22.5 % | vCPU |
| Redis VM | 19.2 % | reserved vCPU |
| PostgreSQL VM | 18.9 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 25.7 % | 1.008 | 3.92 | 18.0 % | 0.87 | 4 api |
| bqkg | 25.7 % | 1.008 | 3.92 | 17.7 % | 0.883 | 4 api |
| gttm | 28.2 % | 1.105 | 3.92 | 23.3 % | 0.936 | 3 api, 1 storefront, 1 worker |
| n2dg | 27.1 % | 1.062 | 3.92 | 21.4 % | 0.895 | 3 api, 1 storefront |
| qbl3 | 27.4 % | 1.073 | 3.92 | 18.1 % | 0.946 | 4 api |
| x783 | 27.9 % | 1.095 | 3.92 | 18.5 % | 0.967 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-5htgr | 5fmv | 4.283 | 5.3 % | 0.257 | 59.9 |
| api-845d479c8c-622xk | bqkg | 3.568 | 4.4 % | 0.22 | 61.8 |
| api-845d479c8c-6scnw | gttm | 3.532 | 4.4 % | 0.227 | 64.2 |
| api-845d479c8c-7lw2p | n2dg | 3.027 | 3.8 % | 0.203 | 67.1 |
| api-845d479c8c-bqlm6 | bqkg | 3.721 | 4.6 % | 0.224 | 60.3 |
| api-845d479c8c-brzn9 | qbl3 | 3.219 | 4.0 % | 0.235 | 73 |
| api-845d479c8c-cfd7c | 5fmv | 2.964 | 3.7 % | 0.174 | 58.9 |
| api-845d479c8c-cwxnp | x783 | 3.25 | 4.0 % | 0.227 | 69.7 |
| api-845d479c8c-f8mb9 | n2dg | 3.226 | 4.0 % | 0.252 | 78.2 |
| api-845d479c8c-gsf6s | gttm | 3.246 | 4.0 % | 0.208 | 64.1 |
| api-845d479c8c-j2tzh | bqkg | 3.264 | 4.0 % | 0.208 | 63.6 |
| api-845d479c8c-jq66s | x783 | 3.669 | 4.6 % | 0.252 | 68.7 |
| api-845d479c8c-lc5fx | qbl3 | 4.329 | 5.4 % | 0.229 | 53 |
| api-845d479c8c-m2mjh | gttm | 4.256 | 5.3 % | 0.219 | 51.5 |
| api-845d479c8c-p4l9d | bqkg | 4.016 | 5.0 % | 0.23 | 57.3 |
| api-845d479c8c-p9grt | x783 | 3.816 | 4.7 % | 0.251 | 65.7 |
| api-845d479c8c-r252h | 5fmv | 3.679 | 4.6 % | 0.219 | 59.5 |
| api-845d479c8c-r68r4 | qbl3 | 4.176 | 5.2 % | 0.26 | 62.2 |
| api-845d479c8c-vfm45 | x783 | 4.042 | 5.0 % | 0.238 | 58.8 |
| api-845d479c8c-w4h7s | qbl3 | 3.49 | 4.3 % | 0.222 | 63.5 |
| api-845d479c8c-wf4jd | n2dg | 3.478 | 4.3 % | 0.23 | 66 |
| api-845d479c8c-zgkdd | 5fmv | 4.221 | 5.2 % | 0.219 | 52 |

## step-450 (450 users)

Window 2026-12-09T13:17:56.208Z to 2026-12-09T13:21:56.208Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 40.0 % | allocatable CPU |
| node x783 | 38.8 % | allocatable CPU |
| node n2dg | 38.3 % | allocatable CPU |
| node qbl3 | 34.5 % | allocatable CPU |
| node 5fmv | 34.1 % | allocatable CPU |
| node bqkg | 33.2 % | allocatable CPU |
| generator VM | 31.3 % | vCPU |
| PostgreSQL VM | 28.9 % | vCPU |
| Redis VM | 24.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 34.1 % | 1.338 | 3.92 | 19.6 % | 1.196 | 4 api |
| bqkg | 33.2 % | 1.303 | 3.92 | 19.2 % | 1.191 | 4 api |
| gttm | 40.0 % | 1.569 | 3.92 | 24.1 % | 1.386 | 3 api, 1 storefront, 1 worker |
| n2dg | 38.3 % | 1.503 | 3.92 | 22.5 % | 1.28 | 3 api, 1 storefront |
| qbl3 | 34.5 % | 1.352 | 3.92 | 19.6 % | 1.188 | 4 api |
| x783 | 38.8 % | 1.523 | 3.92 | 19.7 % | 1.372 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-5htgr | 5fmv | 6.139 | 4.9 % | 0.284 | 46.2 |
| api-845d479c8c-622xk | bqkg | 6.351 | 5.1 % | 0.307 | 48.3 |
| api-845d479c8c-6scnw | gttm | 6.408 | 5.2 % | 0.366 | 57.1 |
| api-845d479c8c-7lw2p | n2dg | 6.497 | 5.2 % | 0.335 | 51.5 |
| api-845d479c8c-bqlm6 | bqkg | 4.916 | 4.0 % | 0.297 | 60.4 |
| api-845d479c8c-brzn9 | qbl3 | 5.066 | 4.1 % | 0.296 | 58.4 |
| api-845d479c8c-cfd7c | 5fmv | 6.31 | 5.1 % | 0.338 | 53.5 |
| api-845d479c8c-cwxnp | x783 | 5.409 | 4.3 % | 0.336 | 62.1 |
| api-845d479c8c-f8mb9 | n2dg | 5.873 | 4.7 % | 0.335 | 57.1 |
| api-845d479c8c-gsf6s | gttm | 5.584 | 4.5 % | 0.325 | 58.3 |
| api-845d479c8c-j2tzh | bqkg | 5.491 | 4.4 % | 0.285 | 51.8 |
| api-845d479c8c-jq66s | x783 | 6.24 | 5.0 % | 0.361 | 57.8 |
| api-845d479c8c-lc5fx | qbl3 | 5.249 | 4.2 % | 0.301 | 57.3 |
| api-845d479c8c-m2mjh | gttm | 5.192 | 4.2 % | 0.288 | 55.4 |
| api-845d479c8c-p4l9d | bqkg | 5.63 | 4.5 % | 0.303 | 53.8 |
| api-845d479c8c-p9grt | x783 | 5.611 | 4.5 % | 0.324 | 57.8 |
| api-845d479c8c-r252h | 5fmv | 5.738 | 4.6 % | 0.305 | 53.2 |
| api-845d479c8c-r68r4 | qbl3 | 5.417 | 4.4 % | 0.302 | 55.8 |
| api-845d479c8c-vfm45 | x783 | 5.989 | 4.8 % | 0.35 | 58.5 |
| api-845d479c8c-w4h7s | qbl3 | 5.01 | 4.0 % | 0.289 | 57.6 |
| api-845d479c8c-wf4jd | n2dg | 5.297 | 4.3 % | 0.32 | 60.5 |
| api-845d479c8c-zgkdd | 5fmv | 4.839 | 3.9 % | 0.27 | 55.7 |

## step-600 (600 users)

Window 2026-12-09T13:22:56.208Z to 2026-12-09T13:26:56.208Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 46.5 % | allocatable CPU |
| node n2dg | 45.3 % | allocatable CPU |
| node x783 | 45.1 % | allocatable CPU |
| node bqkg | 42.6 % | allocatable CPU |
| node 5fmv | 42.2 % | allocatable CPU |
| node qbl3 | 41.1 % | allocatable CPU |
| PostgreSQL VM | 37.0 % | vCPU |
| generator VM | 31.5 % | vCPU |
| Redis VM | 28.5 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 42.2 % | 1.656 | 3.92 | 20.6 % | 1.53 | 4 api |
| bqkg | 42.6 % | 1.67 | 3.92 | 20.2 % | 1.54 | 4 api |
| gttm | 46.5 % | 1.822 | 3.92 | 24.7 % | 1.65 | 3 api, 1 storefront, 1 worker |
| n2dg | 45.3 % | 1.774 | 3.92 | 23.3 % | 1.552 | 3 api, 1 storefront |
| qbl3 | 41.1 % | 1.61 | 3.92 | 20.3 % | 1.526 | 4 api |
| x783 | 45.1 % | 1.766 | 3.92 | 20.6 % | 1.65 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-5htgr | 5fmv | 7.335 | 4.7 % | 0.37 | 50.5 |
| api-845d479c8c-622xk | bqkg | 7.629 | 4.8 % | 0.363 | 47.5 |
| api-845d479c8c-6scnw | gttm | 7.643 | 4.9 % | 0.397 | 52 |
| api-845d479c8c-7lw2p | n2dg | 7.695 | 4.9 % | 0.413 | 53.7 |
| api-845d479c8c-bqlm6 | bqkg | 7.547 | 4.8 % | 0.405 | 53.7 |
| api-845d479c8c-brzn9 | qbl3 | 6.583 | 4.2 % | 0.378 | 57.5 |
| api-845d479c8c-cfd7c | 5fmv | 7.561 | 4.8 % | 0.411 | 54.3 |
| api-845d479c8c-cwxnp | x783 | 7.124 | 4.5 % | 0.419 | 58.8 |
| api-845d479c8c-f8mb9 | n2dg | 7.401 | 4.7 % | 0.405 | 54.7 |
| api-845d479c8c-gsf6s | gttm | 6.472 | 4.1 % | 0.365 | 56.5 |
| api-845d479c8c-j2tzh | bqkg | 6.924 | 4.4 % | 0.38 | 54.9 |
| api-845d479c8c-jq66s | x783 | 7.346 | 4.7 % | 0.439 | 59.8 |
| api-845d479c8c-lc5fx | qbl3 | 6.394 | 4.1 % | 0.374 | 58.5 |
| api-845d479c8c-m2mjh | gttm | 6.32 | 4.0 % | 0.348 | 55.1 |
| api-845d479c8c-p4l9d | bqkg | 7.45 | 4.7 % | 0.393 | 52.7 |
| api-845d479c8c-p9grt | x783 | 6.63 | 4.2 % | 0.392 | 59.2 |
| api-845d479c8c-r252h | 5fmv | 7.163 | 4.6 % | 0.366 | 51.1 |
| api-845d479c8c-r68r4 | qbl3 | 6.769 | 4.3 % | 0.381 | 56.4 |
| api-845d479c8c-vfm45 | x783 | 7.126 | 4.5 % | 0.399 | 56 |
| api-845d479c8c-w4h7s | qbl3 | 7.403 | 4.7 % | 0.392 | 52.9 |
| api-845d479c8c-wf4jd | n2dg | 6.768 | 4.3 % | 0.385 | 56.9 |
| api-845d479c8c-zgkdd | 5fmv | 7.944 | 5.0 % | 0.383 | 48.2 |

## step-900 (900 users)

Window 2026-12-09T13:28:26.208Z to 2026-12-09T13:31:56.208Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 70.5 % | allocatable CPU |
| node x783 | 65.0 % | allocatable CPU |
| node qbl3 | 63.7 % | allocatable CPU |
| node bqkg | 63.6 % | allocatable CPU |
| node 5fmv | 62.8 % | allocatable CPU |
| node n2dg | 61.8 % | allocatable CPU |
| PostgreSQL VM | 57.4 % | vCPU |
| generator VM | 38.8 % | vCPU |
| Redis VM | 36.2 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 62.8 % | 2.462 | 3.92 | 21.4 % | 2.312 | 4 api |
| bqkg | 63.6 % | 2.492 | 3.92 | 21.2 % | 2.296 | 4 api |
| gttm | 70.5 % | 2.763 | 3.92 | 25.5 % | 2.513 | 3 api, 1 storefront, 1 worker |
| n2dg | 61.8 % | 2.423 | 3.92 | 24.1 % | 2.322 | 3 api, 1 storefront |
| qbl3 | 63.7 % | 2.497 | 3.92 | 21.3 % | 2.322 | 4 api |
| x783 | 65.0 % | 2.548 | 3.92 | 21.4 % | 2.364 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-5htgr | 5fmv | 10.789 | 4.5 % | 0.591 | 54.8 |
| api-845d479c8c-622xk | bqkg | 10.97 | 4.6 % | 0.578 | 52.7 |
| api-845d479c8c-6scnw | gttm | 10.056 | 4.2 % | 0.545 | 54.2 |
| api-845d479c8c-7lw2p | n2dg | 10.802 | 4.5 % | 0.616 | 57.1 |
| api-845d479c8c-bqlm6 | bqkg | 11.386 | 4.8 % | 0.604 | 53 |
| api-845d479c8c-brzn9 | qbl3 | 10.872 | 4.6 % | 0.579 | 53.3 |
| api-845d479c8c-cfd7c | 5fmv | 11.859 | 5.0 % | 0.601 | 50.7 |
| api-845d479c8c-cwxnp | x783 | 10.751 | 4.5 % | 0.602 | 56 |
| api-845d479c8c-f8mb9 | n2dg | 11.037 | 4.6 % | 0.612 | 55.5 |
| api-845d479c8c-gsf6s | gttm | 11.069 | 4.7 % | 0.594 | 53.6 |
| api-845d479c8c-j2tzh | bqkg | 10.464 | 4.4 % | 0.58 | 55.4 |
| api-845d479c8c-jq66s | x783 | 9.985 | 4.2 % | 0.538 | 53.9 |
| api-845d479c8c-lc5fx | qbl3 | 10.905 | 4.6 % | 0.579 | 53.1 |
| api-845d479c8c-m2mjh | gttm | 11.396 | 4.8 % | 0.576 | 50.6 |
| api-845d479c8c-p4l9d | bqkg | 10.23 | 4.3 % | 0.535 | 52.3 |
| api-845d479c8c-p9grt | x783 | 10.418 | 4.4 % | 0.596 | 57.2 |
| api-845d479c8c-r252h | 5fmv | 10.209 | 4.3 % | 0.543 | 53.2 |
| api-845d479c8c-r68r4 | qbl3 | 10.978 | 4.6 % | 0.563 | 51.3 |
| api-845d479c8c-vfm45 | x783 | 11.417 | 4.8 % | 0.627 | 54.9 |
| api-845d479c8c-w4h7s | qbl3 | 11.24 | 4.7 % | 0.602 | 53.5 |
| api-845d479c8c-wf4jd | n2dg | 10.926 | 4.6 % | 0.587 | 53.7 |
| api-845d479c8c-zgkdd | 5fmv | 10.427 | 4.4 % | 0.577 | 55.4 |
