# Balance of cf8cd38-balf2-hpa-capacity-u500-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL e2-standard-4; Redis e2-small; generator e2-standard-2

## step-50 (50 users)

Window 2026-12-06T20:15:51.287Z to 2026-12-06T20:19:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node lkbj | 21.7 % | allocatable CPU |
| node j7fz | 21.3 % | allocatable CPU |
| Redis VM | 18.9 % | reserved vCPU |
| PostgreSQL VM | 13.8 % | vCPU |
| generator VM | 13.1 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq (part of the window) | 17.3 % | 0.794 | 3.92 | 14.5 % | 0.513 | 3 api, 1 api-headroom |
| j7fz | 21.3 % | 0.836 | 3.92 | 17.8 % | 0.738 | 3 api, 1 storefront, 1 worker |
| lkbj | 21.7 % | 0.85 | 3.92 | 16.4 % | 0.716 | 3 api, 1 storefront |
| q5dk (part of the window) | 4.1 % | 0.314 | 3.92 | 5.1 % | 0 | 2 api-headroom |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-8fcw2 | j7fz | 3.435 | 12.6 % | 0.197 | 57.4 |
| api-7c5bd64f78-fz7rl | j7fz | 3.474 | 12.8 % | 0.214 | 61.6 |
| api-7c5bd64f78-j4k7f | ctrq | 1.972 | 7.0 % | 0.179 | 90.5 |
| api-7c5bd64f78-k2s24 | j7fz | 3.624 | 13.3 % | 0.212 | 58.6 |
| api-7c5bd64f78-qcck4 | lkbj | 3.615 | 13.3 % | 0.211 | 58.4 |
| api-7c5bd64f78-qgk9d | lkbj | 3.375 | 12.4 % | 0.215 | 63.7 |
| api-7c5bd64f78-rhtvj | ctrq | 2.647 | 9.4 % | 0.18 | 67.9 |
| api-7c5bd64f78-sftwm | ctrq | 1.601 | 5.7 % | 0.154 | 96.3 |
| api-7c5bd64f78-x2mqp | lkbj | 3.657 | 13.5 % | 0.214 | 58.5 |

## step-100 (100 users)

Window 2026-12-06T20:20:51.287Z to 2026-12-06T20:24:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| Redis VM | 24.7 % | reserved vCPU |
| PostgreSQL VM | 24.3 % | vCPU |
| node jr2s | 23.6 % | allocatable CPU |
| node lkbj | 20.8 % | allocatable CPU |
| node j7fz | 20.3 % | allocatable CPU |
| node ctrq | 19.8 % | allocatable CPU |
| node q5dk | 17.9 % | allocatable CPU |
| generator VM | 15.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 19.8 % | 0.775 | 3.92 | 18.4 % | 0.69 | 4 api |
| j7fz | 20.3 % | 0.797 | 3.92 | 18.6 % | 0.65 | 3 api, 1 storefront, 1 worker |
| jr2s | 23.6 % | 0.917 | 3.92 | 17.4 % | 0.712 | 4 api |
| lkbj | 20.8 % | 0.816 | 3.92 | 17.0 % | 0.685 | 3 api, 1 storefront |
| q5dk | 17.9 % | 0.7 | 3.92 | 17.2 % | 0.647 | 4 api |
| v79p (part of the window) | 8.1 % | 0.464 | 3.92 | 8.2 % | 0.201 | 1 api, 3 api-headroom |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 1.71 | 3.3 % | 0.149 | 87 |
| api-7c5bd64f78-8fcw2 | j7fz | 2.262 | 4.4 % | 0.152 | 67.2 |
| api-7c5bd64f78-fz7rl | j7fz | 3.082 | 6.0 % | 0.171 | 55.5 |
| api-7c5bd64f78-g9ntm | v79p | 2.76 | 5.1 % | 0.201 | 72.7 |
| api-7c5bd64f78-j4k7f | ctrq | 2.629 | 5.1 % | 0.18 | 68.7 |
| api-7c5bd64f78-k2s24 | j7fz | 2.281 | 4.4 % | 0.151 | 66.2 |
| api-7c5bd64f78-kmq4p | jr2s | 2.64 | 5.1 % | 0.183 | 69.2 |
| api-7c5bd64f78-qcck4 | lkbj | 3.883 | 7.5 % | 0.184 | 47.4 |
| api-7c5bd64f78-qgk9d | lkbj | 3.063 | 5.9 % | 0.182 | 59.3 |
| api-7c5bd64f78-qxphq | jr2s | 2.558 | 5.0 % | 0.183 | 71.6 |
| api-7c5bd64f78-rhtvj | ctrq | 2.961 | 5.7 % | 0.169 | 57 |
| api-7c5bd64f78-rn6kq | jr2s | 3.272 | 6.3 % | 0.197 | 60.2 |
| api-7c5bd64f78-sftwm | ctrq | 2.479 | 4.8 % | 0.169 | 68.1 |
| api-7c5bd64f78-tz4xt | q5dk | 2.869 | 5.5 % | 0.163 | 56.7 |
| api-7c5bd64f78-v98nj | ctrq | 1.982 | 3.8 % | 0.171 | 86.5 |
| api-7c5bd64f78-vcfm8 | q5dk | 2.672 | 5.2 % | 0.173 | 64.6 |
| api-7c5bd64f78-wt99g | q5dk | 2.055 | 4.0 % | 0.151 | 73.6 |
| api-7c5bd64f78-x2mqp | lkbj | 3.879 | 7.5 % | 0.193 | 49.8 |
| api-7c5bd64f78-zfj89 | q5dk | 2.767 | 5.3 % | 0.161 | 58.1 |

## step-150 (150 users)

Window 2026-12-06T20:25:51.287Z to 2026-12-06T20:29:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 33.3 % | vCPU |
| Redis VM | 31.4 % | reserved vCPU |
| node v79p | 25.7 % | allocatable CPU |
| node j7fz | 24.3 % | allocatable CPU |
| node ctrq | 22.8 % | allocatable CPU |
| node lkbj | 22.7 % | allocatable CPU |
| node q5dk | 21.5 % | allocatable CPU |
| node jr2s | 20.4 % | allocatable CPU |
| generator VM | 18.0 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 22.8 % | 0.895 | 3.92 | 18.7 % | 0.756 | 4 api |
| j7fz | 24.3 % | 0.951 | 3.92 | 19.0 % | 0.8 | 3 api, 1 storefront, 1 worker |
| jr2s | 20.4 % | 0.802 | 3.92 | 18.2 % | 0.706 | 4 api |
| lkbj | 22.7 % | 0.891 | 3.92 | 17.4 % | 0.738 | 3 api, 1 storefront |
| q5dk | 21.5 % | 0.843 | 3.92 | 18.2 % | 0.706 | 4 api |
| v79p | 25.7 % | 1.006 | 3.92 | 17.7 % | 0.883 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 2.269 | 3.0 % | 0.16 | 70.4 |
| api-7c5bd64f78-5crqt | v79p | 3.895 | 5.2 % | 0.213 | 54.7 |
| api-7c5bd64f78-8fcw2 | j7fz | 3.161 | 4.2 % | 0.17 | 53.7 |
| api-7c5bd64f78-fqf4r | v79p | 3.472 | 4.6 % | 0.228 | 65.6 |
| api-7c5bd64f78-fz7rl | j7fz | 3.746 | 5.0 % | 0.199 | 53.1 |
| api-7c5bd64f78-g9ntm | v79p | 3.778 | 5.0 % | 0.196 | 51.9 |
| api-7c5bd64f78-j4k7f | ctrq | 2.647 | 3.5 % | 0.179 | 67.7 |
| api-7c5bd64f78-k2s24 | j7fz | 3.519 | 4.7 % | 0.198 | 56.2 |
| api-7c5bd64f78-kmq4p | jr2s | 3.34 | 4.5 % | 0.188 | 56.3 |
| api-7c5bd64f78-mr8fn | v79p | 4.432 | 5.9 % | 0.246 | 55.4 |
| api-7c5bd64f78-qcck4 | lkbj | 2.799 | 3.7 % | 0.17 | 60.7 |
| api-7c5bd64f78-qgk9d | lkbj | 2.713 | 3.6 % | 0.184 | 67.8 |
| api-7c5bd64f78-qxphq | jr2s | 2.686 | 3.6 % | 0.184 | 68.3 |
| api-7c5bd64f78-rhtvj | ctrq | 5.007 | 6.7 % | 0.218 | 43.6 |
| api-7c5bd64f78-rn6kq | jr2s | 2.799 | 3.7 % | 0.174 | 62.3 |
| api-7c5bd64f78-sftwm | ctrq | 2.547 | 3.4 % | 0.17 | 66.7 |
| api-7c5bd64f78-tz4xt | q5dk | 4.032 | 5.4 % | 0.192 | 47.5 |
| api-7c5bd64f78-v98nj | ctrq | 3.721 | 5.0 % | 0.189 | 50.7 |
| api-7c5bd64f78-vcfm8 | q5dk | 2.974 | 4.0 % | 0.163 | 54.7 |
| api-7c5bd64f78-wt99g | q5dk | 3.576 | 4.8 % | 0.173 | 48.3 |
| api-7c5bd64f78-x2mqp | lkbj | 4.285 | 5.7 % | 0.218 | 50.8 |
| api-7c5bd64f78-zfj89 | q5dk | 3.467 | 4.6 % | 0.179 | 51.7 |

## step-200 (200 users)

Window 2026-12-06T20:30:51.287Z to 2026-12-06T20:34:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 43.3 % | vCPU |
| Redis VM | 39.8 % | reserved vCPU |
| node v79p | 30.4 % | allocatable CPU |
| node lkbj | 29.9 % | allocatable CPU |
| node j7fz | 29.5 % | allocatable CPU |
| node ctrq | 29.0 % | allocatable CPU |
| node jr2s | 27.8 % | allocatable CPU |
| node q5dk | 26.2 % | allocatable CPU |
| generator VM | 20.3 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 29.0 % | 1.138 | 3.92 | 18.8 % | 1.025 | 4 api |
| j7fz | 29.5 % | 1.156 | 3.92 | 19.3 % | 0.996 | 3 api, 1 storefront, 1 worker |
| jr2s | 27.8 % | 1.09 | 3.92 | 18.7 % | 0.969 | 4 api |
| lkbj | 29.9 % | 1.172 | 3.92 | 17.7 % | 0.983 | 3 api, 1 storefront |
| q5dk | 26.2 % | 1.029 | 3.92 | 18.6 % | 0.922 | 4 api |
| v79p | 30.4 % | 1.19 | 3.92 | 18.8 % | 1.027 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 3.49 | 3.6 % | 0.206 | 58.9 |
| api-7c5bd64f78-5crqt | v79p | 4.345 | 4.4 % | 0.221 | 50.9 |
| api-7c5bd64f78-8fcw2 | j7fz | 4.488 | 4.6 % | 0.255 | 56.7 |
| api-7c5bd64f78-fqf4r | v79p | 4.113 | 4.2 % | 0.243 | 59 |
| api-7c5bd64f78-fz7rl | j7fz | 4.04 | 4.1 % | 0.242 | 59.9 |
| api-7c5bd64f78-g9ntm | v79p | 4.905 | 5.0 % | 0.273 | 55.7 |
| api-7c5bd64f78-j4k7f | ctrq | 4.782 | 4.9 % | 0.26 | 54.3 |
| api-7c5bd64f78-k2s24 | j7fz | 3.296 | 3.4 % | 0.215 | 65.3 |
| api-7c5bd64f78-kmq4p | jr2s | 4.188 | 4.3 % | 0.237 | 56.6 |
| api-7c5bd64f78-mr8fn | v79p | 5.038 | 5.1 % | 0.29 | 57.5 |
| api-7c5bd64f78-qcck4 | lkbj | 5.055 | 5.2 % | 0.282 | 55.8 |
| api-7c5bd64f78-qgk9d | lkbj | 3.542 | 3.6 % | 0.238 | 67.2 |
| api-7c5bd64f78-qxphq | jr2s | 4.41 | 4.5 % | 0.248 | 56.2 |
| api-7c5bd64f78-rhtvj | ctrq | 5.645 | 5.8 % | 0.273 | 48.3 |
| api-7c5bd64f78-rn6kq | jr2s | 5.063 | 5.2 % | 0.278 | 54.9 |
| api-7c5bd64f78-sftwm | ctrq | 4.414 | 4.5 % | 0.226 | 51.1 |
| api-7c5bd64f78-tz4xt | q5dk | 4.44 | 4.5 % | 0.209 | 47 |
| api-7c5bd64f78-v98nj | ctrq | 5.135 | 5.2 % | 0.267 | 52 |
| api-7c5bd64f78-vcfm8 | q5dk | 5.777 | 5.9 % | 0.289 | 50 |
| api-7c5bd64f78-wt99g | q5dk | 4.899 | 5.0 % | 0.23 | 46.9 |
| api-7c5bd64f78-x2mqp | lkbj | 3.955 | 4.0 % | 0.249 | 63 |
| api-7c5bd64f78-zfj89 | q5dk | 2.936 | 3.0 % | 0.195 | 66.3 |

## step-250 (250 users)

Window 2026-12-06T20:35:51.287Z to 2026-12-06T20:39:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 53.2 % | vCPU |
| Redis VM | 45.5 % | reserved vCPU |
| node v79p | 38.3 % | allocatable CPU |
| node j7fz | 37.1 % | allocatable CPU |
| node q5dk | 34.5 % | allocatable CPU |
| node lkbj | 33.7 % | allocatable CPU |
| node jr2s | 33.1 % | allocatable CPU |
| node ctrq | 32.1 % | allocatable CPU |
| generator VM | 20.5 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 32.1 % | 1.258 | 3.92 | 19.2 % | 1.149 | 4 api |
| j7fz | 37.1 % | 1.454 | 3.92 | 19.6 % | 1.299 | 3 api, 1 storefront, 1 worker |
| jr2s | 33.1 % | 1.299 | 3.92 | 18.9 % | 1.131 | 4 api |
| lkbj | 33.7 % | 1.32 | 3.92 | 18.0 % | 1.222 | 3 api, 1 storefront |
| q5dk | 34.5 % | 1.353 | 3.92 | 19.3 % | 1.207 | 4 api |
| v79p | 38.3 % | 1.501 | 3.92 | 19.2 % | 1.367 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 5.047 | 4.2 % | 0.297 | 58.7 |
| api-7c5bd64f78-5crqt | v79p | 5.359 | 4.5 % | 0.334 | 62.3 |
| api-7c5bd64f78-8fcw2 | j7fz | 5.546 | 4.6 % | 0.328 | 59.1 |
| api-7c5bd64f78-fqf4r | v79p | 4.835 | 4.0 % | 0.329 | 68 |
| api-7c5bd64f78-fz7rl | j7fz | 6.417 | 5.3 % | 0.312 | 48.6 |
| api-7c5bd64f78-g9ntm | v79p | 6.13 | 5.1 % | 0.358 | 58.3 |
| api-7c5bd64f78-j4k7f | ctrq | 6.027 | 5.0 % | 0.304 | 50.5 |
| api-7c5bd64f78-k2s24 | j7fz | 5.721 | 4.8 % | 0.301 | 52.7 |
| api-7c5bd64f78-kmq4p | jr2s | 4.491 | 3.7 % | 0.261 | 58.1 |
| api-7c5bd64f78-mr8fn | v79p | 4.68 | 3.9 % | 0.347 | 74.1 |
| api-7c5bd64f78-qcck4 | lkbj | 6.637 | 5.5 % | 0.364 | 54.8 |
| api-7c5bd64f78-qgk9d | lkbj | 5.718 | 4.8 % | 0.295 | 51.5 |
| api-7c5bd64f78-qxphq | jr2s | 5.746 | 4.8 % | 0.312 | 54.3 |
| api-7c5bd64f78-rhtvj | ctrq | 4.821 | 4.0 % | 0.256 | 53.2 |
| api-7c5bd64f78-rn6kq | jr2s | 4.817 | 4.0 % | 0.262 | 54.4 |
| api-7c5bd64f78-sftwm | ctrq | 5.099 | 4.2 % | 0.301 | 59.1 |
| api-7c5bd64f78-tz4xt | q5dk | 5.892 | 4.9 % | 0.312 | 53 |
| api-7c5bd64f78-v98nj | ctrq | 4.525 | 3.8 % | 0.287 | 63.4 |
| api-7c5bd64f78-vcfm8 | q5dk | 6.696 | 5.6 % | 0.323 | 48.3 |
| api-7c5bd64f78-wt99g | q5dk | 5.649 | 4.7 % | 0.28 | 49.5 |
| api-7c5bd64f78-x2mqp | lkbj | 4.963 | 4.1 % | 0.31 | 62.5 |
| api-7c5bd64f78-zfj89 | q5dk | 5.425 | 4.5 % | 0.292 | 53.8 |

## step-300 (300 users)

Window 2026-12-06T20:40:51.287Z to 2026-12-06T20:44:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 59.6 % | vCPU |
| Redis VM | 50.4 % | reserved vCPU |
| node j7fz | 43.8 % | allocatable CPU |
| node v79p | 43.1 % | allocatable CPU |
| node jr2s | 39.4 % | allocatable CPU |
| node ctrq | 38.6 % | allocatable CPU |
| node lkbj | 38.3 % | allocatable CPU |
| node q5dk | 36.4 % | allocatable CPU |
| generator VM | 21.9 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 38.6 % | 1.512 | 3.92 | 19.5 % | 1.354 | 4 api |
| j7fz | 43.8 % | 1.718 | 3.92 | 20.0 % | 1.553 | 3 api, 1 storefront, 1 worker |
| jr2s | 39.4 % | 1.544 | 3.92 | 19.3 % | 1.478 | 4 api |
| lkbj | 38.3 % | 1.503 | 3.92 | 18.4 % | 1.322 | 3 api, 1 storefront |
| q5dk | 36.4 % | 1.427 | 3.92 | 19.4 % | 1.291 | 4 api |
| v79p | 43.1 % | 1.689 | 3.92 | 19.5 % | 1.525 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 6.151 | 4.3 % | 0.343 | 55.8 |
| api-7c5bd64f78-5crqt | v79p | 6.413 | 4.5 % | 0.402 | 62.7 |
| api-7c5bd64f78-8fcw2 | j7fz | 8.29 | 5.8 % | 0.393 | 47.5 |
| api-7c5bd64f78-fqf4r | v79p | 5.622 | 3.9 % | 0.349 | 62.1 |
| api-7c5bd64f78-fz7rl | j7fz | 6.024 | 4.2 % | 0.341 | 56.7 |
| api-7c5bd64f78-g9ntm | v79p | 7.826 | 5.4 % | 0.394 | 50.4 |
| api-7c5bd64f78-j4k7f | ctrq | 6.334 | 4.4 % | 0.311 | 49 |
| api-7c5bd64f78-k2s24 | j7fz | 7.105 | 4.9 % | 0.374 | 52.6 |
| api-7c5bd64f78-kmq4p | jr2s | 6.296 | 4.4 % | 0.366 | 58.2 |
| api-7c5bd64f78-mr8fn | v79p | 5.795 | 4.0 % | 0.379 | 65.5 |
| api-7c5bd64f78-qcck4 | lkbj | 5.598 | 3.9 % | 0.302 | 54 |
| api-7c5bd64f78-qgk9d | lkbj | 6.737 | 4.7 % | 0.362 | 53.7 |
| api-7c5bd64f78-qxphq | jr2s | 7.07 | 4.9 % | 0.383 | 54.2 |
| api-7c5bd64f78-rhtvj | ctrq | 6.412 | 4.5 % | 0.338 | 52.7 |
| api-7c5bd64f78-rn6kq | jr2s | 7.395 | 5.1 % | 0.386 | 52.1 |
| api-7c5bd64f78-sftwm | ctrq | 7.088 | 4.9 % | 0.353 | 49.7 |
| api-7c5bd64f78-tz4xt | q5dk | 5.594 | 3.9 % | 0.288 | 51.4 |
| api-7c5bd64f78-v98nj | ctrq | 7.062 | 4.9 % | 0.353 | 50 |
| api-7c5bd64f78-vcfm8 | q5dk | 6.713 | 4.7 % | 0.335 | 49.8 |
| api-7c5bd64f78-wt99g | q5dk | 5.966 | 4.1 % | 0.321 | 53.8 |
| api-7c5bd64f78-x2mqp | lkbj | 6.152 | 4.3 % | 0.356 | 57.9 |
| api-7c5bd64f78-zfj89 | q5dk | 6.508 | 4.5 % | 0.348 | 53.4 |

## step-400 (400 users)

Window 2026-12-06T20:45:51.287Z to 2026-12-06T20:49:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 80.9 % | vCPU |
| Redis VM | 60.2 % | reserved vCPU |
| node j7fz | 58.6 % | allocatable CPU |
| node v79p | 57.0 % | allocatable CPU |
| node lkbj | 51.1 % | allocatable CPU |
| node jr2s | 49.6 % | allocatable CPU |
| node ctrq | 48.3 % | allocatable CPU |
| node q5dk | 48.3 % | allocatable CPU |
| generator VM | 25.9 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 48.3 % | 1.895 | 3.92 | 19.7 % | 1.757 | 4 api |
| j7fz | 58.6 % | 2.297 | 3.92 | 20.2 % | 2.076 | 3 api, 1 storefront, 1 worker |
| jr2s | 49.6 % | 1.945 | 3.92 | 19.6 % | 1.822 | 4 api |
| lkbj | 51.1 % | 2.003 | 3.92 | 18.7 % | 1.865 | 3 api, 1 storefront |
| q5dk | 48.3 % | 1.893 | 3.92 | 19.6 % | 1.767 | 4 api |
| v79p | 57.0 % | 2.233 | 3.92 | 19.8 % | 2.068 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 7.006 | 3.7 % | 0.45 | 64.2 |
| api-7c5bd64f78-5crqt | v79p | 8.158 | 4.3 % | 0.507 | 62.2 |
| api-7c5bd64f78-8fcw2 | j7fz | 9.181 | 4.9 % | 0.515 | 56.1 |
| api-7c5bd64f78-fqf4r | v79p | 9.579 | 5.1 % | 0.527 | 55 |
| api-7c5bd64f78-fz7rl | j7fz | 9.374 | 5.0 % | 0.54 | 57.6 |
| api-7c5bd64f78-g9ntm | v79p | 8.723 | 4.6 % | 0.52 | 59.6 |
| api-7c5bd64f78-j4k7f | ctrq | 7.578 | 4.0 % | 0.436 | 57.5 |
| api-7c5bd64f78-k2s24 | j7fz | 9.702 | 5.2 % | 0.478 | 49.3 |
| api-7c5bd64f78-kmq4p | jr2s | 8 | 4.2 % | 0.456 | 57 |
| api-7c5bd64f78-mr8fn | v79p | 9.655 | 5.1 % | 0.515 | 53.3 |
| api-7c5bd64f78-qcck4 | lkbj | 8.914 | 4.7 % | 0.497 | 55.8 |
| api-7c5bd64f78-qgk9d | lkbj | 8.523 | 4.5 % | 0.489 | 57.3 |
| api-7c5bd64f78-qxphq | jr2s | 8.444 | 4.5 % | 0.45 | 53.3 |
| api-7c5bd64f78-rhtvj | ctrq | 9.523 | 5.0 % | 0.453 | 47.6 |
| api-7c5bd64f78-rn6kq | jr2s | 8.96 | 4.8 % | 0.466 | 52 |
| api-7c5bd64f78-sftwm | ctrq | 7.899 | 4.2 % | 0.434 | 55 |
| api-7c5bd64f78-tz4xt | q5dk | 7.832 | 4.2 % | 0.417 | 53.3 |
| api-7c5bd64f78-v98nj | ctrq | 7.545 | 4.0 % | 0.433 | 57.4 |
| api-7c5bd64f78-vcfm8 | q5dk | 7.055 | 3.7 % | 0.42 | 59.6 |
| api-7c5bd64f78-wt99g | q5dk | 8.89 | 4.7 % | 0.439 | 49.3 |
| api-7c5bd64f78-x2mqp | lkbj | 8.746 | 4.6 % | 0.489 | 55.9 |
| api-7c5bd64f78-zfj89 | q5dk | 9.302 | 4.9 % | 0.49 | 52.7 |

## step-500 (500 users)

Window 2026-12-06T20:50:51.287Z to 2026-12-06T20:54:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 95.3 % | vCPU |
| node v79p | 67.0 % | allocatable CPU |
| Redis VM | 65.6 % | reserved vCPU |
| node jr2s | 64.8 % | allocatable CPU |
| node j7fz | 64.5 % | allocatable CPU |
| node lkbj | 60.1 % | allocatable CPU |
| node ctrq | 59.8 % | allocatable CPU |
| node q5dk | 58.8 % | allocatable CPU |
| generator VM | 27.6 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 59.8 % | 2.345 | 3.92 | 19.9 % | 2.185 | 4 api |
| j7fz | 64.5 % | 2.527 | 3.92 | 20.7 % | 2.502 | 3 api, 1 storefront, 1 worker |
| jr2s | 64.8 % | 2.542 | 3.92 | 19.8 % | 2.384 | 4 api |
| lkbj | 60.1 % | 2.355 | 3.92 | 18.9 % | 2.15 | 3 api, 1 storefront |
| q5dk | 58.8 % | 2.306 | 3.92 | 19.8 % | 2.183 | 4 api |
| v79p | 67.0 % | 2.627 | 3.92 | 19.9 % | 2.585 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 10.189 | 4.5 % | 0.572 | 56.2 |
| api-7c5bd64f78-5crqt | v79p | 8.985 | 4.0 % | 0.626 | 69.7 |
| api-7c5bd64f78-8fcw2 | j7fz | 10.149 | 4.5 % | 0.62 | 61 |
| api-7c5bd64f78-fqf4r | v79p | 10.748 | 4.8 % | 0.649 | 60.4 |
| api-7c5bd64f78-fz7rl | j7fz | 10.52 | 4.7 % | 0.605 | 57.5 |
| api-7c5bd64f78-g9ntm | v79p | 9.466 | 4.2 % | 0.628 | 66.3 |
| api-7c5bd64f78-j4k7f | ctrq | 10.288 | 4.6 % | 0.571 | 55.5 |
| api-7c5bd64f78-k2s24 | j7fz | 9.62 | 4.3 % | 0.582 | 60.5 |
| api-7c5bd64f78-kmq4p | jr2s | 11.093 | 4.9 % | 0.587 | 52.9 |
| api-7c5bd64f78-mr8fn | v79p | 10.45 | 4.6 % | 0.682 | 65.2 |
| api-7c5bd64f78-qcck4 | lkbj | 8.986 | 4.0 % | 0.532 | 59.2 |
| api-7c5bd64f78-qgk9d | lkbj | 11.334 | 5.0 % | 0.588 | 51.9 |
| api-7c5bd64f78-qxphq | jr2s | 11.406 | 5.1 % | 0.636 | 55.7 |
| api-7c5bd64f78-rhtvj | ctrq | 8.709 | 3.9 % | 0.51 | 58.6 |
| api-7c5bd64f78-rn6kq | jr2s | 10.061 | 4.5 % | 0.589 | 58.6 |
| api-7c5bd64f78-sftwm | ctrq | 10.428 | 4.6 % | 0.584 | 56 |
| api-7c5bd64f78-tz4xt | q5dk | 10.1 | 4.5 % | 0.503 | 49.8 |
| api-7c5bd64f78-v98nj | ctrq | 9.206 | 4.1 % | 0.52 | 56.4 |
| api-7c5bd64f78-vcfm8 | q5dk | 10.459 | 4.6 % | 0.524 | 50.1 |
| api-7c5bd64f78-wt99g | q5dk | 12.38 | 5.5 % | 0.602 | 48.6 |
| api-7c5bd64f78-x2mqp | lkbj | 10.515 | 4.7 % | 0.559 | 53.2 |
| api-7c5bd64f78-zfj89 | q5dk | 10.408 | 4.6 % | 0.554 | 53.2 |

## recovery (50 users)

Window 2026-12-06T20:54:51.287Z to 2026-12-06T21:00:51.287Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 28.6 % | vCPU |
| Redis VM | 28.1 % | reserved vCPU |
| node j7fz | 23.5 % | allocatable CPU |
| node v79p | 23.2 % | allocatable CPU |
| node jr2s | 20.5 % | allocatable CPU |
| node ctrq | 20.2 % | allocatable CPU |
| node lkbj | 20.0 % | allocatable CPU |
| node q5dk | 18.9 % | allocatable CPU |
| generator VM | 15.7 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| ctrq | 20.2 % | 0.791 | 3.92 | 17.2 % | 0.702 | 4 api |
| j7fz | 23.5 % | 0.922 | 3.92 | 19.3 % | 0.746 | 3 api, 1 storefront, 1 worker |
| jr2s | 20.5 % | 0.804 | 3.92 | 17.2 % | 0.705 | 4 api |
| lkbj | 20.0 % | 0.785 | 3.92 | 16.9 % | 0.651 | 3 api, 1 storefront |
| q5dk | 18.9 % | 0.741 | 3.92 | 17.0 % | 0.646 | 4 api |
| v79p | 23.2 % | 0.91 | 3.92 | 17.9 % | 0.755 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-55cr4 | jr2s | 2.227 | 3.9 % | 0.182 | 81.7 |
| api-7c5bd64f78-5crqt | v79p | 2.638 | 4.6 % | 0.21 | 79.5 |
| api-7c5bd64f78-8fcw2 | j7fz | 2.648 | 4.7 % | 0.173 | 65.3 |
| api-7c5bd64f78-fqf4r | v79p | 2.417 | 4.2 % | 0.182 | 75.3 |
| api-7c5bd64f78-fz7rl | j7fz | 2.705 | 4.8 % | 0.168 | 62 |
| api-7c5bd64f78-g9ntm | v79p | 2.499 | 4.4 % | 0.176 | 70.3 |
| api-7c5bd64f78-j4k7f | ctrq | 2.535 | 4.5 % | 0.164 | 64.7 |
| api-7c5bd64f78-k2s24 | j7fz | 2.911 | 5.1 % | 0.182 | 62.6 |
| api-7c5bd64f78-kmq4p | jr2s | 2.708 | 4.8 % | 0.169 | 62.3 |
| api-7c5bd64f78-mr8fn | v79p | 2.733 | 4.8 % | 0.187 | 68.6 |
| api-7c5bd64f78-qcck4 | lkbj | 2.202 | 3.9 % | 0.166 | 75.4 |
| api-7c5bd64f78-qgk9d | lkbj | 2.74 | 4.8 % | 0.173 | 63 |
| api-7c5bd64f78-qxphq | jr2s | 2.477 | 4.3 % | 0.168 | 67.8 |
| api-7c5bd64f78-rhtvj | ctrq | 2.222 | 3.9 % | 0.167 | 75.3 |
| api-7c5bd64f78-rn6kq | jr2s | 2.319 | 4.1 % | 0.186 | 80.4 |
| api-7c5bd64f78-sftwm | ctrq | 3.272 | 5.7 % | 0.208 | 63.5 |
| api-7c5bd64f78-tz4xt | q5dk | 2.076 | 3.6 % | 0.139 | 67.2 |
| api-7c5bd64f78-v98nj | ctrq | 2.38 | 4.2 % | 0.163 | 68.5 |
| api-7c5bd64f78-vcfm8 | q5dk | 2.764 | 4.8 % | 0.178 | 64.6 |
| api-7c5bd64f78-wt99g | q5dk | 3.189 | 5.6 % | 0.161 | 50.5 |
| api-7c5bd64f78-x2mqp | lkbj | 2.307 | 4.0 % | 0.172 | 74.7 |
| api-7c5bd64f78-zfj89 | q5dk | 2.986 | 5.2 % | 0.167 | 55.9 |
