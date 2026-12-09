# Balance of 409d27c-fh60a-hpa-target-steps-u900-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-150 (150 users)

Window 2026-12-09T11:39:01.605Z to 2026-12-09T11:43:01.605Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 22.8 % | allocatable CPU |
| generator VM | 17.5 % | vCPU |
| node qbl3 | 16.4 % | allocatable CPU |
| node bqkg | 15.3 % | allocatable CPU |
| node 5fmv | 14.8 % | allocatable CPU |
| node gttm | 14.0 % | allocatable CPU |
| Redis VM | 12.2 % | reserved vCPU |
| PostgreSQL VM | 10.4 % | vCPU |
| node x783 | 8.9 % | allocatable CPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 14.8 % | 0.579 | 3.92 | 11.5 % | 0.471 | 2 api |
| bqkg | 15.3 % | 0.601 | 3.92 | 11.5 % | 0.505 | 2 api |
| gttm | 14.0 % | 0.549 | 3.92 | 16.6 % | 0.431 | 1 api, 2 api-headroom, 1 storefront, 1 worker |
| n2dg | 22.8 % | 0.894 | 3.92 | 17.4 % | 0.719 | 2 api, 1 api-headroom, 1 storefront |
| qbl3 | 16.4 % | 0.643 | 3.92 | 11.9 % | 0.55 | 2 api |
| x783 | 8.9 % | 0.347 | 3.92 | 9.2 % | 0.258 | 1 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2vqzp | x783 | 4.546 | 10.9 % | 0.258 | 56.7 |
| api-845d479c8c-bvvzc | 5fmv | 4.414 | 10.6 % | 0.236 | 53.5 |
| api-845d479c8c-clwbl (part of the window) | qbl3 | 1.333 | 0.0 % | 0.12 | 90.3 |
| api-845d479c8c-ff5gg (part of the window) | bqkg | 1 | 0.0 % | 0.156 | 155.6 |
| api-845d479c8c-fs4n5 | 5fmv | 3.796 | 9.1 % | 0.235 | 61.9 |
| api-845d479c8c-gsf6s | gttm | 4.351 | 10.4 % | 0.253 | 58 |
| api-845d479c8c-j5rn9 | n2dg | 4.087 | 9.8 % | 0.291 | 71.2 |
| api-845d479c8c-k4r5h | bqkg | 4.211 | 10.1 % | 0.263 | 62.4 |
| api-845d479c8c-ktn5j (part of the window) | x783 | 1.133 | 0.0 % | 0.134 | 118.6 |
| api-845d479c8c-lc5fx | qbl3 | 4.539 | 10.9 % | 0.295 | 65 |
| api-845d479c8c-lkcpd | qbl3 | 3.59 | 8.6 % | 0.255 | 71 |
| api-845d479c8c-ln9kc | n2dg | 4.386 | 10.5 % | 0.301 | 68.7 |
| api-845d479c8c-z7pwx | bqkg | 3.77 | 9.0 % | 0.243 | 64.3 |

## step-300 (300 users)

Window 2026-12-09T11:44:01.605Z to 2026-12-09T11:48:01.605Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 30.0 % | allocatable CPU |
| node bqkg | 29.0 % | allocatable CPU |
| node qbl3 | 28.9 % | allocatable CPU |
| node x783 | 22.2 % | allocatable CPU |
| generator VM | 21.8 % | vCPU |
| node gttm | 20.3 % | allocatable CPU |
| node 5fmv | 19.6 % | allocatable CPU |
| PostgreSQL VM | 19.3 % | vCPU |
| Redis VM | 18.3 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 19.6 % | 0.769 | 3.92 | 12.2 % | 0.641 | 2 api |
| bqkg | 29.0 % | 1.135 | 3.92 | 15.7 % | 0.981 | 3 api |
| gttm | 20.3 % | 0.796 | 3.92 | 16.8 % | 0.66 | 1 api, 2 api-headroom, 1 storefront, 1 worker |
| n2dg | 30.0 % | 1.175 | 3.92 | 18.2 % | 0.992 | 2 api, 1 api-headroom, 1 storefront |
| qbl3 | 28.9 % | 1.135 | 3.92 | 15.8 % | 0.991 | 3 api |
| x783 | 22.2 % | 0.869 | 3.92 | 12.6 % | 0.736 | 2 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2vqzp | x783 | 5.574 | 6.9 % | 0.333 | 59.8 |
| api-845d479c8c-7h7bx (part of the window) | bqkg | 0.5 | 0.0 % | 0.124 | 248.6 |
| api-845d479c8c-bvvzc | 5fmv | 6.251 | 7.7 % | 0.331 | 52.9 |
| api-845d479c8c-clwbl | qbl3 | 5.625 | 7.0 % | 0.32 | 56.9 |
| api-845d479c8c-f4rwc (part of the window) | x783 | 1.583 | 0.0 % | 0.171 | 107.8 |
| api-845d479c8c-ff5gg | bqkg | 6.048 | 7.5 % | 0.324 | 53.5 |
| api-845d479c8c-fs4n5 | 5fmv | 6.442 | 8.0 % | 0.31 | 48.2 |
| api-845d479c8c-gsf6s | gttm | 6.597 | 8.2 % | 0.354 | 53.7 |
| api-845d479c8c-j5rn9 | n2dg | 6.506 | 8.0 % | 0.397 | 61 |
| api-845d479c8c-k4r5h | bqkg | 6.5 | 8.0 % | 0.329 | 50.6 |
| api-845d479c8c-ktn5j | x783 | 6.685 | 8.3 % | 0.402 | 60.2 |
| api-845d479c8c-l2sct (part of the window) | qbl3 | 0.5 | 0.0 % | 0.081 | 162.6 |
| api-845d479c8c-lc5fx | qbl3 | 6.001 | 7.4 % | 0.341 | 56.9 |
| api-845d479c8c-lkcpd | qbl3 | 6.176 | 7.6 % | 0.329 | 53.3 |
| api-845d479c8c-ln9kc | n2dg | 6.004 | 7.4 % | 0.383 | 63.8 |
| api-845d479c8c-vcnvg (part of the window) | 5fmv | 1.683 | 0.0 % | 0.202 | 119.9 |
| api-845d479c8c-z7pwx | bqkg | 6.517 | 8.1 % | 0.328 | 50.3 |

## step-450 (450 users)

Window 2026-12-09T11:49:01.605Z to 2026-12-09T11:53:01.605Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node qbl3 | 44.0 % | allocatable CPU |
| node bqkg | 42.7 % | allocatable CPU |
| node x783 | 36.1 % | allocatable CPU |
| node n2dg | 34.4 % | allocatable CPU |
| node 5fmv | 33.0 % | allocatable CPU |
| PostgreSQL VM | 29.0 % | vCPU |
| generator VM | 26.7 % | vCPU |
| node gttm | 24.4 % | allocatable CPU |
| Redis VM | 22.9 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 33.0 % | 1.292 | 3.92 | 16.0 % | 1.151 | 3 api |
| bqkg | 42.7 % | 1.676 | 3.92 | 20.1 % | 1.508 | 4 api |
| gttm | 24.4 % | 0.957 | 3.92 | 17.3 % | 0.824 | 1 api, 2 api-headroom, 1 storefront, 1 worker |
| n2dg | 34.4 % | 1.348 | 3.92 | 19.0 % | 1.125 | 2 api, 1 api-headroom, 1 storefront |
| qbl3 | 44.0 % | 1.726 | 3.92 | 20.1 % | 1.612 | 4 api |
| x783 | 36.1 % | 1.414 | 3.92 | 16.5 % | 1.248 | 3 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2vqzp | x783 | 6.733 | 5.5 % | 0.396 | 58.8 |
| api-845d479c8c-485rm (part of the window) | gttm | 2.6 | 0.0 % | 0.22 | 84.6 |
| api-845d479c8c-7h7bx | bqkg | 6.867 | 5.6 % | 0.382 | 55.6 |
| api-845d479c8c-bvvzc | 5fmv | 7.464 | 6.1 % | 0.356 | 47.7 |
| api-845d479c8c-clwbl | qbl3 | 7.257 | 5.9 % | 0.404 | 55.7 |
| api-845d479c8c-f4rwc | x783 | 7.757 | 6.3 % | 0.442 | 57 |
| api-845d479c8c-ff5gg | bqkg | 7.099 | 5.8 % | 0.378 | 53.2 |
| api-845d479c8c-fm5k2 (part of the window) | 5fmv | 2.9 | 0.0 % | 0.13 | 44.9 |
| api-845d479c8c-fs4n5 | 5fmv | 7.817 | 6.4 % | 0.397 | 50.7 |
| api-845d479c8c-gsf6s | gttm | 7.624 | 6.2 % | 0.411 | 53.9 |
| api-845d479c8c-j5rn9 | n2dg | 7.41 | 6.0 % | 0.398 | 53.7 |
| api-845d479c8c-k4r5h | bqkg | 7.552 | 6.2 % | 0.381 | 50.4 |
| api-845d479c8c-ktn5j | x783 | 7.041 | 5.7 % | 0.411 | 58.4 |
| api-845d479c8c-l2sct | qbl3 | 6.47 | 5.3 % | 0.385 | 59.5 |
| api-845d479c8c-lc5fx | qbl3 | 6.42 | 5.2 % | 0.372 | 58 |
| api-845d479c8c-lkcpd | qbl3 | 8.128 | 6.6 % | 0.45 | 55.4 |
| api-845d479c8c-ln9kc | n2dg | 7.38 | 6.0 % | 0.429 | 58.1 |
| api-845d479c8c-rrf7r (part of the window) | x783 | 3.417 | 0.0 % | 0.237 | 69.4 |
| api-845d479c8c-vcnvg | 5fmv | 7.169 | 5.8 % | 0.398 | 55.6 |
| api-845d479c8c-z7pwx | bqkg | 6.505 | 5.3 % | 0.368 | 56.5 |

## step-600 (600 users)

Window 2026-12-09T11:54:01.605Z to 2026-12-09T11:58:01.605Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node x783 | 49.9 % | allocatable CPU |
| node qbl3 | 49.3 % | allocatable CPU |
| node 5fmv | 47.0 % | allocatable CPU |
| node bqkg | 44.5 % | allocatable CPU |
| node gttm | 39.2 % | allocatable CPU |
| node n2dg | 38.1 % | allocatable CPU |
| PostgreSQL VM | 38.0 % | vCPU |
| generator VM | 31.3 % | vCPU |
| Redis VM | 27.1 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 47.0 % | 1.844 | 3.92 | 20.1 % | 1.765 | 4 api |
| bqkg | 44.5 % | 1.746 | 3.92 | 21.0 % | 1.57 | 4 api |
| gttm | 39.2 % | 1.535 | 3.92 | 21.2 % | 1.413 | 2 api, 1 api-headroom, 1 storefront, 1 worker |
| n2dg | 38.1 % | 1.493 | 3.92 | 19.6 % | 1.289 | 2 api, 1 api-headroom, 1 storefront |
| qbl3 | 49.3 % | 1.932 | 3.92 | 20.7 % | 1.746 | 4 api |
| x783 | 49.9 % | 1.955 | 3.92 | 20.6 % | 1.735 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2vqzp | x783 | 7.827 | 5.0 % | 0.437 | 55.8 |
| api-845d479c8c-485rm | gttm | 7.373 | 4.7 % | 0.431 | 58.5 |
| api-845d479c8c-7h7bx | bqkg | 7.49 | 4.8 % | 0.38 | 50.8 |
| api-845d479c8c-7hfvs (part of the window) | n2dg | 2.433 | 0.0 % | 0.26 | 106.7 |
| api-845d479c8c-7mfsk (part of the window) | gttm | 2.733 | 0.0 % | 0.24 | 87.7 |
| api-845d479c8c-bvvzc | 5fmv | 8.536 | 5.4 % | 0.436 | 51.1 |
| api-845d479c8c-clwbl | qbl3 | 7.589 | 4.8 % | 0.395 | 52.1 |
| api-845d479c8c-f4rwc | x783 | 7.855 | 5.0 % | 0.453 | 57.7 |
| api-845d479c8c-ff5gg | bqkg | 8.095 | 5.1 % | 0.426 | 52.6 |
| api-845d479c8c-fm5k2 | 5fmv | 8.592 | 5.5 % | 0.468 | 54.5 |
| api-845d479c8c-fs4n5 | 5fmv | 8.098 | 5.1 % | 0.43 | 53.1 |
| api-845d479c8c-gsf6s | gttm | 8.112 | 5.2 % | 0.444 | 54.7 |
| api-845d479c8c-j5rn9 | n2dg | 7.943 | 5.0 % | 0.463 | 58.3 |
| api-845d479c8c-k4r5h | bqkg | 7.32 | 4.7 % | 0.37 | 50.6 |
| api-845d479c8c-ktn5j | x783 | 7.11 | 4.5 % | 0.433 | 61 |
| api-845d479c8c-l2sct | qbl3 | 8.906 | 5.7 % | 0.45 | 50.6 |
| api-845d479c8c-lc5fx | qbl3 | 8.482 | 5.4 % | 0.463 | 54.6 |
| api-845d479c8c-lkcpd | qbl3 | 7.687 | 4.9 % | 0.438 | 57 |
| api-845d479c8c-ln9kc | n2dg | 7.62 | 4.8 % | 0.445 | 58.4 |
| api-845d479c8c-rrf7r | x783 | 7.147 | 4.5 % | 0.412 | 57.6 |
| api-845d479c8c-vcnvg | 5fmv | 7.335 | 4.7 % | 0.431 | 58.8 |
| api-845d479c8c-z7pwx | bqkg | 8.396 | 5.3 % | 0.394 | 47 |

## step-900 (900 users)

Window 2026-12-09T11:59:31.605Z to 2026-12-09T12:03:01.605Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 71.9 % | allocatable CPU |
| node n2dg | 66.5 % | allocatable CPU |
| node x783 | 65.7 % | allocatable CPU |
| node qbl3 | 63.6 % | allocatable CPU |
| node 5fmv | 61.5 % | allocatable CPU |
| PostgreSQL VM | 59.9 % | vCPU |
| node bqkg | 58.7 % | allocatable CPU |
| generator VM | 42.4 % | vCPU |
| Redis VM | 34.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 61.5 % | 2.41 | 3.92 | 21.2 % | 2.41 | 4 api |
| bqkg | 58.7 % | 2.3 | 3.92 | 21.6 % | 2.226 | 4 api |
| gttm | 71.9 % | 2.82 | 3.92 | 25.4 % | 2.604 | 3 api, 1 storefront, 1 worker |
| n2dg | 66.5 % | 2.607 | 3.92 | 24.1 % | 2.367 | 3 api, 1 storefront |
| qbl3 | 63.6 % | 2.493 | 3.92 | 21.5 % | 2.269 | 4 api |
| x783 | 65.7 % | 2.573 | 3.92 | 21.5 % | 2.393 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2vqzp | x783 | 9.969 | 4.0 % | 0.632 | 63.4 |
| api-845d479c8c-485rm | gttm | 11.399 | 4.5 % | 0.617 | 54.2 |
| api-845d479c8c-7h7bx | bqkg | 12.566 | 5.0 % | 0.554 | 44.1 |
| api-845d479c8c-7hfvs | n2dg | 13.786 | 5.5 % | 0.622 | 45.1 |
| api-845d479c8c-7mfsk | gttm | 11.087 | 4.4 % | 0.607 | 54.8 |
| api-845d479c8c-bvvzc | 5fmv | 11.109 | 4.4 % | 0.608 | 54.7 |
| api-845d479c8c-clwbl | qbl3 | 11.326 | 4.5 % | 0.582 | 51.4 |
| api-845d479c8c-f4rwc | x783 | 14.147 | 5.6 % | 0.595 | 42 |
| api-845d479c8c-ff5gg | bqkg | 10.87 | 4.3 % | 0.542 | 49.9 |
| api-845d479c8c-fm5k2 | 5fmv | 11.517 | 4.6 % | 0.612 | 53.1 |
| api-845d479c8c-fs4n5 | 5fmv | 10.794 | 4.3 % | 0.594 | 55 |
| api-845d479c8c-gsf6s | gttm | 10.923 | 4.3 % | 0.59 | 54.1 |
| api-845d479c8c-j5rn9 | n2dg | 10.438 | 4.1 % | 0.612 | 58.6 |
| api-845d479c8c-k4r5h | bqkg | 14.214 | 5.6 % | 0.561 | 39.5 |
| api-845d479c8c-ktn5j | x783 | 10.633 | 4.2 % | 0.592 | 55.7 |
| api-845d479c8c-l2sct | qbl3 | 10.653 | 4.2 % | 0.544 | 51.1 |
| api-845d479c8c-lc5fx | qbl3 | 13.533 | 5.4 % | 0.579 | 42.8 |
| api-845d479c8c-lkcpd | qbl3 | 10.61 | 4.2 % | 0.565 | 53.3 |
| api-845d479c8c-ln9kc | n2dg | 9.932 | 3.9 % | 0.591 | 59.5 |
| api-845d479c8c-rrf7r | x783 | 10.264 | 4.1 % | 0.575 | 56 |
| api-845d479c8c-vcnvg | 5fmv | 11.418 | 4.5 % | 0.597 | 52.2 |
| api-845d479c8c-z7pwx | bqkg | 10.701 | 4.2 % | 0.569 | 53.2 |
