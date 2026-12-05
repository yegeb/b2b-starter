"""Component saturation, first failure and disruption windows (P8).

The pass criteria, the step judgement and the recovery check of a run are
in ``b2b_load/slo.py`` (#239). This module adds what a stress run needs on
top of them:

* ``build_rules`` names the saturation and failure signals of each
  component in the telemetry export. ``onsets`` finds when each signal
  first held, and ``first_component`` names the component that saturated
  or failed first.
* ``disruption_windows`` and ``disruption_recovery`` count the request
  errors of each action of ``disrupt.py`` and check that the errors end
  after it.

The module uses only the standard library, so the unit tests run without
Locust and Google Cloud.
"""

from __future__ import annotations

import csv
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from .slo import Sample

# Saturation and failure signals of each component.


@dataclass(frozen=True)
class Rule:
    """One signal of a component in the telemetry export.

    ``op`` is ``ge`` or ``gt`` against ``threshold``, ``increase`` for a
    counter that rises in the window, also after a fall when pods are
    replaced, or ``ratio_ge``
    for ``series / denominator >= threshold``. The signal starts when the
    condition holds for ``sustain_s`` seconds of grid timestamps in a row.
    ``kind`` is ``saturation`` (a limit is reached, requests still pass)
    or ``failure`` (requests or data fail).
    """

    component: str
    series: str
    op: str
    threshold: float
    sustain_s: int
    kind: str
    how: str
    denominator: str | None = None


def _function_rules(functions: Iterable[str]) -> list[Rule]:
    rules = []
    for key in functions:
        rules += [
            Rule("pubsub", f"{key}_backlog_messages", "gt", 0, 120, "saturation", "backlog grows"),
            Rule(
                "pubsub",
                f"{key}_oldest_unacked_s",
                "ge",
                60,
                1,
                "saturation",
                "a message waits longer than 60 s",
            ),
            Rule(
                "functions",
                f"{key}_push_errors_per_s",
                "gt",
                0,
                1,
                "failure",
                "push deliveries refused (429 or 5xx)",
            ),
            Rule(
                "functions",
                f"{key}_function_errors_per_s",
                "gt",
                0,
                1,
                "failure",
                "function requests failed",
            ),
        ]
    return rules


def build_rules(deployments: Iterable[str], functions: Iterable[str]) -> list[Rule]:
    """The rules for the Deployments and functions of ``telemetry_targets.json``."""
    rules = [
        Rule("generator", "generator_process_cpu_percent", "ge", 90, 15, "saturation", "CPU"),
        Rule("generator", "generator_vm_cpu_percent", "ge", 90, 60, "saturation", "VM CPU"),
        Rule("nodes", "node_cpu_allocatable_percent_max", "ge", 90, 60, "saturation", "node CPU"),
        Rule(
            "nodes",
            "node_memory_allocatable_percent_max",
            "ge",
            90,
            60,
            "saturation",
            "node memory",
        ),
        Rule(
            "nodes",
            "pending_pods_unschedulable",
            "gt",
            0,
            60,
            "saturation",
            "pods wait for a node",
        ),
        Rule(
            "api",
            "api_hpa_desired_replicas",
            "ratio_ge",
            1,
            30,
            "saturation",
            "the HPA wants its maximum",
            denominator="api_hpa_max_replicas",
        ),
    ]
    for key in deployments:
        rules += [
            Rule(
                key,
                f"{key}_memory_bytes_metrics_api",
                "ratio_ge",
                0.9,
                30,
                "saturation",
                "memory near the limit",
                denominator=f"{key}_memory_limit_bytes",
            ),
            Rule(key, f"{key}_pods_not_ready", "gt", 0, 30, "failure", "readiness probe fails"),
            Rule(key, f"{key}_restarts", "increase", 0, 1, "failure", "container restarts"),
            Rule(key, f"{key}_oomkilled", "increase", 0, 1, "failure", "killed out of memory"),
            Rule(key, f"{key}_pods_crashloop", "gt", 0, 1, "failure", "crash loop"),
        ]
    rules += [
        Rule("load_balancer", "lb_api_504_per_s", "gt", 0, 1, "failure", "API timeouts (504)"),
        Rule("load_balancer", "lb_api_5xx_per_s", "gt", 0, 1, "failure", "API 5xx"),
        Rule(
            "load_balancer",
            "lb_storefront_504_per_s",
            "gt",
            0,
            1,
            "failure",
            "storefront timeouts (504)",
        ),
        Rule("load_balancer", "lb_storefront_5xx_per_s", "gt", 0, 1, "failure", "storefront 5xx"),
        Rule("postgres", "postgres_vm_cpu_percent", "ge", 90, 60, "saturation", "VM CPU"),
        Rule(
            "postgres",
            "postgres_connections_percent",
            "ge",
            90,
            10,
            "saturation",
            "connections near max_connections",
        ),
        Rule("postgres", "postgres_lock_waits", "gt", 0, 15, "saturation", "lock waits"),
        Rule("postgres", "postgres_slow_queries", "gt", 0, 15, "saturation", "queries over 1 s"),
        Rule("postgres", "postgres_deadlocks_total", "increase", 0, 1, "failure", "deadlocks"),
        Rule("redis", "redis_vm_cpu_percent", "ge", 90, 60, "saturation", "VM CPU"),
        Rule("redis", "redis_cpu_percent", "ge", 90, 15, "saturation", "server CPU"),
        Rule("redis", "redis_memory_percent", "ge", 90, 10, "saturation", "memory near maxmemory"),
        Rule("redis", "redis_ping_ms", "ge", 100, 15, "saturation", "PING over 100 ms"),
        Rule(
            "redis",
            "redis_rejected_connections_total",
            "increase",
            0,
            1,
            "failure",
            "rejected connections",
        ),
        Rule(
            "nat",
            "nat_port_usage_max",
            "ratio_ge",
            0.9,
            60,
            "saturation",
            "NAT ports of a VM near its allocation",
            denominator="nat_allocated_ports_max",
        ),
        Rule(
            "nat",
            "nat_dropped_out_of_resources_per_s",
            "gt",
            0,
            1,
            "failure",
            "packets dropped for lack of NAT ports",
        ),
    ]
    return rules + _function_rules(functions)


def read_telemetry(path: Path) -> dict[str, list[tuple[int, float | None]]]:
    """The rows of ``telemetry.csv`` by series: (timestamp, value or None for a gap)."""
    series: dict[str, list[tuple[int, float | None]]] = {}
    with path.open(newline="") as handle:
        for row in csv.DictReader(handle):
            value = float(row["value"]) if row["value"] != "" else None
            series.setdefault(row["series"], []).append((int(row["timestamp"]), value))
    for rows in series.values():
        rows.sort()
    return series


def grid_interval(telemetry: dict, reported: float | None = None) -> float:
    """The step of the telemetry grid in seconds.

    The export records it in ``telemetry_report.json``. Without the report,
    the smallest step between two rows of a series gives it.
    """
    if reported:
        return float(reported)
    steps = [
        b - a
        for rows in telemetry.values()
        for (a, _), (b, _) in zip(rows, rows[1:], strict=False)
        if b > a
    ]
    return float(min(steps)) if steps else 1.0


def _increases(rows):
    """Turn a counter into its increase since the first value.

    The sum of the counters of a Deployment falls when a pod with past
    restarts goes away (a rollout, a deletion, a scale-down). A fall starts
    a new base, so a restart after it still counts: 2, 0, 1 is an increase
    of 1. A gap keeps its place and does not break the sum.
    """
    total, previous, result = 0.0, None, []
    for ts, value in rows:
        if value is None:
            result.append((ts, None))
            continue
        if previous is not None and value > previous:
            total += value - previous
        previous = value
        result.append((ts, total))
    return result


def _condition(rule: Rule, denominators):
    """Return a function that tells whether the rule holds at a timestamp."""

    def holds(ts: int, value: float | None) -> bool:
        if value is None:
            return False
        if rule.op == "ge":
            return value >= rule.threshold
        if rule.op == "gt":
            return value > rule.threshold
        if rule.op == "increase":
            # The rows are the increase since the start (_increases).
            return value > rule.threshold
        if rule.op == "ratio_ge":
            denominator = denominators.get(ts)
            return bool(denominator) and value / denominator >= rule.threshold
        raise ValueError(f"Unknown rule operator {rule.op!r}.")

    return holds


def onset(rule: Rule, telemetry: dict, interval: int = 1) -> dict | None:
    """When the rule first held for ``sustain_s`` seconds, or None.

    A gap breaks a run of grid timestamps. The result gives the start of
    the run, the value there, the peak value while the rule held and the
    seconds that it held in the whole window.
    """
    rows = telemetry.get(rule.series)
    if not rows:
        return None
    denominators = {}
    if rule.denominator:
        denominators = {ts: v for ts, v in telemetry.get(rule.denominator, []) if v is not None}
    if rule.op == "increase":
        rows = _increases(rows)
    holds = _condition(rule, denominators)
    run_start = None
    first = None
    held = 0
    peak = None
    for ts, value in rows:
        if holds(ts, value):
            held += interval
            peak = value if peak is None else max(peak, value)
            if run_start is None:
                run_start = ts
            if first is None and ts - run_start + interval >= rule.sustain_s:
                first = run_start
        else:
            run_start = None
    if first is None:
        return None
    start_value = dict(rows)[first]
    return {
        "component": rule.component,
        "series": rule.series,
        "kind": rule.kind,
        "how": rule.how,
        "onset_ts": first,
        "value": start_value,
        "peak": peak,
        "held_s": held,
    }


def onsets(rules: Iterable[Rule], telemetry: dict, interval: int = 1) -> tuple[list, list]:
    """The onsets of all rules in time order, and the rules without a series."""
    found, unobserved = [], []
    for rule in rules:
        if rule.series not in telemetry or all(v is None for _, v in telemetry[rule.series]):
            unobserved.append(f"{rule.component}: {rule.series}")
            continue
        result = onset(rule, telemetry, interval)
        if result is not None:
            found.append(result)
    found.sort(key=lambda o: (o["onset_ts"], o["kind"] != "failure", o["component"]))
    return found, unobserved


def first_component(found: list[dict]) -> dict:
    """The first component to saturate and the first to fail.

    The generator is not part of the system under test. When it saturated
    first, the run measured the generator, and the result says so.
    """
    system = [o for o in found if o["component"] != "generator"]
    saturation = next((o for o in system if o["kind"] == "saturation"), None)
    failure = next((o for o in system if o["kind"] == "failure"), None)
    generator = next((o for o in found if o["component"] == "generator"), None)
    first = min(
        (o for o in (saturation, failure) if o is not None),
        key=lambda o: o["onset_ts"],
        default=None,
    )
    generator_first = generator is not None and (
        first is None or generator["onset_ts"] <= first["onset_ts"]
    )
    return {
        "first": first,
        "first_saturation": saturation,
        "first_failure": failure,
        "generator_saturated_first": generator_first,
    }


def _requests(samples: Iterable[Sample]) -> list[tuple[float, bool]]:
    """The end time and the result of each HTTP request. Journeys do not count."""
    return sorted((s.ts, s.ok) for s in samples if s.kind != "JOURNEY")


def disruption_windows(
    samples: list[Sample], actions: list[dict], grace_s: float = 60
) -> list[dict]:
    """The requests and failures in the window of each disruption.

    A window starts when the action starts and ends ``grace_s`` seconds
    after the action ended (the driver's record of a rollout or a drain
    ends when the workload is ready again). An action that has not ended
    keeps its window open to the last sample.
    """
    requests = _requests(samples)
    last = requests[-1][0] if requests else 0.0
    result = []
    for action in actions:
        start = action["start_ts"]
        end = (action.get("end_ts") or last) + grace_s
        window = [ok for ts, ok in requests if start <= ts < end]
        failures = sum(1 for ok in window if not ok)
        result.append(
            {
                "action": action["action"],
                "target": action.get("target"),
                "start_ts": start,
                "end_ts": action.get("end_ts"),
                "window_s": round(end - start, 1),
                "requests": len(window),
                "failures": failures,
                "error_percent": round(100 * failures / len(window), 3) if window else None,
                "dry_run": action.get("dry_run", False),
            }
        )
    return result


def disruption_recovery(
    samples: list[Sample],
    actions: list[dict],
    test_start: float,
    test_end: float,
    deadline_s: float,
    grace_s: float = 60,
) -> list[dict]:
    """Do the errors end within ``deadline_s`` after each action ends?

    An action passes when it ran during the load, requests ran in its
    window (its start to ``grace_s`` after its end), no request failed from
    ``deadline_s`` after its end to the start of the next action (or the
    end of the run), and requests ran in that time. The result gives the
    seconds from the end of the action to its last failed request.
    """
    requests = _requests(samples)
    result = []
    for index, action in enumerate(actions):
        following = actions[index + 1]["start_ts"] if index + 1 < len(actions) else test_end
        end = action.get("end_ts")
        entry: dict = {"action": action["action"], "target": action.get("target")}
        if end is None or action.get("result") != "ok":
            entry.update(
                passed=False,
                reason=f"the action did not finish ({action.get('result')}): {action.get('error')}",
            )
            result.append(entry)
            continue
        if not test_start <= action["start_ts"] < test_end:
            entry.update(
                passed=False,
                reason="the action ran outside the load test: start the driver with the load",
            )
            result.append(entry)
            continue
        hit = sum(1 for ts, _ in requests if action["start_ts"] <= ts < end + grace_s)
        if not hit:
            entry.update(
                passed=False, reason="no request ran in the window of the action, so it hit no load"
            )
            result.append(entry)
            continue
        if following - end <= deadline_s:
            entry.update(
                passed=False,
                reason=f"less than {deadline_s:g} s between the end of the action and the next "
                "action or the end of the run, so the recovery cannot be checked",
            )
            result.append(entry)
            continue
        window = [(ts, ok) for ts, ok in requests if end <= ts < following]
        failed = [ts for ts, ok in window if not ok]
        after = [(ts, ok) for ts, ok in window if ts >= end + deadline_s]
        late = sum(1 for _, ok in after if not ok)
        entry.update(
            deadline_s=deadline_s,
            requests=len(window),
            failures=len(failed),
            last_failure_after_s=round(max(failed) - end, 1) if failed else None,
            requests_after_deadline=len(after),
            failures_after_deadline=late,
            passed=bool(after) and not late,
        )
        result.append(entry)
    return result
