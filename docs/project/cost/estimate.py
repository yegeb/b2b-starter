#!/usr/bin/env python3
"""Calculate the disclosed P4 partial list-price estimate from saved observations."""
import ast
import collections
import csv
import datetime as dt
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RATES = {'e2-small': .01675, 'e2-medium': .03351, 'e2-standard-2': .06701,
         'e2-standard-4': .13402, 't2d-standard-4': .168984,
         't2d-standard-8': .337968, 'c2d-standard-4': .181596,
         'c2d-standard-8': .363192}
# Cluster and forwarding rule intervals, rounded to 0.01 h, from the audit log.
CLUSTER = [3.56, 18.15, 21.58, 14.98, 24, 24, 24, 24, 11.97, 0]
BALANCER = [0, 14.09, 15.30, 14.72, 24, 24, 24, 24, 11.76, 0]
by_day = collections.defaultdict(lambda: collections.defaultdict(float))
with (ROOT / 'vm-uptime-20261202-10.csv').open() as f:
    for r in csv.DictReader(f):
        day, machine = r['hour_utc'][:10], r['machine_type']
        if machine not in RATES:
            raise ValueError('Unpriced machine type: ' + machine)
        name = r['instance']
        kind = 'node' if name.startswith('gke-') else ('locust' if name == 'b2b-locust' else 'data')
        by_day[day][kind] += float(r['uptime_seconds']) / 3600
        by_day[day]['compute_usd'] += float(r['uptime_seconds']) / 3600 * RATES[machine]
volumes = {}
for line in (ROOT / 'monitoring-volume-20261202-10.txt').read_text().splitlines():
    metric, values = line.split(' ', 1)
    volumes[metric] = ast.literal_eval(values)
with (ROOT / 'snapshots-20261211.csv').open() as f:
    snapshots = list(csv.DictReader(f))
print('date,node_h,data_h,locust_h,cluster_h,balancer_h,estimated_usd')
total = 0
for index in range(10):
    day = dt.date(2026, 12, 2) + dt.timedelta(days=index)
    key = day.isoformat()
    x = by_day[key]
    # Retained bytes observed on 11 December, counted only after creation.
    # They do not reconstruct snapshots that were deleted before that date.
    cutoff = dt.datetime.combine(day + dt.timedelta(days=1), dt.time(), dt.timezone.utc)
    snapshot_monthly = sum(int(s['storage_bytes']) / 2**30 * (.05 if s['location'] == 'us-central1' else .083)
                           for s in snapshots if dt.datetime.fromisoformat(s['created']) < cutoff)
    # 20 GiB standard boot disks; data grows from 40 to 50 GiB on 9 Dec.
    data_gib = 40 if day < dt.date(2026, 12, 9) else 50
    persistent = (20 * .04 + data_gib * .10 + snapshot_monthly + 2.26 * .10) / 30.4375 + .026
    # Idle global address is charged only outside forwarding-rule hours.
    address = (24 - BALANCER[index]) * .01 if day >= dt.date(2026, 12, 3) else 0
    node_disk = x['node'] * 50 * .10 / 730
    locust_disk = x['locust'] * 10 * .04 / 730
    nat = CLUSTER[index] * .005 + (x['node'] + x['data'] + x['locust']) * .0014
    nat_bytes = sum(volumes['router.googleapis.com/nat/' + direction + '_bytes_count'].get(key, 0) for direction in ('received', 'sent'))
    lb_bytes = sum(volumes['loadbalancing.googleapis.com/https/' + direction + '_bytes_count'].get(key, 0) for direction in ('request', 'response'))
    data_processing = (nat_bytes * .045 + lb_bytes * .008) / 2**30
    cost = data_processing + x['compute_usd'] + persistent + address + node_disk + locust_disk + nat + BALANCER[index] * .025 + CLUSTER[index] * .1
    total += cost
    print(f'{key},{x["node"]:.2f},{x["data"]:.2f},{x["locust"]:.2f},{CLUSTER[index]:.2f},{BALANCER[index]:.2f},{cost:.2f}')
print(f'total,,,,,,{total:.2f}')
