# Balance of 60fd3ce-dbcd-hpa-mix-write-heavy-u301-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 5 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-small; generator e2-standard-2

## measure (None users)

Window 2026-12-07T17:08:36.951Z to 2026-12-07T17:15:36.951Z.

| Resource | CPU | Of |
| --- | --- | --- |
| Redis VM | 73.2 % | reserved vCPU |
| node pjg6 | 68.3 % | allocatable CPU |
| node 6767 | 67.1 % | allocatable CPU |
| node 78dg | 63.7 % | allocatable CPU |
| node 98n5 | 58.2 % | allocatable CPU |
| node sbbs | 54.9 % | allocatable CPU |
| PostgreSQL VM | 46.8 % | vCPU |
| generator VM | 23.4 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 6767 | 67.1 % | 2.631 | 3.92 | 19.4 % | 2.485 | 4 api |
| 78dg | 63.7 % | 2.496 | 3.92 | 19.9 % | 2.396 | 3 api, 1 storefront, 1 worker |
| 98n5 | 58.2 % | 2.281 | 3.92 | 18.1 % | 2.143 | 3 api, 1 storefront |
| pjg6 | 68.3 % | 2.679 | 3.92 | 19.3 % | 2.548 | 4 api |
| sbbs | 54.9 % | 2.151 | 3.92 | 17.1 % | 1.958 | 3 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7f8758cb8f-2qbkk | 78dg | 9.224 | 5.7 % | 0.668 | 72.4 |
| api-7f8758cb8f-8nrgk | 6767 | 8.293 | 5.1 % | 0.597 | 72 |
| api-7f8758cb8f-bdzdb | 6767 | 10.707 | 6.6 % | 0.642 | 60 |
| api-7f8758cb8f-ch889 | pjg6 | 10.789 | 6.6 % | 0.681 | 63.1 |
| api-7f8758cb8f-f4fzm | sbbs | 10.328 | 6.3 % | 0.681 | 66 |
| api-7f8758cb8f-hzhrj | 6767 | 9.076 | 5.6 % | 0.614 | 67.7 |
| api-7f8758cb8f-jzd7j | 78dg | 9.179 | 5.6 % | 0.639 | 69.6 |
| api-7f8758cb8f-n6dfw | 78dg | 10.534 | 6.5 % | 0.658 | 62.5 |
| api-7f8758cb8f-qkqxl | 98n5 | 9.628 | 5.9 % | 0.631 | 65.5 |
| api-7f8758cb8f-qq2d5 | 98n5 | 9.536 | 5.8 % | 0.66 | 69.3 |
| api-7f8758cb8f-qrcmt | pjg6 | 8.833 | 5.4 % | 0.619 | 70 |
| api-7f8758cb8f-rpxlv | 98n5 | 9.938 | 6.1 % | 0.611 | 61.4 |
| api-7f8758cb8f-sct4w | pjg6 | 9.438 | 5.8 % | 0.631 | 66.8 |
| api-7f8758cb8f-sgbn6 | 6767 | 9.424 | 5.8 % | 0.631 | 66.9 |
| api-7f8758cb8f-v5qk5 | sbbs | 10.12 | 6.2 % | 0.67 | 66.2 |
| api-7f8758cb8f-v6md6 | sbbs | 8.76 | 5.4 % | 0.607 | 69.3 |
| api-7f8758cb8f-wd6vv | pjg6 | 9.168 | 5.6 % | 0.618 | 67.4 |
