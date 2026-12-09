# Balance of 409d27c-fn5d-hpa-split-check-u1411-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 5 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-868 (868 users)

Window 2026-12-09T17:34:32.895Z to 2026-12-09T17:37:57.895Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 79.0 % | allocatable CPU |
| node qbl3 | 76.9 % | allocatable CPU |
| node 3nh9 | 76.3 % | allocatable CPU |
| node vk9q | 71.3 % | allocatable CPU |
| node n2dg | 70.5 % | allocatable CPU |
| PostgreSQL VM | 55.2 % | vCPU |
| Redis VM | 40.3 % | reserved vCPU |
| generator VM | 38.0 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 76.3 % | 2.991 | 3.92 | 21.0 % | 2.746 | 4 api |
| gttm | 79.0 % | 3.096 | 3.92 | 26.1 % | 2.881 | 3 api, 1 storefront, 1 worker |
| n2dg | 70.5 % | 2.765 | 3.92 | 24.5 % | 2.579 | 3 api, 1 storefront |
| qbl3 | 76.9 % | 3.013 | 3.92 | 21.2 % | 2.849 | 4 api |
| vk9q | 71.3 % | 2.795 | 3.92 | 21.0 % | 2.594 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7885879f99-2kdmz | qbl3 | 12.834 | 5.6 % | 0.708 | 55.2 |
| api-7885879f99-4rl9v | vk9q | 12.388 | 5.4 % | 0.638 | 51.5 |
| api-7885879f99-5n9lc | n2dg | 11.577 | 5.0 % | 0.686 | 59.3 |
| api-7885879f99-9hmx6 | vk9q | 12.244 | 5.3 % | 0.683 | 55.8 |
| api-7885879f99-d22tk | gttm | 12.834 | 5.6 % | 0.7 | 54.5 |
| api-7885879f99-dxl92 | vk9q | 12.847 | 5.6 % | 0.637 | 49.6 |
| api-7885879f99-gpfth | gttm | 12.342 | 5.4 % | 0.68 | 55.1 |
| api-7885879f99-jw5h8 | 3nh9 | 12.149 | 5.3 % | 0.649 | 53.4 |
| api-7885879f99-kmqtt | vk9q | 12.828 | 5.6 % | 0.636 | 49.6 |
| api-7885879f99-m2mm4 | qbl3 | 12.924 | 5.6 % | 0.725 | 56.1 |
| api-7885879f99-n5tsm | gttm | 13.433 | 5.9 % | 0.716 | 53.3 |
| api-7885879f99-p89g6 | qbl3 | 11.902 | 5.2 % | 0.699 | 58.7 |
| api-7885879f99-szfzf | n2dg | 12.909 | 5.6 % | 0.706 | 54.7 |
| api-7885879f99-tjq9s | qbl3 | 13.66 | 6.0 % | 0.717 | 52.5 |
| api-7885879f99-whsp5 | 3nh9 | 13.081 | 5.7 % | 0.686 | 52.5 |
| api-7885879f99-x8wng | 3nh9 | 12.524 | 5.5 % | 0.662 | 52.8 |
| api-7885879f99-xtnth | 3nh9 | 14.264 | 6.2 % | 0.749 | 52.5 |
| api-7885879f99-z4jmb | n2dg | 12.263 | 5.4 % | 0.69 | 56.2 |

## step-1085 (1085 users)

Window 2026-12-09T17:39:11.895Z to 2026-12-09T17:42:57.895Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 91.9 % | allocatable CPU |
| node 3nh9 | 90.5 % | allocatable CPU |
| node qbl3 | 89.7 % | allocatable CPU |
| node vk9q | 84.5 % | allocatable CPU |
| node n2dg | 79.4 % | allocatable CPU |
| PostgreSQL VM | 66.1 % | vCPU |
| generator VM | 42.1 % | vCPU |
| Redis VM | 40.4 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 90.5 % | 3.546 | 3.92 | 22.2 % | 3.39 | 4 api |
| gttm | 91.9 % | 3.601 | 3.92 | 27.3 % | 3.351 | 3 api, 1 storefront, 1 worker |
| n2dg | 79.4 % | 3.113 | 3.92 | 25.6 % | 3.023 | 3 api, 1 storefront |
| qbl3 | 89.7 % | 3.517 | 3.92 | 22.5 % | 3.323 | 4 api |
| vk9q | 84.5 % | 3.312 | 3.92 | 22.1 % | 3.141 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7885879f99-2kdmz | qbl3 | 14.706 | 5.5 % | 0.861 | 58.6 |
| api-7885879f99-4rl9v | vk9q | 14.863 | 5.5 % | 0.78 | 52.5 |
| api-7885879f99-5n9lc | n2dg | 15.448 | 5.8 % | 0.792 | 51.3 |
| api-7885879f99-9hmx6 | vk9q | 14.773 | 5.5 % | 0.799 | 54.1 |
| api-7885879f99-d22tk | gttm | 15.585 | 5.8 % | 0.85 | 54.5 |
| api-7885879f99-dxl92 | vk9q | 15.107 | 5.6 % | 0.816 | 54 |
| api-7885879f99-gpfth | gttm | 15.658 | 5.8 % | 0.826 | 52.8 |
| api-7885879f99-jw5h8 | 3nh9 | 15.73 | 5.9 % | 0.838 | 53.3 |
| api-7885879f99-kmqtt | vk9q | 13.829 | 5.2 % | 0.747 | 54 |
| api-7885879f99-m2mm4 | qbl3 | 14.58 | 5.4 % | 0.816 | 56 |
| api-7885879f99-n5tsm | gttm | 13.695 | 5.1 % | 0.771 | 56.3 |
| api-7885879f99-p89g6 | qbl3 | 13.947 | 5.2 % | 0.823 | 59 |
| api-7885879f99-szfzf | n2dg | 14.346 | 5.3 % | 0.838 | 58.4 |
| api-7885879f99-tjq9s | qbl3 | 14.367 | 5.3 % | 0.822 | 57.2 |
| api-7885879f99-whsp5 | 3nh9 | 15.736 | 5.9 % | 0.848 | 53.9 |
| api-7885879f99-x8wng | 3nh9 | 14.432 | 5.4 % | 0.835 | 57.9 |
| api-7885879f99-xtnth | 3nh9 | 15.946 | 5.9 % | 0.87 | 54.5 |
| api-7885879f99-z4jmb | n2dg | 15.693 | 5.8 % | 0.808 | 51.5 |

## step-1194 (1194 users)

Window 2026-12-09T17:43:57.895Z to 2026-12-09T17:47:57.895Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node qbl3 | 97.9 % | allocatable CPU |
| node 3nh9 | 96.6 % | allocatable CPU |
| node gttm | 95.4 % | allocatable CPU |
| node n2dg | 90.2 % | allocatable CPU |
| node vk9q | 89.8 % | allocatable CPU |
| PostgreSQL VM | 71.3 % | vCPU |
| generator VM | 44.0 % | vCPU |
| Redis VM | 43.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 96.6 % | 3.788 | 3.92 | 23.0 % | 3.539 | 4 api |
| gttm | 95.4 % | 3.739 | 3.92 | 28.0 % | 3.392 | 3 api, 1 storefront, 1 worker |
| n2dg | 90.2 % | 3.534 | 3.92 | 26.3 % | 3.305 | 3 api, 1 storefront |
| qbl3 | 97.9 % | 3.838 | 3.92 | 22.9 % | 3.467 | 4 api |
| vk9q | 89.8 % | 3.519 | 3.92 | 22.7 % | 3.339 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7885879f99-2kdmz | qbl3 | 16.093 | 5.7 % | 0.846 | 52.6 |
| api-7885879f99-4rl9v | vk9q | 16.667 | 5.8 % | 0.831 | 49.9 |
| api-7885879f99-5n9lc | n2dg | 14.513 | 5.1 % | 0.844 | 58.2 |
| api-7885879f99-9hmx6 | vk9q | 15.861 | 5.6 % | 0.86 | 54.2 |
| api-7885879f99-d22tk | gttm | 15.925 | 5.6 % | 0.834 | 52.4 |
| api-7885879f99-dxl92 | vk9q | 15.401 | 5.4 % | 0.814 | 52.9 |
| api-7885879f99-gpfth | gttm | 14.736 | 5.2 % | 0.77 | 52.3 |
| api-7885879f99-jw5h8 | 3nh9 | 16.232 | 5.7 % | 0.903 | 55.6 |
| api-7885879f99-kmqtt | vk9q | 15.464 | 5.4 % | 0.834 | 53.9 |
| api-7885879f99-m2mm4 | qbl3 | 15.471 | 5.4 % | 0.84 | 54.3 |
| api-7885879f99-n5tsm | gttm | 15.321 | 5.4 % | 0.85 | 55.5 |
| api-7885879f99-p89g6 | qbl3 | 15.624 | 5.5 % | 0.91 | 58.3 |
| api-7885879f99-szfzf | n2dg | 15.572 | 5.5 % | 0.927 | 59.5 |
| api-7885879f99-tjq9s | qbl3 | 15.883 | 5.6 % | 0.871 | 54.8 |
| api-7885879f99-whsp5 | 3nh9 | 16.108 | 5.7 % | 0.869 | 53.9 |
| api-7885879f99-x8wng | 3nh9 | 15.669 | 5.5 % | 0.878 | 56 |
| api-7885879f99-xtnth | 3nh9 | 17.286 | 6.1 % | 0.889 | 51.4 |
| api-7885879f99-z4jmb | n2dg | 16.896 | 5.9 % | 0.905 | 53.6 |

## step-1302 (1302 users)

Window 2026-12-09T17:48:57.895Z to 2026-12-09T17:52:57.895Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 100.3 % | allocatable CPU |
| node qbl3 | 99.5 % | allocatable CPU |
| node 3nh9 | 99.0 % | allocatable CPU |
| node n2dg | 92.6 % | allocatable CPU |
| node vk9q | 91.3 % | allocatable CPU |
| PostgreSQL VM | 74.5 % | vCPU |
| generator VM | 44.6 % | vCPU |
| Redis VM | 44.3 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 99.0 % | 3.882 | 3.92 | 23.4 % | 3.612 | 4 api |
| gttm | 100.3 % | 3.932 | 3.92 | 28.4 % | 3.719 | 3 api, 1 storefront, 1 worker |
| n2dg | 92.6 % | 3.63 | 3.92 | 26.7 % | 3.269 | 3 api, 1 storefront |
| qbl3 | 99.5 % | 3.9 | 3.92 | 23.5 % | 3.699 | 4 api |
| vk9q | 91.3 % | 3.579 | 3.92 | 23.1 % | 3.516 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7885879f99-2kdmz | qbl3 | 16.669 | 5.7 % | 0.941 | 56.4 |
| api-7885879f99-4rl9v | vk9q | 16.758 | 5.7 % | 0.903 | 53.9 |
| api-7885879f99-5n9lc | n2dg | 17.14 | 5.8 % | 0.9 | 52.5 |
| api-7885879f99-9hmx6 | vk9q | 16.506 | 5.6 % | 0.876 | 53.1 |
| api-7885879f99-d22tk | gttm | 16.308 | 5.5 % | 0.932 | 57.2 |
| api-7885879f99-dxl92 | vk9q | 15.118 | 5.1 % | 0.845 | 55.9 |
| api-7885879f99-gpfth | gttm | 16.521 | 5.6 % | 0.928 | 56.2 |
| api-7885879f99-jw5h8 | 3nh9 | 15.868 | 5.4 % | 0.966 | 60.9 |
| api-7885879f99-kmqtt | vk9q | 16.336 | 5.5 % | 0.892 | 54.6 |
| api-7885879f99-m2mm4 | qbl3 | 16.874 | 5.7 % | 0.954 | 56.5 |
| api-7885879f99-n5tsm | gttm | 17.457 | 5.9 % | 0.904 | 51.8 |
| api-7885879f99-p89g6 | qbl3 | 15.637 | 5.3 % | 0.894 | 57.2 |
| api-7885879f99-szfzf | n2dg | 15.922 | 5.4 % | 0.87 | 54.6 |
| api-7885879f99-tjq9s | qbl3 | 16.183 | 5.5 % | 0.911 | 56.3 |
| api-7885879f99-whsp5 | 3nh9 | 16.748 | 5.7 % | 0.911 | 54.4 |
| api-7885879f99-x8wng | 3nh9 | 15.69 | 5.3 % | 0.863 | 55 |
| api-7885879f99-xtnth | 3nh9 | 16.705 | 5.7 % | 0.872 | 52.2 |
| api-7885879f99-z4jmb | n2dg | 16.613 | 5.6 % | 0.862 | 51.9 |

## step-1411 (1411 users)

Window 2026-12-09T17:53:57.895Z to 2026-12-09T17:57:57.895Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node gttm | 101.5 % | allocatable CPU |
| node qbl3 | 100.8 % | allocatable CPU |
| node 3nh9 | 100.1 % | allocatable CPU |
| node vk9q | 99.6 % | allocatable CPU |
| node n2dg | 94.1 % | allocatable CPU |
| PostgreSQL VM | 76.4 % | vCPU |
| Redis VM | 47.2 % | reserved vCPU |
| generator VM | 46.0 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 100.1 % | 3.924 | 3.92 | 23.6 % | 3.613 | 4 api |
| gttm | 101.5 % | 3.979 | 3.92 | 28.8 % | 3.676 | 3 api, 1 storefront, 1 worker |
| n2dg | 94.1 % | 3.69 | 3.92 | 27.1 % | 3.406 | 3 api, 1 storefront |
| qbl3 | 100.8 % | 3.953 | 3.92 | 23.6 % | 3.773 | 4 api |
| vk9q | 99.6 % | 3.906 | 3.92 | 23.3 % | 3.694 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7885879f99-2kdmz | qbl3 | 16.941 | 5.7 % | 0.947 | 55.9 |
| api-7885879f99-4rl9v | vk9q | 17.714 | 5.9 % | 0.89 | 50.3 |
| api-7885879f99-5n9lc | n2dg | 15.822 | 5.3 % | 0.887 | 56.1 |
| api-7885879f99-9hmx6 | vk9q | 17.881 | 6.0 % | 0.93 | 52 |
| api-7885879f99-d22tk | gttm | 15.396 | 5.2 % | 0.904 | 58.7 |
| api-7885879f99-dxl92 | vk9q | 17.074 | 5.7 % | 0.972 | 56.9 |
| api-7885879f99-gpfth | gttm | 16.125 | 5.4 % | 0.891 | 55.3 |
| api-7885879f99-jw5h8 | 3nh9 | 16.734 | 5.6 % | 0.929 | 55.5 |
| api-7885879f99-kmqtt | vk9q | 16.355 | 5.5 % | 0.901 | 55.1 |
| api-7885879f99-m2mm4 | qbl3 | 16.049 | 5.4 % | 0.899 | 56 |
| api-7885879f99-n5tsm | gttm | 15.79 | 5.3 % | 0.866 | 54.8 |
| api-7885879f99-p89g6 | qbl3 | 16.463 | 5.5 % | 0.982 | 59.7 |
| api-7885879f99-szfzf | n2dg | 16.783 | 5.6 % | 0.95 | 56.6 |
| api-7885879f99-tjq9s | qbl3 | 17.079 | 5.7 % | 0.945 | 55.3 |
| api-7885879f99-whsp5 | 3nh9 | 16.477 | 5.5 % | 0.907 | 55 |
| api-7885879f99-x8wng | 3nh9 | 16.251 | 5.4 % | 0.897 | 55.2 |
| api-7885879f99-xtnth | 3nh9 | 16.92 | 5.7 % | 0.88 | 52 |
| api-7885879f99-z4jmb | n2dg | 16.759 | 5.6 % | 0.902 | 53.8 |
