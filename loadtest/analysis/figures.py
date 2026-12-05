"""Slide-ready figures of a load test session, written as PNG and SVG."""

from __future__ import annotations

import math
from collections import defaultdict
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
from matplotlib import pyplot as plt  # noqa: E402
from matplotlib.ticker import FuncFormatter, MaxNLocator, NullLocator  # noqa: E402
from runs import BIN_S, Run, request_bins  # noqa: E402

# Okabe-Ito colors, readable for color-blind viewers and on a projector.
COLORS = ("#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#000000")
MARKERS = ("o", "s", "D", "^", "v", "P", "X")
SLIDE = (13.33, 7.5)
LB_TIMEOUT_MS = 30000
NO_TELEMETRY = "No cluster telemetry in this run"
STYLE = {
    "font.size": 15,
    "axes.titlesize": 17,
    "axes.labelsize": 15,
    "legend.fontsize": 13,
    "xtick.labelsize": 13,
    "ytick.labelsize": 13,
    "figure.titlesize": 20,
    "lines.linewidth": 2.5,
    "lines.markersize": 9,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "svg.hashsalt": "b2b-loadtest",
    "svg.fonttype": "path",
}


def save(figure, output: Path, slug: str) -> list[Path]:
    """Write a figure as PNG and SVG without time stamps, so a rerun gives equal files."""
    paths = [output / f"{slug}.png", output / f"{slug}.svg"]
    figure.savefig(paths[0], dpi=150, metadata={"Software": None})
    figure.savefig(paths[1], metadata={"Date": None, "Creator": None})
    plt.close(figure)
    return paths


def styled(function):
    def wrapper(*args, **kwargs):
        with plt.rc_context(STYLE):
            return function(*args, **kwargs)

    return wrapper


def series_styles(names):
    return {
        name: (COLORS[index % len(COLORS)], MARKERS[index % len(MARKERS)])
        for index, name in enumerate(dict.fromkeys(names))
    }


def number(value) -> str:
    """A bar label: whole numbers from 100 on, three significant digits below."""
    return f"{value:,.0f}" if abs(value) >= 100 else f"{value:.3g}"


def seconds(value, _position=None):
    return f"{value / 1000:g}"


@styled
def capacity_vs_users(rows: list[dict], output: Path, title: str) -> list[Path]:
    """Throughput, latency and error rate against users, one color per series."""
    styles = series_styles(row["series"] for row in rows)
    figure, axes = plt.subplots(1, 3, figsize=SLIDE)
    groups = defaultdict(list)
    for row in rows:
        groups[row["series"]].append(row)
    for name, group in groups.items():
        color, marker = styles[name]
        group.sort(key=lambda row: row["users"])
        users = [row["users"] for row in group]
        axes[0].plot(
            users,
            [row["journeys_per_s"] or 0 for row in group],
            color=color,
            marker=marker,
            label=name,
        )
        for field, dash in (("p50_ms", ":"), ("p95_ms", "-"), ("p99_ms", "--")):
            axes[1].plot(
                users,
                [row[field] if row[field] is not None else math.nan for row in group],
                color=color,
                marker=marker,
                linestyle=dash,
            )
        axes[2].plot(
            users,
            [row["journey_error_percent"] or 0 for row in group],
            color=color,
            marker=marker,
        )
    axes[0].set_title("Completed journeys per second")
    axes[0].set_ylim(bottom=0)
    axes[1].set_title("Request latency (s, log scale)")
    axes[1].set_yscale("log")
    axes[1].yaxis.set_major_formatter(FuncFormatter(seconds))
    axes[1].axhline(LB_TIMEOUT_MS, color="#777777", linewidth=1.5, linestyle="-.")
    axes[1].text(
        axes[1].get_xlim()[0],
        LB_TIMEOUT_MS * 1.08,
        " 30 s load balancer timeout",
        fontsize=12,
        color="#555555",
    )
    axes[1].plot([], [], color="#333333", linestyle=":", label="p50")
    axes[1].plot([], [], color="#333333", linestyle="-", label="p95")
    axes[1].plot([], [], color="#333333", linestyle="--", label="p99")
    axes[1].legend(loc="lower right", frameon=False)
    axes[2].set_title("Failed journeys (%)")
    axes[2].set_ylim(bottom=0)
    levels = sorted({row["users"] for row in rows})
    for axis in axes:
        axis.set_xlabel("Concurrent users")
        axis.set_xticks(levels)
        axis.grid(alpha=0.3)
    figure.suptitle(title)
    handles, labels = axes[0].get_legend_handles_labels()
    figure.legend(handles, labels, loc="lower center", ncol=min(len(labels), 3), frameon=False)
    figure.tight_layout(rect=(0, 0.06 + 0.04 * math.ceil(len(labels) / 3), 1, 1))
    return save(figure, output, "capacity_vs_users")


def telemetry_xy(run: Run, series: str):
    values = run.telemetry.get(series, [])
    return [at - run.start for at, _ in values], [value for _, value in values]


def telemetry_steps(axis, run: Run, series, unit_s: float = 1) -> bool:
    """Step each telemetry series that has a value; state the gap when none has one.

    ``series`` holds (name, label, color) tuples. A run without cluster telemetry, such
    as a local run, gets a note in the panel instead of empty lines in the legend.
    """
    drawn = False
    for name, label, color in series:
        x, y = telemetry_xy(run, name)
        if any(not math.isnan(value) for value in y):
            axis.step([value / unit_s for value in x], y, where="post", color=color, label=label)
            drawn = True
    if not drawn:
        axis.text(
            0.5,
            0.5,
            NO_TELEMETRY,
            transform=axis.transAxes,
            ha="center",
            va="center",
            color="#555555",
        )
    return drawn


def shade(axis, run: Run, unit_s: float = 1):
    """Shade each measured window; ``unit_s`` is the length of one x unit in seconds."""
    for window in run.windows:
        axis.axvspan(
            (window.start - run.start) / unit_s,
            (window.end - run.start) / unit_s,
            color="#999999",
            alpha=0.12,
            linewidth=0,
        )


def event_lines(axis, run: Run, events, *, labels=False):
    for index, event in enumerate(events):
        x = event.at - run.start
        scaling = event.kind == "scaling"
        color = "#777777" if scaling else "#B00020"
        axis.axvline(x, color=color, linewidth=1 if scaling else 2, linestyle="--")
        if labels and event.kind != "scaling":
            axis.text(
                x,
                1.0 - 0.09 * (index % 4),
                f" {event.label}",
                transform=axis.get_xaxis_transform(),
                fontsize=11,
                color=color,
                va="top",
            )


@styled
def scaling(run: Run, output: Path, events) -> list[Path]:
    """Users, API pods, nodes and the error rate of one run over time."""
    figure, axes = plt.subplots(
        3, 1, figsize=SLIDE, sharex=True, gridspec_kw={"height_ratios": (1, 1.3, 1)}
    )
    x, y = telemetry_xy(run, "locust_users")
    if x:
        axes[0].plot(x, y, color=COLORS[6], label="Users")
        axes[0].set_ylabel("users")
    else:
        # Without the users series the panel shows the request rate only.
        axes[0].yaxis.set_major_locator(NullLocator())
    bins = request_bins(run)
    twin = axes[0].twinx()
    twin.plot(
        [b[0] for b in bins],
        [b[1] / BIN_S for b in bins],
        color=COLORS[2],
        linewidth=1.8,
        label="Requests/s",
    )
    twin.set_ylabel("requests/s", color=COLORS[2])
    twin.set_ylim(bottom=0)
    twin.spines["right"].set_visible(True)
    axes[0].set_title("Load", loc="left")
    pods = (
        ("api_hpa_desired_replicas", "API pods desired", COLORS[4]),
        ("api_replicas_ready", "API pods ready", COLORS[0]),
        ("cluster_nodes", "Nodes", COLORS[1]),
        ("api_pods_unschedulable", "API pods unschedulable", COLORS[3]),
    )
    if telemetry_steps(axes[1], run, pods):
        axes[1].yaxis.set_major_locator(MaxNLocator(integer=True))
        axes[1].legend(loc="upper left", bbox_to_anchor=(1.01, 1), frameon=False)
    else:
        axes[1].yaxis.set_major_locator(NullLocator())
    axes[1].set_ylabel("count")
    axes[1].set_title("API pods and nodes", loc="left")
    axes[2].bar(
        [b[0] - BIN_S / 2 for b in bins],
        [100 * b[2] / b[1] if b[1] else 0 for b in bins],
        width=BIN_S,
        color=COLORS[1],
    )
    axes[2].set_ylabel("% failed")
    axes[2].set_title(f"Share of failed requests per {BIN_S} s", loc="left")
    axes[2].set_xlabel("Seconds since the run started (grey: measurement window)")
    for axis in axes:
        shade(axis, run)
        event_lines(axis, run, [event for event in events if event.kind == "disruption"])
        axis.set_ylim(bottom=0)
        axis.grid(alpha=0.3)
    figure.suptitle(
        f"{run.scenario_name}: {run.users} users, {run.mode}, "
        f"application {run.manifest.get('application_revision', '')}"
    )
    figure.tight_layout()
    return save(figure, output, f"scaling_{run.run_id}")


@styled
def scaling_overview(runs: list[Run], output: Path) -> list[Path]:
    """Ready API pods and nodes of every run over time, one panel per run."""
    columns = min(3, len(runs))
    rows = math.ceil(len(runs) / columns)
    figure, axes = plt.subplots(rows, columns, figsize=SLIDE, sharey=True, squeeze=False)
    # The panels share one y axis, so one locator: integer counts when any run has telemetry.
    locator = NullLocator()
    for axis, run in zip(axes.flat, runs, strict=False):
        series = (
            ("api_replicas_ready", "API pods ready", COLORS[0]),
            ("cluster_nodes", "Nodes", COLORS[1]),
        )
        if telemetry_steps(axis, run, series, 60):
            locator = MaxNLocator(integer=True)
        shade(axis, run, 60)
        axis.set_title(f"{run.users} users, {run.mode}\n{run.scenario_name}", fontsize=13)
        axis.grid(alpha=0.3)
    # Fix the shared limits only after every run is drawn: set_ylim stops autoscaling,
    # so an earlier call would clip a later run with more pods or nodes.
    axes[0][0].set_ylim(bottom=0)
    axes[0][0].yaxis.set_major_locator(locator)
    for axis in list(axes.flat)[len(runs) :]:
        axis.set_visible(False)
    for axis in axes[-1]:
        axis.set_xlabel("minutes")
    legend = {}
    for axis in axes.flat:
        for handle, label in zip(*axis.get_legend_handles_labels(), strict=True):
            legend.setdefault(label, handle)
    if legend:
        figure.legend(legend.values(), legend.keys(), loc="lower center", ncol=2, frameon=False)
    figure.suptitle("API pods and nodes against time (grey: measurement window)")
    figure.tight_layout(rect=(0, 0.06 if legend else 0, 1, 1))
    return save(figure, output, "scaling_overview")


@styled
def disruptions(run: Run, output: Path, events, table) -> list[Path]:
    """The error rate around each event of a run, with the recovery time of each event."""
    figure, axes = plt.subplots(
        2, 1, figsize=SLIDE, sharex=True, gridspec_kw={"height_ratios": (2, 1)}
    )
    bins = request_bins(run)
    axes[0].bar(
        [b[0] - BIN_S / 2 for b in bins],
        [b[2] for b in bins],
        width=BIN_S,
        color=COLORS[1],
        label="Failed requests",
    )
    axes[0].set_ylabel(f"failed requests per {BIN_S} s")
    axes[0].yaxis.set_major_locator(MaxNLocator(integer=True))
    for row in table:
        if row["failures_after"]:
            axes[0].axvspan(
                row["at_s"],
                row["at_s"] + row["recovery_s"],
                color=COLORS[1],
                alpha=0.08,
                linewidth=0,
            )
    event_lines(axes[0], run, events, labels=True)
    series = (
        ("api_replicas_ready", "API pods ready", COLORS[0]),
        ("cluster_nodes", "Nodes", COLORS[1]),
    )
    if telemetry_steps(axes[1], run, series):
        axes[1].yaxis.set_major_locator(MaxNLocator(integer=True))
        axes[1].legend(loc="upper left", bbox_to_anchor=(1.01, 1), frameon=False)
    else:
        axes[1].yaxis.set_major_locator(NullLocator())
    axes[1].set_xlabel("Seconds since the run started (shaded red: until the last error)")
    for axis in axes:
        event_lines(axis, run, events)
        axis.set_ylim(bottom=0)
        axis.grid(alpha=0.3)
    figure.suptitle(f"Errors around events: {run.scenario_name}, {run.users} users")
    figure.tight_layout()
    return save(figure, output, f"disruptions_{run.run_id}")


@styled
def before_after(defect: dict, output: Path) -> list[Path]:
    """One bar pair for each metric of a defect: before and after the fix."""
    metrics = defect["metrics"]
    figure, axes = plt.subplots(1, len(metrics), figsize=SLIDE, squeeze=False)
    sides = (("before", COLORS[1]), ("after", COLORS[0]))
    for axis, metric in zip(axes[0], metrics, strict=True):
        for index, (side, color) in enumerate(sides):
            value = defect[side]["values"].get(metric["key"])
            if value is None:
                axis.text(
                    index, 0, "pending", ha="center", va="bottom", fontsize=13, color="#555555"
                )
                continue
            axis.bar(index, value, color=color, width=0.6)
            axis.text(index, value, number(value), ha="center", va="bottom", fontsize=13)
        axis.set_xticks([0, 1], ["before", "after"])
        axis.set_xlim(-0.6, 1.6)
        shown = [defect[side]["values"].get(metric["key"]) for side, _color in sides]
        if all(float(value).is_integer() for value in shown if value is not None):
            axis.yaxis.set_major_locator(MaxNLocator(integer=True))
        axis.set_title(
            "\n".join(_wrap(metric["label"], 18 if len(metrics) > 4 else 24)), fontsize=14
        )
        axis.set_ylim(bottom=0)
        axis.margins(y=0.15)
        axis.grid(axis="y", alpha=0.3)
    labels = [f"{side}: {defect[side]['label']}" for side, _color in sides]
    figure.suptitle(defect["title"])
    figure.text(0.01, 0.01, "\n".join(labels), fontsize=12, va="bottom")
    figure.tight_layout(rect=(0, 0.1, 1, 1))
    return save(figure, output, f"defect_{defect['id']}")


def _wrap(text, width):
    words, lines, line = text.split(), [], ""
    for word in words:
        if line and len(line) + len(word) + 1 > width:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    return [*lines, line] if line else lines


@styled
def projection(rows: list[dict], output: Path) -> list[Path]:
    """Hourly cost and hardware of the projected shopper counts, on log scales."""
    figure, axes = plt.subplots(1, 2, figsize=SLIDE)
    labels = [f"{row['shoppers']:,}" for row in rows]
    parts = (
        ("cluster_usd_per_hour", "GKE nodes and management", COLORS[0]),
        ("database_usd_per_hour", "Cloud SQL primary and replicas", COLORS[1]),
        ("redis_usd_per_hour", "Redis", COLORS[2]),
    )
    bottom = [0.0] * len(rows)
    for key, label, color in parts:
        values = [row[key] for row in rows]
        axes[0].bar(labels, values, bottom=bottom, color=color, label=label, width=0.55)
        bottom = [b + v for b, v in zip(bottom, values, strict=True)]
    for index, total in enumerate(bottom):
        axes[0].text(index, total, f"USD {total:,.0f}/h", ha="center", va="bottom")
    axes[0].set_title("System cost per hour (list price)")
    axes[0].set_ylabel("USD per hour")
    axes[0].legend(frameon=False, loc="upper left")
    axes[0].margins(y=0.15)
    width = 0.25
    for offset, (key, label, color) in zip(
        (-width, 0, width),
        (
            ("nodes", "GKE nodes", COLORS[0]),
            ("db_primary_vcpus", "DB primary vCPUs", COLORS[1]),
            ("db_read_replicas", "DB read replicas", COLORS[4]),
        ),
        strict=True,
    ):
        values = [row[key] for row in rows]
        positions = [index + offset for index in range(len(rows))]
        axes[1].bar(positions, values, width=width, color=color, label=label)
        for position, value in zip(positions, values, strict=True):
            axes[1].text(position, value, f"{value:,}", ha="center", va="bottom", fontsize=12)
    axes[1].set_xticks(range(len(rows)), labels)
    axes[1].set_yscale("log")
    axes[1].set_title(f"Hardware ({rows[0]['node_type']} nodes)")
    axes[1].legend(frameon=False, loc="upper left")
    for axis in axes:
        axis.set_xlabel("Concurrent realistic shoppers")
        axis.grid(axis="y", alpha=0.3)
    figure.suptitle("ESTIMATE: projection from the measured CPU per journey")
    figure.tight_layout()
    return save(figure, output, "projection")


@styled
def placement(defect: dict, sides: dict, output: Path) -> list[Path]:
    """Mean CPU of each workload on each node, before and after a fix.

    ``sides`` maps "before" and "after" to the per-node usage of
    ``runs.node_usage``. A side without workstation samples shows "no samples".
    """
    figure, axes = plt.subplots(1, 2, figsize=SLIDE, sharey=True)
    kinds = sorted({kind for usage in sides.values() for node in usage.values() for kind in node})
    colors = {kind: COLORS[index % len(COLORS)] for index, kind in enumerate(kinds)}
    allocatable = defect.get("node_allocatable_cores")
    for axis, side in zip(axes, ("before", "after"), strict=True):
        usage = sides.get(side) or {}
        nodes = list(usage)
        bottom = [0.0] * len(nodes)
        for kind in kinds:
            values = [usage[node].get(kind, 0.0) for node in nodes]
            axis.bar(nodes, values, bottom=bottom, color=colors[kind], label=kind, width=0.55)
            bottom = [b + v for b, v in zip(bottom, values, strict=True)]
        for index, total in enumerate(bottom):
            axis.text(index, total, f"{total:.2f}", ha="center", va="bottom")
        if allocatable:
            axis.axhline(allocatable, color="#777777", linestyle="-.", linewidth=1.5)
            axis.text(
                max(len(nodes) - 1, 0) + 0.45,
                allocatable * 1.02,
                f"allocatable {allocatable:g} cores",
                fontsize=12,
                color="#555555",
                ha="right",
            )
        if not nodes:
            axis.text(0.5, 0.5, "no samples", transform=axis.transAxes, ha="center")
        axis.set_title("\n".join(_wrap(f"{side}: {defect[side]['label']}", 48)), fontsize=14)
        axis.set_xlabel("node")
        axis.grid(axis="y", alpha=0.3)
        axis.margins(y=0.15)
    axes[0].set_ylabel("CPU cores (mean of the measurement window)")
    handles, labels = axes[0].get_legend_handles_labels()
    if not handles:
        handles, labels = axes[1].get_legend_handles_labels()
    figure.legend(handles, labels, loc="lower center", ncol=len(labels) or 1, frameon=False)
    figure.suptitle(f"{defect['title']}: CPU of the application pods per node")
    figure.tight_layout(rect=(0, 0.07, 1, 1))
    return save(figure, output, f"defect_{defect['id']}_placement")
