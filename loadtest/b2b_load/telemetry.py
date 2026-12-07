"""Series assembly of the P6 telemetry export.

Each source gives observations: a value and the time interval that the
value describes. The export samples every series on one grid of UTC
timestamps at the Locust sampling interval. A grid timestamp that no
observation covers is a gap: the export writes no value and marks the row.

The module uses only the standard library, so the unit tests run without
Locust and without Google Cloud.
"""

from __future__ import annotations

import bisect
import csv
import math
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

OK = "ok"
GAP = "gap"
# A period without a point of a source that writes no point for zero.
NO_POINT_ZERO = "no_point_zero"

# A cluster sample describes the instant of its request. The observation
# starts just before that instant, so the grid timestamp of the sample
# itself is covered.
_INSTANT = 1e-6

_RFC3339 = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$")


class TelemetryError(ValueError):
    """An input of the export is not valid."""


def parse_utc(text: str) -> float:
    """Parse an RFC 3339 timestamp, with up to nine fraction digits, to Unix seconds."""
    match = _RFC3339.match(text.strip())
    if not match:
        raise TelemetryError(f"Not an RFC 3339 timestamp: {text!r}.")
    whole, fraction, zone = match.groups()
    zone = "+00:00" if zone == "Z" else zone
    seconds = datetime.fromisoformat(whole + zone).timestamp()
    if fraction:
        seconds += int(fraction) / 10 ** len(fraction)
    return seconds


def format_utc(ts: float) -> str:
    """Format Unix seconds as UTC with millisecond precision."""
    return datetime.fromtimestamp(ts, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@dataclass(frozen=True)
class Observation:
    """A value that describes the interval ``start < t <= end``.

    ``source_ts`` is the time that the source gives for the value: the end
    of a Cloud Monitoring alignment period, or the time of a cluster sample.
    """

    start: float
    end: float
    value: float
    source_ts: float


def window_observation(end: float, period: float, value: float) -> Observation:
    """An aligned Cloud Monitoring point: the value of the period that ends at ``end``."""
    return Observation(end - period, end, value, end)


def instant_observation(ts: float, max_age: float, value: float) -> Observation:
    """A sampled value that stays valid for ``max_age`` seconds after its sample."""
    return Observation(ts - _INSTANT, ts + max_age, value, ts)


@dataclass
class Series:
    """One telemetry series and the observations of its source."""

    name: str
    unit: str
    source: str
    observations: list[Observation] = field(default_factory=list)
    # The longest time that one observation covers, used for the edge checks.
    resolution_s: float = 0.0
    # The value of a grid timestamp that no observation covers, when the
    # source writes no point for that value. None makes it a gap.
    absent_value: float | None = None
    # The node, pod, instance or database client of a per-entity series.
    # A per-entity series goes to telemetry_entities.csv, not to telemetry.csv.
    entity: str | None = None
    # Facts about the entity, for example the node of a pod.
    attributes: dict = field(default_factory=dict)


def grid(start: float, end: float, interval: int) -> list[int]:
    """Grid timestamps in whole Unix seconds from ``start`` to ``end``.

    Locust writes its history rows with whole Unix seconds, so the grid
    starts at the whole second of the window start.
    """
    if interval < 1:
        raise TelemetryError("The sampling interval must be at least 1 second.")
    if end < start:
        raise TelemetryError("The window ends before it starts.")
    first = math.floor(start)
    return list(range(first, math.floor(end) + 1, interval))


def sample(series: Series, ticks: Iterable[int]) -> list[tuple[int, float | None, float | None]]:
    """Sample a series at each grid timestamp.

    For each timestamp, the export uses the latest observation that starts
    before it. If that observation ended before the timestamp, the row is a
    gap. Return ``(timestamp, value, source_ts)`` rows. A gap has the value
    ``None``. A series with ``absent_value`` gives that value with the
    source time ``None`` instead of a gap.
    """
    observations = sorted(series.observations, key=lambda o: (o.start, o.source_ts))
    starts = [o.start for o in observations]
    rows = []
    for tick in ticks:
        index = bisect.bisect_left(starts, tick) - 1
        if index >= 0 and tick <= observations[index].end:
            chosen = observations[index]
            rows.append((tick, chosen.value, chosen.source_ts))
        else:
            rows.append((tick, series.absent_value, None))
    return rows


def row_status(value: float | None, source_ts: float | None) -> str:
    if value is None:
        return GAP
    return OK if source_ts is not None else NO_POINT_ZERO


def gaps(rows: list[tuple[int, float | None, float | None]], interval: int) -> list[dict]:
    """Contiguous runs of gap rows, as ``start``, ``end`` and duration in seconds."""
    runs = []
    current = None
    for tick, value, _ in rows:
        if value is None:
            if current is None:
                current = [tick, tick]
            else:
                current[1] = tick
        elif current is not None:
            runs.append(current)
            current = None
    if current is not None:
        runs.append(current)
    return [
        {
            "start_utc": format_utc(start),
            "end_utc": format_utc(end),
            "seconds": end - start + interval,
        }
        for start, end in runs
    ]


def coverage(series: Series, rows, interval: int) -> dict:
    """Coverage of the window by one series.

    The series covers the window when it has a value at the first and the
    last grid timestamp. ``gap_seconds`` counts the grid time without a
    value.
    """
    total = len(rows)
    present = [row for row in rows if row[1] is not None and row[2] is not None]
    zeros = sum(1 for row in rows if row[1] is not None and row[2] is None)
    # The lag is the grid timestamp minus the time of the source value. A
    # Monitoring point ends after the timestamps it covers, so its lag is
    # negative. A sample comes before the timestamps that it covers.
    lags = [tick - source_ts for tick, _, source_ts in present]
    return {
        "series": series.name,
        "unit": series.unit,
        "source": series.source,
        "resolution_s": series.resolution_s,
        "samples": len(present),
        "grid_points": total,
        "coverage_percent": round(100 * len(present) / total, 1) if total else 0.0,
        "no_point_zero_seconds": zeros * interval,
        "covers_window_start": bool(rows) and rows[0][1] is not None,
        "covers_window_end": bool(rows) and rows[-1][1] is not None,
        "gap_seconds": (total - len(present) - zeros) * interval,
        "gaps": gaps(rows, interval),
        "lag_s": [round(min(lags), 3), round(max(lags), 3)] if lags else None,
        "lag_within_resolution": all(abs(lag) <= series.resolution_s for lag in lags),
    }


def check_alignment(history_ts: list[int], ticks: list[int], interval: int) -> dict:
    """Check the grid against the timestamps of the Locust history.

    Every history timestamp must be within one interval of a grid
    timestamp, and the history must start and end within one interval of
    the grid.
    """
    if not history_ts:
        return {"passed": False, "reason": "The Locust history has no rows."}
    if not ticks:
        return {"passed": False, "reason": "The window has no grid timestamps."}
    history = sorted(set(history_ts))
    worst = 0
    for ts in history:
        index = bisect.bisect_left(ticks, ts)
        nearby = [ticks[i] for i in (index - 1, index) if 0 <= i < len(ticks)]
        worst = max(worst, min(abs(ts - tick) for tick in nearby))
    start_offset = history[0] - ticks[0]
    end_offset = history[-1] - ticks[-1]
    steps = [b - a for a, b in zip(history, history[1:], strict=False)]
    result = {
        "history_rows": len(history),
        "history_first_utc": format_utc(history[0]),
        "history_last_utc": format_utc(history[-1]),
        "max_offset_s": worst,
        "start_offset_s": start_offset,
        "end_offset_s": end_offset,
        "longest_history_step_s": max(steps) if steps else 0,
    }
    result["passed"] = (
        worst <= interval and abs(start_offset) <= interval and abs(end_offset) <= interval
    )
    return result


# Locust run records


def read_locust_history(path: Path) -> list[dict]:
    """The ``Aggregated`` rows of ``locust_stats_history.csv``: one row each second."""
    rows = []
    with path.open(newline="") as handle:
        for row in csv.DictReader(handle):
            if row.get("Name") == "Aggregated":
                rows.append(
                    {
                        "ts": int(row["Timestamp"]),
                        "users": float(row["User Count"]),
                        "rps": float(row["Requests/s"]),
                        "failures_per_s": float(row["Failures/s"]),
                    }
                )
    return rows


def locust_series(history: list[dict], interval: int) -> list[Series]:
    """User count, requests and failures per second from the Locust history.

    Each history row describes its whole second, so it stays valid for one
    sampling interval.
    """
    columns = (
        ("locust_users", "count", "users"),
        ("locust_requests_per_s", "1/s", "rps"),
        ("locust_failures_per_s", "1/s", "failures_per_s"),
    )
    result = []
    for name, unit, key in columns:
        series = Series(name, unit, "locust_stats_history.csv", resolution_s=interval)
        series.observations = [instant_observation(r["ts"], interval, r[key]) for r in history]
        result.append(series)
    return result


def generator_series(path: Path, period_s: float) -> list[Series]:
    """Generator CPU from ``generator_cpu.csv``, which ``locustfile.py`` writes every 5 s.

    Each row gives the mean CPU use of the period that ends at its timestamp.
    """
    process = Series("generator_process_cpu_percent", "percent", path.name, resolution_s=period_s)
    host = Series("generator_host_cpu_percent", "percent", path.name, resolution_s=period_s)
    with path.open(newline="") as handle:
        for row in csv.DictReader(handle):
            ts = float(row["timestamp"])
            process.observations.append(
                window_observation(ts, period_s, float(row["process_cpu_percent"]))
            )
            host.observations.append(
                window_observation(ts, period_s, float(row["host_cpu_percent"]))
            )
    return [process, host]


# Cluster API samples

_QUANTITY = re.compile(r"^([0-9.]+(?:[eE][+-]?[0-9]+)?)([a-zA-Z]*)$")
_QUANTITY_SUFFIX = {
    "": 1,
    "n": 1e-9,
    "u": 1e-6,
    "m": 1e-3,
    "k": 1e3,
    "M": 1e6,
    "G": 1e9,
    "T": 1e12,
    "Ki": 2**10,
    "Mi": 2**20,
    "Gi": 2**30,
    "Ti": 2**40,
}


def parse_quantity(text: str) -> float:
    """Parse a Kubernetes resource quantity such as ``250m`` or ``128Mi``."""
    match = _QUANTITY.match(str(text).strip())
    if not match or match.group(2) not in _QUANTITY_SUFFIX:
        raise TelemetryError(f"Not a Kubernetes quantity: {text!r}.")
    return float(match.group(1)) * _QUANTITY_SUFFIX[match.group(2)]


# Kubernetes builds the pod template hash and the pod name suffix from this
# alphabet, which has no vowels. So the pod of a Job named "api-migrate" does
# not match the pods of the Deployment "api".
_POD_ID = "[bcdfghjklmnpqrstvwxz2456789]"


def deployment_pod_regex(deployment: str) -> str:
    """The pod names of a Deployment, ``<name>-<template hash>-<suffix>``.

    The pattern works in Python and in RE2, so the Cloud Monitoring filters
    and the cluster samples select the same pods.
    """
    if not re.fullmatch(r"[a-z0-9]([a-z0-9.-]*[a-z0-9])?", deployment):
        raise TelemetryError(f"Not a Kubernetes object name: {deployment!r}.")
    # A bracket keeps the dot literal without a backslash, which a filter string would need escaped.
    literal = deployment.replace(".", "[.]")
    return f"{literal}-{_POD_ID}{{1,10}}-{_POD_ID}{{5}}"


def pod_deployment(pod_name: str) -> str | None:
    """The Deployment of a pod named ``<name>-<template hash>-<suffix>``, else ``None``.

    The pods of ``api-headroom`` (#69) belong to that Deployment, not to ``api``.
    """
    match = re.fullmatch(f"([a-z0-9][a-z0-9.-]*)-{_POD_ID}{{1,10}}-{_POD_ID}{{5}}", pod_name)
    return match.group(1) if match else None


def deployment_of(pod_name: str, deployments: dict[str, str]) -> str | None:
    """The key of the Deployment that owns a pod, by the pod name."""
    for key, name in deployments.items():
        if re.fullmatch(deployment_pod_regex(name), pod_name):
            return key
    return None


def _condition(conditions: list[dict], kind: str) -> str | None:
    for condition in conditions or []:
        if condition.get("type") == kind:
            return condition.get("status")
    return None


_DURATION_PART = re.compile(r"([0-9.]+)(h|ms|m|s|us|µs|ns)")
_DURATION_UNIT = {"h": 3600, "m": 60, "s": 1, "ms": 1e-3, "us": 1e-6, "µs": 1e-6, "ns": 1e-9}


def parse_duration(text: str) -> float:
    """Parse a Go duration such as ``15s``, ``15.071s`` or ``1m0s`` to seconds."""
    parts = _DURATION_PART.findall(text)
    if not parts or "".join(n + u for n, u in parts) != text:
        raise TelemetryError(f"Not a duration: {text!r}.")
    return sum(float(number) * _DURATION_UNIT[unit] for number, unit in parts)


def _node_facts(node: dict) -> dict:
    """The machine type, the allocatable CPU and memory and the state of one node."""
    labels = node.get("metadata", {}).get("labels") or {}
    status = node.get("status", {})
    allocatable = status.get("allocatable") or {}
    return {
        "machine_type": labels.get("node.kubernetes.io/instance-type"),
        "zone": labels.get("topology.kubernetes.io/zone"),
        "allocatable_cpu_cores": (
            parse_quantity(allocatable["cpu"]) if "cpu" in allocatable else None
        ),
        "allocatable_memory_bytes": (
            parse_quantity(allocatable["memory"]) if "memory" in allocatable else None
        ),
        "ready": _condition(status.get("conditions"), "Ready") == "True",
        "unschedulable": bool(node.get("spec", {}).get("unschedulable")),
    }


def _summarize_placement(pods: dict, deployments: dict[str, str]) -> dict:
    """The node and the address of each pod of the namespace.

    The export maps a PostgreSQL client address to its pod with these
    addresses, and the balance report counts the pods of each node. A pod
    that has ended or that is being deleted is left out. ``deployment`` is
    the key of a Deployment of the targets, else the Deployment that the pod
    name gives, such as ``api-headroom``.
    """
    placement = {}
    for pod in pods.get("items", []):
        if pod.get("kind", "Pod") != "Pod":
            continue
        metadata = pod["metadata"]
        status = pod.get("status", {})
        if metadata.get("deletionTimestamp") or status.get("phase") in ("Succeeded", "Failed"):
            continue
        name = metadata["name"]
        deployment = deployment_of(name, deployments) or pod_deployment(name)
        placement[name] = {
            "deployment": deployment,
            "node": pod.get("spec", {}).get("nodeName"),
            "ip": status.get("podIP"),
            "phase": status.get("phase"),
            "ready": _condition(status.get("conditions"), "Ready") == "True",
            "priority": pod.get("spec", {}).get("priority") or 0,
        }
        if deployment == "api":
            conditions = {
                condition.get("type"): condition.get("lastTransitionTime")
                for condition in status.get("conditions") or []
                if condition.get("status") == "True"
            }
            lifecycle = {
                key: value
                for key, value in {
                    "uid": metadata.get("uid"),
                    "created": metadata.get("creationTimestamp"),
                    "scheduled": conditions.get("PodScheduled"),
                    "ready": conditions.get("Ready"),
                }.items()
                if value
            }
            if lifecycle:
                placement[name]["lifecycle"] = lifecycle
    return placement


def _summarize_objects(objects: dict, deployments: dict[str, str], hpa: str) -> dict:
    summary: dict = {}
    items = objects.get("items", [])
    nodes = [i for i in items if i.get("kind") == "Node"]
    summary["nodes"] = {
        "count": len(nodes),
        "ready": sum(
            1 for n in nodes if _condition(n.get("status", {}).get("conditions"), "Ready") == "True"
        ),
        "by_name": {n["metadata"]["name"]: _node_facts(n) for n in nodes},
    }
    by_name = {d["metadata"]["name"]: d for d in items if d.get("kind") == "Deployment"}
    summary["deployments"] = {}
    for key, name in deployments.items():
        item = by_name.get(name)
        if item is None:
            continue
        status = item.get("status", {})
        summary["deployments"][key] = {
            "spec": item.get("spec", {}).get("replicas", 0),
            "ready": status.get("readyReplicas", 0),
            "available": status.get("availableReplicas", 0),
            "updated": status.get("updatedReplicas", 0),
        }
    for item in items:
        if item.get("kind") == "HorizontalPodAutoscaler" and item["metadata"]["name"] == hpa:
            status = item.get("status", {})
            cpu = None
            for metric in status.get("currentMetrics") or []:
                resource = metric.get("resource") or {}
                if resource.get("name") == "cpu":
                    cpu = resource.get("current", {}).get("averageUtilization")
            summary["hpa"] = {
                "desired": status.get("desiredReplicas"),
                "current": status.get("currentReplicas"),
                "min": item.get("spec", {}).get("minReplicas"),
                "max": item.get("spec", {}).get("maxReplicas"),
                "cpu_utilization_percent": cpu,
                "able_to_scale": _condition(status.get("conditions"), "AbleToScale"),
                "scaling_active": _condition(status.get("conditions"), "ScalingActive"),
                "scaling_limited": _condition(status.get("conditions"), "ScalingLimited"),
            }
    return summary


def _summarize_pending(pending: dict, deployments: dict[str, str], namespace: str) -> dict:
    """Count Pending pods, split into unschedulable pods and pods that are starting.

    A pod is unschedulable when its ``PodScheduled`` condition is ``False``:
    no node has room for it. A Pending pod that has a node pulls its image or
    creates its containers.

    A pod with a negative priority is a placeholder that keeps room for other
    pods, as of ``api-headroom`` (#69). An API pod that needs the room evicts
    it, and at the node limit it waits without a node for the whole run. It
    is counted apart, so it is not taken for a workload that waits for a node.
    """
    counts = {"total": 0, "unschedulable": 0, "starting": 0, "placeholders": 0}
    by_deployment = {key: 0 for key in deployments}
    unschedulable_by_deployment = {key: 0 for key in deployments}
    for pod in pending.get("items", []):
        if pod.get("status", {}).get("phase") != "Pending":
            continue
        if (pod.get("spec", {}).get("priority") or 0) < 0:
            counts["placeholders"] += 1
            continue
        unschedulable = _condition(pod["status"].get("conditions"), "PodScheduled") == "False"
        counts["total"] += 1
        counts["unschedulable" if unschedulable else "starting"] += 1
        if pod["metadata"].get("namespace") != namespace:
            continue
        key = deployment_of(pod["metadata"]["name"], deployments)
        if key is not None:
            by_deployment[key] += 1
            unschedulable_by_deployment[key] += unschedulable
    return {
        **counts,
        "by_deployment": by_deployment,
        "unschedulable_by_deployment": unschedulable_by_deployment,
    }


def _summarize_usage(usage: dict, deployments: dict[str, str]) -> dict:
    per_deployment: dict[str, dict] = {}
    for pod in usage.get("items", []):
        key = deployment_of(pod["metadata"]["name"], deployments)
        if key is None:
            continue
        entry = per_deployment.setdefault(
            key,
            {"cpu_cores": 0.0, "memory_bytes": 0.0, "pods": 0, "ts": 0.0, "window_s": 0.0},
        )
        entry["pods"] += 1
        entry["ts"] = max(entry["ts"], parse_utc(pod["timestamp"]))
        entry["window_s"] = max(entry["window_s"], parse_duration(pod["window"]))
        for container in pod.get("containers", []):
            entry["cpu_cores"] += parse_quantity(container["usage"]["cpu"])
            entry["memory_bytes"] += parse_quantity(container["usage"]["memory"])
    return per_deployment


def _summarize_pods(pods: dict, deployments: dict[str, str]) -> dict:
    """The health of the pods of each Deployment (P8).

    ``restarts`` adds the restart counts of the containers, and
    ``oomkilled`` counts the containers whose last run ended out of memory.
    A running pod whose containers have all started (passed their startup
    probe) but that is not Ready counts as not ready: its readiness probe
    fails. A Pending pod or a pod that is still starting does not count;
    the pending series and the ready replicas show those. A container that
    waits in ``CrashLoopBackOff`` makes its pod a crash loop.
    The limits and requests add up over the pods that are not terminating.
    ``by_pod`` keeps the restart and out-of-memory counts of each pod by its
    UID, so the series can count a restart also when another pod with
    restarts goes away in the same sample (pod_events).
    """
    result: dict[str, dict] = {
        key: {
            "pods": 0,
            "not_ready": 0,
            "crashloop": 0,
            "restarts": 0,
            "oomkilled": 0,
            "memory_limit_bytes": 0.0,
            "cpu_request_cores": 0.0,
            "by_pod": {},
        }
        for key in deployments
    }
    for pod in pods.get("items", []):
        key = deployment_of(pod["metadata"]["name"], deployments)
        if key is None:
            continue
        entry = result[key]
        status = pod.get("status", {})
        containers = status.get("containerStatuses") or []
        restarts = sum(c.get("restartCount", 0) for c in containers)
        oomkilled = sum(
            1
            for c in containers
            if (c.get("lastState", {}).get("terminated") or {}).get("reason") == "OOMKilled"
        )
        entry["restarts"] += restarts
        entry["oomkilled"] += oomkilled
        uid = pod["metadata"].get("uid") or pod["metadata"]["name"]
        entry["by_pod"][uid] = [restarts, oomkilled]
        if pod["metadata"].get("deletionTimestamp") or status.get("phase") in (
            "Succeeded",
            "Failed",
        ):
            continue
        entry["pods"] += 1
        started = bool(containers) and all(c.get("started") for c in containers)
        if (
            status.get("phase") == "Running"
            and started
            and _condition(status.get("conditions"), "Ready") != "True"
        ):
            entry["not_ready"] += 1
        if any(
            (c.get("state", {}).get("waiting") or {}).get("reason") == "CrashLoopBackOff"
            for c in containers
        ):
            entry["crashloop"] += 1
        for container in pod.get("spec", {}).get("containers", []):
            resources = container.get("resources", {})
            memory = (resources.get("limits") or {}).get("memory")
            cpu = (resources.get("requests") or {}).get("cpu")
            entry["memory_limit_bytes"] += parse_quantity(memory) if memory else 0.0
            entry["cpu_request_cores"] += parse_quantity(cpu) if cpu else 0.0
    return result


def summarize_cluster(
    objects: dict | None,
    pending: dict | None,
    usage: dict | None,
    deployments: dict[str, str],
    hpa: str,
    namespace: str,
    errors: dict[str, str] | None = None,
    pods: dict | None = None,
) -> dict:
    """Summarize one cluster sample.

    ``objects`` is ``kubectl get nodes,hpa,deployments -o json`` for the
    application namespace, ``pending`` is the Pending pods of all
    namespaces, ``usage`` is the metrics API pod list of the namespace and
    ``pods`` is the pod list of the namespace.
    A source that failed is ``None``. Its fields stay out of the summary,
    so the export marks them as gaps.

    An answer in an unexpected form also leaves its fields out. The reason
    goes into ``errors`` under the source name, and the other sources still
    give their fields.

    The usage of a Deployment keeps the time and the window of its newest
    pod measurement. A Deployment without pod measurements has no usage
    entry, so the export marks a gap instead of an idle Deployment.
    """
    summary: dict = {}
    parts = (
        ("objects", objects, lambda: _summarize_objects(objects, deployments, hpa)),
        (
            "pending",
            pending,
            lambda: {"pending": _summarize_pending(pending, deployments, namespace)},
        ),
        ("usage", usage, lambda: {"usage": _summarize_usage(usage, deployments)}),
        (
            "pods",
            pods,
            lambda: {
                "pods": _summarize_pods(pods, deployments),
                "placement": _summarize_placement(pods, deployments),
            },
        ),
    )
    for name, answer, summarize in parts:
        if answer is None:
            continue
        try:
            summary.update(summarize())
        except (KeyError, TypeError, ValueError, AttributeError) as error:
            if errors is not None:
                errors[name] = f"unexpected answer: {type(error).__name__}: {error}"[:300]
    return summary


def pod_events(samples: list[dict], deployments: dict[str, str]) -> list[dict]:
    """The restarts and out-of-memory kills of each Deployment since the start.

    The sums of the counters fall when a pod with past restarts goes away,
    and a restart of another pod in the same sample can hide in the sum.
    So each pod counts on its own: the rises of its counters, and for a pod
    that appears after the first sample, its counts when it appears. The
    pods of the first sample give the base. A sample without ``by_pod``
    (an older sampler) falls back to the rises of the sums.
    Return, for each sample, ``{key: {"restarts": n, "oomkilled": n}}``.
    """
    last: dict[str, dict] = {key: {} for key in deployments}
    sums: dict[str, list | None] = {key: None for key in deployments}
    totals = {key: [0, 0] for key in deployments}
    seen_first = {key: False for key in deployments}
    result = []
    for record in samples:
        pods = (record.get("summary") or {}).get("pods")
        events = {}
        for key in deployments:
            entry = (pods or {}).get(key) if isinstance(pods, dict) else None
            if not isinstance(entry, dict):
                continue
            by_pod = entry.get("by_pod")
            if isinstance(by_pod, dict):
                for uid, counts in by_pod.items():
                    previous = last[key].get(uid)
                    if previous is None:
                        base = counts if not seen_first[key] else [0, 0]
                    else:
                        base = previous
                    for i in range(2):
                        totals[key][i] += max(0, counts[i] - base[i])
                    last[key][uid] = counts
            else:
                current = [entry.get("restarts", 0), entry.get("oomkilled", 0)]
                if sums[key] is not None:
                    for i in range(2):
                        totals[key][i] += max(0, current[i] - sums[key][i])
                sums[key] = current
            seen_first[key] = True
            events[key] = {"restarts": totals[key][0], "oomkilled": totals[key][1]}
        result.append(events)
    return result


def address_resolver(samples: list[dict]):
    """A function that names the pod of an address at a time.

    It reads the pod addresses of the cluster samples (``placement``). An
    address that several pods had in turn names the pod that had it at
    that time, else the pod that had it nearest to that time. An unknown
    address names itself. The function returns the name and the
    attributes of the pod: its Deployment and its node.
    """
    spans: dict[str, list[list]] = {}
    for record in samples:
        placement = (record.get("summary") or {}).get("placement")
        if not isinstance(placement, dict):
            continue
        for pod, facts in placement.items():
            address = facts.get("ip")
            if not address:
                continue
            entries = spans.setdefault(address, [])
            if entries and entries[-1][2] == pod:
                entries[-1][1] = record["ts"]
                entries[-1][3] = facts
            else:
                entries.append([record["ts"], record["ts"], pod, facts])

    def distance(entry: list, ts: float) -> float:
        return 0.0 if entry[0] <= ts <= entry[1] else min(abs(ts - entry[0]), abs(ts - entry[1]))

    def resolve(address: str, ts: float) -> tuple[str, dict]:
        entries = spans.get(address)
        if not entries:
            return address, {}
        best = min(entries, key=lambda entry: distance(entry, ts))
        facts = best[3]
        return best[2], {key: facts[key] for key in ("deployment", "node") if facts.get(key)}

    return resolve


def cluster_nodes(samples: list[dict]) -> dict[str, dict]:
    """The nodes of the cluster samples: the facts of each node and when the samples saw it."""
    nodes: dict[str, dict] = {}
    for record in samples:
        by_name = ((record.get("summary") or {}).get("nodes") or {}).get("by_name")
        if not isinstance(by_name, dict):
            continue
        for name, facts in by_name.items():
            entry = nodes.setdefault(name, {"first_utc": record.get("utc")})
            entry.update(facts)
            entry["last_utc"] = record.get("utc")
    return {name: nodes[name] for name in sorted(nodes)}


def cluster_series(
    samples: list[dict], deployments: dict[str, str], max_age: float
) -> list[Series]:
    """Series from the cluster sampler records.

    A status value stays valid for ``max_age`` seconds after its request.
    A metrics API value covers its measurement window and stays valid for
    ``max_age`` seconds after the window ends. A repeated measurement does
    not renew it. A failed source leaves no value, so the series has a gap
    once the last value is older than that.
    """
    paths: list[tuple[str, str, tuple]] = [
        ("api_hpa_desired_replicas", "count", ("hpa", "desired")),
        ("api_hpa_current_replicas", "count", ("hpa", "current")),
        ("api_hpa_cpu_utilization_percent", "percent", ("hpa", "cpu_utilization_percent")),
        ("api_hpa_max_replicas", "count", ("hpa", "max")),
        ("cluster_nodes", "count", ("nodes", "count")),
        ("cluster_nodes_ready", "count", ("nodes", "ready")),
        ("pending_pods", "count", ("pending", "total")),
        ("pending_pods_unschedulable", "count", ("pending", "unschedulable")),
        ("pending_pods_starting", "count", ("pending", "starting")),
        ("pending_placeholder_pods", "count", ("pending", "placeholders")),
    ]
    for key in deployments:
        paths += [
            (f"{key}_replicas_spec", "count", ("deployments", key, "spec")),
            (f"{key}_replicas_ready", "count", ("deployments", key, "ready")),
            (f"{key}_pods_pending", "count", ("pending", "by_deployment", key)),
            (
                f"{key}_pods_unschedulable",
                "count",
                ("pending", "unschedulable_by_deployment", key),
            ),
            (f"{key}_cpu_cores_metrics_api", "cores", ("usage", key, "cpu_cores")),
            (f"{key}_memory_bytes_metrics_api", "bytes", ("usage", key, "memory_bytes")),
            (f"{key}_pods_not_ready", "count", ("pods", key, "not_ready")),
            (f"{key}_pods_crashloop", "count", ("pods", key, "crashloop")),
            # The restarts and kills since the start of the samples (pod_events).
            (f"{key}_restarts", "count", ("pod_events", key, "restarts")),
            (f"{key}_oomkilled", "count", ("pod_events", key, "oomkilled")),
            (f"{key}_memory_limit_bytes", "bytes", ("pods", key, "memory_limit_bytes")),
            (f"{key}_cpu_request_cores", "cores", ("pods", key, "cpu_request_cores")),
        ]
    samples = [
        {**record, "summary": {**(record.get("summary") or {}), "pod_events": events}}
        for record, events in zip(samples, pod_events(samples, deployments), strict=True)
    ]
    result = []
    for name, unit, path in paths:
        series = Series(name, unit, "cluster_samples.jsonl", resolution_s=max_age)
        observations = set()
        for record in samples:
            value = record.get("summary")
            parent = None
            for part in path:
                parent = value
                value = value.get(part) if isinstance(value, dict) else None
            if not isinstance(value, int | float) or isinstance(value, bool):
                continue
            if path[0] == "usage":
                measured = parent["ts"]
                observations.add(
                    Observation(
                        measured - parent["window_s"], measured + max_age, float(value), measured
                    )
                )
            else:
                observations.add(instant_observation(record["ts"], max_age, float(value)))
        series.observations = sorted(observations, key=lambda o: o.source_ts)
        series.resolution_s = (
            max(max_age, *(o.end - o.start for o in observations)) if observations else max_age
        )
        result.append(series)
    return result


def write_series_csv(path: Path, ticks: list[int], sampled: list[tuple[Series, list]], phases):
    """Write the long CSV: one row for each grid timestamp and series.

    ``phases`` maps a timestamp to its run phase. A gap row has an empty
    value, the status ``gap`` and no source timestamp. A zero that stands
    for a period without a point has the status ``no_point_zero`` and no
    source timestamp.
    """
    with path.open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            ["timestamp", "utc", "phase", "series", "unit", "value", "status", "source_utc"]
        )
        for index, tick in enumerate(ticks):
            utc = format_utc(tick)
            phase = phases(tick)
            for series, rows in sampled:
                _, value, source_ts = rows[index]
                writer.writerow(
                    [
                        tick,
                        utc,
                        phase,
                        series.name,
                        series.unit,
                        "" if value is None else _number(value),
                        row_status(value, source_ts),
                        "" if source_ts is None else format_utc(source_ts),
                    ]
                )


def entity_lives(series: list[Series], ticks: list[int]) -> dict[str, tuple[int, int]]:
    """The first and the last grid timestamp that any series of an entity observes.

    A pod has CPU points during all its life, but a request count has no
    point in a minute without requests. The life of the entity is the span
    of all its series together.
    """
    lives: dict[str, tuple[int, int]] = {}
    for item in series:
        if item.entity is None:
            continue
        present = [tick for tick, _value, source in sample(item, ticks) if source is not None]
        if not present:
            continue
        first, last = lives.get(item.entity, (present[0], present[-1]))
        lives[item.entity] = (min(first, present[0]), max(last, present[-1]))
    return lives


def entity_rows(
    series: Series, ticks: list[int], life: tuple[int, int] | None = None
) -> list[tuple[int, float | None, float | None]]:
    """The grid rows of a per-entity series during the life of its entity.

    A pod or a node exists only for a part of a run, so the rows start at
    the first grid timestamp that an observation covers and end at the
    last one. Inside that time, a timestamp without an observation is a gap,
    or ``absent_value`` when the source writes no point for it. A series
    with ``absent_value`` covers all of ``life``, the life of its entity
    from ``entity_lives``: a pod that gets requests only in a part of its
    life has zero requests in the rest. An entity without any observation
    in the window has no rows.
    """
    rows = sample(series, ticks)
    present = [index for index, row in enumerate(rows) if row[2] is not None]
    if not present:
        return []
    first, last = present[0], present[-1]
    if life is not None and series.absent_value is not None:
        first = min(first, bisect.bisect_left(ticks, life[0]))
        last = max(last, bisect.bisect_right(ticks, life[1]) - 1)
    return rows[first : last + 1]


def write_entity_csv(path: Path, sampled: list[tuple[Series, list]], phases) -> None:
    """Write the per-entity series: one row for each grid timestamp in the life of an entity.

    The rows of one series and entity are contiguous. The columns are those
    of telemetry.csv and the entity after the series.
    """
    with path.open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            [
                "timestamp",
                "utc",
                "phase",
                "series",
                "entity",
                "unit",
                "value",
                "status",
                "source_utc",
            ]
        )
        for series, rows in sampled:
            for tick, value, source_ts in rows:
                writer.writerow(
                    [
                        tick,
                        format_utc(tick),
                        phases(tick),
                        series.name,
                        series.entity,
                        series.unit,
                        "" if value is None else _number(value),
                        row_status(value, source_ts),
                        "" if source_ts is None else format_utc(source_ts),
                    ]
                )


def entity_coverage(series: Series, rows, interval: int) -> dict:
    """The coverage of one per-entity series during the life of its entity."""
    full = coverage(series, rows, interval)
    return {
        "series": series.name,
        "entity": series.entity,
        "attributes": series.attributes,
        "unit": series.unit,
        "source": series.source,
        "first_utc": format_utc(rows[0][0]) if rows else None,
        "last_utc": format_utc(rows[-1][0]) if rows else None,
        "samples": full["samples"],
        "coverage_percent": full["coverage_percent"],
        "gap_seconds": full["gap_seconds"],
        "no_point_zero_seconds": full["no_point_zero_seconds"],
        "lag_s": full["lag_s"],
        "lag_within_resolution": full["lag_within_resolution"],
    }


def _number(value: float) -> str:
    if float(value).is_integer():
        return str(int(value))
    return f"{value:.6g}"


def phase_lookup(phases_utc: list[dict] | None):
    """A function that names the run phase of a timestamp from ``summary.json``.

    Timestamps outside every phase, and all timestamps of a calibration run,
    belong to ``run``.
    """
    bounds = [(parse_utc(p["start"]), parse_utc(p["end"]), p["phase"]) for p in phases_utc or []]

    def lookup(ts: float) -> str:
        for start, end, name in bounds:
            if start <= ts < end:
                return name
        return "run"

    return lookup
