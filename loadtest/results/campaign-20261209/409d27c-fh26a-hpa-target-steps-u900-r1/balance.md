# Balance of 409d27c-fh26a-hpa-target-steps-u900-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-150 (150 users)

Window 2026-12-09T10:08:20.405Z to 2026-12-09T10:12:20.405Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 20.9 % | allocatable CPU |
| node n2dg | 20.9 % | allocatable CPU |
| node x783 | 20.0 % | allocatable CPU |
| node 5fmv | 18.8 % | allocatable CPU |
| node bqkg | 18.4 % | allocatable CPU |
| generator VM | 18.0 % | vCPU |
| node qbl3 | 17.9 % | allocatable CPU |
| Redis VM | 13.8 % | reserved vCPU |
| PostgreSQL VM | 10.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 18.8 % | 0.737 | 3.92 | 15.8 % | 0.613 | 4 api |
| bqkg | 18.4 % | 0.72 | 3.92 | 16.7 % | 0.613 | 4 api |
| gttm | 20.9 % | 0.821 | 3.92 | 20.5 % | 0.668 | 3 api, 1 storefront, 1 worker |
| n2dg | 20.9 % | 0.821 | 3.92 | 19.6 % | 0.649 | 3 api, 1 storefront |
| qbl3 | 17.9 % | 0.7 | 3.92 | 14.7 % | 0.611 | 4 api |
| x783 | 20.0 % | 0.784 | 3.92 | 16.7 % | 0.594 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2ssdh | x783 | 2.119 | 4.9 % | 0.148 | 69.6 |
| api-845d479c8c-2vqzp | x783 | 2.281 | 5.2 % | 0.152 | 66.6 |
| api-845d479c8c-4q7xh | qbl3 | 1.726 | 4.0 % | 0.15 | 87.1 |
| api-845d479c8c-62thf | bqkg | 1.782 | 4.1 % | 0.158 | 88.4 |
| api-845d479c8c-66t8n | n2dg | 1.978 | 4.5 % | 0.157 | 79.5 |
| api-845d479c8c-fsq5q | bqkg | 2.226 | 5.1 % | 0.154 | 69 |
| api-845d479c8c-fx5sh | 5fmv | 2.057 | 4.7 % | 0.155 | 75.6 |
| api-845d479c8c-fznld | 5fmv | 1.869 | 4.3 % | 0.162 | 86.4 |
| api-845d479c8c-gsf6s | gttm | 2.275 | 5.2 % | 0.163 | 71.5 |
| api-845d479c8c-hb8xd | 5fmv | 1.757 | 4.0 % | 0.142 | 81 |
| api-845d479c8c-hpqrm | gttm | 1.89 | 4.3 % | 0.164 | 86.9 |
| api-845d479c8c-kzx8p | qbl3 | 1.583 | 3.6 % | 0.147 | 92.6 |
| api-845d479c8c-lc5fx | qbl3 | 2.014 | 4.6 % | 0.147 | 73 |
| api-845d479c8c-n9dlx | gttm | 2.112 | 4.8 % | 0.149 | 70.5 |
| api-845d479c8c-qmxlh | n2dg | 1.997 | 4.6 % | 0.187 | 93.6 |
| api-845d479c8c-qrpsr | n2dg | 2.147 | 4.9 % | 0.18 | 83.7 |
| api-845d479c8c-rnmf8 | bqkg | 1.939 | 4.5 % | 0.158 | 81.5 |
| api-845d479c8c-rnprq | x783 | 1.783 | 4.1 % | 0.141 | 79.2 |
| api-845d479c8c-sdzsk | 5fmv | 1.986 | 4.6 % | 0.153 | 77.1 |
| api-845d479c8c-v8vnk | bqkg | 1.999 | 4.6 % | 0.144 | 72.2 |
| api-845d479c8c-v9mbp | x783 | 2.146 | 4.9 % | 0.154 | 71.6 |
| api-845d479c8c-wpngj | qbl3 | 1.879 | 4.3 % | 0.167 | 88.7 |

## step-300 (300 users)

Window 2026-12-09T10:13:20.405Z to 2026-12-09T10:17:20.405Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 30.2 % | allocatable CPU |
| node n2dg | 29.8 % | allocatable CPU |
| node x783 | 28.1 % | allocatable CPU |
| node bqkg | 26.3 % | allocatable CPU |
| node qbl3 | 26.1 % | allocatable CPU |
| node 5fmv | 26.1 % | allocatable CPU |
| generator VM | 22.9 % | vCPU |
| Redis VM | 21.5 % | reserved vCPU |
| PostgreSQL VM | 19.4 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 26.1 % | 1.024 | 3.92 | 18.1 % | 0.907 | 4 api |
| bqkg | 26.3 % | 1.03 | 3.92 | 17.7 % | 0.888 | 4 api |
| gttm | 30.2 % | 1.184 | 3.92 | 22.1 % | 1.032 | 3 api, 1 storefront, 1 worker |
| n2dg | 29.8 % | 1.167 | 3.92 | 21.1 % | 0.991 | 3 api, 1 storefront |
| qbl3 | 26.1 % | 1.025 | 3.92 | 17.5 % | 0.894 | 4 api |
| x783 | 28.1 % | 1.1 | 3.92 | 18.3 % | 0.955 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2ssdh | x783 | 3.864 | 4.6 % | 0.207 | 53.5 |
| api-845d479c8c-2vqzp | x783 | 3.481 | 4.2 % | 0.25 | 71.8 |
| api-845d479c8c-4q7xh | qbl3 | 3.382 | 4.0 % | 0.22 | 65.2 |
| api-845d479c8c-62thf | bqkg | 3.417 | 4.1 % | 0.204 | 59.7 |
| api-845d479c8c-66t8n | n2dg | 3.646 | 4.4 % | 0.253 | 69.5 |
| api-845d479c8c-fsq5q | bqkg | 3.575 | 4.3 % | 0.218 | 60.9 |
| api-845d479c8c-fx5sh | 5fmv | 3.618 | 4.3 % | 0.225 | 62.2 |
| api-845d479c8c-fznld | 5fmv | 3.978 | 4.8 % | 0.232 | 58.3 |
| api-845d479c8c-gsf6s | gttm | 4.196 | 5.0 % | 0.226 | 53.9 |
| api-845d479c8c-hb8xd | 5fmv | 3.856 | 4.6 % | 0.221 | 57.4 |
| api-845d479c8c-hpqrm | gttm | 4.296 | 5.1 % | 0.25 | 58.3 |
| api-845d479c8c-kzx8p | qbl3 | 3.65 | 4.4 % | 0.225 | 61.7 |
| api-845d479c8c-lc5fx | qbl3 | 4.247 | 5.1 % | 0.233 | 54.9 |
| api-845d479c8c-n9dlx | gttm | 3.651 | 4.4 % | 0.246 | 67.3 |
| api-845d479c8c-qmxlh | n2dg | 3.781 | 4.5 % | 0.262 | 69.4 |
| api-845d479c8c-qrpsr | n2dg | 3.781 | 4.5 % | 0.262 | 69.2 |
| api-845d479c8c-rnmf8 | bqkg | 3.701 | 4.4 % | 0.231 | 62.3 |
| api-845d479c8c-rnprq | x783 | 4.304 | 5.2 % | 0.26 | 60.4 |
| api-845d479c8c-sdzsk | 5fmv | 3.839 | 4.6 % | 0.229 | 59.7 |
| api-845d479c8c-v8vnk | bqkg | 4.408 | 5.3 % | 0.236 | 53.5 |
| api-845d479c8c-v9mbp | x783 | 3.578 | 4.3 % | 0.238 | 66.6 |
| api-845d479c8c-wpngj | qbl3 | 3.285 | 3.9 % | 0.215 | 65.5 |

## step-450 (450 users)

Window 2026-12-09T10:18:20.405Z to 2026-12-09T10:22:20.405Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 41.2 % | allocatable CPU |
| node n2dg | 37.7 % | allocatable CPU |
| node qbl3 | 36.7 % | allocatable CPU |
| node bqkg | 36.3 % | allocatable CPU |
| node x783 | 36.1 % | allocatable CPU |
| node 5fmv | 32.9 % | allocatable CPU |
| PostgreSQL VM | 29.4 % | vCPU |
| generator VM | 28.0 % | vCPU |
| Redis VM | 25.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 32.9 % | 1.291 | 3.92 | 19.3 % | 1.201 | 4 api |
| bqkg | 36.3 % | 1.424 | 3.92 | 18.8 % | 1.301 | 4 api |
| gttm | 41.2 % | 1.616 | 3.92 | 23.6 % | 1.432 | 3 api, 1 storefront, 1 worker |
| n2dg | 37.7 % | 1.479 | 3.92 | 21.9 % | 1.271 | 3 api, 1 storefront |
| qbl3 | 36.7 % | 1.439 | 3.92 | 18.7 % | 1.277 | 4 api |
| x783 | 36.1 % | 1.414 | 3.92 | 19.4 % | 1.272 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2ssdh | x783 | 5.662 | 4.5 % | 0.31 | 54.8 |
| api-845d479c8c-2vqzp | x783 | 5.675 | 4.5 % | 0.328 | 57.9 |
| api-845d479c8c-4q7xh | qbl3 | 6.119 | 4.9 % | 0.333 | 54.4 |
| api-845d479c8c-62thf | bqkg | 5.606 | 4.5 % | 0.338 | 60.3 |
| api-845d479c8c-66t8n | n2dg | 5.446 | 4.3 % | 0.302 | 55.5 |
| api-845d479c8c-fsq5q | bqkg | 6.065 | 4.8 % | 0.354 | 58.4 |
| api-845d479c8c-fx5sh | 5fmv | 5.91 | 4.7 % | 0.308 | 52.1 |
| api-845d479c8c-fznld | 5fmv | 5.083 | 4.0 % | 0.284 | 55.9 |
| api-845d479c8c-gsf6s | gttm | 6.157 | 4.9 % | 0.361 | 58.7 |
| api-845d479c8c-hb8xd | 5fmv | 5.306 | 4.2 % | 0.301 | 56.7 |
| api-845d479c8c-hpqrm | gttm | 5.918 | 4.7 % | 0.332 | 56.1 |
| api-845d479c8c-kzx8p | qbl3 | 5.728 | 4.5 % | 0.299 | 52.3 |
| api-845d479c8c-lc5fx | qbl3 | 6.589 | 5.2 % | 0.343 | 52.1 |
| api-845d479c8c-n9dlx | gttm | 5.599 | 4.5 % | 0.3 | 53.6 |
| api-845d479c8c-qmxlh | n2dg | 5.961 | 4.7 % | 0.344 | 57.7 |
| api-845d479c8c-qrpsr | n2dg | 5.701 | 4.5 % | 0.339 | 59.4 |
| api-845d479c8c-rnmf8 | bqkg | 5.174 | 4.1 % | 0.299 | 57.8 |
| api-845d479c8c-rnprq | x783 | 5.771 | 4.6 % | 0.324 | 56.1 |
| api-845d479c8c-sdzsk | 5fmv | 6.038 | 4.8 % | 0.308 | 51 |
| api-845d479c8c-v8vnk | bqkg | 6.242 | 5.0 % | 0.31 | 49.6 |
| api-845d479c8c-v9mbp | x783 | 5.161 | 4.1 % | 0.309 | 59.9 |
| api-845d479c8c-wpngj | qbl3 | 4.9 | 3.9 % | 0.301 | 61.4 |

## step-600 (600 users)

Window 2026-12-09T10:23:20.405Z to 2026-12-09T10:27:20.405Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node x783 | 47.9 % | allocatable CPU |
| node gttm | 47.3 % | allocatable CPU |
| node n2dg | 43.7 % | allocatable CPU |
| node qbl3 | 43.6 % | allocatable CPU |
| node bqkg | 42.9 % | allocatable CPU |
| node 5fmv | 41.0 % | allocatable CPU |
| PostgreSQL VM | 37.0 % | vCPU |
| generator VM | 32.0 % | vCPU |
| Redis VM | 28.2 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 41.0 % | 1.609 | 3.92 | 20.3 % | 1.493 | 4 api |
| bqkg | 42.9 % | 1.682 | 3.92 | 19.7 % | 1.574 | 4 api |
| gttm | 47.3 % | 1.853 | 3.92 | 24.2 % | 1.649 | 3 api, 1 storefront, 1 worker |
| n2dg | 43.7 % | 1.713 | 3.92 | 22.7 % | 1.585 | 3 api, 1 storefront |
| qbl3 | 43.6 % | 1.709 | 3.92 | 19.8 % | 1.559 | 4 api |
| x783 | 47.9 % | 1.878 | 3.92 | 20.0 % | 1.695 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2ssdh | x783 | 8.262 | 5.2 % | 0.424 | 51.3 |
| api-845d479c8c-2vqzp | x783 | 8.529 | 5.3 % | 0.438 | 51.4 |
| api-845d479c8c-4q7xh | qbl3 | 6.522 | 4.1 % | 0.391 | 59.9 |
| api-845d479c8c-62thf | bqkg | 7.549 | 4.7 % | 0.414 | 54.8 |
| api-845d479c8c-66t8n | n2dg | 7.404 | 4.6 % | 0.409 | 55.3 |
| api-845d479c8c-fsq5q | bqkg | 7.201 | 4.5 % | 0.366 | 50.8 |
| api-845d479c8c-fx5sh | 5fmv | 7.731 | 4.8 % | 0.367 | 47.4 |
| api-845d479c8c-fznld | 5fmv | 6.993 | 4.4 % | 0.411 | 58.7 |
| api-845d479c8c-gsf6s | gttm | 7.15 | 4.5 % | 0.392 | 54.8 |
| api-845d479c8c-hb8xd | 5fmv | 6.707 | 4.2 % | 0.374 | 55.8 |
| api-845d479c8c-hpqrm | gttm | 6.674 | 4.2 % | 0.359 | 53.8 |
| api-845d479c8c-kzx8p | qbl3 | 7.9 | 4.9 % | 0.414 | 52.4 |
| api-845d479c8c-lc5fx | qbl3 | 6.849 | 4.3 % | 0.364 | 53.1 |
| api-845d479c8c-n9dlx | gttm | 6.276 | 3.9 % | 0.359 | 57.3 |
| api-845d479c8c-qmxlh | n2dg | 8.322 | 5.2 % | 0.447 | 53.7 |
| api-845d479c8c-qrpsr | n2dg | 6.55 | 4.1 % | 0.363 | 55.4 |
| api-845d479c8c-rnmf8 | bqkg | 7.45 | 4.7 % | 0.413 | 55.4 |
| api-845d479c8c-rnprq | x783 | 7.863 | 4.9 % | 0.418 | 53.1 |
| api-845d479c8c-sdzsk | 5fmv | 6.351 | 4.0 % | 0.342 | 53.8 |
| api-845d479c8c-v8vnk | bqkg | 7.354 | 4.6 % | 0.381 | 51.8 |
| api-845d479c8c-v9mbp | x783 | 7.242 | 4.5 % | 0.415 | 57.4 |
| api-845d479c8c-wpngj | qbl3 | 7.333 | 4.6 % | 0.391 | 53.3 |

## step-900 (900 users)

Window 2026-12-09T10:28:50.405Z to 2026-12-09T10:32:20.405Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 69.5 % | allocatable CPU |
| node x783 | 64.7 % | allocatable CPU |
| node n2dg | 64.5 % | allocatable CPU |
| node qbl3 | 63.7 % | allocatable CPU |
| node bqkg | 63.0 % | allocatable CPU |
| node 5fmv | 62.9 % | allocatable CPU |
| PostgreSQL VM | 56.7 % | vCPU |
| generator VM | 39.0 % | vCPU |
| Redis VM | 38.8 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 5fmv | 62.9 % | 2.464 | 3.92 | 21.3 % | 2.334 | 4 api |
| bqkg | 63.0 % | 2.471 | 3.92 | 20.6 % | 2.302 | 4 api |
| gttm | 69.5 % | 2.725 | 3.92 | 25.1 % | 2.516 | 3 api, 1 storefront, 1 worker |
| n2dg | 64.5 % | 2.53 | 3.92 | 23.6 % | 2.286 | 3 api, 1 storefront |
| qbl3 | 63.7 % | 2.498 | 3.92 | 21.0 % | 2.313 | 4 api |
| x783 | 64.7 % | 2.535 | 3.92 | 21.3 % | 2.289 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-845d479c8c-2ssdh | x783 | 10.56 | 4.5 % | 0.578 | 54.8 |
| api-845d479c8c-2vqzp | x783 | 10.614 | 4.5 % | 0.557 | 52.5 |
| api-845d479c8c-4q7xh | qbl3 | 10.633 | 4.5 % | 0.538 | 50.6 |
| api-845d479c8c-62thf | bqkg | 11.706 | 4.9 % | 0.595 | 50.8 |
| api-845d479c8c-66t8n | n2dg | 10.237 | 4.3 % | 0.552 | 53.9 |
| api-845d479c8c-fsq5q | bqkg | 10.318 | 4.3 % | 0.58 | 56.2 |
| api-845d479c8c-fx5sh | 5fmv | 11.678 | 4.9 % | 0.621 | 53.2 |
| api-845d479c8c-fznld | 5fmv | 11.037 | 4.7 % | 0.598 | 54.2 |
| api-845d479c8c-gsf6s | gttm | 10.524 | 4.4 % | 0.583 | 55.4 |
| api-845d479c8c-hb8xd | 5fmv | 10.869 | 4.6 % | 0.569 | 52.4 |
| api-845d479c8c-hpqrm | gttm | 10.107 | 4.3 % | 0.569 | 56.3 |
| api-845d479c8c-kzx8p | qbl3 | 11.45 | 4.8 % | 0.605 | 52.8 |
| api-845d479c8c-lc5fx | qbl3 | 10.755 | 4.5 % | 0.561 | 52.2 |
| api-845d479c8c-n9dlx | gttm | 10.979 | 4.6 % | 0.567 | 51.7 |
| api-845d479c8c-qmxlh | n2dg | 10.18 | 4.3 % | 0.623 | 61.2 |
| api-845d479c8c-qrpsr | n2dg | 11.007 | 4.6 % | 0.623 | 56.6 |
| api-845d479c8c-rnmf8 | bqkg | 10.221 | 4.3 % | 0.552 | 54 |
| api-845d479c8c-rnprq | x783 | 11.088 | 4.7 % | 0.577 | 52.1 |
| api-845d479c8c-sdzsk | 5fmv | 11.056 | 4.7 % | 0.545 | 49.3 |
| api-845d479c8c-v8vnk | bqkg | 10.59 | 4.5 % | 0.576 | 54.4 |
| api-845d479c8c-v9mbp | x783 | 10.668 | 4.5 % | 0.576 | 54 |
| api-845d479c8c-wpngj | qbl3 | 11.018 | 4.6 % | 0.608 | 55.2 |
