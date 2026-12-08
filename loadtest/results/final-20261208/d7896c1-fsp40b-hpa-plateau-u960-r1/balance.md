# Balance of d7896c1-fsp40b-hpa-plateau-u960-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## measure (None users)

Window 2026-12-08T15:21:40.350Z to 2026-12-08T15:28:40.350Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node hlh7 | 84.2 % | allocatable CPU |
| PostgreSQL VM | 79.5 % | vCPU |
| node q8r5 | 74.9 % | allocatable CPU |
| node xwk6 | 73.3 % | allocatable CPU |
| node p467 | 70.1 % | allocatable CPU |
| node hh8p | 68.8 % | allocatable CPU |
| node qkl6 | 65.7 % | allocatable CPU |
| Redis VM | 48.3 % | reserved vCPU |
| generator VM | 48.0 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| hh8p | 68.8 % | 2.696 | 3.92 | 22.3 % | 2.551 | 4 api |
| hlh7 | 84.2 % | 3.3 | 3.92 | 26.1 % | 3.106 | 3 api, 1 storefront, 1 worker |
| p467 | 70.1 % | 2.75 | 3.92 | 21.8 % | 2.553 | 4 api |
| q8r5 | 74.9 % | 2.938 | 3.92 | 21.8 % | 2.792 | 4 api |
| qkl6 | 65.7 % | 2.574 | 3.92 | 23.4 % | 2.441 | 3 api, 1 storefront |
| xwk6 | 73.3 % | 2.873 | 3.92 | 21.9 % | 2.778 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7db544969d-2drgk | q8r5 | 11.51 | 4.7 % | 0.704 | 61.2 |
| api-7db544969d-4bxzq | q8r5 | 10.671 | 4.3 % | 0.692 | 64.9 |
| api-7db544969d-52flm | q8r5 | 10.887 | 4.4 % | 0.692 | 63.5 |
| api-7db544969d-7k744 | p467 | 10.922 | 4.4 % | 0.636 | 58.3 |
| api-7db544969d-8dlm2 | q8r5 | 11.075 | 4.5 % | 0.704 | 63.6 |
| api-7db544969d-8fj59 | hh8p | 11.394 | 4.6 % | 0.646 | 56.7 |
| api-7db544969d-8wtqg | xwk6 | 11.679 | 4.7 % | 0.702 | 60.1 |
| api-7db544969d-9kkvx | xwk6 | 10.792 | 4.4 % | 0.695 | 64.4 |
| api-7db544969d-jbs6c | p467 | 10.957 | 4.5 % | 0.625 | 57.1 |
| api-7db544969d-mwsws | hlh7 | 11.19 | 4.5 % | 0.698 | 62.4 |
| api-7db544969d-n5gr5 | hh8p | 10.813 | 4.4 % | 0.608 | 56.2 |
| api-7db544969d-nkjt4 | p467 | 11.117 | 4.5 % | 0.655 | 59 |
| api-7db544969d-nr7z2 | qkl6 | 12.006 | 4.9 % | 0.657 | 54.7 |
| api-7db544969d-plgcl | xwk6 | 11.569 | 4.7 % | 0.685 | 59.2 |
| api-7db544969d-qmpn4 | hh8p | 11.678 | 4.7 % | 0.65 | 55.7 |
| api-7db544969d-sj676 | hh8p | 11.543 | 4.7 % | 0.646 | 56 |
| api-7db544969d-sldxf | hlh7 | 10.771 | 4.4 % | 0.673 | 62.5 |
| api-7db544969d-tdmxh | hlh7 | 11.437 | 4.7 % | 0.697 | 61 |
| api-7db544969d-tf9bv | p467 | 10.704 | 4.3 % | 0.635 | 59.4 |
| api-7db544969d-tvrfd | qkl6 | 11.06 | 4.5 % | 0.657 | 59.4 |
| api-7db544969d-w5rhm | xwk6 | 11.732 | 4.8 % | 0.696 | 59.3 |
| api-7db544969d-xxjk2 | qkl6 | 10.669 | 4.3 % | 0.621 | 58.2 |
