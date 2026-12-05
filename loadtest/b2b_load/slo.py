"""Pass criteria of a load test run, as code.

The evaluator reads the outputs of one run directory and judges each
criterion as PASS, FAIL or INFO (reported, not judged). The thresholds and
the reasons for them are in loadtest/SCENARIOS.md (section "Pass
criteria").

Core criteria, for every run:

* all planned users started;
* failed HTTP requests (5xx, timeouts, connection errors and failed
  business assertions) are at most 0.1 % of the HTTP requests of the run;
* failed journeys are at most 0.1 % of the finished journeys;
* the nearest-rank p95 latency of the read requests (GET and the listing
  search) is below 2 s, and of the write requests below 5 s, over the
  measured windows of the run;
* the outcome check (check_outcomes.py) passed: every order of the batch
  buyers is accounted for, and the journal records no order twice.

Scenario criteria, when the scenario declares them or the run has their
input: no oversell (stock), every notification and quote document exactly
once (async), errors end soon after an overload (recovery), the autoscaler
returns to its baseline (scale-down), the reaction of the autoscaler to a
spike (reported) and no latency or memory drift (soak).

A stepped run (capacity) judges each step on its own window. Its capacity
is the user count of the last step that passed.

The module uses only the standard library, so the unit tests run without
Locust.
"""

from __future__ import annotations

import csv
import json
import math
import re
from collections.abc import Iterable
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path

from .http import RETRY_SUFFIX

PASS = "PASS"
FAIL = "FAIL"
INFO = "INFO"
# A step that the run stopped during its measured window. It is not judged.
INCOMPLETE = "INCOMPLETE"

# Requests that only read. The listing search is a POST that reads.
READ_POSTS = frozenset({"/store/search"})


@dataclass(frozen=True)
class Thresholds:
    """The limits of the pass criteria."""

    max_error_rate: float = 0.001
    read_p95_ms: float = 2000.0
    write_p95_ms: float = 5000.0
    # After an overload, errors must end within this time of the recovery start.
    overload_recovery_s: float = 120.0
    # Soak: the p95 of the last window may exceed the first by this factor.
    max_p95_drift: float = 1.5
    # Soak: the API memory may grow by this share over the measured phase.
    max_memory_growth: float = 0.25
    # The window at each end of a soak measurement that the drift compares.
    drift_window_s: float = 600.0


# The limits that judge the steps of a stepped scenario, by name. A stress
# scenario can add looser limits that find the breaking point.
STEP_LIMITS = {
    "slo": Thresholds(),
    # The stress scenarios of #240 step past the capacity until the system
    # breaks: more than 1 % failed requests, or a p95 that a user would
    # see as broken (5 s to read, 10 s to write). The load balancer gives up
    # on a request after 30 s.
    "breaking": Thresholds(max_error_rate=0.01, read_p95_ms=5000.0, write_p95_ms=10000.0),
}


@dataclass
class Criterion:
    name: str
    status: str
    value: float | str | None = None
    limit: float | str | None = None
    detail: str = ""

    def line(self) -> str:
        shown = f" {self.value}" if self.value is not None else ""
        limit = f" (limit {self.limit})" if self.limit is not None else ""
        detail = f": {self.detail}" if self.detail else ""
        return f"{self.status} {self.name}{shown}{limit}{detail}"


@dataclass(frozen=True)
class Sample:
    """One request or journey sample of requests.csv: its end time and result."""

    ts: float
    kind: str
    name: str
    ms: float
    ok: bool


@dataclass
class Report:
    run_id: str
    scenario: str | None
    criteria: list[Criterion] = field(default_factory=list)
    steps: list[dict] = field(default_factory=list)
    capacity_users: int | None = None

    @property
    def result(self) -> str:
        return FAIL if any(c.status == FAIL for c in self.criteria) else PASS

    def to_json(self) -> dict:
        return {
            "run_id": self.run_id,
            "scenario": self.scenario,
            "result": self.result,
            "capacity_users": self.capacity_users,
            "criteria": [asdict(c) for c in self.criteria],
            "steps": self.steps,
        }


# Request classes --------------------------------------------------------


def request_class(kind: str, name: str) -> str | None:
    """Return ``read`` or ``write`` for an HTTP request, None for a journey."""
    if kind == "JOURNEY":
        return None
    if kind in ("GET", "HEAD") or (kind == "POST" and name in READ_POSTS):
        return "read"
    return "write"


def exact_rank(values: list[float], percent: float) -> float | None:
    """The nearest-rank percentile, unrounded: compare this with a limit."""
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(0, math.ceil(percent / 100 * len(ordered)) - 1)]


def nearest_rank(values: list[float], percent: float) -> float | None:
    """The nearest-rank percentile, rounded to 0.1 ms for the report."""
    value = exact_rank(values, percent)
    return None if value is None else round(value, 1)


_HTTP_5XX = re.compile(r"HTTP 5\d\d")
_TIMEOUT = re.compile(r"time(d)? ?out", re.IGNORECASE)
_CONNECTION = re.compile(
    r"Connection|RemoteDisconnected|reset by peer|refused|decompression|EOF|SSLError", re.IGNORECASE
)


def failure_kind(error: str) -> str:
    """Sort a Locust failure message: http_5xx, timeout, connection or business."""
    if _HTTP_5XX.search(error):
        return "http_5xx"
    if _TIMEOUT.search(error):
        return "timeout"
    if _CONNECTION.search(error):
        return "connection"
    return "business"


def failure_breakdown(path: Path) -> dict[str, int]:
    """Count the HTTP request failures of locust_failures.csv by kind."""
    counts = {"http_5xx": 0, "timeout": 0, "connection": 0, "business": 0}
    if not path.exists():
        return counts
    with path.open() as source:
        for row in csv.DictReader(source):
            if row.get("Method") == "JOURNEY":
                continue
            counts[failure_kind(row.get("Error") or "")] += int(row.get("Occurrences") or 0)
    return counts


# Inputs -----------------------------------------------------------------


def read_json(path: Path):
    return json.loads(path.read_text()) if path.exists() else None


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    records = []
    for line in path.read_text().splitlines():
        if not line.strip():
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            break
    return records


def read_samples(path: Path) -> list[Sample]:
    if not path.exists():
        return []
    with path.open() as source:
        return [
            Sample(
                float(row["timestamp"]),
                row["type"],
                row["name"],
                float(row["response_time_ms"]),
                row["ok"] == "1",
            )
            for row in csv.DictReader(source)
        ]


def parse_utc(text: str) -> float:
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def measured_windows(summary: dict) -> list[tuple[str, float, float]]:
    """The measured windows of a run as (name, start, end) in Unix seconds.

    A staged run has one: its ``measure`` phase. A segmented run measures
    each segment that it marks as measured, after its settle time. The
    window ends at the recorded stop when Locust stopped early.
    """
    stop = parse_utc(summary["test_stop_utc"]) if summary.get("test_stop_utc") else math.inf
    windows = []
    for phase in summary.get("phases_utc") or []:
        if "measured" in phase:
            if not phase["measured"]:
                continue
            start = parse_utc(phase.get("measured_start") or phase["start"])
        elif phase["phase"] == "measure":
            start = parse_utc(phase["start"])
        else:
            continue
        end = min(parse_utc(phase["end"]), stop)
        if end > start:
            windows.append((phase["phase"], start, end))
    return windows


def measurement_criterion(summary: dict) -> Criterion:
    """The run measured every window that it planned, to its end.

    A run that Locust stopped during its warm-up has no measured window,
    and one stopped during a measured phase measured only part of it.
    Neither is a measurement. The phases of a stepped run that stopped at
    a failed step hold only the segments that ran.
    """
    stop = parse_utc(summary["test_stop_utc"]) if summary.get("test_stop_utc") else math.inf
    planned = [
        phase
        for phase in summary.get("phases_utc") or []
        if phase.get("measured") or ("measured" not in phase and phase["phase"] == "measure")
    ]
    cut = [phase["phase"] for phase in planned if parse_utc(phase["end"]) > stop]
    if not planned:
        return Criterion("measurement_complete", FAIL, 0, None, "the run has no measured phase")
    if cut:
        return Criterion(
            "measurement_complete",
            FAIL,
            len(planned) - len(cut),
            len(planned),
            f"the run stopped before the end of {', '.join(cut)}",
        )
    return Criterion(
        "measurement_complete", PASS, len(planned), len(planned), "every measured phase ended"
    )


def in_windows(samples: Iterable[Sample], windows: list[tuple[str, float, float]]):
    return [s for s in samples if any(start <= s.ts < end for _n, start, end in windows)]


# Criteria ---------------------------------------------------------------


def _rate(failed: int, total: int) -> float | None:
    return round(failed / total, 6) if total else None


def judge_window(samples: list[Sample], limits: Thresholds) -> list[Criterion]:
    """Judge the error rates and the p95 latencies of one window of samples.

    The live step judgement of the locustfile and the evaluator use the same
    function.
    """
    http = [s for s in samples if s.kind != "JOURNEY"]
    journeys = [s for s in samples if s.kind == "JOURNEY"]
    # A retried attempt is neither an error nor an outcome: counting it as a
    # success would dilute the error share under contention. Its time stays
    # in the p95, so the latency includes the waits.
    outcomes = [s for s in http if not s.name.endswith(RETRY_SUFFIX)]
    failed = sum(1 for s in outcomes if not s.ok)
    failed_journeys = sum(1 for s in journeys if not s.ok)
    criteria = [
        _rate_criterion("request_errors", failed, len(outcomes), limits.max_error_rate),
        _rate_criterion("journey_failures", failed_journeys, len(journeys), limits.max_error_rate),
    ]
    for kind, limit in (("read", limits.read_p95_ms), ("write", limits.write_p95_ms)):
        times = [s.ms for s in http if request_class(s.kind, s.name) == kind]
        exact = exact_rank(times, 95)
        if exact is None:
            criteria.append(Criterion(f"p95_{kind}_ms", INFO, None, limit, "no samples"))
        else:
            p95 = round(exact, 1)
            status = PASS if exact < limit else FAIL
            criteria.append(
                Criterion(f"p95_{kind}_ms", status, p95, limit, f"{len(times)} samples")
            )
    return criteria


def _rate_criterion(name: str, failed: int, total: int, limit: float) -> Criterion:
    rate = _rate(failed, total)
    if rate is None:
        return Criterion(name, FAIL, None, limit, "no samples")
    # Compare the exact share: the rounded value can hide a share just above
    # the limit, for example 3 of 2999.
    status = PASS if failed / total <= limit else FAIL
    return Criterion(name, status, rate, limit, f"{failed} of {total}")


def retry_criteria(samples: list[Sample]) -> list[Criterion]:
    """The attempts that the backend asked to retry, such as a busy inventory lock.

    They are not errors: the journey retries them. A run without them
    reports nothing.
    """
    retried = [s for s in samples if s.name.endswith(RETRY_SUFFIX)]
    if not retried:
        return []
    names = sorted({s.name.removesuffix(RETRY_SUFFIX) for s in retried})
    return [
        Criterion(
            "retried_requests",
            INFO,
            len(retried),
            None,
            f"409 answers retried by the journeys: {', '.join(names)}",
        )
    ]


def users_criterion(summary: dict) -> Criterion:
    users = summary.get("users") or {}
    planned, started = users.get("planned"), users.get("started")
    ok = planned is not None and started == planned and not users.get("failed_to_start")
    return Criterion(
        "users_started",
        PASS if ok else FAIL,
        started,
        planned,
        f"{users.get('failed_to_start', 0)} failed to start",
    )


def run_errors(summary: dict, samples: list[Sample], failures: dict[str, int], limits):
    """The error rates over the whole run, from the request and journey records."""
    http = [s for s in samples if s.kind != "JOURNEY"]
    failed = sum(1 for s in http if not s.ok)
    request = _rate_criterion("request_errors", failed, len(http), limits.max_error_rate)
    request.detail += ", " + ", ".join(f"{k} {v}" for k, v in failures.items())
    counts = summary.get("journeys") or {}
    finished = sum(c.get("ok", 0) + c.get("failed", 0) for c in counts.values())
    failed_journeys = sum(c.get("failed", 0) for c in counts.values())
    interrupted = sum(c.get("interrupted", 0) for c in counts.values())
    journey = _rate_criterion("journey_failures", failed_journeys, finished, limits.max_error_rate)
    journey.detail += f", {interrupted} interrupted at the stop"
    return [request, journey]


# The problem that check_outcomes.py reports for Locust exit code 1.
LOCUST_FAILURES = "Locust exited with 1."


def outcomes_criteria(outcomes: dict | None, require_stock: bool) -> list[Criterion]:
    if outcomes is None:
        return [Criterion("orders_reconciled", FAIL, None, None, "run check_outcomes.py first")]
    # Locust exits with 1 when any request failed. The error criteria judge
    # those failures against their limit, so that exit code alone does not
    # fail the reconciliation. Any other exit code still does.
    reported = outcomes.get("problems") or []
    problems = [p for p in reported if p != LOCUST_FAILURES]
    reconciled = outcomes.get("result") == "pass" or (bool(reported) and not problems)
    duplicates = [p for p in problems if "more than once" in p]
    criteria = [
        Criterion(
            "orders_reconciled",
            PASS if reconciled else FAIL,
            f"{outcomes.get('journal_orders')} journal / {outcomes.get('backend_orders')} backend",
            None,
            "; ".join(problems[:3]),
        ),
        Criterion("orders_not_duplicated", FAIL if duplicates else PASS, len(duplicates), 0),
    ]
    stock = outcomes.get("stock")
    if stock is not None or require_stock:
        if stock is None:
            criteria.append(
                Criterion("stock_no_oversell", FAIL, None, None, "outcomes.json has no stock check")
            )
        else:
            criteria.append(
                Criterion(
                    "stock_no_oversell",
                    PASS if not stock.get("problems") else FAIL,
                    f"{stock.get('sold')} sold of {stock.get('initial_stock')}",
                    None,
                    "; ".join(stock.get("problems") or [])
                    or f"{stock.get('refused')} refused as sold out",
                )
            )
    return criteria


def async_criterion(report: dict | None, required: bool) -> list[Criterion]:
    if report is None:
        if not required:
            return []
        return [
            Criterion(
                "async_effects",
                FAIL,
                None,
                None,
                "run async_check.py reconcile-load for this run first",
            )
        ]
    totals = report.get("totals") or {}
    problems = report.get("problems") or []
    detail = ", ".join(
        f"{kind}: {t.get('verified')} of {t.get('expected')}, lost {t.get('lost')}, "
        f"duplicates {t.get('duplicates')}"
        for kind, t in sorted(totals.items())
    )
    return [
        Criterion(
            "async_effects",
            PASS if not problems and report.get("result") == "pass" else FAIL,
            sum(t.get("lost", 0) + t.get("duplicates", 0) for t in totals.values()),
            0,
            detail + (f"; {problems[0]}" if problems else ""),
        )
    ]


def recovery_criterion(summary: dict, samples: list[Sample], limits: Thresholds):
    """After an overload, errors end and the p95 returns below the SLO.

    The recovery segment holds a normal load after the steps. Failed
    requests may end at most ``overload_recovery_s`` after it starts. The
    p95 latencies of the rest of the segment must meet the SLO.
    """
    phase = next(
        (p for p in summary.get("phases_utc") or [] if p["phase"] == "recovery"),
        None,
    )
    if phase is None:
        return [Criterion("overload_recovery", FAIL, None, None, "the run has no recovery phase")]
    start, end = parse_utc(phase["start"]), parse_utc(phase["end"])
    if summary.get("test_stop_utc"):
        end = min(end, parse_utc(summary["test_stop_utc"]))
    settled = start + limits.overload_recovery_s
    window = [s for s in samples if start <= s.ts < end and s.kind != "JOURNEY"]
    failed = [s for s in window if not s.ok]
    late = [s for s in failed if s.ts >= settled]
    last = max((s.ts - start for s in failed), default=None)
    # A service that answers nothing after the deadline has not recovered,
    # so the settled part of the phase must have requests.
    answered = sum(1 for s in window if s.ts >= settled)
    criteria = [
        Criterion(
            "overload_recovery_errors",
            FAIL if late or end <= settled or not answered else PASS,
            len(late),
            0,
            f"{len(failed)} failed requests in the recovery phase"
            + (f", the last {last:.0f} s after its start" if last is not None else "")
            + (", the phase ended before it settled" if end <= settled else "")
            + (", no request ended after it settled" if end > settled and not answered else ""),
        )
    ]
    after = [s for s in samples if settled <= s.ts < end]
    for item in judge_window(after, limits)[2:]:
        item.name = f"overload_recovery_{item.name}"
        criteria.append(item)
    return criteria


# Cluster samples ---------------------------------------------------------


def cluster_samples(run_dir: Path) -> list[dict]:
    return [r for r in read_jsonl(run_dir / "cluster_samples.jsonl") if r.get("kind") == "sample"]


def _path(record: dict, *keys):
    value = record.get("summary")
    for key in keys:
        value = value.get(key) if isinstance(value, dict) else None
    return value


def scale_down_criterion(records: list[dict], load_end: float | None) -> list[Criterion]:
    """The API and the nodes return to their baseline after the load.

    The baseline is the HPA minimum and the node count of the first sample.
    The last sample must show both, and the criterion reports how long after
    the load ended they were reached.
    """
    if not records:
        return [Criterion("scale_down", FAIL, None, None, "no cluster samples (--sample-cluster)")]
    first, last = records[0], records[-1]
    minimum = _path(first, "hpa", "min")
    nodes = _path(first, "nodes", "count")
    reached_at = None
    for record in records:
        at_base = (
            _path(record, "hpa", "desired") == minimum
            and _path(record, "deployments", "api", "ready") == minimum
            and _path(record, "nodes", "count") == nodes
        )
        if load_end is not None and record["ts"] < load_end:
            continue
        if at_base and reached_at is None:
            reached_at = record["ts"]
        elif not at_base:
            reached_at = None
    peak_pods = max((_path(r, "deployments", "api", "ready") or 0) for r in records)
    peak_nodes = max((_path(r, "nodes", "count") or 0) for r in records)
    ok = reached_at is not None and minimum is not None
    after = f"{reached_at - load_end:.0f} s after the load" if ok and load_end else "not reached"
    return [
        Criterion(
            "scale_down",
            PASS if ok else FAIL,
            f"{_path(last, 'deployments', 'api', 'ready')} pods, "
            f"{_path(last, 'nodes', 'count')} nodes",
            f"{minimum} pods, {nodes} nodes",
            f"peak {peak_pods} pods on {peak_nodes} nodes; baseline {after}",
        )
    ]


def autoscaler_reaction(records: list[dict], spike_start: float) -> list[Criterion]:
    """How long the HPA and the cluster autoscaler took to react to a spike."""
    before = [r for r in records if r["ts"] < spike_start]
    after = [r for r in records if r["ts"] >= spike_start]
    if not before or not after:
        # The scenario declares the check, so a run without the evidence fails.
        return [
            Criterion(
                "autoscaler_reaction",
                FAIL,
                None,
                None,
                "no cluster samples before and after the spike (--sample-cluster)",
            )
        ]
    desired0 = _path(before[-1], "hpa", "desired") or 0
    nodes0 = _path(before[-1], "nodes", "count") or 0
    peak = max((_path(r, "deployments", "api", "ready") or 0) for r in after)

    def first(predicate):
        hit = next((r for r in after if predicate(r)), None)
        return None if hit is None else round(hit["ts"] - spike_start)

    detail = {
        "first_scale_up_s": first(lambda r: (_path(r, "hpa", "desired") or 0) > desired0),
        "peak_ready_pods": peak,
        "peak_ready_s": first(lambda r: (_path(r, "deployments", "api", "ready") or 0) >= peak),
        "first_new_node_s": first(lambda r: (_path(r, "nodes", "count") or 0) > nodes0),
        "max_unschedulable_api_pods": max(
            (_path(r, "pending", "unschedulable_by_deployment", "api") or 0) for r in after
        ),
    }
    return [
        Criterion(
            "autoscaler_reaction",
            INFO,
            detail["first_scale_up_s"],
            None,
            ", ".join(f"{k} {v}" for k, v in detail.items()),
        )
    ]


def drift_criteria(
    samples: list[Sample], window: tuple[str, float, float], records, limits
) -> list[Criterion]:
    """Soak: the p95 of the last window against the first, and the API memory growth."""
    _name, start, end = window
    span = min(limits.drift_window_s, (end - start) / 3)
    http = [s for s in samples if s.kind != "JOURNEY"]
    head = exact_rank([s.ms for s in http if start <= s.ts < start + span], 95)
    tail = exact_rank([s.ms for s in http if end - span <= s.ts < end], 95)
    criteria = []
    if head is None or tail is None or not head:
        criteria.append(Criterion("soak_p95_drift", FAIL, None, None, "no samples"))
    else:
        # Compare the exact ratio and round only the reported value.
        ratio = tail / head
        criteria.append(
            Criterion(
                "soak_p95_drift",
                PASS if ratio <= limits.max_p95_drift else FAIL,
                round(ratio, 2),
                limits.max_p95_drift,
                f"p95 {head:.1f} ms in the first {span:.0f} s, {tail:.1f} ms in the last",
            )
        )
    memory = [
        (r["ts"], _path(r, "usage", "api", "memory_bytes"), _path(r, "usage", "api", "pods"))
        for r in records
        if start <= r["ts"] < end and _path(r, "usage", "api", "memory_bytes")
    ]
    if len(memory) < 2:
        # The soak declares the check, so a run without the evidence fails.
        criteria.append(
            Criterion(
                "soak_api_memory_growth",
                FAIL,
                None,
                limits.max_memory_growth,
                "no API memory samples (--sample-cluster)",
            )
        )
    else:
        # Compare the memory of one pod: the replica count can change.
        first = memory[0][1] / max(memory[0][2] or 1, 1)
        last = memory[-1][1] / max(memory[-1][2] or 1, 1)
        growth = last / first - 1
        criteria.append(
            Criterion(
                "soak_api_memory_growth",
                PASS if growth <= limits.max_memory_growth else FAIL,
                round(growth, 3),
                limits.max_memory_growth,
                f"{first / 2**20:.0f} MiB to {last / 2**20:.0f} MiB per API pod",
            )
        )
    return criteria


# Evaluation --------------------------------------------------------------


def step_rows(summary: dict, samples: list[Sample], limits: Thresholds) -> list[dict]:
    """Judge each step segment of a stepped run on its own measured window."""
    rows = []
    for phase in summary.get("phases_utc") or []:
        if not phase.get("step"):
            continue
        start = parse_utc(phase.get("measured_start") or phase["start"])
        end = parse_utc(phase["end"])
        # A run that stopped before the end of a step's measured window
        # judged only part of the step, so the step does not count.
        incomplete = (
            bool(summary.get("test_stop_utc")) and parse_utc(summary["test_stop_utc"]) < end
        )
        if incomplete:
            end = max(start, parse_utc(summary["test_stop_utc"]))
        criteria = judge_window([s for s in samples if start <= s.ts < end], limits)
        http = [s for s in samples if start <= s.ts < end and s.kind != "JOURNEY"]
        if incomplete:
            result = INCOMPLETE
        else:
            result = FAIL if any(c.status == FAIL for c in criteria) else PASS
        rows.append(
            {
                "step": phase["phase"],
                "users": phase.get("users"),
                "requests_per_s": round(len(http) / (end - start), 2) if end > start else None,
                "result": result,
                "incomplete": incomplete,
                "criteria": [asdict(c) for c in criteria],
            }
        )
    return rows


def evaluate(run_dir: Path, limits: Thresholds | None = None) -> Report:
    """Evaluate one run directory against its pass criteria."""
    limits = limits or Thresholds()
    manifest = read_json(run_dir / "manifest.json") or {}
    summary = read_json(run_dir / "summary.json") or {}
    scenario = manifest.get("scenario") or {}
    checks = set(scenario.get("checks") or [])
    report = Report(manifest.get("run_id") or run_dir.name, scenario.get("name"))
    samples = read_samples(run_dir / "requests.csv")
    if not summary:
        report.criteria.append(
            Criterion("run_records", FAIL, None, None, "summary.json is missing")
        )
        return report
    if not samples:
        report.criteria.append(
            Criterion("run_records", FAIL, None, None, "requests.csv is missing")
        )
        return report

    stepped = any(phase.get("step") for phase in summary.get("phases_utc") or [])
    report.criteria.append(users_criterion(summary))
    errors = run_errors(
        summary, samples, failure_breakdown(run_dir / "locust_failures.csv"), limits
    )
    windows = measured_windows(summary)
    latency = judge_window(in_windows(samples, windows), limits)[2:]
    report.criteria.append(measurement_criterion(summary))
    if stepped:
        # A stepped run is meant to pass its limit, so its whole-run figures
        # are reported, and the steps are judged one by one.
        step_limits = STEP_LIMITS[scenario.get("step_limits", "slo")]
        report.steps = step_rows(summary, samples, step_limits)
        passed = [row for row in report.steps if row["result"] == PASS]
        failed = [row for row in report.steps if row["result"] == FAIL]
        incomplete = [row for row in report.steps if row["result"] == INCOMPLETE]
        report.capacity_users = max((row["users"] for row in passed), default=None)
        for item in [*errors, *latency]:
            item.status = INFO
        report.criteria += [*errors, *latency]
        report.criteria.append(
            Criterion(
                "steps",
                PASS if passed else FAIL,
                f"{len(passed)} passed, {len(failed)} failed"
                + (f", {len(incomplete)} incomplete" if incomplete else ""),
                None,
                f"capacity {report.capacity_users} users"
                + (f", first failed step {failed[0]['step']}" if failed else ", no step failed"),
            )
        )
    else:
        if scenario.get("judge_latency") is False:
            # 100 buyers wait for one inventory lock on purpose (up to 15 s).
            for item in latency:
                item.status = INFO
                item.detail += ", contention scenario: reported, not judged"
        report.criteria += [*errors, *latency]
    report.criteria += retry_criteria(samples)

    report.criteria += outcomes_criteria(read_json(run_dir / "outcomes.json"), "stock" in checks)
    report.criteria += async_criterion(
        read_json(run_dir / "async_reconciliation.json"), "async" in checks
    )
    if "recovery" in checks or any(
        p["phase"] == "recovery" for p in summary.get("phases_utc") or []
    ):
        report.criteria += recovery_criterion(summary, samples, limits)

    records = cluster_samples(run_dir)
    if "scale_down" in checks:
        load_end = None
        for phase in summary.get("phases_utc") or []:
            if phase.get("users"):
                load_end = parse_utc(phase["end"])
        report.criteria += scale_down_criterion(records, load_end)
    if "autoscaler" in checks:
        spike = next(
            (p for p in summary.get("phases_utc") or [] if p["phase"] == "spike"),
            None,
        )
        if spike is not None:
            report.criteria += autoscaler_reaction(records, parse_utc(spike["start"]))
        else:
            report.criteria.append(
                Criterion("autoscaler_reaction", FAIL, None, None, "the run has no spike phase")
            )
    if "drift" in checks:
        if windows:
            report.criteria += drift_criteria(samples, windows[0], records, limits)
        else:
            report.criteria.append(Criterion("soak_p95_drift", FAIL, None, None, "no window"))
    return report
