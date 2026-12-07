# Balance of cf8cd38-bal2-hpa-u420-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x e2-standard-4; PostgreSQL e2-standard-4; Redis e2-small; generator e2-standard-2

## measure (None users)

Window 2026-12-06T18:06:04.002Z to 2026-12-06T18:11:04.002Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node z6z6 | 102.7 % | allocatable CPU |
| node 7n46 | 95.0 % | allocatable CPU |
| node lk7n | 93.2 % | allocatable CPU |
| node xkbr | 87.1 % | allocatable CPU |
| node 6lg8 | 82.1 % | allocatable CPU |
| node sgr2 | 77.0 % | allocatable CPU |
| PostgreSQL VM | 61.0 % | vCPU |
| Redis VM | 46.3 % | reserved vCPU |
| generator VM | 24.6 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 6lg8 | 82.1 % | 3.223 | 3.92 | 21.3 % | 2.846 | 3 api, 1 storefront, 1 worker |
| 7n46 | 95.0 % | 3.718 | 3.92 | 19.7 % | 3.374 | 4 api |
| lk7n | 93.2 % | 3.648 | 3.92 | 19.9 % | 3.397 | 4 api |
| sgr2 | 77.0 % | 3.016 | 3.92 | 20.2 % | 2.661 | 3 api, 1 storefront |
| xkbr | 87.1 % | 3.41 | 3.92 | 19.7 % | 3.07 | 4 api |
| z6z6 | 102.7 % | 4.025 | 3.92 | 19.9 % | 3.629 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-46cj7 | xkbr | 5.899 | 4.4 % | 0.792 | 134.2 |
| api-7c5bd64f78-4d4dr | z6z6 | 6.778 | 5.1 % | 0.95 | 140.2 |
| api-7c5bd64f78-6ds59 | z6z6 | 5.792 | 4.3 % | 0.842 | 145.3 |
| api-7c5bd64f78-729c5 | 6lg8 | 5.962 | 4.5 % | 0.72 | 120.7 |
| api-7c5bd64f78-74s6f | 7n46 | 6.769 | 5.1 % | 0.825 | 121.8 |
| api-7c5bd64f78-8226k | z6z6 | 5.912 | 4.4 % | 0.888 | 150.2 |
| api-7c5bd64f78-8km8v | z6z6 | 6.845 | 5.1 % | 0.95 | 138.7 |
| api-7c5bd64f78-92bvc | lk7n | 5.548 | 4.2 % | 0.786 | 141.7 |
| api-7c5bd64f78-bbvj8 | lk7n | 5.667 | 4.2 % | 0.83 | 146.4 |
| api-7c5bd64f78-bxxrp | sgr2 | 4.99 | 3.7 % | 0.665 | 133.3 |
| api-7c5bd64f78-fl7kl | 6lg8 | 6.84 | 5.1 % | 0.734 | 107.4 |
| api-7c5bd64f78-lsckt | xkbr | 5.133 | 3.9 % | 0.736 | 143.3 |
| api-7c5bd64f78-m9mmp | 7n46 | 8.415 | 6.3 % | 0.973 | 115.6 |
| api-7c5bd64f78-mfw2h | xkbr | 5.412 | 4.1 % | 0.713 | 131.7 |
| api-7c5bd64f78-pr5td | lk7n | 6.03 | 4.5 % | 0.84 | 139.3 |
| api-7c5bd64f78-q85vt | xkbr | 6.306 | 4.7 % | 0.829 | 131.5 |
| api-7c5bd64f78-sntcg | sgr2 | 5.638 | 4.2 % | 0.7 | 124.2 |
| api-7c5bd64f78-vwf6f | 7n46 | 6.36 | 4.8 % | 0.856 | 134.5 |
| api-7c5bd64f78-whzpv | 7n46 | 5.168 | 3.9 % | 0.721 | 139.6 |
| api-7c5bd64f78-xdgjt | sgr2 | 5.808 | 4.4 % | 0.715 | 123.1 |
| api-7c5bd64f78-xglpm | 6lg8 | 5.322 | 4.0 % | 0.628 | 118.1 |
| api-7c5bd64f78-xwn8l | lk7n | 6.734 | 5.0 % | 0.942 | 139.9 |
