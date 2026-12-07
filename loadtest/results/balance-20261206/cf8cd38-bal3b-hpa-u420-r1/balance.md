# Balance of cf8cd38-bal3b-hpa-u420-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL e2-standard-4; Redis e2-small; generator e2-standard-2

## measure (None users)

Window 2026-12-06T19:03:06.758Z to 2026-12-06T19:08:06.758Z.

| Resource | CPU | Of |
| --- | --- | --- |
| PostgreSQL VM | 85.8 % | vCPU |
| Redis VM | 57.5 % | reserved vCPU |
| generator VM | 24.1 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 2whp (part of the window) | 57.8 % | 2.25 | 3.92 | 19.8 % | 2.083 | 4 api |
| 5lbx (part of the window) | 49.7 % | 1.926 | 3.92 | 19.6 % | 1.8 | 4 api |
| 9tjs (part of the window) | 47.0 % | 1.874 | 3.92 | 19.7 % | 1.733 | 4 api |
| elcl (part of the window) | 48.7 % | 1.903 | 3.92 | 18.8 % | 1.724 | 3 api, 1 storefront |
| kf8q (part of the window) | 53.7 % | 2.067 | 3.92 | 20.5 % | 1.897 | 3 api, 1 storefront, 1 worker |
| rx7v (part of the window) | 53.2 % | 2.105 | 3.92 | 19.8 % | 1.959 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7c5bd64f78-2qlvh | rx7v | 8.759 | 4.5 % | 0.485 | 55.4 |
| api-7c5bd64f78-4grcr | kf8q | 9.426 | 4.8 % | 0.468 | 49.6 |
| api-7c5bd64f78-4w26z | 5lbx | 9.282 | 4.8 % | 0.47 | 50.6 |
| api-7c5bd64f78-927z8 | rx7v | 8.626 | 4.4 % | 0.494 | 57.2 |
| api-7c5bd64f78-9clt6 | elcl | 8.713 | 4.5 % | 0.435 | 50 |
| api-7c5bd64f78-cpx86 | 2whp | 7.97 | 4.1 % | 0.488 | 61.2 |
| api-7c5bd64f78-f8df9 | kf8q | 8.932 | 4.6 % | 0.45 | 50.4 |
| api-7c5bd64f78-j55wl | 5lbx | 7.691 | 4.0 % | 0.417 | 54.2 |
| api-7c5bd64f78-jlv52 | elcl | 10.141 | 5.2 % | 0.469 | 46.2 |
| api-7c5bd64f78-knl9n | 9tjs | 9.68 | 5.0 % | 0.471 | 48.6 |
| api-7c5bd64f78-p7fqd | 9tjs | 6.986 | 3.6 % | 0.391 | 56 |
| api-7c5bd64f78-pqwcs | elcl | 8.639 | 4.4 % | 0.443 | 51.3 |
| api-7c5bd64f78-rmzkq | rx7v | 9.856 | 5.1 % | 0.518 | 52.6 |
| api-7c5bd64f78-s8khr | 2whp | 7.751 | 4.0 % | 0.505 | 65.1 |
| api-7c5bd64f78-t988s | 2whp | 10.464 | 5.4 % | 0.576 | 55 |
| api-7c5bd64f78-vf2l8 | kf8q | 8.558 | 4.4 % | 0.445 | 52 |
| api-7c5bd64f78-vqjrm | rx7v | 7.89 | 4.0 % | 0.461 | 58.5 |
| api-7c5bd64f78-vtt88 | 5lbx | 9.165 | 4.7 % | 0.445 | 48.5 |
| api-7c5bd64f78-wsph9 | 5lbx | 9.56 | 4.9 % | 0.468 | 49 |
| api-7c5bd64f78-x7xkt | 2whp | 8.762 | 4.5 % | 0.515 | 58.7 |
| api-7c5bd64f78-zkrd8 | 9tjs | 9.744 | 5.0 % | 0.443 | 45.5 |
| api-7c5bd64f78-zqtjl | 9tjs | 8.076 | 4.2 % | 0.428 | 53 |
