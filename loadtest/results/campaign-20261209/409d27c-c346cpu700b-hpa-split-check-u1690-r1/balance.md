# Balance of 409d27c-c346cpu700b-hpa-split-check-u1690-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-1040 (1040 users)

Window 2026-12-09T18:55:17.296Z to 2026-12-09T18:58:29.296Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 82.5 % | allocatable CPU |
| PostgreSQL VM | 77.1 % | vCPU |
| node t1mv | 76.9 % | allocatable CPU |
| node qbl3 | 74.2 % | allocatable CPU |
| node gttm | 72.1 % | allocatable CPU |
| node 3nh9 | 72.0 % | allocatable CPU |
| node vk9q | 70.4 % | allocatable CPU |
| generator VM | 44.6 % | vCPU |
| Redis VM | 43.2 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 72.0 % | 2.823 | 3.92 | 20.8 % | 2.798 | 4 api |
| gttm | 72.1 % | 2.825 | 3.92 | 23.7 % | 2.647 | 3 api, 1 storefront |
| n2dg | 82.5 % | 3.233 | 3.92 | 27.1 % | 3.024 | 3 api, 1 storefront, 1 worker |
| qbl3 | 74.2 % | 2.907 | 3.92 | 21.3 % | 2.757 | 4 api |
| t1mv | 76.9 % | 3.013 | 3.92 | 20.9 % | 2.796 | 4 api |
| vk9q | 70.4 % | 2.76 | 3.92 | 21.0 % | 2.576 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5c9bfcbcb4-4hwwx | n2dg | 12.233 | 4.5 % | 0.685 | 56 |
| api-5c9bfcbcb4-5mk9v | 3nh9 | 12.737 | 4.7 % | 0.725 | 56.9 |
| api-5c9bfcbcb4-b78vl | qbl3 | 12.839 | 4.8 % | 0.712 | 55.5 |
| api-5c9bfcbcb4-c2pvc | gttm | 11.998 | 4.5 % | 0.688 | 57.4 |
| api-5c9bfcbcb4-d2nm4 | n2dg | 11.705 | 4.3 % | 0.719 | 61.4 |
| api-5c9bfcbcb4-dmdcj | vk9q | 11.675 | 4.3 % | 0.665 | 57 |
| api-5c9bfcbcb4-gcjn2 | vk9q | 12.35 | 4.6 % | 0.626 | 50.7 |
| api-5c9bfcbcb4-j7cn9 | vk9q | 11.855 | 4.4 % | 0.634 | 53.5 |
| api-5c9bfcbcb4-jxxxg | t1mv | 11.337 | 4.2 % | 0.697 | 61.5 |
| api-5c9bfcbcb4-k4ncp | 3nh9 | 12.016 | 4.5 % | 0.689 | 57.4 |
| api-5c9bfcbcb4-lvclk | t1mv | 13.457 | 5.0 % | 0.701 | 52.1 |
| api-5c9bfcbcb4-mc42p | n2dg | 11.793 | 4.4 % | 0.706 | 59.9 |
| api-5c9bfcbcb4-p8f2j | t1mv | 12.862 | 4.8 % | 0.69 | 53.7 |
| api-5c9bfcbcb4-pw26z | 3nh9 | 13.48 | 5.0 % | 0.712 | 52.9 |
| api-5c9bfcbcb4-r4lqv | qbl3 | 12.015 | 4.5 % | 0.705 | 58.7 |
| api-5c9bfcbcb4-tmx78 | gttm | 13.02 | 4.8 % | 0.683 | 52.4 |
| api-5c9bfcbcb4-wdd56 | qbl3 | 11.553 | 4.3 % | 0.666 | 57.7 |
| api-5c9bfcbcb4-x2swn | 3nh9 | 11.569 | 4.3 % | 0.671 | 58 |
| api-5c9bfcbcb4-xs8nl | t1mv | 12.372 | 4.6 % | 0.708 | 57.2 |
| api-5c9bfcbcb4-zmzx8 | vk9q | 12.497 | 4.7 % | 0.65 | 52 |
| api-5c9bfcbcb4-zvr5s | gttm | 11.034 | 4.1 % | 0.656 | 59.5 |
| api-5c9bfcbcb4-zw945 | qbl3 | 12.346 | 4.6 % | 0.673 | 54.5 |

## step-1300 (1300 users)

Window 2026-12-09T18:59:51.296Z to 2026-12-09T19:03:29.296Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 95.7 % | allocatable CPU |
| PostgreSQL VM | 92.2 % | vCPU |
| node t1mv | 88.6 % | allocatable CPU |
| node 3nh9 | 88.5 % | allocatable CPU |
| node qbl3 | 87.2 % | allocatable CPU |
| node gttm | 84.2 % | allocatable CPU |
| node vk9q | 82.5 % | allocatable CPU |
| generator VM | 50.5 % | vCPU |
| Redis VM | 46.8 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 88.5 % | 3.468 | 3.92 | 22.0 % | 3.215 | 4 api |
| gttm | 84.2 % | 3.303 | 3.92 | 24.9 % | 3.105 | 3 api, 1 storefront |
| n2dg | 95.7 % | 3.752 | 3.92 | 28.3 % | 3.472 | 3 api, 1 storefront, 1 worker |
| qbl3 | 87.2 % | 3.42 | 3.92 | 22.2 % | 3.243 | 4 api |
| t1mv | 88.6 % | 3.472 | 3.92 | 22.2 % | 3.227 | 4 api |
| vk9q | 82.5 % | 3.234 | 3.92 | 22.4 % | 3.032 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5c9bfcbcb4-4hwwx | n2dg | 13.463 | 4.3 % | 0.798 | 59.3 |
| api-5c9bfcbcb4-5mk9v | 3nh9 | 15.903 | 5.1 % | 0.844 | 53 |
| api-5c9bfcbcb4-b78vl | qbl3 | 15.168 | 4.9 % | 0.826 | 54.5 |
| api-5c9bfcbcb4-c2pvc | gttm | 15.153 | 4.8 % | 0.825 | 54.4 |
| api-5c9bfcbcb4-d2nm4 | n2dg | 14.02 | 4.5 % | 0.834 | 59.5 |
| api-5c9bfcbcb4-dmdcj | vk9q | 14.815 | 4.7 % | 0.779 | 52.6 |
| api-5c9bfcbcb4-gcjn2 | vk9q | 14.334 | 4.6 % | 0.795 | 55.5 |
| api-5c9bfcbcb4-j7cn9 | vk9q | 13.111 | 4.2 % | 0.713 | 54.4 |
| api-5c9bfcbcb4-jxxxg | t1mv | 13.41 | 4.3 % | 0.766 | 57.1 |
| api-5c9bfcbcb4-k4ncp | 3nh9 | 14.415 | 4.6 % | 0.797 | 55.3 |
| api-5c9bfcbcb4-lvclk | t1mv | 13.724 | 4.4 % | 0.792 | 57.7 |
| api-5c9bfcbcb4-mc42p | n2dg | 14.171 | 4.5 % | 0.789 | 55.7 |
| api-5c9bfcbcb4-p8f2j | t1mv | 13.852 | 4.4 % | 0.834 | 60.2 |
| api-5c9bfcbcb4-pw26z | 3nh9 | 14.082 | 4.5 % | 0.766 | 54.4 |
| api-5c9bfcbcb4-r4lqv | qbl3 | 14.223 | 4.6 % | 0.806 | 56.7 |
| api-5c9bfcbcb4-tmx78 | gttm | 13.495 | 4.3 % | 0.769 | 57 |
| api-5c9bfcbcb4-wdd56 | qbl3 | 14.164 | 4.5 % | 0.832 | 58.8 |
| api-5c9bfcbcb4-x2swn | 3nh9 | 14.28 | 4.6 % | 0.808 | 56.6 |
| api-5c9bfcbcb4-xs8nl | t1mv | 13.919 | 4.5 % | 0.835 | 60 |
| api-5c9bfcbcb4-zmzx8 | vk9q | 14.555 | 4.7 % | 0.744 | 51.1 |
| api-5c9bfcbcb4-zvr5s | gttm | 13.534 | 4.3 % | 0.782 | 57.8 |
| api-5c9bfcbcb4-zw945 | qbl3 | 14.477 | 4.6 % | 0.779 | 53.8 |

## step-1431 (1431 users)

Window 2026-12-09T19:04:29.296Z to 2026-12-09T19:08:29.296Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 99.2 % | allocatable CPU |
| PostgreSQL VM | 97.0 % | vCPU |
| node t1mv | 94.9 % | allocatable CPU |
| node 3nh9 | 91.4 % | allocatable CPU |
| node qbl3 | 88.5 % | allocatable CPU |
| node gttm | 87.1 % | allocatable CPU |
| node vk9q | 86.7 % | allocatable CPU |
| Redis VM | 53.9 % | reserved vCPU |
| generator VM | 50.6 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 91.4 % | 3.583 | 3.92 | 22.8 % | 3.368 | 4 api |
| gttm | 87.1 % | 3.413 | 3.92 | 25.8 % | 3.166 | 3 api, 1 storefront |
| n2dg | 99.2 % | 3.891 | 3.92 | 29.1 % | 3.58 | 3 api, 1 storefront, 1 worker |
| qbl3 | 88.5 % | 3.47 | 3.92 | 22.9 % | 3.212 | 4 api |
| t1mv | 94.9 % | 3.72 | 3.92 | 22.8 % | 3.436 | 4 api |
| vk9q | 86.7 % | 3.398 | 3.92 | 23.0 % | 3.157 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5c9bfcbcb4-4hwwx | n2dg | 14.728 | 4.6 % | 0.863 | 58.6 |
| api-5c9bfcbcb4-5mk9v | 3nh9 | 14.453 | 4.5 % | 0.863 | 59.7 |
| api-5c9bfcbcb4-b78vl | qbl3 | 14.682 | 4.6 % | 0.813 | 55.4 |
| api-5c9bfcbcb4-c2pvc | gttm | 15.376 | 4.8 % | 0.831 | 54 |
| api-5c9bfcbcb4-d2nm4 | n2dg | 14.765 | 4.6 % | 0.822 | 55.7 |
| api-5c9bfcbcb4-dmdcj | vk9q | 14.21 | 4.4 % | 0.769 | 54.1 |
| api-5c9bfcbcb4-gcjn2 | vk9q | 14.208 | 4.4 % | 0.755 | 53.1 |
| api-5c9bfcbcb4-j7cn9 | vk9q | 15.056 | 4.7 % | 0.805 | 53.5 |
| api-5c9bfcbcb4-jxxxg | t1mv | 14.774 | 4.6 % | 0.882 | 59.7 |
| api-5c9bfcbcb4-k4ncp | 3nh9 | 15.151 | 4.7 % | 0.888 | 58.6 |
| api-5c9bfcbcb4-lvclk | t1mv | 15.356 | 4.8 % | 0.856 | 55.8 |
| api-5c9bfcbcb4-mc42p | n2dg | 14.85 | 4.6 % | 0.843 | 56.8 |
| api-5c9bfcbcb4-p8f2j | t1mv | 14.166 | 4.4 % | 0.847 | 59.8 |
| api-5c9bfcbcb4-pw26z | 3nh9 | 13.084 | 4.1 % | 0.765 | 58.5 |
| api-5c9bfcbcb4-r4lqv | qbl3 | 14.447 | 4.5 % | 0.823 | 56.9 |
| api-5c9bfcbcb4-tmx78 | gttm | 16.105 | 5.0 % | 0.856 | 53.1 |
| api-5c9bfcbcb4-wdd56 | qbl3 | 14.35 | 4.5 % | 0.78 | 54.4 |
| api-5c9bfcbcb4-x2swn | 3nh9 | 14.533 | 4.5 % | 0.851 | 58.6 |
| api-5c9bfcbcb4-xs8nl | t1mv | 14.398 | 4.5 % | 0.85 | 59 |
| api-5c9bfcbcb4-zmzx8 | vk9q | 15.036 | 4.7 % | 0.828 | 55.1 |
| api-5c9bfcbcb4-zvr5s | gttm | 13.665 | 4.2 % | 0.776 | 56.8 |
| api-5c9bfcbcb4-zw945 | qbl3 | 14.607 | 4.5 % | 0.796 | 54.5 |

## step-1560 (1560 users)

Window 2026-12-09T19:09:29.296Z to 2026-12-09T19:13:29.296Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 98.6 % | allocatable CPU |
| node t1mv | 97.7 % | allocatable CPU |
| node 3nh9 | 97.5 % | allocatable CPU |
| node vk9q | 93.0 % | allocatable CPU |
| node qbl3 | 92.6 % | allocatable CPU |
| node gttm | 92.4 % | allocatable CPU |
| PostgreSQL VM | 88.8 % | vCPU |
| Redis VM | 53.2 % | reserved vCPU |
| generator VM | 51.8 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 97.5 % | 3.821 | 3.92 | 23.1 % | 3.558 | 4 api |
| gttm | 92.4 % | 3.621 | 3.92 | 26.3 % | 3.388 | 3 api, 1 storefront |
| n2dg | 98.6 % | 3.865 | 3.92 | 29.5 % | 3.649 | 3 api, 1 storefront, 1 worker |
| qbl3 | 92.6 % | 3.629 | 3.92 | 23.3 % | 3.395 | 4 api |
| t1mv | 97.7 % | 3.829 | 3.92 | 23.0 % | 3.595 | 4 api |
| vk9q | 93.0 % | 3.647 | 3.92 | 23.2 % | 3.441 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5c9bfcbcb4-4hwwx | n2dg | 14.55 | 4.2 % | 0.828 | 56.9 |
| api-5c9bfcbcb4-5mk9v | 3nh9 | 15.784 | 4.6 % | 0.884 | 56 |
| api-5c9bfcbcb4-b78vl | qbl3 | 15.278 | 4.5 % | 0.834 | 54.6 |
| api-5c9bfcbcb4-c2pvc | gttm | 15.315 | 4.5 % | 0.875 | 57.1 |
| api-5c9bfcbcb4-d2nm4 | n2dg | 15.701 | 4.6 % | 0.895 | 57 |
| api-5c9bfcbcb4-dmdcj | vk9q | 15.649 | 4.6 % | 0.86 | 54.9 |
| api-5c9bfcbcb4-gcjn2 | vk9q | 15.41 | 4.5 % | 0.841 | 54.6 |
| api-5c9bfcbcb4-j7cn9 | vk9q | 16.382 | 4.8 % | 0.859 | 52.5 |
| api-5c9bfcbcb4-jxxxg | t1mv | 15.201 | 4.4 % | 0.901 | 59.3 |
| api-5c9bfcbcb4-k4ncp | 3nh9 | 16.109 | 4.7 % | 0.921 | 57.2 |
| api-5c9bfcbcb4-lvclk | t1mv | 15.809 | 4.6 % | 0.904 | 57.2 |
| api-5c9bfcbcb4-mc42p | n2dg | 15.114 | 4.4 % | 0.851 | 56.3 |
| api-5c9bfcbcb4-p8f2j | t1mv | 15.007 | 4.4 % | 0.9 | 59.9 |
| api-5c9bfcbcb4-pw26z | 3nh9 | 15.178 | 4.4 % | 0.851 | 56.1 |
| api-5c9bfcbcb4-r4lqv | qbl3 | 15.784 | 4.6 % | 0.855 | 54.1 |
| api-5c9bfcbcb4-tmx78 | gttm | 15.798 | 4.6 % | 0.841 | 53.2 |
| api-5c9bfcbcb4-wdd56 | qbl3 | 15.448 | 4.5 % | 0.87 | 56.3 |
| api-5c9bfcbcb4-x2swn | 3nh9 | 15.794 | 4.6 % | 0.902 | 57.1 |
| api-5c9bfcbcb4-xs8nl | t1mv | 15.41 | 4.5 % | 0.891 | 57.8 |
| api-5c9bfcbcb4-zmzx8 | vk9q | 15.995 | 4.7 % | 0.881 | 55.1 |
| api-5c9bfcbcb4-zvr5s | gttm | 16.762 | 4.9 % | 0.91 | 54.3 |
| api-5c9bfcbcb4-zw945 | qbl3 | 15.562 | 4.5 % | 0.836 | 53.7 |

## step-1690 (1690 users)

Window 2026-12-09T19:14:29.296Z to 2026-12-09T19:18:29.296Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 102.3 % | allocatable CPU |
| node qbl3 | 97.9 % | allocatable CPU |
| node 3nh9 | 96.8 % | allocatable CPU |
| node t1mv | 96.8 % | allocatable CPU |
| node vk9q | 92.2 % | allocatable CPU |
| PostgreSQL VM | 91.3 % | vCPU |
| node gttm | 89.8 % | allocatable CPU |
| Redis VM | 52.1 % | reserved vCPU |
| generator VM | 51.6 % | vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 96.8 % | 3.796 | 3.92 | 23.4 % | 3.647 | 4 api |
| gttm | 89.8 % | 3.521 | 3.92 | 26.7 % | 3.422 | 3 api, 1 storefront |
| n2dg | 102.3 % | 4.01 | 3.92 | 30.1 % | 3.724 | 3 api, 1 storefront, 1 worker |
| qbl3 | 97.9 % | 3.838 | 3.92 | 23.6 % | 3.621 | 4 api |
| t1mv | 96.8 % | 3.795 | 3.92 | 23.3 % | 3.633 | 4 api |
| vk9q | 92.2 % | 3.616 | 3.92 | 23.5 % | 3.53 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-5c9bfcbcb4-4hwwx | n2dg | 15.477 | 4.4 % | 0.897 | 58 |
| api-5c9bfcbcb4-5mk9v | 3nh9 | 15.868 | 4.5 % | 0.95 | 59.9 |
| api-5c9bfcbcb4-b78vl | qbl3 | 17.044 | 4.9 % | 0.924 | 54.2 |
| api-5c9bfcbcb4-c2pvc | gttm | 16.283 | 4.7 % | 0.883 | 54.2 |
| api-5c9bfcbcb4-d2nm4 | n2dg | 15.962 | 4.6 % | 0.867 | 54.3 |
| api-5c9bfcbcb4-dmdcj | vk9q | 15.083 | 4.3 % | 0.831 | 55.1 |
| api-5c9bfcbcb4-gcjn2 | vk9q | 15.823 | 4.5 % | 0.902 | 57 |
| api-5c9bfcbcb4-j7cn9 | vk9q | 16.404 | 4.7 % | 0.902 | 55 |
| api-5c9bfcbcb4-jxxxg | t1mv | 17.028 | 4.9 % | 0.972 | 57.1 |
| api-5c9bfcbcb4-k4ncp | 3nh9 | 15.784 | 4.5 % | 0.934 | 59.2 |
| api-5c9bfcbcb4-lvclk | t1mv | 15.315 | 4.4 % | 0.876 | 57.2 |
| api-5c9bfcbcb4-mc42p | n2dg | 16.012 | 4.6 % | 0.878 | 54.8 |
| api-5c9bfcbcb4-p8f2j | t1mv | 15.483 | 4.4 % | 0.893 | 57.7 |
| api-5c9bfcbcb4-pw26z | 3nh9 | 15.719 | 4.5 % | 0.912 | 58 |
| api-5c9bfcbcb4-r4lqv | qbl3 | 15.805 | 4.5 % | 0.891 | 56.4 |
| api-5c9bfcbcb4-tmx78 | gttm | 15.404 | 4.4 % | 0.892 | 57.9 |
| api-5c9bfcbcb4-wdd56 | qbl3 | 16.305 | 4.7 % | 0.893 | 54.8 |
| api-5c9bfcbcb4-x2swn | 3nh9 | 14.873 | 4.2 % | 0.851 | 57.2 |
| api-5c9bfcbcb4-xs8nl | t1mv | 15.407 | 4.4 % | 0.893 | 57.9 |
| api-5c9bfcbcb4-zmzx8 | vk9q | 16.685 | 4.8 % | 0.896 | 53.7 |
| api-5c9bfcbcb4-zvr5s | gttm | 14.966 | 4.3 % | 0.862 | 57.6 |
| api-5c9bfcbcb4-zw945 | qbl3 | 17.517 | 5.0 % | 0.912 | 52 |
