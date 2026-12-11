#!/usr/bin/env python3
"""Extract sanitized hourly VM uptime and machine-type events for P4.

Requires read-only Monitoring and Logs access through gcloud authentication.
No IP addresses, principals, or token values are written to output.
"""
import collections
import csv
import datetime as dt
import json
import subprocess
import sys
import urllib.parse

PROJECT = 'b2b-starter-48a'
START = '2026-12-02T00:00:00Z'
END = '2026-12-11T00:00:00Z'

def gcloud(*args):
    return subprocess.check_output(['gcloud', *args], text=True)

def main():
    token = gcloud('auth', 'print-access-token').strip()
    params = {'filter': 'metric.type="compute.googleapis.com/instance/uptime"',
              'interval.startTime': START, 'interval.endTime': END,
              'aggregation.alignmentPeriod': '3600s',
              'aggregation.perSeriesAligner': 'ALIGN_SUM', 'pageSize': '1000'}
    series = []
    while True:
        url = 'https://monitoring.googleapis.com/v3/projects/' + PROJECT + '/timeSeries?' + urllib.parse.urlencode(params)
        request = subprocess.run(['curl', '-fsS', '-K', '-'], input='header = "Authorization: Bearer ' + token + '"\nurl = "' + url + '"\n', text=True, capture_output=True)
        if request.returncode:
            raise RuntimeError('Monitoring request failed (curl exit %s)' % request.returncode)
        response = json.loads(request.stdout)
        series.extend(response.get('timeSeries', []))
        if 'nextPageToken' not in response:
            break
        params['pageToken'] = response['nextPageToken']
    query = ('resource.type="gce_instance" AND timestamp>="' + START + '" AND '
             '(protoPayload.methodName="v1.compute.instances.insert" OR '
             'protoPayload.methodName="v1.compute.instances.setMachineType")')
    events = json.loads(gcloud('logging', 'read', query, '--project=' + PROJECT,
                               '--format=json', '--limit=10000'))
    changes = collections.defaultdict(list)
    for e in events:
        payload = e.get('protoPayload', {})
        name = payload.get('resourceName', '').split('/')[-1]
        machine = payload.get('request', {}).get('machineType', '').split('/')[-1]
        if name and machine:
            changes[name].append((e['timestamp'], machine))
    for v in changes.values():
        v.sort()
    pools = collections.defaultdict(set)
    for name, events_for_name in changes.items():
        if name.startswith('gke-'):
            pools[name.rsplit('-', 1)[0]].update(machine for _, machine in events_for_name)
    writer = csv.writer(sys.stdout, lineterminator='\n')
    writer.writerow(['hour_utc', 'instance', 'machine_type', 'uptime_seconds'])
    rows = []
    for s in series:
        name = s.get('metric', {}).get('labels', {}).get('instance_name', '')
        for p in s.get('points', []):
            start = p['interval']['startTime']
            # Machine changes inside an hour are allocated to the type at the
            # midpoint. Uptime is rounded only when writing the observation.
            midpoint = (dt.datetime.fromisoformat(start.replace('Z', '+00:00')) + dt.timedelta(minutes=30)).isoformat().replace('+00:00', 'Z')
            types = [machine for timestamp, machine in changes.get(name, []) if timestamp <= midpoint]
            pool_types = pools.get(name.rsplit('-', 1)[0], set())
            machine = (types[-1] if types else
                       changes[name][0][1] if changes.get(name) else
                       next(iter(pool_types)) if len(pool_types) == 1 else 'unknown')
            value = p['value'].get('doubleValue', p['value'].get('int64Value', 0))
            rows.append((start, name, machine, round(float(value), 3)))
    writer.writerows(sorted(rows))

if __name__ == '__main__':
    main()
