# P2 charts and tables

Install the analysis dependencies in a Python virtual environment.

```sh
python -m pip install --require-hashes -r loadtest/analysis/requirements.txt
python loadtest/analysis/compare_runs.py \
  --output p2-report /path/to/fixed-run /path/to/hpa-run
```

Pass all repeats as separate run directories. The script overlays runs
with the same user count and labels each run with its application and
load test commits. Blue shades mark fixed runs and orange shades mark
HPA runs. Each repeat has its own marker. The PNG figures use elapsed
time since Locust started and shade the measurement window.

Each user level must hold as many `fixed` as `hpa` runs, at least one
of each. Its runs must have the same request targets, application and
load test revisions, phases, spawn rate, mix, think time, function
trigger state, sampling interval, Locust version and generator platform
and CPU count. Otherwise the script stops and lists the
differences. `--allow-mismatch` compares the runs anyway and writes the
differences into the figure titles and the table notes.

`summary.json` holds the planned phases even when Locust stopped early,
so the script compares them with `test_stop_utc`. It stops when a run
ended before its measurement phase did. `--allow-incomplete` uses the
observed measurement time of such a run instead and marks the run
incomplete in the tables, the table notes and the figure legends.

The request figure uses `requests.csv`. It shows the HTTP requests that
ended in the preceding 10 seconds, without the synthetic journey
samples: nearest-rank p50, p95 and p99, requests per second and the
share of failed requests. The series runs to the recorded end of the
run. A window without requests has zero throughput and leaves the
percentiles and the error rate blank. If a run has no `requests.csv`,
the figure falls back to the aggregate Locust history, which includes
journeys, and its title says so.

The phase plots compare operations by sample end time on a logarithmic
latency axis. The measurement phase uses `measure_stats` from
`summary.json`. Other phases require `requests.csv` for exact
percentiles. Missing samples leave gaps.

Both table formats use only `measure_stats`. An operation without
samples in a run gets a zero count and blank percentiles. The
configuration table adds the counts and the measurement time of all
runs of the configuration, also of runs without samples of an
operation. Its percentiles are medians of the run percentiles. Use the
per-run table for individual observations. Percentiles include failed
samples. A note names each run that gives no rows.

Scaling figures label Deployment ready replicas separately from HPA
current replicas and show the HPA CPU utilization. The node figure shows
the node count, and the P6 export supplies cluster-wide node sums and
maximum utilization across nodes. It does not export individual nodes.
The generator figure reads `generator_cpu.csv` of each run. A missing
telemetry sample or series leaves a gap in the figures.

The `pass_criteria` table holds one row for each pass criterion of each
run, with its status, value, limit and detail. It uses the evaluator of
`evaluate_run.py` (see [Scenarios](../SCENARIOS.md)).

To reproduce the committed smoke-run analysis, pass the directories in
`loadtest/results/` that contain a manifest, with `--allow-mismatch`.
Those runs are smoke and calibration runs. They have measurement
summaries but omit history, request samples, and deployed telemetry.
