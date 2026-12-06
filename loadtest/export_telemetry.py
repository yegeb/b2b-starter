#!/usr/bin/env python3
"""Export the VM and cluster telemetry of one Locust run as CSV series.

The export reads the run directory that ``run_load.py`` writes, the
cluster samples that ``sample_cluster.py`` wrote beside the run, the
PostgreSQL and Redis samples of ``sample_data.py`` when the run has them,
and Cloud Monitoring. It samples every series on one grid at the Locust sampling
interval, marks gaps and checks the grid against the Locust history.

Examples:
    # After the run. Cloud Monitoring shows a point a few minutes after its period.
    python3 loadtest/export_telemetry.py --run-dir ~/load/runs/<run id>

    # Export again from the recorded Monitoring responses, without Google Cloud.
    python3 loadtest/export_telemetry.py --run-dir ~/load/runs/<run id> \\
        --replay ~/load/runs/<run id>/telemetry/monitoring
"""

from __future__ import annotations

import argparse
import json
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load import monitoring  # noqa: E402
from b2b_load.data_probe import client_series, data_series  # noqa: E402
from b2b_load.telemetry import (  # noqa: E402
    Series,
    TelemetryError,
    address_resolver,
    check_alignment,
    cluster_nodes,
    cluster_series,
    coverage,
    entity_coverage,
    entity_lives,
    entity_rows,
    format_utc,
    generator_series,
    grid,
    locust_series,
    parse_utc,
    phase_lookup,
    read_locust_history,
    sample,
    write_entity_csv,
    write_series_csv,
)

DEFAULT_TARGETS = HERE / "telemetry_targets.json"
# Cloud Monitoring shows a GKE or Compute Engine point up to about four
# minutes after its sampling period.
MONITORING_DELAY_S = 300


def git_revision() -> str | None:
    try:
        return subprocess.run(
            ["git", "-C", str(HERE), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def read_json(path: Path) -> dict | None:
    return json.loads(path.read_text()) if path.exists() else None


def run_window(
    manifest: dict | None, summary: dict | None, start: str | None, end: str | None
) -> tuple[float, float]:
    """The UTC window of a run.

    An explicit bound comes first. Then the Locust test start and stop in
    ``summary.json``, then the start and finish times in ``manifest.json``
    of ``run_load.py`` or of ``async_check.py`` (``started_at``, ``ended_at``).
    """
    bounds = []
    for given, keys in (
        (start, ("test_start_utc", "started_utc", "started_at")),
        (end, ("test_stop_utc", "finished_utc", "ended_at")),
    ):
        if given:
            bounds.append(parse_utc(given))
            continue
        recorded = (
            (summary or {}).get(keys[0])
            or (manifest or {}).get(keys[1])
            or (manifest or {}).get(keys[2])
        )
        if not recorded:
            flag = "--start" if keys[0] == "test_start_utc" else "--end"
            raise TelemetryError(f"The run directory gives no window {flag[2:]}. Pass {flag}.")
        bounds.append(parse_utc(recorded))
    return bounds[0], bounds[1]


def read_cluster_samples(path: Path) -> tuple[list[dict], float | None, bool]:
    """The sample records, the sampling interval and whether the sampler wrote its stop record."""
    samples, interval, stopped = [], None, False
    for line in path.read_text().splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        if record.get("kind") == "start":
            interval = float(record["interval_s"])
        elif record.get("kind") == "sample":
            samples.append(record)
        elif record.get("kind") == "stop":
            stopped = True
    return samples, interval, stopped


def generator_period(path: Path) -> float:
    """The sampling period of ``generator_cpu.csv``: the median step of its timestamps."""
    lines = path.read_text().splitlines()[1:]
    stamps = [float(line.split(",")[0]) for line in lines if line.strip()]
    steps = [b - a for a, b in zip(stamps, stamps[1:], strict=False) if b > a]
    return statistics.median(steps) if steps else 5.0


def data_samples_path(args, cluster_samples: Path) -> Path | None:
    """The data sampler file: --data-samples, the run directory, or beside the cluster samples.

    sample_cluster.py on a workstation starts sample_data.py and writes its
    file beside the cluster samples, outside the run directory.
    """
    for path in (
        args.data_samples,
        args.run_dir / "data_samples.jsonl",
        cluster_samples.parent / "data_samples.jsonl",
    ):
        if path is not None and path.exists():
            return path
    return None


def recorded_pages(client, query, start: float, end: float, period: int, report: dict):
    """The response pages of a query that an older recording may lack.

    The per-entity and machine queries came after the first recordings, so
    a replay without their response gives a warning instead of an error.
    """
    try:
        return client.pages(query, start, end, period)
    except TelemetryError:
        if client.replay_dir is None:
            raise
        report["warnings"].append(
            f"The recording has no response for {query.record_name}, so the export has no "
            "such series. Export without --replay to read it from Cloud Monitoring."
        )
        return None


def collect_series(args, targets: dict, start: float, end: float, interval: int, report: dict):
    run_dir: Path = args.run_dir
    series: list[Series] = []
    sources = report["sources"]

    history_path = run_dir / "locust_stats_history.csv"
    history = read_locust_history(history_path) if history_path.exists() else []
    sources["locust_history"] = history_path.name if history else "missing"
    series += locust_series(history, interval)

    cpu_path = run_dir / "generator_cpu.csv"
    if cpu_path.exists():
        series += generator_series(cpu_path, generator_period(cpu_path))
        sources["generator_cpu"] = cpu_path.name
    else:
        sources["generator_cpu"] = "missing"
        series += [
            Series("generator_process_cpu_percent", "percent", "generator_cpu.csv"),
            Series("generator_host_cpu_percent", "percent", "generator_cpu.csv"),
        ]

    samples_path = args.cluster_samples or run_dir / "cluster_samples.jsonl"
    samples, sample_interval, stopped = ([], None, False)
    if samples_path.exists():
        samples, sample_interval, stopped = read_cluster_samples(samples_path)
    sample_interval = sample_interval or float(targets["cluster_sample_interval_s"])
    # A sample stays valid until two later samples are missing.
    max_age = 2 * sample_interval
    series += cluster_series(samples, targets["deployments"], max_age)
    errors: dict[str, int] = {}
    for record in samples:
        for name in record.get("errors", {}):
            errors[name] = errors.get(name, 0) + 1
    sources["cluster_samples"] = {
        "file": str(samples_path) if samples_path.exists() else "missing",
        "samples": len(samples),
        "interval_s": sample_interval,
        "valid_for_s": max_age,
        "failed_requests": errors,
        "first_sample_utc": samples[0]["utc"] if samples else None,
        "last_sample_utc": samples[-1]["utc"] if samples else None,
        "stop_record": stopped,
        "file_bytes": samples_path.stat().st_size if samples_path.exists() else 0,
    }
    if samples_path.exists():
        if not samples or samples[0]["ts"] > start or samples[-1]["ts"] < end - sample_interval:
            report["warnings"].append(
                "The cluster samples do not cover the whole window, so the sampler started late "
                "or stopped early. The cluster series have gaps there."
            )
        if not stopped:
            report["warnings"].append(
                "The sampler file has no stop record. The sampler did not stop normally."
            )

    data_path = data_samples_path(args, samples_path)
    if data_path is not None:
        records = [json.loads(line) for line in data_path.read_text().splitlines() if line.strip()]
        start_record = next((r for r in records if r.get("kind") == "start"), {})
        data_interval = float(start_record.get("interval_s") or 5)
        data_samples = [r for r in records if r.get("kind") == "sample"]
        series += data_series(data_samples, 2 * data_interval)
        # Each client address of PostgreSQL is a pod: its API or worker process.
        series += client_series(data_samples, 2 * data_interval, address_resolver(samples))
        failed: dict[str, int] = {}
        for record in records:
            if record.get("error"):
                key = f"{record.get('source')} {record.get('kind')}"
                failed[key] = failed.get(key, 0) + 1
        sources["data_samples"] = {
            "file": str(data_path),
            "samples": len(data_samples),
            "interval_s": data_interval,
            "valid_for_s": 2 * data_interval,
            "errors": failed,
            "stop_record": any(r.get("kind") == "stop" for r in records),
        }
        if failed:
            report["warnings"].append(
                f"The data samples have errors ({failed}). The PostgreSQL and Redis series have "
                "gaps there. See data_samples.jsonl."
            )
    else:
        sources["data_samples"] = "missing"
        report["warnings"].append(
            "The run has no data samples, so the PostgreSQL and Redis activity was not "
            "sampled. Run sample_data.py beside the load (sample_cluster.py starts it)."
        )
    report["machines"]["cluster_nodes"] = cluster_nodes(samples)

    if args.no_monitoring:
        sources["cloud_monitoring"] = "skipped"
        return series
    period = int(targets["alignment_period_s"])
    record_dir = None if args.replay else args.out / "monitoring"
    client = monitoring.MonitoringClient(
        targets["project"], record_dir=record_dir, replay_dir=args.replay
    )
    for query in monitoring.build_queries(targets):
        pages = client.pages(query, start, end, period)
        result = monitoring.response_series(query, pages, period)
        if query.absent_is_zero and result.absent_value is None:
            report["warnings"].append(
                f"{query.series}: no point in the window or the {query.lookback_s // 3600} h "
                "before it. The source was idle or the name in the targets file is wrong, "
                "so the series stays a gap."
            )
        series.append(result)
    report["warnings"] += monitoring.apply_companions(monitoring.build_queries(targets), series)
    for query in monitoring.entity_queries(targets):
        pages = recorded_pages(client, query, start, end, period, report)
        if pages is not None:
            series += monitoring.response_entity_series(query, pages, period)
    query = monitoring.inventory_query(targets)
    pages = recorded_pages(client, query, start, end, period, report)
    if pages is not None:
        report["machines"]["instances"] = monitoring.machine_inventory(pages, targets, start, end)
    ingested = {}
    volume_period = monitoring.VOLUME_PERIOD_S
    for query in monitoring.volume_queries():
        pages = client.pages(query, start, end, volume_period)
        ingested[query.series] = monitoring.volume_totals(pages, start, end, volume_period)
    params = dict(monitoring.request_params(query, start, end, volume_period))
    sources["cloud_monitoring"] = {
        "project": targets["project"],
        "alignment_period_s": period,
        "replayed_from": str(args.replay) if args.replay else None,
    }
    report["volume"]["monitoring_reads"] = {
        "api_calls": client.calls,
        "response_bytes": client.response_bytes,
        "time_series": client.time_series,
        "points": client.points,
    }
    report["volume"]["ingested_bytes"] = {
        "window_utc": [format_utc(start), format_utc(end)],
        "requested_utc": [params["interval.startTime"], params["interval.endTime"]],
        "allocation_period_s": volume_period,
        "by_resource_type": ingested,
        "note": (
            "Estimate. Cloud Logging reports ingestion in hourly batches, so each hour adds "
            "its bytes in proportion to its overlap with the window. The billing metrics can "
            "lag by hours, so export again later. The hourly totals in the recorded responses "
            "are the measured figures."
        ),
    }
    return series


def export(args) -> dict:
    targets = json.loads(args.targets.read_text())
    manifest = read_json(args.run_dir / "manifest.json")
    summary = read_json(args.run_dir / "summary.json")
    run_id = (manifest or {}).get("run_id") or args.run_dir.name
    start, end = run_window(manifest, summary, args.start, args.end)
    interval = args.interval or int((manifest or {}).get("csv_stats_interval_s") or 1)
    ticks = grid(start, end, interval)

    report: dict = {
        "run_id": run_id,
        "window_utc": [format_utc(start), format_utc(end)],
        "interval_s": interval,
        "grid_points": len(ticks),
        "exported_utc": format_utc(time.time()),
        "export_revision": git_revision(),
        "sources": {},
        "volume": {},
        "machines": {
            "generator_from_manifest": (manifest or {}).get("generator_machine_type"),
        },
        "warnings": [],
    }
    if not args.no_monitoring and not args.replay and time.time() - end < MONITORING_DELAY_S:
        report["warnings"].append(
            f"The window ended less than {MONITORING_DELAY_S} s ago. Cloud Monitoring may not "
            "show the last points yet. Export again later."
        )
    series = collect_series(args, targets, start, end, interval, report)
    entities = [s for s in series if s.entity is not None]
    series = [s for s in series if s.entity is None]

    sampled = [(s, sample(s, ticks)) for s in series]
    args.out.mkdir(parents=True, exist_ok=True)
    # Write to a temporary file first, so a failed export leaves no partial CSV.
    with tempfile.NamedTemporaryFile(dir=args.out, delete=False, suffix=".tmp") as handle:
        temporary = Path(handle.name)
    phases = phase_lookup((summary or {}).get("phases_utc"))
    write_series_csv(temporary, ticks, sampled, phases)
    shutil.move(temporary, args.out / "telemetry.csv")
    lives = entity_lives(entities, ticks)
    sampled_entities = [
        (s, rows) for s in entities if (rows := entity_rows(s, ticks, lives.get(s.entity)))
    ]
    with tempfile.NamedTemporaryFile(dir=args.out, delete=False, suffix=".tmp") as handle:
        temporary = Path(handle.name)
    write_entity_csv(temporary, sampled_entities, phases)
    shutil.move(temporary, args.out / "telemetry_entities.csv")

    history_path = args.run_dir / "locust_stats_history.csv"
    history = read_locust_history(history_path) if history_path.exists() else []
    if history or summary is not None:
        report["alignment"] = check_alignment([r["ts"] for r in history], ticks, interval)
    else:
        # An async_check.py run (the function burst of P8) has no Locust
        # history to align with. The lag check of each series still runs.
        report["alignment"] = {
            "passed": True,
            "skipped": "the run has no Locust history, as an async_check.py run",
        }
    report["series"] = [coverage(s, rows, interval) for s, rows in sampled]
    report["entity_series"] = [entity_coverage(s, rows, interval) for s, rows in sampled_entities]
    # Each value must sit on grid timestamps no farther from its source time
    # than the time that one source value covers.
    misplaced = [item["series"] for item in report["series"] if not item["lag_within_resolution"]]
    misplaced += [
        f"{item['series']}[{item['entity']}]"
        for item in report["entity_series"]
        if not item["lag_within_resolution"]
    ]
    report["alignment"]["series_outside_resolution"] = misplaced
    report["alignment"]["passed"] = report["alignment"]["passed"] and not misplaced
    report["volume"]["export_csv_bytes"] = (args.out / "telemetry.csv").stat().st_size
    report["volume"]["entity_csv_bytes"] = (args.out / "telemetry_entities.csv").stat().st_size
    (args.out / "telemetry_report.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def print_report(report: dict, out: Path) -> None:
    print(f"Run {report['run_id']}: wrote {out / 'telemetry.csv'}")
    alignment = report["alignment"]
    verdict = "passed" if alignment["passed"] else "FAILED"
    print(f"Alignment with the Locust history: {verdict} ({alignment})")
    for item in report["series"]:
        zero = item["no_point_zero_seconds"]
        edges = [f"{zero} s zero without a point"] if zero else []
        if not item["covers_window_start"]:
            edges.append("no value at the start")
        if not item["covers_window_end"]:
            edges.append("no value at the end")
        note = f"; {', '.join(edges)}" if edges else ""
        print(
            f"  {item['series']}: {item['coverage_percent']}% covered, "
            f"{len(item['gaps'])} gaps{note}"
        )
    entity_series = report.get("entity_series", [])
    if entity_series:
        kinds: dict[str, int] = {}
        for item in entity_series:
            kinds[item["series"]] = kinds.get(item["series"], 0) + 1
        listed = ", ".join(f"{name} ({count})" for name, count in sorted(kinds.items()))
        print(f"Per-entity series in {out / 'telemetry_entities.csv'}: {listed}")
    for name, facts in (report.get("machines", {}).get("instances") or {}).items():
        print(
            f"  {facts['role']} {name}: {facts['machine_type']}, "
            f"{facts['reserved_cores']:g} reserved cores"
        )
    for warning in report["warnings"]:
        print(f"Warning: {warning}")


def parse_args(argv: list[str] | None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--targets", type=Path, default=DEFAULT_TARGETS)
    parser.add_argument("--out", type=Path, help="output directory (default <run-dir>/telemetry)")
    parser.add_argument("--start", help="window start in UTC (default: the Locust test start)")
    parser.add_argument("--end", help="window end in UTC (default: the Locust test stop)")
    parser.add_argument("--interval", type=int, help="grid seconds (default: the Locust interval)")
    parser.add_argument("--cluster-samples", type=Path, help="sampler file outside the run dir")
    parser.add_argument("--data-samples", type=Path, help="sample_data.py file outside the run dir")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--replay", type=Path, help="read recorded Monitoring responses")
    source.add_argument(
        "--no-monitoring", action="store_true", help="skip Cloud Monitoring, as for a local run"
    )
    args = parser.parse_args(argv)
    if not args.run_dir.is_dir():
        parser.error(f"{args.run_dir} is not a directory.")
    args.out = args.out or args.run_dir / "telemetry"
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        report = export(args)
    except TelemetryError as error:
        print(f"Error: {error}", file=sys.stderr)
        return 2
    print_report(report, args.out)
    return 0 if report["alignment"]["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
