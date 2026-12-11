# P4 cost evidence

These observations support the [P4 ledger](../implementation-plan/09-evaluation.md#p4-ledger-and-forecast).
They were read on 11 December 2026 from project `b2b-starter-48a`.
They contain no IP addresses, email addresses or credentials.
The scripts only read cloud APIs.
Later runs can differ because Monitoring data ages, snapshots change and catalog prices change.

- `vm-uptime-20261202-10.csv` is hourly per-instance Cloud Monitoring uptime, aligned to UTC hours.
  Machine types come from instance insert and machine-type audit events.
  Each hour uses the type at its midpoint, or the first type of that instance or node pool when the audit event falls later.
  This approximation can misallocate a partial hour after a resize.
- `cluster-and-forwarding-events.tsv` contains sanitized cluster and global forwarding-rule audit event timestamps.
  The calculation uses approximate intervals from these events, including the unsuccessful 3 December teardown and the 2 December evening session.
- `snapshots-20261211.csv` lists the snapshots still present and their reported stored bytes.
  Incremental snapshot bytes may change when snapshots are deleted.
  The 11 December sizes cannot reconstruct the daily size history or snapshots that were already deleted.
- `monitoring-volume-20261202-10.txt` gives daily sums of function billable time, network processing bytes, and logging and monitoring ingested bytes.
  It also reports daily mean bucket storage bytes, labeled by the aligned sample time.
  An absent day means the query returned no point, not necessarily zero usage.
- `compute-catalog-20261211.json` contains the selected public on-demand CPU and memory SKUs in us-central1.
  The rates in the ledger sum each VM's CPU and memory.

The 4 December teardown summary reports 13.53 Locust hours.
The final VM's recorded creation and deletion times yield 119.27 hours.
Monitoring returns lower uptime because it samples the VM.
The 10 December teardown summary records 11:44:17 to 11:59:58 UTC and confirms the persistent inventory.
The live 11 December read found two stopped data VMs, 20 GiB standard boot disks, 50 GiB balanced data disks, 46 snapshots and a 2.26 GiB registry.
The budget list and describe commands returned the project budget and its five thresholds, as recorded in P4.

The estimate prices the 11 December registry size throughout the period and applies the currently reported snapshot bytes after each snapshot's creation date.
It assumes 40 GiB of balanced data disks until the 9 December resize, then 50 GiB, and 13 active secret versions throughout.
It prices the node and Locust boot disks for their sampled uptime.
It approximates NAT VM-hours using all sampled VM-hours and NAT IP-hours using cluster-hours.
The estimate prices the measured NAT and balancer request and response bytes.
Internet egress, Cloud Build, bucket operations, requests and function charges are not included.
The observed bucket storage adds less than USD 0.001 per day and is omitted from the rounded calculation.
It does not subtract free-tier credits, because the billing account also serves another project.
The 11 December row assumes a full idle day, including the 13 secret versions.
The total uses unrounded rows, so it may differ by a cent from their displayed sum.

To refresh the extracts with a principal that has read access:

```sh
python3 docs/project/cost/extract-usage.py > docs/project/cost/vm-uptime-20261202-10.csv
python3 docs/project/cost/extract-other.py
python3 docs/project/cost/estimate.py
```

`extract-compute-catalog.py` reads all Compute Engine catalog pages and emits matching regional SKUs as JSON.
The saved catalog file keeps only the six on-demand CPU and memory SKUs used in the table.
Review any refreshed outputs for private information before committing them.
