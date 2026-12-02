"""Compare Locust runs by user level and write report-ready figures and tables."""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from statistics import median

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from b2b_load.plan import latency_summary  # noqa: E402

PERCENTILES = {"median_ms": "p50", "p95_ms": "p95", "p99_ms": "p99"}
COLORS = ("#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#332288")
DASHES = ("-", "--", "-.", ":")
MARKERS = ("o", "s", "D", "^")
MIB = 1024**2


@dataclass
class Run:
    manifest: dict
    summary: dict
    operations: set[tuple[str, str]]
    history: dict[int, dict]
    telemetry: dict[str, dict[int, float]]
    telemetry_interval: int
    phases: dict[str, tuple[float, float]]
    phase_stats: dict[str, list[dict]]

    @property
    def label(self):
        return (
            f"{self.manifest['mode']} | {self.manifest['run_id']} | "
            f"app {self.manifest['application_revision']} | "
            f"load {self.manifest.get('loadtest_revision', 'unknown')}"
        )

    @property
    def start(self):
        start = self.summary.get("test_start_utc") or self.manifest["started_utc"]
        return timestamp(start)


def timestamp(value):
    return datetime.fromisoformat(value).timestamp()


def rows(path, *, optional=False):
    if optional and not path.exists():
        return []
    with path.open(newline="", encoding="utf-8-sig") as source:
        return list(csv.DictReader(source))


def number(value):
    try:
        result = float(value)
    except (ValueError, TypeError):
        return math.nan
    return result if math.isfinite(result) else math.nan


def read_run(directory):
    manifest = json.loads((directory / "manifest.json").read_text())
    summary = json.loads((directory / "summary.json").read_text())
    operations = {
        (row["Type"], row["Name"]) for row in rows(directory / "locust_stats.csv") if row["Type"]
    }
    history = {
        int(row["Timestamp"]): row
        for row in rows(directory / "locust_stats_history.csv", optional=True)
        if row["Name"] == "Aggregated" and not row["Type"]
    }
    telemetry = defaultdict(dict)
    for row in rows(directory / "telemetry" / "telemetry.csv", optional=True):
        if row["status"] != "gap":
            telemetry[row["series"]][int(row["timestamp"])] = number(row["value"])
    report_path = directory / "telemetry" / "telemetry_report.json"
    report = json.loads(report_path.read_text()) if report_path.exists() else {}
    telemetry_interval = int(report.get("interval_s", manifest.get("csv_stats_interval_s", 1)))
    phases = {
        row["phase"]: (timestamp(row["start"]), timestamp(row["end"]))
        for row in summary.get("phases_utc") or []
    }
    samples = defaultdict(list)
    for row in rows(directory / "requests.csv", optional=True):
        ended = float(row["timestamp"])
        for phase, (start, end) in phases.items():
            if phase != "measure" and start <= ended < end:
                key = phase, row["type"], row["name"]
                samples[key].append((float(row["response_time_ms"]), row["ok"] == "1"))
                break
    phase_stats = {phase: [] for phase in phases}
    for (phase, kind, name), values in sorted(samples.items()):
        phase_stats[phase].append({"type": kind, "name": name, **latency_summary(values)})
    phase_stats["measure"] = summary.get("measure_stats") or []
    return Run(
        manifest,
        summary,
        operations,
        history,
        dict(telemetry),
        telemetry_interval,
        phases,
        phase_stats,
    )


def measurement_rows(runs):
    for run in runs:
        if "measure" not in run.phases:
            continue
        start, end = run.phases["measure"]
        duration = end - start
        for stat in run.phase_stats["measure"]:
            count = stat["count"]
            yield {
                "run_id": run.manifest["run_id"],
                "application_revision": run.manifest["application_revision"],
                "loadtest_revision": run.manifest.get("loadtest_revision", ""),
                "configuration": run.manifest["mode"],
                "users": run.manifest["users"],
                "type": stat["type"],
                "name": stat["name"],
                "measure_s": duration,
                "count": count,
                "failures": stat["failures"],
                "samples_per_s": count / duration,
                "error_percent": 100 * stat["failures"] / count if count else None,
                **{field: stat[field] for field in PERCENTILES},
            }


def configuration_rows(measurements):
    groups = defaultdict(list)
    for row in measurements:
        key = row["users"], row["configuration"], row["type"], row["name"]
        groups[key].append(row)
    for (users, mode, kind, name), group in sorted(groups.items()):
        duration = sum(row["measure_s"] for row in group)
        count = sum(row["count"] for row in group)
        failures = sum(row["failures"] for row in group)
        yield {
            "configuration": mode,
            "users": users,
            "type": kind,
            "name": name,
            "runs": len(group),
            "run_ids": ", ".join(row["run_id"] for row in group),
            "application_revisions": ", ".join(row["application_revision"] for row in group),
            "loadtest_revisions": ", ".join(row["loadtest_revision"] for row in group),
            "measure_s": duration,
            "count": count,
            "failures": failures,
            "samples_per_s": count / duration,
            "error_percent": 100 * failures / count if count else None,
            **{
                f"median_run_{label}_ms": median(row[field] for row in group)
                for field, label in PERCENTILES.items()
            },
        }


def write_table(output, name, data, fields, note):
    with (output / f"{name}.csv").open("w", newline="", encoding="utf-8") as target:
        writer = csv.DictWriter(target, fieldnames=fields)
        writer.writeheader()
        writer.writerows(data)

    def cell(value):
        if value is None:
            return "—"
        if isinstance(value, float):
            return f"{value:.3f}"
        return str(value).replace("|", r"\|")

    with (output / f"{name}.md").open("w", encoding="utf-8") as target:
        target.write(f"# {name.replace('_', ' ').capitalize()}\n\n{note}\n\n")
        if not data:
            target.write("No measurement samples available.\n")
            return
        target.write("| " + " | ".join(fields) + " |\n")
        target.write("| " + " | ".join("---" for _ in fields) + " |\n")
        for row in data:
            target.write("| " + " | ".join(cell(row[field]) for field in fields) + " |\n")


def window(run, series, interval):
    if not series:
        return [], []
    # Insert NaNs for unrecorded grid ticks, including omitted telemetry gap rows.
    ticks = sorted(set(series) | set(range(min(series), max(series) + 1, interval)))
    return [tick - run.start for tick in ticks], [series.get(tick, math.nan) for tick in ticks]


def history_series(run, field):
    values = {}
    for tick, row in run.history.items():
        value = number(row.get(field))
        if field == "error_percent":
            rate = number(row.get("Requests/s"))
            value = 100 * number(row.get("Failures/s")) / rate if rate > 0 else math.nan
        elif field in {"50%", "95%", "99%"} and number(row.get("Requests/s")) == 0:
            # Locust emits zero percentiles when the rolling window is empty.
            value = math.nan
        values[tick] = value
    return values


def line_panels(plt, output, slug, title, runs, panels):
    figure, axes = plt.subplots(len(panels), 1, sharex=True, figsize=(13, 2.4 * len(panels)))
    for axis, (name, unit, metrics) in zip(axes, panels, strict=True):
        for index, run in enumerate(runs):
            for slot, (label, source, field, scale) in enumerate(metrics):
                series = (
                    history_series(run, field)
                    if source == "history"
                    else run.telemetry.get(field, {})
                )
                interval = (
                    run.manifest.get("csv_stats_interval_s", 1)
                    if source == "history"
                    else run.telemetry_interval
                )
                xs, ys = window(run, series, int(interval))
                color = COLORS[index % len(COLORS)]
                linestyle = DASHES[(slot + index // len(COLORS)) % len(DASHES)]
                axis.plot(
                    xs,
                    [value / scale for value in ys],
                    color=color,
                    linestyle=linestyle,
                    marker=MARKERS[index // len(COLORS) % len(MARKERS)],
                    markersize=2,
                    label=f"{index + 1} {label}".strip(),
                )
        if not any(math.isfinite(value) for line in axis.lines for value in line.get_ydata()):
            axis.text(0.5, 0.5, "No samples", transform=axis.transAxes, ha="center")
        axis.set_title(name, loc="left")
        axis.set_ylabel(unit)
        axis.grid(alpha=0.25)
        if len(metrics) > 1:
            axis.legend(loc="upper right", fontsize=8, ncols=min(len(runs), 4))
    axes[-1].set_xlabel("Seconds since run start")
    save_figure(plt, figure, output / f"{slug}.png", title, runs)


def save_figure(plt, figure, path, title, runs):
    from matplotlib.lines import Line2D

    keys = [
        Line2D(
            [],
            [],
            color=COLORS[index % len(COLORS)],
            linestyle="none",
            marker=MARKERS[index // len(COLORS) % len(MARKERS)],
            label=f"{index + 1}   {run.label}",
        )
        for index, run in enumerate(runs)
    ]
    figure.suptitle(title)
    margin = 0.22 + 0.19 * len(runs)
    figure.set_figheight(figure.get_figheight() + margin)
    figure.legend(handles=keys, loc="lower left", fontsize=8, frameon=False)
    figure.tight_layout(rect=(0, margin / figure.get_figheight(), 1, 0.97))
    figure.savefig(path, dpi=140)
    plt.close(figure)


def phase_panels(plt, output, users, runs):
    phases = dict.fromkeys(phase for run in runs for phase in run.phase_stats)
    for phase in phases:
        operations = sorted(
            {
                operation
                for run in runs
                for operation in run.operations
                | {(row["type"], row["name"]) for row in run.phase_stats.get(phase, [])}
            }
        )
        if not operations:
            continue
        has_samples = any(run.phase_stats.get(phase) for run in runs)
        height = max(2.2, len(operations) * 0.24) if has_samples else 2.2
        figure, axes = plt.subplots(1, 3, sharey=True, figsize=(13, height))
        for axis, (field, label) in zip(axes, PERCENTILES.items(), strict=True):
            for index, run in enumerate(runs):
                data = {
                    (row["type"], row["name"]): row[field] for row in run.phase_stats.get(phase, [])
                }
                offset = 0.66 * ((index + 0.5) / len(runs) - 0.5)
                axis.scatter(
                    [data.get(key, math.nan) for key in operations],
                    [i + offset for i in range(len(operations))],
                    color=COLORS[index % len(COLORS)],
                    marker=MARKERS[index // len(COLORS) % len(MARKERS)],
                    s=18,
                )
            axis.set_xlabel(f"{label} (ms)")
            axis.grid(axis="x", alpha=0.25)
        if has_samples:
            axes[0].set_yticks(range(len(operations)), [" ".join(key) for key in operations])
            axes[0].tick_params(axis="y", labelsize=7)
            axes[0].invert_yaxis()
        else:
            axes[0].set_yticks([])
            axes[1].text(0.5, 0.5, "No phase samples", transform=axes[1].transAxes, ha="center")
        save_figure(
            plt,
            figure,
            output / f"u{users}_{phase}_latency.png",
            f"{users} users · {phase} phase latency",
            runs,
        )


def telemetry_metric(field, label="", scale=1):
    return label, "telemetry", field, scale


def plot_runs(plt, output, runs):
    groups = defaultdict(list)
    for run in runs:
        groups[run.manifest["users"]].append(run)
    for users, group in sorted(groups.items()):
        plot_group(plt, output, users, group)


def plot_group(plt, output, users, group):
    def plot(slug, title, panels):
        line_panels(plt, output, f"u{users}_{slug}", f"{users} users · {title}", group, panels)

    plot(
        "locust",
        "Locust history (requests and journeys)",
        [
            (f"Rolling {label}", "ms", [("", "history", column, 1)])
            for label, column in (("p50", "50%"), ("p95", "95%"), ("p99", "99%"))
        ]
        + [
            ("Throughput", "samples/s", [("", "history", "Requests/s", 1)]),
            ("Error rate", "%", [("", "history", "error_percent", 1)]),
        ],
    )
    plot(
        "scaling",
        "API scaling and pending pods",
        [
            (
                "API replicas",
                "replicas",
                [
                    telemetry_metric("api_hpa_desired_replicas", "HPA desired"),
                    telemetry_metric("api_hpa_current_replicas", "HPA current"),
                    telemetry_metric("api_replicas_spec", "Deployment spec"),
                    telemetry_metric("api_replicas_ready", "Deployment ready"),
                ],
            ),
            ("Pending pods", "pods", [telemetry_metric("pending_pods")]),
        ],
    )
    for resource in ("api", "worker", "storefront", "node"):
        source = [
            ("CPU", "cores", f"{resource}_cpu_cores", 1),
            ("Memory", "MiB", f"{resource}_memory_bytes", MIB),
        ]
        plot(
            resource,
            f"{resource.capitalize()} resource usage",
            [
                (
                    title,
                    unit,
                    [
                        telemetry_metric(field, "Cloud Monitoring", scale),
                        telemetry_metric(f"{field}_metrics_api", "Metrics API", scale),
                    ]
                    if resource != "node"
                    else [telemetry_metric(field, scale=scale)],
                )
                for title, unit, field, scale in source
            ],
        )
    plot(
        "node_utilization",
        "Peak utilization across nodes",
        [
            (
                "Maximum CPU utilization",
                "%",
                [
                    telemetry_metric("node_cpu_allocatable_percent_max"),
                ],
            ),
            (
                "Maximum memory utilization",
                "%",
                [
                    telemetry_metric("node_memory_allocatable_percent_max"),
                ],
            ),
        ],
    )
    plot(
        "data_vms",
        "Database VM utilization",
        [
            (
                f"{label} {metric.upper() if metric == 'cpu' else metric}",
                "%",
                [telemetry_metric(f"{vm}_vm_{metric}_percent")],
            )
            for vm, label in (("postgres", "PostgreSQL"), ("redis", "Redis"))
            for metric in ("cpu", "memory")
        ],
    )
    phase_panels(plt, output, users, group)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", type=Path, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    runs = [read_run(path) for path in args.runs]
    ids = [run.manifest["run_id"] for run in runs]
    if len(set(ids)) != len(ids):
        parser.error("Run IDs must be unique.")
    runs.sort(key=lambda run: (run.manifest["mode"] != "fixed", run.manifest["mode"], run.label))
    args.output.mkdir(parents=True, exist_ok=True)
    measurements = list(measurement_rows(runs))
    configurations = list(configuration_rows(measurements))
    run_fields = (
        "run_id application_revision loadtest_revision configuration users type name "
        "measure_s count failures samples_per_s error_percent median_ms p95_ms p99_ms"
    ).split()
    config_fields = (
        "configuration users type name runs run_ids application_revisions loadtest_revisions "
        "measure_s count failures samples_per_s error_percent "
        "median_run_p50_ms median_run_p95_ms median_run_p99_ms"
    ).split()
    provenance = "\n".join(f"- {run.label}" for run in runs)
    write_table(
        args.output,
        "measurement_by_run",
        measurements,
        run_fields,
        f"Source: summary.json measure_stats.\n\n{provenance}",
    )
    write_table(
        args.output,
        "measurement_by_configuration",
        configurations,
        config_fields,
        "Rates weight measurement time. Percentiles are medians of the run percentiles.\n\n"
        f"{provenance}",
    )

    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    plot_runs(plt, args.output, runs)


if __name__ == "__main__":
    main()
