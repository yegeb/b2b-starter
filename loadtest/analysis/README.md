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
the node count, and the cluster-wide node sums and maximum utilization
across nodes of `telemetry.csv`. The P6 export also writes each node and
each pod to `telemetry_entities.csv`, which the balance report of
`evaluate_run.py` reads. The figures do not draw individual nodes.
The generator figure reads `generator_cpu.csv` of each run. A missing
telemetry sample or series leaves a gap in the figures.

The `pass_criteria` table holds one row for each pass criterion of each
run, with its status, value, limit and detail. It uses the evaluator of
`evaluate_run.py` (see [Scenarios](../SCENARIOS.md)).

To reproduce the committed smoke-run analysis, pass the directories in
`loadtest/results/` that contain a manifest, with `--allow-mismatch`.
Those runs are smoke and calibration runs. They have measurement
summaries but omit history, request samples, and deployed telemetry.

## Session report

`session_report.py` writes all tables and figures of a session with one command.
Use it after the final measurement session.

```sh
python loadtest/analysis/session_report.py report \
  --session loadtest/results/p2-20261205/session.json \
  --output /tmp/p2-report
```

The command writes these files to the output directory:

- `README.md` with every table, its definitions and the figures.
- `capacity.csv`: one row per measured window with users, pace, journeys per second, orders per minute, p50, p95 and p99 latency, error rates, API pods, nodes, CPU and the session cost per hour.
- `criteria.csv`: pass or fail for each criterion of each run.
- `components.csv`: the peak utilization of each component and the first limit.
- `events.csv`: the failures around each disruption and the recovery time.
- `defects.csv`: the before and after values of each defect.
- `projection.csv` and `projection_inputs.json`: the estimate for many concurrent shoppers.
- PNG and SVG figures at slide size (13.33 by 7.5 inches): `capacity_vs_users`, `scaling_overview`, `scaling_<run>`, `disruptions_<run>`, `defect_<id>`, `defect_<id>_placement` and `projection`.

A rerun on the same input writes the same bytes.
`report_files.txt` lists the files that the report wrote.
A rerun into the same directory first deletes the files of that list.
The command refuses a directory that holds any other file.

### Session file

The session file is JSON.
Paths of run directories are relative to the session file.
A run can be in another session directory, for example `../p2-20261205/<run>`.
So a new session can compare its runs with the baseline runs of 5 December 2026.
Only `runs` is necessary.
Without a session file, pass the run directories on the command line.

| Key | Content |
| --- | --- |
| `title`, `description` | The heading and the introduction of `README.md`. |
| `realistic_think_time_s` | The realistic think time range, default `[10, 30]`. The capacity table converts the journey rate to realistic shoppers with its mean. |
| `evaluator` | The pass criteria as `module:function`, relative to `loadtest/`, or `builtin`. Empty or `auto` uses the #239 evaluator `b2b_load.slo:evaluate` when it exists, else the built-in criteria. |
| `runs` | One object for each run: `dir`, `scenario`, `series` and `events`. Runs of one `series` form one line in the capacity figure. Each event has `at_utc`, `label` and an optional `kind` (default `disruption`). |
| `defects` | One object for each defect: `id`, `title`, `description`, `metrics` (`key` and `label`), `before` and `after`. A side names a `run` of the session (`<run ID>/<segment>` for one measured segment of a segmented run), gives `values`, or both. `values` take priority over the run metrics. A side without a value shows `pending`. With `figure` set to `placement`, the report also draws the mean CPU of each workload on each node from the workstation `pods.csv`, with an optional `node_allocatable_cores` line. |
| `component_limits` | Optional limits in percent for the first-limit table, by metric name. |
| `projection` | The projection parameters. `reference_runs` names the runs that give the CPU per journey. Without it, the passing runs are the references. The other keys override the defaults in `projection.py`, for example `shoppers` or `node`. `postgres_vcpus_measured` and `postgres_machine_type_measured` describe the measured PostgreSQL VM: the vCPUs convert its CPU percentage to cores, and the report names the VM in its assumptions. `required_changes` lists the changes that the report prints. |

### Pass criteria

By default the report uses the evaluator of #239, `b2b_load.slo:evaluate`, when it exists.
Without it, the report uses the built-in criteria of #239 in `criteria.py`:

- The error rate is at most 0.1 %, for requests and for journeys. The limit is judged on the exact share, not on the rounded percentage of the table.
- The p95 latency of read requests (GET, and `POST /store/search`) is below 2 s.
- The p95 latency of write requests is below 5 s.
- `check_outcomes.py` found every journal record in the backend: `outcomes.json` passed, or its only problem is the Locust exit code 1, which the error rate judges.

`--evaluator module:function` or the `evaluator` key names another evaluator, and `builtin` forces the built-in criteria.
The function gets the run directory as a `Path`.
Where the run has only compressed files, it gets a temporary copy with plain files.
It returns a report with `to_json()` as `b2b_load.slo` does, or an iterable of mappings with `criterion`, `passed`, `observed` and `threshold`.
A criterion with the status `INFO` does not fail the run.
A measured segment of a stepped run uses the criteria of its step, and the other windows use the criteria of the run.

### Definitions

- The capacity table has one row for each measured window: the measurement phase of a staged run, or each measured segment of a segmented run (#239) after its settle time, with the users of the segment.
- Requests and journeys count when they end in the measured window.
- Latency percentiles use the nearest-rank method over the HTTP requests, without the journey samples.
- A run with a think time below 10 s has stress pace. A run with a think time of 10 s or more has realistic pace.
- Timeouts are the failed requests with HTTP 504 or a timeout in the whole run.
- A readiness drop is a fall of the ready API pods while the Deployment keeps its pod count.
- The session cost per hour uses the list prices in `pricing.json` at the mean node count of the measurement phase. It does not include the load generator.
- A run without a listed event but with failed requests gets one overload event at its first failed request.
- The recovery time runs from an event to the last failed request before the next event. A run recovered when 60 s without a failed request follow that request, or the event when nothing failed after it, before the next event or the end of the run.
- A sampler gap in the telemetry stays a gap: the figures break their lines there.

### Projection

The projection is an estimate, and the report marks it so.
It takes the highest CPU per completed journey of the reference runs for each component.
It assumes that one realistic shopper starts one journey per mean think time.
It sizes the API pods, the GKE nodes, the Cloud SQL primary and read replicas, Redis and the load generators for 60 % utilization.
The report lists every assumption next to the table.

### Import runs

`import` copies a run directory into `loadtest/results`:

```sh
python loadtest/analysis/session_report.py import ~/load/runs/<run-id> \
  --dest loadtest/results/<session> --pods <arm>/pods.csv
```

The command copies the manifest, the summary, the outcome check, the Locust statistics and failures, the generator CPU, the telemetry and the balance report.
It compresses `requests.csv`, `journeys.jsonl`, `telemetry.csv`, `telemetry_entities.csv`, `cluster_samples.jsonl`, `data_samples.jsonl` and the workstation `pods.csv` with gzip.
It does not copy fixture files, logs or the HTML report.
It replaces home directory paths with `~`.
It stops without a change when a file contains a word such as `password`, `secret` or `authorization`, or an e-mail address.
