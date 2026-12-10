# Balance of 409d27c-c346confirm700-hpa-split-check-u1690-r1

Even means that the busiest node and the busiest API pod are at most 1.2 times the mean of their kind.

- machines: nodes 6 x t2d-standard-4; PostgreSQL c2d-standard-4; Redis e2-standard-2; generator e2-standard-2

## step-1040 (1040 users)

Window 2026-12-09T23:29:34.948Z to 2026-12-09T23:32:46.948Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 86.2 % | allocatable CPU |
| node t1mv | 80.3 % | allocatable CPU |
| node n2dg | 79.9 % | allocatable CPU |
| node 3nh9 | 74.4 % | allocatable CPU |
| node qbl3 | 72.1 % | allocatable CPU |
| node gttm | 71.0 % | allocatable CPU |
| PostgreSQL VM | 67.4 % | vCPU |
| generator VM | 43.3 % | vCPU |
| Redis VM | 36.1 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 74.4 % | 2.916 | 3.92 | 21.1 % | 2.735 | 4 api |
| gttm | 71.0 % | 2.781 | 3.92 | 23.8 % | 2.579 | 3 api, 1 storefront |
| n2dg | 79.9 % | 3.132 | 3.92 | 27.4 % | 2.872 | 3 api, 1 storefront, 1 worker |
| qbl3 | 72.1 % | 2.827 | 3.92 | 21.3 % | 2.658 | 4 api |
| t1mv | 80.3 % | 3.147 | 3.92 | 21.4 % | 2.962 | 4 api |
| vk9q | 86.2 % | 3.38 | 3.92 | 21.1 % | 3.141 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7dc44c94b8-4jkvn | n2dg | 12.3 | 4.6 % | 0.69 | 56.1 |
| api-7dc44c94b8-4qk6z | 3nh9 | 13.446 | 5.0 % | 0.701 | 52.2 |
| api-7dc44c94b8-4vv72 | qbl3 | 12.303 | 4.6 % | 0.703 | 57.2 |
| api-7dc44c94b8-55vm4 | n2dg | 11.834 | 4.4 % | 0.677 | 57.2 |
| api-7dc44c94b8-5fc98 | 3nh9 | 12.286 | 4.6 % | 0.648 | 52.8 |
| api-7dc44c94b8-6shx9 | t1mv | 12.305 | 4.6 % | 0.712 | 57.9 |
| api-7dc44c94b8-6wd9n | gttm | 11.308 | 4.2 % | 0.632 | 55.9 |
| api-7dc44c94b8-8chrl | t1mv | 13.019 | 4.9 % | 0.751 | 57.7 |
| api-7dc44c94b8-b9h7q | 3nh9 | 12.186 | 4.6 % | 0.686 | 56.3 |
| api-7dc44c94b8-cpzgj | qbl3 | 11.78 | 4.4 % | 0.646 | 54.9 |
| api-7dc44c94b8-dt2kg | gttm | 11.622 | 4.3 % | 0.649 | 55.8 |
| api-7dc44c94b8-gwzcz | t1mv | 12.192 | 4.6 % | 0.737 | 60.4 |
| api-7dc44c94b8-hfz8c | qbl3 | 11.223 | 4.2 % | 0.645 | 57.5 |
| api-7dc44c94b8-n45t6 | vk9q | 13.328 | 5.0 % | 0.851 | 63.9 |
| api-7dc44c94b8-n8g9j | vk9q | 12.158 | 4.5 % | 0.751 | 61.8 |
| api-7dc44c94b8-q4gft | vk9q | 12.186 | 4.6 % | 0.796 | 65.3 |
| api-7dc44c94b8-q4p4d | gttm | 11.868 | 4.4 % | 0.708 | 59.6 |
| api-7dc44c94b8-qqwq7 | n2dg | 11.769 | 4.4 % | 0.676 | 57.5 |
| api-7dc44c94b8-rgpdm | t1mv | 12.651 | 4.7 % | 0.762 | 60.3 |
| api-7dc44c94b8-rgvn8 | vk9q | 10.902 | 4.1 % | 0.742 | 68 |
| api-7dc44c94b8-rp6r8 | qbl3 | 12.02 | 4.5 % | 0.663 | 55.2 |
| api-7dc44c94b8-xsjwx | 3nh9 | 12.788 | 4.8 % | 0.699 | 54.7 |

## step-1300 (1300 users)

Window 2026-12-09T23:34:08.948Z to 2026-12-09T23:37:46.948Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 101.7 % | allocatable CPU |
| node n2dg | 92.9 % | allocatable CPU |
| node t1mv | 87.5 % | allocatable CPU |
| node 3nh9 | 83.4 % | allocatable CPU |
| node qbl3 | 82.7 % | allocatable CPU |
| node gttm | 78.5 % | allocatable CPU |
| PostgreSQL VM | 77.5 % | vCPU |
| generator VM | 47.2 % | vCPU |
| Redis VM | 42.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 83.4 % | 3.27 | 3.92 | 22.2 % | 3.091 | 4 api |
| gttm | 78.5 % | 3.078 | 3.92 | 25.1 % | 2.947 | 3 api, 1 storefront |
| n2dg | 92.9 % | 3.64 | 3.92 | 28.5 % | 3.379 | 3 api, 1 storefront, 1 worker |
| qbl3 | 82.7 % | 3.242 | 3.92 | 22.3 % | 3.082 | 4 api |
| t1mv | 87.5 % | 3.429 | 3.92 | 22.2 % | 3.185 | 4 api |
| vk9q | 101.7 % | 3.986 | 3.92 | 22.1 % | 3.693 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7dc44c94b8-4jkvn | n2dg | 14.424 | 4.7 % | 0.799 | 55.4 |
| api-7dc44c94b8-4qk6z | 3nh9 | 14.633 | 4.8 % | 0.774 | 52.9 |
| api-7dc44c94b8-4vv72 | qbl3 | 13.431 | 4.4 % | 0.765 | 57 |
| api-7dc44c94b8-55vm4 | n2dg | 14.433 | 4.7 % | 0.818 | 56.7 |
| api-7dc44c94b8-5fc98 | 3nh9 | 13.801 | 4.5 % | 0.759 | 55 |
| api-7dc44c94b8-6shx9 | t1mv | 13.412 | 4.4 % | 0.773 | 57.6 |
| api-7dc44c94b8-6wd9n | gttm | 14.437 | 4.7 % | 0.737 | 51.1 |
| api-7dc44c94b8-8chrl | t1mv | 12.998 | 4.3 % | 0.726 | 55.8 |
| api-7dc44c94b8-b9h7q | 3nh9 | 13.87 | 4.5 % | 0.77 | 55.5 |
| api-7dc44c94b8-cpzgj | qbl3 | 14.181 | 4.7 % | 0.82 | 57.8 |
| api-7dc44c94b8-dt2kg | gttm | 14.657 | 4.8 % | 0.806 | 55 |
| api-7dc44c94b8-gwzcz | t1mv | 14.465 | 4.7 % | 0.842 | 58.2 |
| api-7dc44c94b8-hfz8c | qbl3 | 12.973 | 4.2 % | 0.725 | 55.9 |
| api-7dc44c94b8-n45t6 | vk9q | 12.964 | 4.2 % | 0.906 | 69.9 |
| api-7dc44c94b8-n8g9j | vk9q | 13.464 | 4.4 % | 0.942 | 69.9 |
| api-7dc44c94b8-q4gft | vk9q | 13.337 | 4.4 % | 0.93 | 69.7 |
| api-7dc44c94b8-q4p4d | gttm | 13.76 | 4.5 % | 0.73 | 53 |
| api-7dc44c94b8-qqwq7 | n2dg | 13.668 | 4.5 % | 0.771 | 56.4 |
| api-7dc44c94b8-rgpdm | t1mv | 14.402 | 4.7 % | 0.844 | 58.6 |
| api-7dc44c94b8-rgvn8 | vk9q | 14.322 | 4.7 % | 0.916 | 63.9 |
| api-7dc44c94b8-rp6r8 | qbl3 | 13.724 | 4.5 % | 0.772 | 56.2 |
| api-7dc44c94b8-xsjwx | 3nh9 | 13.747 | 4.5 % | 0.789 | 57.4 |

## step-1431 (1431 users)

Window 2026-12-09T23:38:46.948Z to 2026-12-09T23:42:46.948Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 99.2 % | allocatable CPU |
| node n2dg | 98.4 % | allocatable CPU |
| node t1mv | 97.8 % | allocatable CPU |
| node qbl3 | 91.9 % | allocatable CPU |
| node 3nh9 | 91.3 % | allocatable CPU |
| node gttm | 85.6 % | allocatable CPU |
| PostgreSQL VM | 85.6 % | vCPU |
| generator VM | 49.7 % | vCPU |
| Redis VM | 40.6 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 91.3 % | 3.58 | 3.92 | 22.9 % | 3.4 | 4 api |
| gttm | 85.6 % | 3.356 | 3.92 | 25.8 % | 3.158 | 3 api, 1 storefront |
| n2dg | 98.4 % | 3.857 | 3.92 | 29.2 % | 3.642 | 3 api, 1 storefront, 1 worker |
| qbl3 | 91.9 % | 3.601 | 3.92 | 22.9 % | 3.327 | 4 api |
| t1mv | 97.8 % | 3.835 | 3.92 | 22.9 % | 3.625 | 4 api |
| vk9q | 99.2 % | 3.889 | 3.92 | 22.7 % | 3.695 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7dc44c94b8-4jkvn | n2dg | 15.867 | 4.8 % | 0.876 | 55.2 |
| api-7dc44c94b8-4qk6z | 3nh9 | 14.652 | 4.5 % | 0.866 | 59.1 |
| api-7dc44c94b8-4vv72 | qbl3 | 14.856 | 4.5 % | 0.833 | 56.1 |
| api-7dc44c94b8-55vm4 | n2dg | 15.042 | 4.6 % | 0.865 | 57.5 |
| api-7dc44c94b8-5fc98 | 3nh9 | 14.385 | 4.4 % | 0.831 | 57.7 |
| api-7dc44c94b8-6shx9 | t1mv | 14.877 | 4.5 % | 0.914 | 61.4 |
| api-7dc44c94b8-6wd9n | gttm | 14.215 | 4.3 % | 0.802 | 56.4 |
| api-7dc44c94b8-8chrl | t1mv | 15.238 | 4.6 % | 0.917 | 60.2 |
| api-7dc44c94b8-b9h7q | 3nh9 | 16.271 | 5.0 % | 0.853 | 52.4 |
| api-7dc44c94b8-cpzgj | qbl3 | 15.262 | 4.7 % | 0.822 | 53.8 |
| api-7dc44c94b8-dt2kg | gttm | 14.348 | 4.4 % | 0.793 | 55.2 |
| api-7dc44c94b8-gwzcz | t1mv | 14.878 | 4.5 % | 0.895 | 60.1 |
| api-7dc44c94b8-hfz8c | qbl3 | 14.868 | 4.5 % | 0.851 | 57.2 |
| api-7dc44c94b8-n45t6 | vk9q | 15.299 | 4.7 % | 0.954 | 62.4 |
| api-7dc44c94b8-n8g9j | vk9q | 14.063 | 4.3 % | 0.92 | 65.4 |
| api-7dc44c94b8-q4gft | vk9q | 14.717 | 4.5 % | 0.89 | 60.5 |
| api-7dc44c94b8-q4p4d | gttm | 14.259 | 4.3 % | 0.84 | 58.9 |
| api-7dc44c94b8-qqwq7 | n2dg | 14.759 | 4.5 % | 0.854 | 57.9 |
| api-7dc44c94b8-rgpdm | t1mv | 15.095 | 4.6 % | 0.9 | 59.6 |
| api-7dc44c94b8-rgvn8 | vk9q | 14.524 | 4.4 % | 0.931 | 64.1 |
| api-7dc44c94b8-rp6r8 | qbl3 | 15.837 | 4.8 % | 0.822 | 51.9 |
| api-7dc44c94b8-xsjwx | 3nh9 | 14.792 | 4.5 % | 0.851 | 57.5 |

## step-1560 (1560 users)

Window 2026-12-09T23:43:46.948Z to 2026-12-09T23:47:46.948Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node vk9q | 101.1 % | allocatable CPU |
| node n2dg | 100.5 % | allocatable CPU |
| node t1mv | 96.4 % | allocatable CPU |
| node qbl3 | 94.6 % | allocatable CPU |
| node 3nh9 | 92.3 % | allocatable CPU |
| PostgreSQL VM | 90.7 % | vCPU |
| node gttm | 90.7 % | allocatable CPU |
| generator VM | 50.9 % | vCPU |
| Redis VM | 41.7 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 92.3 % | 3.62 | 3.92 | 23.2 % | 3.379 | 4 api |
| gttm | 90.7 % | 3.556 | 3.92 | 26.4 % | 3.361 | 3 api, 1 storefront |
| n2dg | 100.5 % | 3.938 | 3.92 | 29.7 % | 3.7 | 3 api, 1 storefront, 1 worker |
| qbl3 | 94.6 % | 3.709 | 3.92 | 23.3 % | 3.517 | 4 api |
| t1mv | 96.4 % | 3.78 | 3.92 | 23.1 % | 3.562 | 4 api |
| vk9q | 101.1 % | 3.962 | 3.92 | 23.1 % | 3.679 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7dc44c94b8-4jkvn | n2dg | 14.428 | 4.3 % | 0.865 | 60 |
| api-7dc44c94b8-4qk6z | 3nh9 | 14.92 | 4.5 % | 0.858 | 57.5 |
| api-7dc44c94b8-4vv72 | qbl3 | 16.833 | 5.0 % | 0.959 | 56.9 |
| api-7dc44c94b8-55vm4 | n2dg | 15.69 | 4.7 % | 0.913 | 58.2 |
| api-7dc44c94b8-5fc98 | 3nh9 | 14.698 | 4.4 % | 0.848 | 57.7 |
| api-7dc44c94b8-6shx9 | t1mv | 16.224 | 4.9 % | 0.947 | 58.4 |
| api-7dc44c94b8-6wd9n | gttm | 16.128 | 4.8 % | 0.92 | 57.1 |
| api-7dc44c94b8-8chrl | t1mv | 14.178 | 4.2 % | 0.808 | 57 |
| api-7dc44c94b8-b9h7q | 3nh9 | 15.008 | 4.5 % | 0.845 | 56.3 |
| api-7dc44c94b8-cpzgj | qbl3 | 14.124 | 4.2 % | 0.795 | 56.3 |
| api-7dc44c94b8-dt2kg | gttm | 14.918 | 4.5 % | 0.817 | 54.8 |
| api-7dc44c94b8-gwzcz | t1mv | 16.84 | 5.0 % | 0.956 | 56.8 |
| api-7dc44c94b8-hfz8c | qbl3 | 15.532 | 4.7 % | 0.898 | 57.8 |
| api-7dc44c94b8-n45t6 | vk9q | 14.486 | 4.3 % | 0.904 | 62.4 |
| api-7dc44c94b8-n8g9j | vk9q | 15.34 | 4.6 % | 0.928 | 60.5 |
| api-7dc44c94b8-q4gft | vk9q | 14.318 | 4.3 % | 0.924 | 64.6 |
| api-7dc44c94b8-q4p4d | gttm | 16.761 | 5.0 % | 0.889 | 53 |
| api-7dc44c94b8-qqwq7 | n2dg | 14.721 | 4.4 % | 0.856 | 58.1 |
| api-7dc44c94b8-rgpdm | t1mv | 14.507 | 4.3 % | 0.851 | 58.7 |
| api-7dc44c94b8-rgvn8 | vk9q | 14.808 | 4.4 % | 0.923 | 62.3 |
| api-7dc44c94b8-rp6r8 | qbl3 | 14.984 | 4.5 % | 0.865 | 57.7 |
| api-7dc44c94b8-xsjwx | 3nh9 | 14.519 | 4.3 % | 0.828 | 57 |

## step-1690 (1690 users)

Window 2026-12-09T23:48:46.948Z to 2026-12-09T23:52:46.948Z.

| Resource | CPU | Of |
| --- | --- | --- |
| node n2dg | 101.7 % | allocatable CPU |
| node t1mv | 99.4 % | allocatable CPU |
| node qbl3 | 97.0 % | allocatable CPU |
| node vk9q | 96.9 % | allocatable CPU |
| node 3nh9 | 92.6 % | allocatable CPU |
| PostgreSQL VM | 92.4 % | vCPU |
| node gttm | 91.0 % | allocatable CPU |
| generator VM | 51.3 % | vCPU |
| Redis VM | 41.0 % | reserved vCPU |

| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |
| --- | --- | --- | --- | --- | --- | --- |
| 3nh9 | 92.6 % | 3.629 | 3.92 | 23.6 % | 3.586 | 4 api |
| gttm | 91.0 % | 3.568 | 3.92 | 26.7 % | 3.303 | 3 api, 1 storefront |
| n2dg | 101.7 % | 3.986 | 3.92 | 30.0 % | 3.634 | 3 api, 1 storefront, 1 worker |
| qbl3 | 97.0 % | 3.804 | 3.92 | 23.5 % | 3.554 | 4 api |
| t1mv | 99.4 % | 3.898 | 3.92 | 23.4 % | 3.684 | 4 api |
| vk9q | 96.9 % | 3.8 | 3.92 | 23.4 % | 3.662 | 4 api |

| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |
| --- | --- | --- | --- | --- | --- |
| api-7dc44c94b8-4jkvn | n2dg | 14.34 | 4.2 % | 0.877 | 61.2 |
| api-7dc44c94b8-4qk6z | 3nh9 | 16.729 | 5.0 % | 0.92 | 55 |
| api-7dc44c94b8-4vv72 | qbl3 | 15.888 | 4.7 % | 0.899 | 56.6 |
| api-7dc44c94b8-55vm4 | n2dg | 14.558 | 4.3 % | 0.845 | 58.1 |
| api-7dc44c94b8-5fc98 | 3nh9 | 15.238 | 4.5 % | 0.851 | 55.9 |
| api-7dc44c94b8-6shx9 | t1mv | 16.193 | 4.8 % | 0.887 | 54.8 |
| api-7dc44c94b8-6wd9n | gttm | 13.74 | 4.1 % | 0.86 | 62.6 |
| api-7dc44c94b8-8chrl | t1mv | 16.405 | 4.9 % | 0.945 | 57.6 |
| api-7dc44c94b8-b9h7q | 3nh9 | 15.559 | 4.6 % | 0.895 | 57.6 |
| api-7dc44c94b8-cpzgj | qbl3 | 16.583 | 4.9 % | 0.88 | 53.1 |
| api-7dc44c94b8-dt2kg | gttm | 14.867 | 4.4 % | 0.825 | 55.5 |
| api-7dc44c94b8-gwzcz | t1mv | 15.407 | 4.6 % | 0.955 | 62 |
| api-7dc44c94b8-hfz8c | qbl3 | 15.443 | 4.6 % | 0.883 | 57.2 |
| api-7dc44c94b8-n45t6 | vk9q | 13.908 | 4.1 % | 0.917 | 65.9 |
| api-7dc44c94b8-n8g9j | vk9q | 14.166 | 4.2 % | 0.935 | 66 |
| api-7dc44c94b8-q4gft | vk9q | 14.17 | 4.2 % | 0.901 | 63.6 |
| api-7dc44c94b8-q4p4d | gttm | 15.68 | 4.6 % | 0.893 | 57 |
| api-7dc44c94b8-qqwq7 | n2dg | 16.352 | 4.8 % | 0.838 | 51.2 |
| api-7dc44c94b8-rgpdm | t1mv | 15.39 | 4.6 % | 0.897 | 58.3 |
| api-7dc44c94b8-rgvn8 | vk9q | 15.097 | 4.5 % | 0.909 | 60.2 |
| api-7dc44c94b8-rp6r8 | qbl3 | 15.863 | 4.7 % | 0.892 | 56.2 |
| api-7dc44c94b8-xsjwx | 3nh9 | 16.044 | 4.8 % | 0.92 | 57.3 |
