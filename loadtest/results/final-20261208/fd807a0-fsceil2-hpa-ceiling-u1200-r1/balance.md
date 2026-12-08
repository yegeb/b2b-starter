# Balance of fd807a0-fsceil2-hpa-ceiling-u1200-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-500 (500 users)

Window 2026-12-08T13:14:39.766Z to 2026-12-08T13:18:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 49.3 % | allocatable CPU |
| node rxqb | 46.5 % | allocatable CPU |
| node 85mq | 43.9 % | allocatable CPU |
| node m5tq | 42.8 % | allocatable CPU |
| node dvmb | 41.7 % | allocatable CPU |
| PostgreSQL VM | 41.2 % | vCPU |
| node cqfp | 40.2 % | allocatable CPU |
| Redis VM | 35.0 % | reserved vCPU |
| generator VM | 31.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 43.9 % | 1.722 | 3.92 | 18.8 % | 1.564 | 4 api |
| cqfp | 40.2 % | 1.575 | 3.92 | 19.1 % | 1.496 | 4 api |
| dvmb | 41.7 % | 1.636 | 3.92 | 19.5 % | 1.471 | 4 api |
| hlh7 | 49.3 % | 1.933 | 3.92 | 21.6 % | 1.721 | 3 api, 1 storefront, 1 worker |
| m5tq | 42.8 % | 1.676 | 3.92 | 19.1 % | 1.476 | 4 api |
| rxqb | 46.5 % | 1.823 | 3.92 | 20.2 % | 1.606 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 6.62 | 4.8 % | 0.399 | 60.2 |
| api-6cf4f887d6-4m494 | hlh7 | 6.726 | 4.9 % | 0.376 | 55.9 |
| api-6cf4f887d6-68frh | hlh7 | 6.551 | 4.7 % | 0.388 | 59.2 |
| api-6cf4f887d6-7ffx5 | rxqb | 6.948 | 5.0 % | 0.429 | 61.8 |
| api-6cf4f887d6-7qlq9 | m5tq | 6.47 | 4.7 % | 0.376 | 58 |
| api-6cf4f887d6-85vqd | 85mq | 5.857 | 4.2 % | 0.38 | 64.9 |
| api-6cf4f887d6-895df | cqfp | 6.4 | 4.6 % | 0.352 | 55 |
| api-6cf4f887d6-96hr5 | rxqb | 6.22 | 4.5 % | 0.421 | 67.6 |
| api-6cf4f887d6-999tb | dvmb | 5.909 | 4.3 % | 0.357 | 60.4 |
| api-6cf4f887d6-b8fm6 | 85mq | 6.342 | 4.6 % | 0.422 | 66.5 |
| api-6cf4f887d6-gzzqw | cqfp | 6.193 | 4.5 % | 0.382 | 61.7 |
| api-6cf4f887d6-hct2k | cqfp | 6.654 | 4.8 % | 0.385 | 57.8 |
| api-6cf4f887d6-hftfg | 85mq | 5.821 | 4.2 % | 0.392 | 67.3 |
| api-6cf4f887d6-ks5wb | cqfp | 6.074 | 4.4 % | 0.378 | 62.2 |
| api-6cf4f887d6-kxnjc | hlh7 | 5.85 | 4.2 % | 0.356 | 60.8 |
| api-6cf4f887d6-m8xc6 | dvmb | 6.067 | 4.4 % | 0.357 | 58.8 |
| api-6cf4f887d6-mh97d | dvmb | 5.879 | 4.3 % | 0.359 | 61 |
| api-6cf4f887d6-nxrgs | m5tq | 6.883 | 5.0 % | 0.399 | 58 |
| api-6cf4f887d6-p5k4c | m5tq | 6.295 | 4.6 % | 0.344 | 54.7 |
| api-6cf4f887d6-qhh2x | 85mq | 6.076 | 4.4 % | 0.371 | 61 |
| api-6cf4f887d6-tl92f | m5tq | 6.02 | 4.4 % | 0.357 | 59.3 |
| api-6cf4f887d6-z5hkw | rxqb | 6.233 | 4.5 % | 0.438 | 70.3 |

## step-600 (600 users)

Window 2026-12-08T13:19:39.766Z to 2026-12-08T13:23:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 56.0 % | allocatable CPU |
| PostgreSQL VM | 48.8 % | vCPU |
| node 85mq | 48.8 % | allocatable CPU |
| node dvmb | 48.6 % | allocatable CPU |
| node m5tq | 48.0 % | allocatable CPU |
| node rxqb | 47.2 % | allocatable CPU |
| node cqfp | 46.6 % | allocatable CPU |
| Redis VM | 36.5 % | reserved vCPU |
| generator VM | 35.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 48.8 % | 1.911 | 3.92 | 19.8 % | 1.764 | 4 api |
| cqfp | 46.6 % | 1.827 | 3.92 | 20.4 % | 1.692 | 4 api |
| dvmb | 48.6 % | 1.906 | 3.92 | 20.7 % | 1.709 | 4 api |
| hlh7 | 56.0 % | 2.196 | 3.92 | 22.8 % | 2.033 | 3 api, 1 storefront, 1 worker |
| m5tq | 48.0 % | 1.883 | 3.92 | 20.3 % | 1.709 | 4 api |
| rxqb | 47.2 % | 1.85 | 3.92 | 21.0 % | 1.675 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 6.649 | 4.1 % | 0.457 | 68.8 |
| api-6cf4f887d6-4m494 | hlh7 | 7.135 | 4.4 % | 0.442 | 62 |
| api-6cf4f887d6-68frh | hlh7 | 7.735 | 4.8 % | 0.462 | 59.7 |
| api-6cf4f887d6-7ffx5 | rxqb | 7.565 | 4.7 % | 0.475 | 62.8 |
| api-6cf4f887d6-7qlq9 | m5tq | 7.204 | 4.5 % | 0.412 | 57.2 |
| api-6cf4f887d6-85vqd | 85mq | 7.296 | 4.5 % | 0.431 | 59.1 |
| api-6cf4f887d6-895df | cqfp | 6.758 | 4.2 % | 0.419 | 61.9 |
| api-6cf4f887d6-96hr5 | rxqb | 6.933 | 4.3 % | 0.423 | 61.1 |
| api-6cf4f887d6-999tb | dvmb | 7.237 | 4.5 % | 0.378 | 52.2 |
| api-6cf4f887d6-b8fm6 | 85mq | 7.26 | 4.5 % | 0.438 | 60.4 |
| api-6cf4f887d6-gzzqw | cqfp | 8.218 | 5.1 % | 0.433 | 52.6 |
| api-6cf4f887d6-hct2k | cqfp | 7.138 | 4.5 % | 0.428 | 60 |
| api-6cf4f887d6-hftfg | 85mq | 6.699 | 4.2 % | 0.414 | 61.8 |
| api-6cf4f887d6-ks5wb | cqfp | 7.219 | 4.5 % | 0.413 | 57.2 |
| api-6cf4f887d6-kxnjc | hlh7 | 7.489 | 4.7 % | 0.43 | 57.4 |
| api-6cf4f887d6-m8xc6 | dvmb | 7.274 | 4.5 % | 0.454 | 62.4 |
| api-6cf4f887d6-mh97d | dvmb | 6.846 | 4.3 % | 0.42 | 61.4 |
| api-6cf4f887d6-nxrgs | m5tq | 7.008 | 4.4 % | 0.412 | 58.7 |
| api-6cf4f887d6-p5k4c | m5tq | 7.471 | 4.7 % | 0.445 | 59.6 |
| api-6cf4f887d6-qhh2x | 85mq | 7.974 | 5.0 % | 0.481 | 60.3 |
| api-6cf4f887d6-tl92f | m5tq | 8.381 | 5.2 % | 0.44 | 52.5 |
| api-6cf4f887d6-z5hkw | rxqb | 7.052 | 4.4 % | 0.447 | 63.4 |

## step-700 (700 users)

Window 2026-12-08T13:24:39.766Z to 2026-12-08T13:28:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 65.4 % | allocatable CPU |
| node dvmb | 57.4 % | allocatable CPU |
| PostgreSQL VM | 57.0 % | vCPU |
| node 85mq | 54.0 % | allocatable CPU |
| node m5tq | 52.6 % | allocatable CPU |
| node cqfp | 52.6 % | allocatable CPU |
| node rxqb | 52.3 % | allocatable CPU |
| generator VM | 43.4 % | vCPU |
| Redis VM | 42.3 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 54.0 % | 2.116 | 3.92 | 20.7 % | 1.961 | 4 api |
| cqfp | 52.6 % | 2.063 | 3.92 | 21.0 % | 1.865 | 4 api |
| dvmb | 57.4 % | 2.25 | 3.92 | 21.2 % | 2.094 | 4 api |
| hlh7 | 65.4 % | 2.564 | 3.92 | 23.6 % | 2.284 | 3 api, 1 storefront, 1 worker |
| m5tq | 52.6 % | 2.064 | 3.92 | 20.9 % | 1.876 | 4 api |
| rxqb | 52.3 % | 2.049 | 3.92 | 21.6 % | 1.883 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 8.927 | 4.8 % | 0.532 | 59.6 |
| api-6cf4f887d6-4m494 | hlh7 | 8.067 | 4.4 % | 0.486 | 60.2 |
| api-6cf4f887d6-68frh | hlh7 | 8.435 | 4.6 % | 0.534 | 63.3 |
| api-6cf4f887d6-7ffx5 | rxqb | 8.768 | 4.7 % | 0.506 | 57.7 |
| api-6cf4f887d6-7qlq9 | m5tq | 9.257 | 5.0 % | 0.482 | 52.1 |
| api-6cf4f887d6-85vqd | 85mq | 9.283 | 5.0 % | 0.504 | 54.3 |
| api-6cf4f887d6-895df | cqfp | 8.405 | 4.5 % | 0.477 | 56.7 |
| api-6cf4f887d6-96hr5 | rxqb | 8.052 | 4.3 % | 0.49 | 60.8 |
| api-6cf4f887d6-999tb | dvmb | 8.247 | 4.5 % | 0.525 | 63.6 |
| api-6cf4f887d6-b8fm6 | 85mq | 8.943 | 4.8 % | 0.514 | 57.5 |
| api-6cf4f887d6-gzzqw | cqfp | 8.213 | 4.4 % | 0.464 | 56.4 |
| api-6cf4f887d6-hct2k | cqfp | 7.865 | 4.2 % | 0.473 | 60.1 |
| api-6cf4f887d6-hftfg | 85mq | 7.96 | 4.3 % | 0.474 | 59.5 |
| api-6cf4f887d6-ks5wb | cqfp | 8.038 | 4.3 % | 0.452 | 56.2 |
| api-6cf4f887d6-kxnjc | hlh7 | 9.556 | 5.2 % | 0.52 | 54.4 |
| api-6cf4f887d6-m8xc6 | dvmb | 8.119 | 4.4 % | 0.508 | 62.6 |
| api-6cf4f887d6-mh97d | dvmb | 8.674 | 4.7 % | 0.529 | 61 |
| api-6cf4f887d6-nxrgs | m5tq | 7.606 | 4.1 % | 0.454 | 59.6 |
| api-6cf4f887d6-p5k4c | m5tq | 8.133 | 4.4 % | 0.467 | 57.4 |
| api-6cf4f887d6-qhh2x | 85mq | 7.952 | 4.3 % | 0.469 | 59 |
| api-6cf4f887d6-tl92f | m5tq | 8.075 | 4.4 % | 0.474 | 58.7 |
| api-6cf4f887d6-z5hkw | rxqb | 8.398 | 4.5 % | 0.504 | 60 |

## step-800 (800 users)

Window 2026-12-08T13:29:39.766Z to 2026-12-08T13:33:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 72.9 % | allocatable CPU |
| PostgreSQL VM | 68.3 % | vCPU |
| node dvmb | 62.9 % | allocatable CPU |
| node 85mq | 62.4 % | allocatable CPU |
| node cqfp | 62.4 % | allocatable CPU |
| node rxqb | 61.8 % | allocatable CPU |
| node m5tq | 59.4 % | allocatable CPU |
| Redis VM | 49.9 % | reserved vCPU |
| generator VM | 39.1 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 62.4 % | 2.448 | 3.92 | 21.2 % | 2.28 | 4 api |
| cqfp | 62.4 % | 2.446 | 3.92 | 21.4 % | 2.272 | 4 api |
| dvmb | 62.9 % | 2.464 | 3.92 | 21.6 % | 2.279 | 4 api |
| hlh7 | 72.9 % | 2.859 | 3.92 | 24.3 % | 2.632 | 3 api, 1 storefront, 1 worker |
| m5tq | 59.4 % | 2.327 | 3.92 | 21.4 % | 2.267 | 4 api |
| rxqb | 61.8 % | 2.42 | 3.92 | 22.4 % | 2.228 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 9.666 | 4.5 % | 0.55 | 56.9 |
| api-6cf4f887d6-4m494 | hlh7 | 9.144 | 4.3 % | 0.587 | 64.2 |
| api-6cf4f887d6-68frh | hlh7 | 9.541 | 4.5 % | 0.594 | 62.2 |
| api-6cf4f887d6-7ffx5 | rxqb | 10.157 | 4.7 % | 0.591 | 58.2 |
| api-6cf4f887d6-7qlq9 | m5tq | 9.523 | 4.4 % | 0.564 | 59.3 |
| api-6cf4f887d6-85vqd | 85mq | 9.025 | 4.2 % | 0.529 | 58.7 |
| api-6cf4f887d6-895df | cqfp | 9.109 | 4.2 % | 0.528 | 57.9 |
| api-6cf4f887d6-96hr5 | rxqb | 9.104 | 4.2 % | 0.614 | 67.4 |
| api-6cf4f887d6-999tb | dvmb | 9.466 | 4.4 % | 0.559 | 59 |
| api-6cf4f887d6-b8fm6 | 85mq | 10.089 | 4.7 % | 0.584 | 57.9 |
| api-6cf4f887d6-gzzqw | cqfp | 11.208 | 5.2 % | 0.613 | 54.7 |
| api-6cf4f887d6-hct2k | cqfp | 9.06 | 4.2 % | 0.561 | 61.9 |
| api-6cf4f887d6-hftfg | 85mq | 9.53 | 4.4 % | 0.602 | 63.2 |
| api-6cf4f887d6-ks5wb | cqfp | 9.497 | 4.4 % | 0.57 | 60 |
| api-6cf4f887d6-kxnjc | hlh7 | 10.229 | 4.8 % | 0.63 | 61.6 |
| api-6cf4f887d6-m8xc6 | dvmb | 10.043 | 4.7 % | 0.577 | 57.5 |
| api-6cf4f887d6-mh97d | dvmb | 10.149 | 4.7 % | 0.594 | 58.5 |
| api-6cf4f887d6-nxrgs | m5tq | 9.756 | 4.5 % | 0.565 | 57.9 |
| api-6cf4f887d6-p5k4c | m5tq | 9.974 | 4.7 % | 0.551 | 55.2 |
| api-6cf4f887d6-qhh2x | 85mq | 9.38 | 4.4 % | 0.564 | 60.2 |
| api-6cf4f887d6-tl92f | m5tq | 10.784 | 5.0 % | 0.587 | 54.4 |
| api-6cf4f887d6-z5hkw | rxqb | 9.977 | 4.7 % | 0.608 | 60.9 |

## step-900 (900 users)

Window 2026-12-08T13:34:39.766Z to 2026-12-08T13:38:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 78.9 % | allocatable CPU |
| PostgreSQL VM | 74.5 % | vCPU |
| node dvmb | 70.4 % | allocatable CPU |
| node 85mq | 69.9 % | allocatable CPU |
| node rxqb | 68.5 % | allocatable CPU |
| node m5tq | 67.6 % | allocatable CPU |
| node cqfp | 66.6 % | allocatable CPU |
| Redis VM | 51.9 % | reserved vCPU |
| generator VM | 43.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 69.9 % | 2.741 | 3.92 | 21.6 % | 2.563 | 4 api |
| cqfp | 66.6 % | 2.612 | 3.92 | 21.8 % | 2.436 | 4 api |
| dvmb | 70.4 % | 2.759 | 3.92 | 22.0 % | 2.519 | 4 api |
| hlh7 | 78.9 % | 3.094 | 3.92 | 25.2 % | 2.859 | 3 api, 1 storefront, 1 worker |
| m5tq | 67.6 % | 2.652 | 3.92 | 21.7 % | 2.506 | 4 api |
| rxqb | 68.5 % | 2.687 | 3.92 | 22.9 % | 2.451 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 10.624 | 4.5 % | 0.627 | 59 |
| api-6cf4f887d6-4m494 | hlh7 | 11.116 | 4.7 % | 0.653 | 58.7 |
| api-6cf4f887d6-68frh | hlh7 | 10.375 | 4.4 % | 0.671 | 64.6 |
| api-6cf4f887d6-7ffx5 | rxqb | 11.011 | 4.7 % | 0.651 | 59.2 |
| api-6cf4f887d6-7qlq9 | m5tq | 10.625 | 4.5 % | 0.637 | 59.9 |
| api-6cf4f887d6-85vqd | 85mq | 11.804 | 5.0 % | 0.673 | 57 |
| api-6cf4f887d6-895df | cqfp | 10.312 | 4.4 % | 0.599 | 58.1 |
| api-6cf4f887d6-96hr5 | rxqb | 11.396 | 4.9 % | 0.686 | 60.2 |
| api-6cf4f887d6-999tb | dvmb | 11.027 | 4.7 % | 0.655 | 59.4 |
| api-6cf4f887d6-b8fm6 | 85mq | 10.782 | 4.6 % | 0.641 | 59.4 |
| api-6cf4f887d6-gzzqw | cqfp | 10.251 | 4.4 % | 0.592 | 57.8 |
| api-6cf4f887d6-hct2k | cqfp | 11.136 | 4.8 % | 0.643 | 57.7 |
| api-6cf4f887d6-hftfg | 85mq | 10.472 | 4.5 % | 0.615 | 58.7 |
| api-6cf4f887d6-ks5wb | cqfp | 9.846 | 4.2 % | 0.602 | 61.1 |
| api-6cf4f887d6-kxnjc | hlh7 | 11.014 | 4.7 % | 0.662 | 60.1 |
| api-6cf4f887d6-m8xc6 | dvmb | 9.62 | 4.1 % | 0.617 | 64.1 |
| api-6cf4f887d6-mh97d | dvmb | 10.437 | 4.5 % | 0.62 | 59.4 |
| api-6cf4f887d6-nxrgs | m5tq | 10.498 | 4.5 % | 0.625 | 59.6 |
| api-6cf4f887d6-p5k4c | m5tq | 10.561 | 4.5 % | 0.603 | 57.1 |
| api-6cf4f887d6-qhh2x | 85mq | 10.382 | 4.4 % | 0.634 | 61.1 |
| api-6cf4f887d6-tl92f | m5tq | 11.266 | 4.8 % | 0.641 | 56.9 |
| api-6cf4f887d6-z5hkw | rxqb | 10.042 | 4.3 % | 0.625 | 62.2 |

## step-1000 (1000 users)

Window 2026-12-08T13:39:39.766Z to 2026-12-08T13:43:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 85.2 % | allocatable CPU |
| PostgreSQL VM | 83.0 % | vCPU |
| node dvmb | 78.2 % | allocatable CPU |
| node 85mq | 75.6 % | allocatable CPU |
| node m5tq | 75.5 % | allocatable CPU |
| node rxqb | 73.0 % | allocatable CPU |
| node cqfp | 71.3 % | allocatable CPU |
| Redis VM | 53.4 % | reserved vCPU |
| generator VM | 45.1 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 75.6 % | 2.964 | 3.92 | 22.0 % | 2.726 | 4 api |
| cqfp | 71.3 % | 2.795 | 3.92 | 22.0 % | 2.595 | 4 api |
| dvmb | 78.2 % | 3.064 | 3.92 | 22.4 % | 2.913 | 4 api |
| hlh7 | 85.2 % | 3.339 | 3.92 | 25.8 % | 3.078 | 3 api, 1 storefront, 1 worker |
| m5tq | 75.5 % | 2.961 | 3.92 | 22.0 % | 2.802 | 4 api |
| rxqb | 73.0 % | 2.862 | 3.92 | 23.7 % | 2.636 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 11.891 | 4.6 % | 0.736 | 61.9 |
| api-6cf4f887d6-4m494 | hlh7 | 11.394 | 4.4 % | 0.729 | 64 |
| api-6cf4f887d6-68frh | hlh7 | 11.819 | 4.6 % | 0.717 | 60.7 |
| api-6cf4f887d6-7ffx5 | rxqb | 11.072 | 4.3 % | 0.659 | 59.5 |
| api-6cf4f887d6-7qlq9 | m5tq | 11.772 | 4.6 % | 0.668 | 56.7 |
| api-6cf4f887d6-85vqd | 85mq | 11.383 | 4.4 % | 0.68 | 59.7 |
| api-6cf4f887d6-895df | cqfp | 11.159 | 4.3 % | 0.65 | 58.2 |
| api-6cf4f887d6-96hr5 | rxqb | 11.924 | 4.6 % | 0.726 | 60.9 |
| api-6cf4f887d6-999tb | dvmb | 11.902 | 4.6 % | 0.703 | 59 |
| api-6cf4f887d6-b8fm6 | 85mq | 11.371 | 4.4 % | 0.659 | 57.9 |
| api-6cf4f887d6-gzzqw | cqfp | 10.961 | 4.3 % | 0.633 | 57.7 |
| api-6cf4f887d6-hct2k | cqfp | 10.57 | 4.1 % | 0.644 | 61 |
| api-6cf4f887d6-hftfg | 85mq | 12.12 | 4.7 % | 0.721 | 59.5 |
| api-6cf4f887d6-ks5wb | cqfp | 11.831 | 4.6 % | 0.669 | 56.5 |
| api-6cf4f887d6-kxnjc | hlh7 | 12.167 | 4.7 % | 0.729 | 59.9 |
| api-6cf4f887d6-m8xc6 | dvmb | 11.71 | 4.5 % | 0.75 | 64 |
| api-6cf4f887d6-mh97d | dvmb | 12.107 | 4.7 % | 0.725 | 59.9 |
| api-6cf4f887d6-nxrgs | m5tq | 12.627 | 4.9 % | 0.717 | 56.8 |
| api-6cf4f887d6-p5k4c | m5tq | 12.559 | 4.9 % | 0.701 | 55.8 |
| api-6cf4f887d6-qhh2x | 85mq | 10.863 | 4.2 % | 0.667 | 61.4 |
| api-6cf4f887d6-tl92f | m5tq | 12.222 | 4.8 % | 0.716 | 58.6 |
| api-6cf4f887d6-z5hkw | rxqb | 11.671 | 4.5 % | 0.712 | 61 |

## step-1100 (1100 users)

Window 2026-12-08T13:44:39.766Z to 2026-12-08T13:48:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 89.7 % | vCPU |
| node hlh7 | 85.3 % | allocatable CPU |
| node 85mq | 83.5 % | allocatable CPU |
| node dvmb | 82.2 % | allocatable CPU |
| node m5tq | 79.1 % | allocatable CPU |
| node cqfp | 77.9 % | allocatable CPU |
| node rxqb | 76.4 % | allocatable CPU |
| Redis VM | 61.3 % | reserved vCPU |
| generator VM | 49.0 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 83.5 % | 3.274 | 3.92 | 22.5 % | 3.083 | 4 api |
| cqfp | 77.9 % | 3.053 | 3.92 | 22.4 % | 2.87 | 4 api |
| dvmb | 82.2 % | 3.223 | 3.92 | 22.7 % | 3.034 | 4 api |
| hlh7 | 85.3 % | 3.345 | 3.92 | 26.4 % | 3.254 | 3 api, 1 storefront, 1 worker |
| m5tq | 79.1 % | 3.1 | 3.92 | 22.4 % | 2.842 | 4 api |
| rxqb | 76.4 % | 2.996 | 3.92 | 24.1 % | 2.875 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 12.234 | 4.5 % | 0.759 | 62 |
| api-6cf4f887d6-4m494 | hlh7 | 12.716 | 4.7 % | 0.777 | 61.1 |
| api-6cf4f887d6-68frh | hlh7 | 13.263 | 4.9 % | 0.783 | 59.1 |
| api-6cf4f887d6-7ffx5 | rxqb | 12.289 | 4.5 % | 0.731 | 59.5 |
| api-6cf4f887d6-7qlq9 | m5tq | 11.856 | 4.3 % | 0.725 | 61.1 |
| api-6cf4f887d6-85vqd | 85mq | 12.774 | 4.7 % | 0.765 | 59.9 |
| api-6cf4f887d6-895df | cqfp | 12.386 | 4.5 % | 0.705 | 56.9 |
| api-6cf4f887d6-96hr5 | rxqb | 12.434 | 4.6 % | 0.807 | 64.9 |
| api-6cf4f887d6-999tb | dvmb | 12.09 | 4.4 % | 0.755 | 62.5 |
| api-6cf4f887d6-b8fm6 | 85mq | 12.295 | 4.5 % | 0.76 | 61.8 |
| api-6cf4f887d6-gzzqw | cqfp | 11.477 | 4.2 % | 0.705 | 61.4 |
| api-6cf4f887d6-hct2k | cqfp | 12.611 | 4.6 % | 0.764 | 60.6 |
| api-6cf4f887d6-hftfg | 85mq | 12.803 | 4.7 % | 0.767 | 59.9 |
| api-6cf4f887d6-ks5wb | cqfp | 11.916 | 4.4 % | 0.697 | 58.5 |
| api-6cf4f887d6-kxnjc | hlh7 | 12.65 | 4.6 % | 0.771 | 60.9 |
| api-6cf4f887d6-m8xc6 | dvmb | 11.957 | 4.4 % | 0.745 | 62.3 |
| api-6cf4f887d6-mh97d | dvmb | 13.124 | 4.8 % | 0.776 | 59.1 |
| api-6cf4f887d6-nxrgs | m5tq | 11.369 | 4.2 % | 0.69 | 60.7 |
| api-6cf4f887d6-p5k4c | m5tq | 12.213 | 4.5 % | 0.715 | 58.5 |
| api-6cf4f887d6-qhh2x | 85mq | 13.378 | 4.9 % | 0.791 | 59.1 |
| api-6cf4f887d6-tl92f | m5tq | 12.153 | 4.5 % | 0.713 | 58.6 |
| api-6cf4f887d6-z5hkw | rxqb | 12.433 | 4.6 % | 0.775 | 62.3 |

## step-1200 (1200 users)

Window 2026-12-08T13:49:39.766Z to 2026-12-08T13:53:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 96.0 % | vCPU |
| node hlh7 | 89.9 % | allocatable CPU |
| node 85mq | 89.3 % | allocatable CPU |
| node dvmb | 86.8 % | allocatable CPU |
| node m5tq | 85.5 % | allocatable CPU |
| node rxqb | 83.5 % | allocatable CPU |
| node cqfp | 82.8 % | allocatable CPU |
| Redis VM | 58.5 % | reserved vCPU |
| generator VM | 49.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 89.3 % | 3.5 | 3.92 | 22.7 % | 3.281 | 4 api |
| cqfp | 82.8 % | 3.247 | 3.92 | 22.7 % | 3.099 | 4 api |
| dvmb | 86.8 % | 3.404 | 3.92 | 22.9 % | 3.207 | 4 api |
| hlh7 | 89.9 % | 3.523 | 3.92 | 26.8 % | 3.335 | 3 api, 1 storefront, 1 worker |
| m5tq | 85.5 % | 3.351 | 3.92 | 22.7 % | 3.174 | 4 api |
| rxqb | 83.5 % | 3.271 | 3.92 | 24.6 % | 3.005 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 13.41 | 4.6 % | 0.789 | 58.8 |
| api-6cf4f887d6-4m494 | hlh7 | 12.795 | 4.4 % | 0.841 | 65.8 |
| api-6cf4f887d6-68frh | hlh7 | 12.537 | 4.3 % | 0.789 | 62.9 |
| api-6cf4f887d6-7ffx5 | rxqb | 12.596 | 4.3 % | 0.77 | 61.1 |
| api-6cf4f887d6-7qlq9 | m5tq | 13.833 | 4.8 % | 0.796 | 57.6 |
| api-6cf4f887d6-85vqd | 85mq | 13.754 | 4.8 % | 0.834 | 60.7 |
| api-6cf4f887d6-895df | cqfp | 12.59 | 4.3 % | 0.742 | 59 |
| api-6cf4f887d6-96hr5 | rxqb | 14.216 | 4.9 % | 0.85 | 59.8 |
| api-6cf4f887d6-999tb | dvmb | 14.11 | 4.9 % | 0.843 | 59.7 |
| api-6cf4f887d6-b8fm6 | 85mq | 13.717 | 4.7 % | 0.825 | 60.2 |
| api-6cf4f887d6-gzzqw | cqfp | 13.465 | 4.7 % | 0.779 | 57.9 |
| api-6cf4f887d6-hct2k | cqfp | 13.434 | 4.6 % | 0.775 | 57.7 |
| api-6cf4f887d6-hftfg | 85mq | 13.175 | 4.5 % | 0.776 | 58.9 |
| api-6cf4f887d6-ks5wb | cqfp | 12.902 | 4.5 % | 0.802 | 62.2 |
| api-6cf4f887d6-kxnjc | hlh7 | 12.819 | 4.4 % | 0.786 | 61.3 |
| api-6cf4f887d6-m8xc6 | dvmb | 12.58 | 4.3 % | 0.789 | 62.7 |
| api-6cf4f887d6-mh97d | dvmb | 12.182 | 4.2 % | 0.786 | 64.5 |
| api-6cf4f887d6-nxrgs | m5tq | 12.124 | 4.2 % | 0.771 | 63.6 |
| api-6cf4f887d6-p5k4c | m5tq | 14.282 | 4.9 % | 0.842 | 58.9 |
| api-6cf4f887d6-qhh2x | 85mq | 13.273 | 4.6 % | 0.845 | 63.7 |
| api-6cf4f887d6-tl92f | m5tq | 13.079 | 4.5 % | 0.765 | 58.5 |
| api-6cf4f887d6-z5hkw | rxqb | 12.778 | 4.4 % | 0.803 | 62.9 |

## recovery (250 users)

Window 2026-12-08T13:53:39.766Z to 2026-12-08T13:59:39.766Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 49.3 % | allocatable CPU |
| PostgreSQL VM | 40.0 % | vCPU |
| node rxqb | 38.9 % | allocatable CPU |
| node dvmb | 38.1 % | allocatable CPU |
| Redis VM | 37.6 % | reserved vCPU |
| node 85mq | 37.3 % | allocatable CPU |
| node m5tq | 36.7 % | allocatable CPU |
| node cqfp | 36.2 % | allocatable CPU |
| generator VM | 30.9 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 85mq | 37.3 % | 1.463 | 3.92 | 20.9 % | 1.392 | 4 api |
| cqfp | 36.2 % | 1.421 | 3.92 | 21.0 % | 1.317 | 4 api |
| dvmb | 38.1 % | 1.493 | 3.92 | 20.2 % | 1.359 | 4 api |
| hlh7 | 49.3 % | 1.931 | 3.92 | 24.7 % | 1.736 | 3 api, 1 storefront, 1 worker |
| m5tq | 36.7 % | 1.437 | 3.92 | 20.5 % | 1.306 | 4 api |
| rxqb | 38.9 % | 1.523 | 3.92 | 23.6 % | 1.371 | 3 api, 1 storefront |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-6cf4f887d6-2rgqj | dvmb | 5.658 | 4.6 % | 0.365 | 64.4 |
| api-6cf4f887d6-4m494 | hlh7 | 5.678 | 4.7 % | 0.346 | 60.9 |
| api-6cf4f887d6-68frh | hlh7 | 6.542 | 5.3 % | 0.383 | 58.5 |
| api-6cf4f887d6-7ffx5 | rxqb | 5.935 | 4.9 % | 0.378 | 63.6 |
| api-6cf4f887d6-7qlq9 | m5tq | 5.377 | 4.4 % | 0.332 | 61.7 |
| api-6cf4f887d6-85vqd | 85mq | 5.662 | 4.6 % | 0.343 | 60.6 |
| api-6cf4f887d6-895df | cqfp | 5.274 | 4.3 % | 0.327 | 61.9 |
| api-6cf4f887d6-96hr5 | rxqb | 5.128 | 4.2 % | 0.339 | 66 |
| api-6cf4f887d6-999tb | dvmb | 5.403 | 4.4 % | 0.348 | 64.5 |
| api-6cf4f887d6-b8fm6 | 85mq | 5.656 | 4.6 % | 0.343 | 60.7 |
| api-6cf4f887d6-gzzqw | cqfp | 5.492 | 4.5 % | 0.333 | 60.6 |
| api-6cf4f887d6-hct2k | cqfp | 5.555 | 4.5 % | 0.338 | 60.9 |
| api-6cf4f887d6-hftfg | 85mq | 5.469 | 4.5 % | 0.349 | 63.8 |
| api-6cf4f887d6-ks5wb | cqfp | 5.469 | 4.5 % | 0.319 | 58.4 |
| api-6cf4f887d6-kxnjc | hlh7 | 5.455 | 4.5 % | 0.343 | 62.9 |
| api-6cf4f887d6-m8xc6 | dvmb | 5.25 | 4.3 % | 0.337 | 64.3 |
| api-6cf4f887d6-mh97d | dvmb | 4.779 | 3.9 % | 0.308 | 64.5 |
| api-6cf4f887d6-nxrgs | m5tq | 5.439 | 4.5 % | 0.326 | 59.9 |
| api-6cf4f887d6-p5k4c | m5tq | 5.717 | 4.7 % | 0.318 | 55.6 |
| api-6cf4f887d6-qhh2x | 85mq | 5.721 | 4.7 % | 0.356 | 62.3 |
| api-6cf4f887d6-tl92f | m5tq | 5.625 | 4.6 % | 0.331 | 58.8 |
| api-6cf4f887d6-z5hkw | rxqb | 5.877 | 4.8 % | 0.354 | 60.3 |
