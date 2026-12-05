"""Compare Locust runs by user level and write report-ready figures and tables."""

from __future__ import annotations

import argparse
import bisect
import csv
import json
import math
import sys
import textwrap
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from statistics import median

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from b2b_load.plan import latency_summary  # noqa: E402
from b2b_load.slo import evaluate  # noqa: E402

PERCENTILES = {"median_ms": "p50", "p95_ms": "p95", "p99_ms": "p99"}
COMPARED = ("fixed", "hpa")
# Run parameters that must be equal for the runs of one user level.
MATCHED = (
    "host",
    "api_url",
    "application_revision",
    "loadtest_revision",
    "phases_s",
    "spawn_rate",
    "mix",
    "think_time_s",
    "async_triggers",
    "csv_stats_interval_s",
    "locust",
    "generator_cpus",
    "generator_platform",
)
# Blue shades for fixed runs, orange shades for HPA runs, grey for other modes.
PALETTES = {
    "fixed": ("#0072B2", "#56B4E9", "#003F63", "#2B9BD8"),
    "hpa": ("#D55E00", "#E69F00", "#8A3D00", "#F0A35E"),
}
OTHER_PALETTE = ("#009E73", "#CC79A7", "#555555", "#332288")
DASHES = ("-", "--", "-.", ":")
MARKERS = ("o", "s", "D", "^", "v", "P")
MIB = 1024**2
COUNTS = {"replicas", "pods", "nodes", "users"}
ROLLING_S = 10
NO_SAMPLE = {"count": 0, "failures": 0, **dict.fromkeys(PERCENTILES)}


@dataclass
class Run:
    manifest: dict
    summary: dict
    history: dict[int, dict]
    requests: list[tuple[float, float, bool]]
    generator: dict[str, dict[int, float]]
    generator_interval: int
    telemetry: dict[str, dict[int, float]]
    telemetry_interval: int
    phases: dict[str, tuple[float, float]]
    phase_stats: dict[str, list[dict]]
    color: str = "#000000"
    marker: str = "o"
    directory: Path | None = None

    @property
    def label(self):
        label = (
            f"{self.manifest['mode']} | {self.manifest['run_id']} | "
            f"app {self.manifest['application_revision']} | "
            f"load {self.manifest.get('loadtest_revision', 'unknown')}"
        )
        if self.incomplete:
            start, end = self.phases["measure"]
            observed = self.measure_window[1] - start
            label += f" | INCOMPLETE: {max(observed, 0):.0f} of {end - start:.0f} s measured"
        return label

    @property
    def measure_window(self):
        """The observed measurement window: the planned one, cut at the recorded stop.

        ``phases_utc`` holds the planned profile even when Locust stopped
        early, so the stop time decides how much of the window was measured.
        """
        start, end = self.phases["measure"]
        return start, min(end, self.stop) if self.stop else end

    @property
    def incomplete(self):
        return "measure" in self.phases and self.measure_window[1] < self.phases["measure"][1]

    @property
    def start(self):
        start = self.summary.get("test_start_utc") or self.manifest["started_utc"]
        return timestamp(start)

    @property
    def stop(self):
        stop = self.summary.get("test_stop_utc") or self.manifest.get("finished_utc")
        return timestamp(stop) if stop else None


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
    history = {
        int(row["Timestamp"]): row
        for row in rows(directory / "locust_stats_history.csv", optional=True)
        if row["Name"] == "Aggregated" and not row["Type"]
    }
    generator = defaultdict(dict)
    for row in rows(directory / "generator_cpu.csv", optional=True):
        for column in ("process_cpu_percent", "host_cpu_percent"):
            generator[column][int(row["timestamp"])] = number(row[column])
    generator_interval = int(
        (summary.get("generator_process_cpu_percent") or {}).get("interval_s") or 5
    )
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
    requests = []
    samples = defaultdict(list)
    for row in rows(directory / "requests.csv", optional=True):
        ended = float(row["timestamp"])
        sample = float(row["response_time_ms"]), row["ok"] == "1"
        if row["type"] != "JOURNEY":
            requests.append((ended, *sample))
        for phase, (start, end) in phases.items():
            if phase != "measure" and start <= ended < end:
                samples[phase, row["type"], row["name"]].append(sample)
                break
    requests.sort()
    phase_stats = {phase: [] for phase in phases}
    for (phase, kind, name), values in sorted(samples.items()):
        phase_stats[phase].append({"type": kind, "name": name, **latency_summary(values)})
    phase_stats["measure"] = summary.get("measure_stats") or []
    return Run(
        manifest,
        summary,
        history,
        requests,
        dict(generator),
        generator_interval,
        dict(telemetry),
        telemetry_interval,
        phases,
        phase_stats,
        directory=Path(directory),
    )


def by_users(runs):
    groups = defaultdict(list)
    for run in runs:
        groups[run.manifest["users"]].append(run)
    return dict(sorted(groups.items()))


def mismatches(runs):
    """Yield (users, problem) for each user level that is not a like-for-like comparison."""
    for users, group in by_users(runs).items():
        modes = {run.manifest["mode"] for run in group}
        for run in group:
            if run.manifest["mode"] not in COMPARED:
                yield users, f"run {run.manifest['run_id']} has mode {run.manifest['mode']}"
        for mode in COMPARED:
            if mode not in modes:
                yield users, f"no {mode} run"
        counts = {
            mode: sum(run.manifest["mode"] == mode for run in group) for mode in sorted(modes)
        }
        if len(set(counts.values())) > 1:
            listed = ", ".join(f"{count} {mode}" for mode, count in counts.items())
            yield users, f"unequal repeats: {listed}"
        for field in MATCHED:
            values = {
                run.manifest["run_id"]: json.dumps(run.manifest.get(field), sort_keys=True)
                for run in group
            }
            if len(set(values.values())) > 1:
                listed = ", ".join(f"{run_id}={value}" for run_id, value in values.items())
                yield users, f"{field} differs: {listed}"


def unmeasured(runs):
    """Name the runs that give no measurement-phase rows, with the reason."""
    for run in runs:
        segmented = any("measured" in row for row in run.summary.get("phases_utc") or [])
        if "measure" not in run.phases and segmented:
            # The tables compare one measurement phase for each user level. A
            # segmented scenario has a window for each segment: the session
            # report gives a row for each of them.
            yield run.manifest["run_id"], "segmented run: use session_report.py"
        elif "measure" not in run.phases:
            yield run.manifest["run_id"], "no measurement phase"
        elif run.measure_window[1] <= run.measure_window[0]:
            yield run.manifest["run_id"], "stopped before the measurement phase"
        elif not run.phase_stats["measure"]:
            yield run.manifest["run_id"], "no measurement samples"


def measurement_rows(runs):
    """Yield one row for each run and each operation measured at its user level.

    An operation without samples in a run that has other measurement samples
    gives a row with a zero count and blank percentiles. The zero is real, so
    the configuration table keeps the run time of that run.
    """
    measured = [
        run
        for run in runs
        if "measure" in run.phases
        and run.phase_stats["measure"]
        and run.measure_window[1] > run.measure_window[0]
    ]
    operations = defaultdict(set)
    for run in measured:
        operations[run.manifest["users"]] |= {
            (stat["type"], stat["name"]) for stat in run.phase_stats["measure"]
        }
    for run in measured:
        start, end = run.measure_window
        duration = end - start
        stats = {(stat["type"], stat["name"]): stat for stat in run.phase_stats["measure"]}
        for kind, name in sorted(operations[run.manifest["users"]]):
            stat = stats.get((kind, name), NO_SAMPLE)
            count = stat["count"]
            yield {
                "run_id": run.manifest["run_id"],
                "application_revision": run.manifest["application_revision"],
                "loadtest_revision": run.manifest.get("loadtest_revision", ""),
                "configuration": run.manifest["mode"],
                "users": run.manifest["users"],
                "type": kind,
                "name": name,
                "measure_s": duration,
                "measure_complete": not run.incomplete,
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
        sampled = [row for row in group if row["count"]]
        incomplete = [row for row in group if not row["measure_complete"]]
        yield {
            "configuration": mode,
            "users": users,
            "type": kind,
            "name": name,
            "runs": len(group),
            "runs_with_samples": len(sampled),
            "incomplete_runs": len(incomplete),
            "run_ids": ", ".join(row["run_id"] for row in group),
            "application_revisions": ", ".join(row["application_revision"] for row in group),
            "loadtest_revisions": ", ".join(row["loadtest_revision"] for row in group),
            "measure_s": duration,
            "count": count,
            "failures": failures,
            "samples_per_s": count / duration,
            "error_percent": 100 * failures / count if count else None,
            **{
                f"median_run_{label}_ms": median(row[field] for row in sampled) if sampled else None
                for field, label in PERCENTILES.items()
            },
        }


def pass_criteria_rows(runs):
    """One row for each run and pass criterion of b2b_load/slo.py."""
    for run in runs:
        report = evaluate(run.directory)
        for criterion in report.criteria:
            yield {
                "run_id": report.run_id,
                "scenario": report.scenario or "",
                "result": report.result,
                "criterion": criterion.name,
                "status": criterion.status,
                "value": criterion.value,
                "limit": criterion.limit,
                "detail": criterion.detail,
            }


def write_table(output, name, data, fields, note):
    with (output / f"{name}.csv").open("w", newline="", encoding="utf-8") as target:
        writer = csv.DictWriter(target, fieldnames=fields)
        writer.writeheader()
        writer.writerows(data)

    def cell(value):
        if value is None:
            return ""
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
    """Return x and y lists of a series with a NaN in each gap of more than one interval.

    Telemetry omits gap rows, and generator samples drift off a fixed grid, so
    a gap is a step between two samples that is longer than 1.5 intervals.
    """
    xs, ys = [], []
    previous = None
    for tick in sorted(series):
        if previous is not None and tick - previous > 1.5 * interval:
            xs.append(previous + interval - run.start)
            ys.append(math.nan)
        xs.append(tick - run.start)
        ys.append(series[tick])
        previous = tick
    return xs, ys


def request_series(run, field, interval, rolling=ROLLING_S):
    """A rolling series of the HTTP requests of a run, without journey samples.

    The value at a grid tick covers the requests that ended in the preceding
    ``rolling`` seconds, or since the run started. Percentiles use the
    nearest-rank method of the measurement tables. A window without requests
    has zero throughput and blank percentiles and error rate. The ticks run
    to the recorded end of the run, so a period without requests before it,
    such as the end of the cool-down, shows as zero throughput.
    """
    if not run.requests:
        return {}
    ends = [sample[0] for sample in run.requests]
    first = math.ceil(run.start / interval) * interval + interval
    last = math.ceil(max(ends[-1], run.stop or ends[-1]) / interval) * interval
    values = {}
    for tick in range(first, last + 1, interval):
        span = min(rolling, tick - run.start)
        low = bisect.bisect_right(ends, tick - span)
        high = bisect.bisect_right(ends, tick)
        stats = latency_summary([(time, ok) for _end, time, ok in run.requests[low:high]])
        if field == "samples_per_s":
            value = stats["count"] / span
        elif field == "error_percent":
            value = 100 * stats["failures"] / stats["count"] if stats["count"] else None
        else:
            value = stats[field]
        values[tick] = math.nan if value is None else value
    return values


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


def series_of(run, source, field):
    """Return the series of a run and its grid interval in seconds."""
    interval = int(run.manifest.get("csv_stats_interval_s", 1))
    if source == "requests":
        return request_series(run, field, interval), interval
    if source == "history":
        return history_series(run, field), interval
    if source == "generator":
        return run.generator.get(field, {}), run.generator_interval
    return run.telemetry.get(field, {}), run.telemetry_interval


def shade_measurement(axis, runs):
    """Shade the measurement window of each distinct phase layout."""
    windows = {
        (round(start - run.start, 1), round(end - run.start, 1))
        for run in runs
        if "measure" in run.phases
        for start, end in [run.phases["measure"]]
    }
    for start, end in windows:
        axis.axvspan(start, end, color="#999999", alpha=0.12, linewidth=0)


def line_panels(plt, output, slug, title, runs, panels, notes):
    from matplotlib.lines import Line2D
    from matplotlib.ticker import MaxNLocator

    figure, axes = plt.subplots(len(panels), 1, sharex=True, figsize=(13, 2.4 * len(panels)))
    axes = list(axes) if len(panels) > 1 else [axes]
    for axis, (name, unit, metrics) in zip(axes, panels, strict=True):
        shade_measurement(axis, runs)
        for run in runs:
            for slot, (_label, source, field, scale) in enumerate(metrics):
                series, interval = series_of(run, source, field)
                xs, ys = window(run, series, interval)
                axis.plot(
                    xs,
                    [value / scale for value in ys],
                    color=run.color,
                    linestyle=DASHES[slot % len(DASHES)],
                    marker=run.marker,
                    markersize=2,
                )
        if any(math.isfinite(value) for line in axis.lines for value in line.get_ydata()):
            # Every plotted quantity is a count, rate, size or share.
            axis.set_ylim(bottom=0, top=max(axis.get_ylim()[1], 1) if unit in COUNTS else None)
            if unit in COUNTS:
                axis.yaxis.set_major_locator(MaxNLocator(integer=True))
        else:
            axis.set_yticks([])
            axis.text(0.5, 0.5, "No samples", transform=axis.transAxes, ha="center")
        axis.set_title(name, loc="left")
        axis.set_ylabel(unit)
        axis.grid(alpha=0.25)
        if len(metrics) > 1:
            # Colors and markers name the runs in the figure legend; line styles name the series.
            styles = [
                Line2D([], [], color="#333333", linestyle=DASHES[slot % len(DASHES)], label=label)
                for slot, (label, *_rest) in enumerate(metrics)
            ]
            axis.legend(
                handles=styles,
                loc="upper left",
                bbox_to_anchor=(1.01, 1),
                fontsize=8,
                frameon=False,
            )
    axes[-1].set_xlabel("Seconds since run start")
    axes[-1].set_xlim(left=min(axes[-1].get_xlim()[0], 0))
    save_figure(plt, figure, output / f"{slug}.png", title, runs, notes, shaded=True)


def save_figure(plt, figure, path, title, runs, notes, *, shaded=False):
    from matplotlib.lines import Line2D
    from matplotlib.patches import Patch

    keys = [
        Line2D(
            [],
            [],
            color=run.color,
            linestyle="none",
            marker=run.marker,
            label=f"{index + 1}   {run.label}",
        )
        for index, run in enumerate(runs)
    ]
    if shaded:
        keys.append(Patch(color="#999999", alpha=0.25, label="Measurement window"))
    lines = textwrap.wrap("Mismatch: " + "; ".join(notes), 150) if notes else []
    figure.suptitle("\n".join([title, *lines]))
    margin = 0.22 + 0.19 * len(keys)
    heading = 0.25 * len(lines)
    figure.set_figheight(figure.get_figheight() + margin + heading)
    top = 0.97 - heading / figure.get_figheight()
    figure.legend(handles=keys, loc="lower left", fontsize=8, frameon=False)
    figure.tight_layout(rect=(0, margin / figure.get_figheight(), 1, top))
    figure.savefig(path, dpi=140)
    plt.close(figure)


def phase_panels(plt, output, users, runs, notes):
    from matplotlib.ticker import FuncFormatter, LogLocator, NullFormatter

    phases = dict.fromkeys(phase for run in runs for phase in run.phase_stats)
    for phase in phases:
        operations = sorted(
            {(row["type"], row["name"]) for run in runs for row in run.phase_stats.get(phase, [])}
        )
        has_samples = bool(operations)
        height = max(2.2, len(operations) * 0.24) if has_samples else 2.2
        figure, axes = plt.subplots(1, 3, sharey=True, figsize=(13, height))
        for axis, (field, label) in zip(axes, PERCENTILES.items(), strict=True):
            for index, run in enumerate(runs):
                data = {
                    (row["type"], row["name"]): row[field] for row in run.phase_stats.get(phase, [])
                }
                offset = 0.66 * ((index + 0.5) / len(runs) - 0.5)
                axis.scatter(
                    [math.nan if data.get(key) is None else data[key] for key in operations],
                    [i + offset for i in range(len(operations))],
                    color=run.color,
                    marker=run.marker,
                    s=18,
                )
            axis.set_xlabel(f"{label} (ms, log scale)")
            if has_samples:
                # Journeys take seconds, requests milliseconds.
                axis.set_xscale("log")
                low, high = axis.get_xlim()
                subs = (1, 2, 5) if high / low < 100 else (1,)
                axis.xaxis.set_major_locator(LogLocator(subs=subs))
                axis.xaxis.set_major_formatter(FuncFormatter(lambda value, _: f"{value:g}"))
                axis.xaxis.set_minor_formatter(NullFormatter())
            axis.grid(axis="x", which="both", alpha=0.25)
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
            f"{users} users · {phase} phase latency (requests and journeys, failures included)",
            runs,
            notes,
        )


def telemetry_metric(field, label="", scale=1):
    return label, "telemetry", field, scale


def assign_styles(runs):
    """Color each run by its configuration and give each repeat its own marker."""
    seen = defaultdict(int)
    for run in runs:
        mode = run.manifest["mode"]
        palette = PALETTES.get(mode, OTHER_PALETTE)
        repeat = seen[mode]
        seen[mode] += 1
        run.color = palette[repeat % len(palette)]
        run.marker = MARKERS[repeat % len(MARKERS)]


def plot_runs(plt, output, runs, problems):
    for users, group in by_users(runs).items():
        notes = [problem for level, problem in problems if level == users]
        plot_group(plt, output, users, group, notes)


def locust_source(group):
    """Choose the source of the request figure: requests.csv when every run has it."""
    if all(run.requests for run in group):
        return (
            "requests",
            f"HTTP requests, rolling {ROLLING_S} s, journeys excluded",
            ("median_ms", "p95_ms", "p99_ms", "samples_per_s", "error_percent"),
        )
    return (
        "history",
        "Locust aggregate history, journeys included",
        ("50%", "95%", "99%", "Requests/s", "error_percent"),
    )


def plot_group(plt, output, users, group, notes):
    def plot(slug, title, panels):
        line_panels(
            plt, output, f"u{users}_{slug}", f"{users} users · {title}", group, panels, notes
        )

    source, title, fields = locust_source(group)
    plot(
        "locust",
        title,
        [
            (f"{label} latency", "ms", [("", source, field, 1)])
            for label, field in zip(("p50", "p95", "p99"), fields[:3], strict=True)
        ]
        + [
            ("Throughput", "requests/s", [("", source, fields[3], 1)]),
            ("Error rate", "% of requests", [("", source, fields[4], 1)]),
            ("Users", "users", [("", "history", "User Count", 1)]),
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
            (
                "HPA CPU utilization",
                "% of CPU request",
                [telemetry_metric("api_hpa_cpu_utilization_percent")],
            ),
            (
                "Pending pods in the cluster",
                "pods",
                [
                    telemetry_metric("pending_pods", "All"),
                    telemetry_metric("pending_pods_unschedulable", "Unschedulable"),
                ],
            ),
        ],
    )
    for resource in ("api", "worker", "storefront"):
        plot(
            resource,
            f"{resource.capitalize()} Deployment resource usage, sum over pods",
            [
                (
                    title,
                    unit,
                    [
                        telemetry_metric(field, "Cloud Monitoring", scale),
                        telemetry_metric(f"{field}_metrics_api", "Metrics API", scale),
                    ],
                )
                for title, unit, field, scale in (
                    ("CPU", "cores", f"{resource}_cpu_cores", 1),
                    ("Memory", "MiB", f"{resource}_memory_bytes", MIB),
                )
            ],
        )
    plot(
        "node",
        "Cluster nodes",
        [
            (
                "Nodes",
                "nodes",
                [
                    telemetry_metric("node_count", "Cloud Monitoring"),
                    telemetry_metric("cluster_nodes", "Cluster API"),
                ],
            ),
            ("Total CPU across nodes", "cores", [telemetry_metric("node_cpu_cores")]),
            (
                "Total non-evictable memory across nodes",
                "MiB",
                [telemetry_metric("node_memory_bytes", scale=MIB)],
            ),
        ],
    )
    plot(
        "node_utilization",
        "Peak utilization across nodes",
        [
            (
                "Maximum CPU utilization",
                "% of allocatable",
                [telemetry_metric("node_cpu_allocatable_percent_max")],
            ),
            (
                "Maximum memory utilization",
                "% of allocatable",
                [telemetry_metric("node_memory_allocatable_percent_max")],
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
    plot(
        "generator",
        "Load generator CPU",
        [
            (
                "Locust process CPU",
                "% of one core",
                [("", "generator", "process_cpu_percent", 1)],
            ),
            (
                "Generator host CPU",
                "% of all cores",
                [
                    ("generator_cpu.csv", "generator", "host_cpu_percent", 1),
                    telemetry_metric("generator_vm_cpu_percent", "Cloud Monitoring"),
                ],
            ),
        ],
    )
    phase_panels(plt, output, users, group, notes)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", type=Path, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--allow-mismatch",
        action="store_true",
        help="compare user levels without a fixed and hpa run or with different run parameters",
    )
    parser.add_argument(
        "--allow-incomplete",
        action="store_true",
        help="use the observed measurement time of runs that stopped during the measurement phase",
    )
    args = parser.parse_args(argv)
    runs = [read_run(path) for path in args.runs]
    ids = [run.manifest["run_id"] for run in runs]
    if len(set(ids)) != len(ids):
        parser.error("Run IDs must be unique.")
    problems = [f"{users} users: {problem}" for users, problem in mismatches(runs)]
    if problems and not args.allow_mismatch:
        parser.error(
            "The runs are not like-for-like fixed and hpa comparisons:\n  "
            + "\n  ".join(problems)
            + "\nPass --allow-mismatch to compare them anyway."
        )
    incomplete = [run for run in runs if run.incomplete]
    if incomplete and not args.allow_incomplete:
        parser.error(
            "These runs stopped before the end of the measurement phase:\n  "
            + "\n  ".join(
                f"{run.manifest['run_id']}: stopped "
                f"{run.phases['measure'][1] - run.measure_window[1]:.1f} s early"
                for run in incomplete
            )
            + "\nPass --allow-incomplete to use their observed measurement time."
        )
    for problem in problems:
        print(f"Warning: {problem}", file=sys.stderr)
    for run in incomplete:
        print(f"Warning: {run.manifest['run_id']} has an incomplete measurement", file=sys.stderr)
    runs.sort(key=lambda run: (run.manifest["mode"] != "fixed", run.manifest["mode"], run.label))
    assign_styles(runs)
    args.output.mkdir(parents=True, exist_ok=True)
    measurements = list(measurement_rows(runs))
    configurations = list(configuration_rows(measurements))
    run_fields = (
        "run_id application_revision loadtest_revision configuration users type name "
        "measure_s measure_complete count failures samples_per_s error_percent "
        "median_ms p95_ms p99_ms"
    ).split()
    config_fields = (
        "configuration users type name runs runs_with_samples incomplete_runs run_ids "
        "application_revisions "
        "loadtest_revisions measure_s count failures samples_per_s error_percent "
        "median_run_p50_ms median_run_p95_ms median_run_p99_ms"
    ).split()
    provenance = "\n".join(f"- {run.label}" for run in runs)
    caveats = "".join(
        f"\n\n{title}:\n\n" + "\n".join(f"- {line}" for line in lines)
        for title, lines in (
            ("Mismatches", problems),
            (
                "Incomplete measurement, rates use the observed time",
                [run.label for run in incomplete],
            ),
            ("No rows", [f"{run_id}: {reason}" for run_id, reason in unmeasured(runs)]),
        )
        if lines
    )
    percentiles = (
        "Percentiles include failed samples. "
        "A zero count leaves the error rate and percentiles blank."
    )
    write_table(
        args.output,
        "measurement_by_run",
        measurements,
        run_fields,
        f"Source: summary.json measure_stats. {percentiles}\n\n{provenance}{caveats}",
    )
    write_table(
        args.output,
        "measurement_by_configuration",
        configurations,
        config_fields,
        "Rates weight the measurement time of every run, also of runs without samples of an "
        f"operation. Percentiles are medians of the run percentiles. {percentiles}\n\n"
        f"{provenance}{caveats}",
    )

    write_table(
        args.output,
        "pass_criteria",
        list(pass_criteria_rows(runs)),
        "run_id scenario result criterion status value limit detail".split(),
        "Source: b2b_load/slo.py over each run directory, the same as evaluate_run.py. "
        "PASS and FAIL are judged; INFO is reported only. The order criteria need the "
        "outcomes.json of check_outcomes.py.",
    )

    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    plot_runs(plt, args.output, runs, list(mismatches(runs)))


if __name__ == "__main__":
    main()
