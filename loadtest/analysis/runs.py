"""Read load test run directories and compute their measurement-phase metrics.

A run directory is the output of ``run_load.py``. Each file can also be
stored gzip-compressed with a ``.gz`` suffix, as in ``loadtest/results``.
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import math
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from statistics import fmean

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from b2b_load.plan import latency_summary  # noqa: E402
from b2b_load.telemetry import pod_deployment  # noqa: E402

# A think time whose upper bound is at least this many seconds is a
# realistic shopper pace; shorter think times are stress pace.
REALISTIC_THINK_S = 10.0
# Width of the bins of the request time series in seconds.
BIN_S = 10
# Telemetry series that describe the cluster state over time.
SCALING_SERIES = ("api_replicas_ready", "cluster_nodes", "api_pods_unschedulable")


def timestamp(value: str) -> float:
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def find(directory: Path, name: str) -> Path | None:
    """Return the path of a run file, plain or gzip-compressed, or None."""
    for candidate in (directory / name, directory / f"{name}.gz"):
        if candidate.exists():
            return candidate
    return None


def read_text(path: Path) -> str:
    if path.suffix == ".gz":
        with gzip.open(path, "rt", encoding="utf-8") as source:
            return source.read()
    return path.read_text(encoding="utf-8")


def read_json(directory: Path, name: str):
    path = find(directory, name)
    return json.loads(read_text(path)) if path else None


def read_rows(directory: Path, name: str) -> list[dict]:
    path = find(directory, name)
    if not path:
        return []
    return list(csv.DictReader(io.StringIO(read_text(path).lstrip("﻿"))))


def number(value) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return math.nan
    return result if math.isfinite(result) else math.nan


@dataclass
class Request:
    end: float
    method: str
    name: str
    ms: float
    ok: bool


@dataclass
class Journey:
    start: float
    end: float
    journey: str
    ok: bool
    ids: dict


@dataclass
class Window:
    """A measured part of a run: the measurement phase or one measured segment."""

    name: str
    start: float
    end: float
    users: int


@dataclass
class Event:
    at: float
    label: str
    kind: str = "disruption"


@dataclass
class Run:
    directory: Path
    manifest: dict
    summary: dict
    outcomes: dict | None
    requests: list[Request]
    journeys: list[Journey]
    telemetry: dict[str, list[tuple[float, float]]]
    failures: list[dict]
    pods: list[dict]
    scenario: str = ""
    series: str = ""
    events: list[Event] = field(default_factory=list)

    @property
    def run_id(self) -> str:
        return self.manifest["run_id"]

    @property
    def users(self) -> int:
        return int(self.manifest["users"])

    @property
    def mode(self) -> str:
        return self.manifest["mode"]

    @property
    def think_time_s(self) -> tuple[float, float]:
        low, high = self.manifest.get("think_time_s") or self.summary.get("wait_s") or (0, 0)
        return float(low), float(high)

    @property
    def pace(self) -> str:
        return "realistic" if self.think_time_s[1] >= REALISTIC_THINK_S else "stress"

    @property
    def start(self) -> float:
        return timestamp(self.summary.get("test_start_utc") or self.manifest["started_utc"])

    @property
    def stop(self) -> float:
        stop = self.summary.get("test_stop_utc") or self.manifest.get("finished_utc")
        if stop:
            return timestamp(stop)
        ends = [request.end for request in self.requests]
        return max(ends) if ends else self.start

    @property
    def phases(self) -> dict[str, tuple[float, float]]:
        return {
            row["phase"]: (timestamp(row["start"]), timestamp(row["end"]))
            for row in self.summary.get("phases_utc") or []
        }

    @property
    def measure_window(self) -> tuple[float, float]:
        """The planned measurement window, cut at the recorded stop of Locust."""
        start, end = self.phases.get("measure", (self.start, self.stop))
        return start, min(end, self.stop)

    @property
    def windows(self) -> list[Window]:
        """The measured windows of the run, cut at the recorded stop of Locust.

        A staged run has one: its measurement phase. A segmented run (#239)
        has one for each segment that it marks as measured, from the end of
        the settle time, with the user count of the segment.
        """
        segments = [row for row in self.summary.get("phases_utc") or [] if "measured" in row]
        if not segments:
            start, end = self.measure_window
            return [Window("measure", start, end, self.users)] if end > start else []
        windows = []
        for row in segments:
            if not row["measured"]:
                continue
            start = timestamp(row.get("measured_start") or row["start"])
            end = min(timestamp(row["end"]), self.stop)
            if end > start:
                windows.append(Window(row["phase"], start, end, int(row.get("users", self.users))))
        return windows

    @property
    def scenario_name(self) -> str:
        """The scenario of the session file, else of the manifest, else mode and users."""
        recorded = (self.manifest.get("scenario") or {}).get("name")
        return self.scenario or recorded or f"{self.mode} {self.users} users"

    def window_values(self, series: str, start: float, end: float) -> list[float]:
        return [
            value
            for at, value in self.telemetry.get(series, [])
            if start <= at < end and not math.isnan(value)
        ]


def read_run(directory: Path) -> Run:
    directory = Path(directory)
    manifest = read_json(directory, "manifest.json")
    if manifest is None:
        raise FileNotFoundError(f"{directory} has no manifest.json")
    summary = read_json(directory, "summary.json") or {}
    requests = [
        Request(
            float(row["timestamp"]),
            row["type"],
            row["name"],
            float(row["response_time_ms"]),
            row["ok"] == "1",
        )
        for row in read_rows(directory, "requests.csv")
        if row["type"] != "JOURNEY"
    ]
    requests.sort(key=lambda request: request.end)
    journeys = []
    path = find(directory, "journeys.jsonl")
    for line in read_text(path).splitlines() if path else []:
        if not line.strip():
            continue
        record = json.loads(line)
        start = timestamp(record["start_utc"])
        journeys.append(
            Journey(
                start,
                start + float(record.get("duration_ms") or 0) / 1000,
                record["journey"],
                bool(record.get("ok")),
                record.get("ids") or {},
            )
        )
    telemetry = defaultdict(list)
    for row in read_rows(directory / "telemetry", "telemetry.csv"):
        # A gap stays as NaN, so a figure breaks its line there instead of
        # drawing the previous value across the missing samples.
        value = math.nan if row["status"] == "gap" else number(row["value"])
        telemetry[row["series"]].append((float(row["timestamp"]), value))
    for values in telemetry.values():
        values.sort()
    return Run(
        directory,
        manifest,
        summary,
        read_json(directory, "outcomes.json"),
        requests,
        journeys,
        dict(telemetry),
        read_rows(directory, "locust_failures.csv"),
        read_rows(directory / "workstation", "pods.csv"),
    )


# The problem that check_outcomes.py reports for Locust exit code 1. The
# error criteria judge the failed requests, so it alone does not fail the
# reconciliation, as in #239.
LOCUST_FAILURES = "Locust exited with 1."


def reconciliation_problems(outcomes: dict | None) -> list[str]:
    """The problems that check_outcomes.py found, without the Locust exit code 1."""
    return [p for p in (outcomes or {}).get("problems") or [] if p != LOCUST_FAILURES]


def reconciled(outcomes: dict | None) -> bool | None:
    """Whether check_outcomes.py matched every journal record with the backend.

    None when the run has no outcomes.json. A backend order of a journey
    that did not finish, for example after a 504, is not a problem.
    """
    if not outcomes:
        return None
    reported = outcomes.get("problems") or []
    return outcomes.get("result") == "pass" or (
        bool(reported) and not reconciliation_problems(outcomes)
    )


def mean_or_none(values):
    return round(fmean(values), 3) if values else None


def max_or_none(values):
    return max(values) if values else None


# Requests that only read although they use POST, as in the #239 criteria.
READ_POSTS = frozenset({"/store/search"})


def is_write(method: str, name: str = "") -> bool:
    return method.upper() not in {"GET", "HEAD", "OPTIONS"} and name not in READ_POSTS


def timeouts(run: Run) -> int:
    """Count the failed requests that a gateway timeout (HTTP 504) ended."""
    total = 0
    for row in run.failures:
        if row.get("Method") == "JOURNEY":
            continue
        error = row.get("Error", "")
        if "504" in error or "timeout" in error.lower():
            total += int(number(row.get("Occurrences")) or 0)
    return total


def workload(pod: str) -> str:
    """The workload of a pod in the workstation sampler, for example ``api``.

    A Deployment pod belongs to its Deployment, so the placeholder pods of
    ``api-headroom`` (#69) are not API pods. Another name counts up to its
    first hyphen.
    """
    return pod_deployment(pod) or pod.split("-", 1)[0]


def api_pods_per_node(run: Run, start: float, end: float) -> int | None:
    """The most API pods that one node ran in a window, from the workstation sampler."""
    if not run.pods:
        return None
    by_sample = defaultdict(lambda: defaultdict(int))
    for row in run.pods:
        at = timestamp(row["utc"])
        if start <= at < end and workload(row["pod"]) == "api" and row["phase"] == "Running":
            by_sample[row["utc"]][row["node"]] += 1
    counts = [count for nodes in by_sample.values() for count in nodes.values()]
    return max(counts) if counts else None


def node_usage(run: Run, start: float, end: float) -> dict[str, dict[str, float]]:
    """Mean CPU cores of each workload on each node in a window, from the workstation sampler.

    The workload is that of ``workload``, for example ``api``.
    A node is named by the last part of its name. The mean counts every
    sample of the window, so a pod that ran in only some samples counts
    with zero in the others.
    """
    samples = set()
    totals = defaultdict(lambda: defaultdict(float))
    for row in run.pods:
        at = timestamp(row["utc"])
        if not start <= at < end:
            continue
        samples.add(row["utc"])
        cpu = number(row.get("cpu_m"))
        if row.get("node") and not math.isnan(cpu):
            node = row["node"].rsplit("-", 1)[-1]
            totals[node][workload(row["pod"])] += cpu / 1000
    return {
        node: {kind: round(value / len(samples), 3) for kind, value in sorted(kinds.items())}
        for node, kinds in sorted(totals.items())
    }


def readiness_drops(run: Run) -> int:
    """Count the drops of ready API pods while the Deployment kept its pod count.

    Such a drop is a pod that failed its readiness probe or stopped, not a
    scale-down, so the Service lost an endpoint that it should have had.
    """
    spec = [
        (at, value)
        for at, value in run.telemetry.get("api_replicas_spec", [])
        if not math.isnan(value)
    ]
    drops = 0
    previous = None
    index = 0
    wanted = math.nan
    for at, value in run.telemetry.get("api_replicas_ready", []):
        # The spec in force at this point: its last sample at or before it.
        while index < len(spec) and spec[index][0] <= at:
            wanted = spec[index][1]
            index += 1
        if math.isnan(value) or not run.start <= at <= run.stop:
            continue
        if previous is not None and value < previous and not wanted < previous:
            drops += 1
        previous = value
    return drops


def run_metrics(
    run: Run, cost_per_hour=None, realistic_cycle_s: float = 20.0, window: Window | None = None
) -> dict:
    """Metrics of one measured window of a run, as one row of the capacity table.

    ``window`` defaults to the first measured window of the run. Requests and
    journeys count when they ended inside the window.
    Latency percentiles use the nearest-rank method over the HTTP requests,
    without the synthetic journey samples. ``realistic_cycle_s`` is the time
    one realistic shopper takes per journey; the journey rate times this
    cycle gives the realistic shoppers that would cause the same load.
    """
    windows = run.windows
    if window is None:
        start, end = run.measure_window
        window = windows[0] if windows else Window("measure", start, start, run.users)
    start, end = window.start, window.end
    several = len(windows) > 1
    duration = max(end - start, 0)
    requests = [request for request in run.requests if start <= request.end < end]
    journeys = [journey for journey in run.journeys if start <= journey.end < end]
    ok_journeys = [journey for journey in journeys if journey.ok]
    orders = [journey for journey in ok_journeys if journey.ids.get("order")]
    overall = latency_summary([(request.ms, request.ok) for request in requests])
    reads = latency_summary([(r.ms, r.ok) for r in requests if not is_write(r.method, r.name)])
    writes = latency_summary([(r.ms, r.ok) for r in requests if is_write(r.method, r.name)])
    pods = run.window_values("api_replicas_ready", start, end)
    nodes = run.window_values("cluster_nodes", start, end) or run.window_values(
        "node_count", start, end
    )
    api_cpu = run.window_values("api_cpu_cores", start, end) or run.window_values(
        "api_cpu_cores_metrics_api", start, end
    )
    outcomes = run.outcomes or {}
    ready = [
        (at, value)
        for at, value in run.telemetry.get("api_replicas_ready", [])
        if run.start <= at <= run.stop and not math.isnan(value)
    ]
    peak = max((value for _at, value in ready), default=None)
    reached = next((at for at, value in ready if value == peak), None)
    rate = len(ok_journeys) / duration if duration else None
    mean_nodes = mean_or_none(nodes)
    metrics = {
        "run_id": run.run_id,
        "key": f"{run.run_id}/{window.name}" if several else run.run_id,
        "window": window.name,
        "run_scenario": run.scenario_name,
        "scenario": f"{run.scenario_name}, {window.name}" if several else run.scenario_name,
        "series": run.series or f"{run.mode}, {run.pace} pace",
        "mode": run.mode,
        "pace": run.pace,
        "users": window.users,
        "think_time_s": "-".join(f"{value:g}" for value in run.think_time_s),
        "application_revision": run.manifest.get("application_revision", ""),
        "measure_s": round(duration, 1),
        "realistic_shoppers_equivalent": round(rate * realistic_cycle_s) if rate else 0,
        "journeys": len(journeys),
        "journeys_ok": len(ok_journeys),
        "journeys_per_s": round(rate, 3) if rate is not None else None,
        "orders_per_min": round(60 * len(orders) / duration, 2) if duration else None,
        "requests": overall["count"],
        "requests_per_s": round(overall["count"] / duration, 3) if duration else None,
        "p50_ms": overall["median_ms"],
        "p95_ms": overall["p95_ms"],
        "p99_ms": overall["p99_ms"],
        "read_share": round(reads["count"] / overall["count"], 3) if overall["count"] else None,
        "read_p95_ms": reads["p95_ms"],
        "write_p95_ms": writes["p95_ms"],
        "request_error_percent": (
            round(100 * overall["failures"] / overall["count"], 3) if overall["count"] else None
        ),
        "journey_error_percent": (
            round(100 * (len(journeys) - len(ok_journeys)) / len(journeys), 3) if journeys else None
        ),
        "failed_requests": overall["failures"],
        "failed_journeys": len(journeys) - len(ok_journeys),
        "timeouts_whole_run": timeouts(run),
        "api_pods_mean": mean_or_none(pods),
        "api_pods_max": max_or_none(pods),
        "api_pods_per_node_max": api_pods_per_node(run, start, end),
        "api_readiness_drops": readiness_drops(run),
        "seconds_to_peak_pods": round(reached - run.start) if reached is not None else None,
        "nodes_mean": mean_nodes,
        "nodes_max": max_or_none(nodes),
        "api_cpu_cores_mean": mean_or_none(api_cpu),
        "api_cpu_cores_max": max_or_none(api_cpu),
        "storefront_cpu_cores_mean": mean_or_none(
            run.window_values("storefront_cpu_cores", start, end)
            or run.window_values("storefront_cpu_cores_metrics_api", start, end)
        ),
        "worker_cpu_cores_mean": mean_or_none(
            run.window_values("worker_cpu_cores", start, end)
            or run.window_values("worker_cpu_cores_metrics_api", start, end)
        ),
        "node_cpu_percent_max": max_or_none(
            run.window_values("node_cpu_allocatable_percent_max", start, end)
        ),
        "postgres_cpu_percent_mean": mean_or_none(
            run.window_values("postgres_vm_cpu_percent", start, end)
        ),
        "postgres_cpu_percent_max": max_or_none(
            run.window_values("postgres_vm_cpu_percent", start, end)
        ),
        "redis_cpu_percent_max": max_or_none(run.window_values("redis_vm_cpu_percent", start, end)),
        "generator_cpu_percent_max": max_or_none(
            run.window_values("generator_process_cpu_percent", start, end)
        ),
        "backend_orders": outcomes.get("backend_orders"),
        "journal_orders": outcomes.get("journal_orders"),
        "orders_reconciled": reconciled(run.outcomes),
        "reconciliation_problems": "; ".join(reconciliation_problems(run.outcomes)),
        "journey_seconds_mean": (
            round(fmean(journey.end - journey.start for journey in ok_journeys), 2)
            if ok_journeys
            else None
        ),
        "requests_per_journey": (round(overall["count"] / len(journeys), 2) if journeys else None),
        "cost_per_hour_usd": (
            round(cost_per_hour(mean_nodes), 4) if cost_per_hour and mean_nodes else None
        ),
    }
    return metrics


def request_bins(run: Run, bin_s: int = BIN_S) -> list[tuple[float, int, int]]:
    """Return (seconds since start, requests, failures) for each bin of the run."""
    bins = defaultdict(lambda: [0, 0])
    for request in run.requests:
        index = int((request.end - run.start) // bin_s)
        bins[index][0] += 1
        bins[index][1] += 0 if request.ok else 1
    last = int((run.stop - run.start) // bin_s)
    return [((index + 1) * bin_s, *bins[index]) for index in range(0, last + 1)]


def scaling_events(run: Run) -> list[Event]:
    """Detect cluster changes in the telemetry: ready API pods, nodes and unschedulable pods."""
    events = []
    labels = {
        "api_replicas_ready": "API pods ready",
        "cluster_nodes": "nodes",
        "api_pods_unschedulable": "API pods unschedulable",
    }
    for series in SCALING_SERIES:
        previous = None
        for at, value in run.telemetry.get(series, []):
            if math.isnan(value):
                continue
            if previous is not None and value != previous and run.start <= at <= run.stop:
                events.append(
                    Event(at, f"{labels[series]} {previous:g} to {value:g}", kind="scaling")
                )
            previous = value
    return sorted(events, key=lambda event: event.at)


def recovery(
    run: Run, event: Event, until: float | None = None, quiet_s: float = 60.0, before_s=60.0
) -> dict:
    """Errors around one event and the time until errors stop.

    The span of the event runs to ``until`` (the next event) or to the end
    of the run. The recovery time runs from the event to the last failed
    request in that span. The run recovered when ``quiet_s`` seconds without
    a failure follow that request, or the event when no request failed after
    it, inside the span. A shorter span does not confirm a recovery.
    """
    end = min(until, run.stop) if until else run.stop
    failures = [request.end for request in run.requests if not request.ok]
    before = sum(1 for at in failures if event.at - before_s <= at < event.at)
    after = [at for at in failures if event.at <= at < end]
    last = after[-1] if after else None
    return {
        "run_id": run.run_id,
        "event": event.label,
        "kind": event.kind,
        "at_s": round(event.at - run.start, 1),
        "span_s": round(end - event.at, 1),
        "failures_before": before,
        "failures_after": len(after),
        "recovery_s": round(last - event.at, 1) if last is not None else 0.0,
        "recovered": (event.at if last is None else last) + quiet_s <= end,
    }
