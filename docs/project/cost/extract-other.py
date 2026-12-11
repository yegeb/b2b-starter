#!/usr/bin/env python3
"""Read and sanitize P4 monitoring, snapshot and network audit evidence."""
import collections
import csv
import json
import subprocess
import sys
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PROJECT = 'b2b-starter-48a'
START = '2026-12-02T00:00:00Z'
END = '2026-12-11T00:00:00Z'

def gcloud(*args):
    return subprocess.check_output(['gcloud', *args], text=True)

def main():
    token = gcloud('auth', 'print-access-token').strip()
    metrics = ['run.googleapis.com/container/billable_instance_time',
               'logging.googleapis.com/billing/bytes_ingested',
               'monitoring.googleapis.com/billing/bytes_ingested',
               'router.googleapis.com/nat/received_bytes_count',
               'router.googleapis.com/nat/sent_bytes_count',
               'loadbalancing.googleapis.com/https/request_bytes_count',
               'loadbalancing.googleapis.com/https/response_bytes_count',
               'storage.googleapis.com/storage/total_bytes']
    with (ROOT / 'monitoring-volume-20261202-10.txt').open('w') as output:
        for metric in metrics:
            params = {'filter': f'metric.type="{metric}"', 'interval.startTime': START,
                      'interval.endTime': END, 'aggregation.alignmentPeriod': '86400s',
                      'aggregation.perSeriesAligner': 'ALIGN_MEAN' if metric.endswith('/total_bytes') else 'ALIGN_SUM', 'pageSize': '1000'}
            totals = collections.defaultdict(float)
            while True:
                url = 'https://monitoring.googleapis.com/v3/projects/' + PROJECT + '/timeSeries?' + urllib.parse.urlencode(params)
                result = subprocess.run(['curl', '-fsS', '-K', '-'],
                    input='header = "Authorization: Bearer ' + token + '"\nurl = "' + url + '"\n',
                    text=True, capture_output=True)
                if result.returncode:
                    raise RuntimeError('Monitoring request failed (curl exit %s)' % result.returncode)
                data = json.loads(result.stdout)
                for series in data.get('timeSeries', []):
                    for point in series['points']:
                        value = point['value']
                        totals[point['interval']['startTime'][:10]] += float(value.get('doubleValue', value.get('int64Value', 0)))
                if 'nextPageToken' not in data:
                    break
                params['pageToken'] = data['nextPageToken']
            print(metric, dict(sorted(totals.items())), file=output)
    snapshots = json.loads(gcloud('compute', 'snapshots', 'list', '--project=' + PROJECT, '--format=json'))
    with (ROOT / 'snapshots-20261211.csv').open('w') as output:
        writer = csv.writer(output, lineterminator='\n')
        writer.writerow(['name', 'created', 'storage_bytes', 'location'])
        for s in snapshots:
            writer.writerow([s['name'], s['creationTimestamp'], s.get('storageBytes', '0'), ';'.join(s.get('storageLocations', []))])
    query = ('timestamp>="' + START + '" AND (protoPayload.methodName="v1.compute.globalForwardingRules.insert" OR '
             'protoPayload.methodName="v1.compute.globalForwardingRules.delete" OR '
             'protoPayload.methodName="google.container.v1.ClusterManager.CreateCluster" OR '
             'protoPayload.methodName="google.container.v1.ClusterManager.DeleteCluster")')
    events = json.loads(gcloud('logging', 'read', query, '--project=' + PROJECT, '--format=json', '--limit=1000'))
    with (ROOT / 'cluster-and-forwarding-events.tsv').open('w') as output:
        output.write('timestamp_utc\tmethod\n')
        for event in events:
            output.write(event['timestamp'] + '\t' + event['protoPayload']['methodName'] + '\n')

if __name__ == '__main__':
    main()
