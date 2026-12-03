# P2 charts and tables

Install the analysis dependency in a Python virtual environment.

```sh
python -m pip install --require-hashes -r loadtest/analysis/requirements.txt
python loadtest/analysis/compare_runs.py \
  --output p2-report /path/to/fixed-run /path/to/hpa-run
```

Pass all repeats as separate run directories. The script overlays runs
with the same user count and labels each run with its application and
load test commits. The PNG figures use elapsed time since Locust started.

The Locust history plots use the aggregate stream, which includes HTTP
requests and synthetic journey samples. The latency curves use Locust's
rolling percentiles. The error curve divides failures per second by
samples per second. It leaves idle intervals blank.

The phase plots compare operations by sample end time. The measurement
phase uses `measure_stats` from `summary.json`. Other phases require
`requests.csv` for exact percentiles. Missing samples leave gaps. The
final `locust_stats.csv` supplies operation names for the plots.

Both table formats use only `measure_stats`. The configuration table
combines counts and durations for runs that reported each operation.
Its percentiles are medians of the reported run percentiles. Use the
per-run table for individual observations.

Scaling figures label Deployment ready replicas separately from HPA
current replicas. The P6 export supplies cluster-wide node sums and
maximum utilization across nodes. It does not export individual nodes.
A missing telemetry sample or series leaves a gap in the figures.

To reproduce the committed smoke-run analysis, pass the directories in
`loadtest/results/` that contain a manifest. Those runs have measurement
summaries but omit history, request samples, and deployed telemetry.
