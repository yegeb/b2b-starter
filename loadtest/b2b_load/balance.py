"""The balance of the resources of a run, for each measured window (#295).

A deployment is balanced when no resource is full while others of the
same kind wait. The balance report reads the telemetry export of a run
(``telemetry/telemetry.csv``, ``telemetry/telemetry_entities.csv`` and
``telemetry/telemetry_report.json``) and gives, for each measured window
(each step of a stepped run after its settle time, the recovery segment,
or the measurement phase of a staged run):

* the CPU and memory of each node, their spread over the nodes (minimum,
  mean, maximum, coefficient of variation, maximum over mean) and the
  pool mean (the CPU of all nodes over their allocatable CPU);
* the requests of each API pod, their share of all API requests and
  their spread, with the node and the CPU of each pod;
* the API pods, placeholders and other pods of each node;
* the PostgreSQL VM, its connections and the busy connections of each
  client process; the Redis VM and process; the load generator;
* the utilization of each machine (nodes and VMs), the busiest and the
  idlest of them, and a verdict.

A value is the mean of the grid values of the window. Every input is
optional: a missing input leaves its part empty and is named in
``missing``.

The module uses only the standard library, so the unit tests run without
Locust and without Google Cloud.
"""

from __future__ import annotations

import bisect
import csv
import json
import math
import statistics
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

from .telemetry import format_utc, parse_utc, pod_deployment

# The busiest node or API pod may be at most this factor above the mean of
# its kind for the window to count as even. A node pool at a 75 % mean then
# has no node above 90 %, which leaves the busiest node room to absorb a
# burst. The same factor holds for the request share of the API pods.
EVEN_LIMIT = 1.2
# A pod or node counts in the spread of a window when it has values for at
# least this share of the window. Pods that start or stop during the
# window are listed apart.
FULL_SHARE = 0.9


@dataclass
class Track:
    """The grid values of one series of one entity, in time order."""

    unit: str
    ts: list[int] = field(default_factory=list)
    values: list[float] = field(default_factory=list)

    def window(self, start: float, end: float) -> list[float]:
        lo = bisect.bisect_left(self.ts, start)
        hi = bisect.bisect_left(self.ts, end)
        return self.values[lo:hi]


def _read_rows(path: Path, entity: bool) -> dict[tuple[str, str], Track]:
    tracks: dict[tuple[str, str], Track] = {}
    with path.open(newline="") as handle:
        for row in csv.DictReader(handle):
            if row["value"] == "":
                continue
            key = (row["series"], row["entity"] if entity else "")
            track = tracks.get(key)
            if track is None:
                track = tracks[key] = Track(row["unit"])
            track.ts.append(int(row["timestamp"]))
            track.values.append(float(row["value"]))
    for track in tracks.values():
        if any(b < a for a, b in zip(track.ts, track.ts[1:], strict=False)):
            order = sorted(range(len(track.ts)), key=track.ts.__getitem__)
            track.ts = [track.ts[i] for i in order]
            track.values = [track.values[i] for i in order]
    return tracks


@dataclass
class Telemetry:
    """The exported telemetry of one run."""

    series: dict[tuple[str, str], Track]
    entities: dict[tuple[str, str], Track]
    report: dict
    interval: int

    @classmethod
    def read(cls, directory: Path) -> Telemetry | None:
        path = directory / "telemetry.csv"
        if not path.exists():
            return None
        entity_path = directory / "telemetry_entities.csv"
        report_path = directory / "telemetry_report.json"
        report = json.loads(report_path.read_text()) if report_path.exists() else {}
        return cls(
            _read_rows(path, entity=False),
            _read_rows(entity_path, entity=True) if entity_path.exists() else {},
            report,
            int(report.get("interval_s") or 1),
        )

    def mean(self, name: str, start: float, end: float) -> float | None:
        track = self.series.get((name, ""))
        values = track.window(start, end) if track else []
        return statistics.fmean(values) if values else None

    def values(self, name: str, start: float, end: float) -> list[float]:
        track = self.series.get((name, ""))
        return track.window(start, end) if track else []

    def by_entity(self, name: str, start: float, end: float) -> dict[str, list[float]]:
        """The values of a per-entity series in the window, for each entity with values."""
        result = {}
        for (series, entity), track in self.entities.items():
            if series == name:
                values = track.window(start, end)
                if values:
                    result[entity] = values
        return result

    def ticks(self, key: tuple[str, str], start: float, end: float) -> set[int]:
        """The grid timestamps of one series of one entity that have a value in the window."""
        track = self.entities.get(key)
        if track is None:
            return set()
        lo = bisect.bisect_left(track.ts, start)
        hi = bisect.bisect_left(track.ts, end)
        return set(track.ts[lo:hi])

    def attributes(self, name: str) -> dict[str, dict]:
        return {
            item["entity"]: item.get("attributes") or {}
            for item in self.report.get("entity_series", [])
            if item["series"] == name
        }


def spread(values: list[float | None]) -> dict | None:
    """Minimum, mean, maximum, coefficient of variation and maximum over mean.

    An undefined value (``None``), such as the request share of a pod in a
    window without API requests, does not count.
    """
    values = [value for value in values if value is not None]
    if not values:
        return None
    mean = statistics.fmean(values)
    deviation = statistics.pstdev(values) if len(values) > 1 else 0.0
    return {
        "count": len(values),
        "min": _round(min(values)),
        "mean": _round(mean),
        "max": _round(max(values)),
        "cv": _round(deviation / mean, 3) if mean else None,
        "max_over_mean": _round(max(values) / mean, 3) if mean else None,
    }


def _round(value: float | None, digits: int = 2) -> float | None:
    if value is None or not math.isfinite(value):
        return None
    return round(value, digits)


def _short(name: str) -> str:
    """The last part of a node name, as in the utilization analysis: ``...-km9k`` gives km9k."""
    return name.rsplit("-", 1)[-1] if name.startswith("gke-") else name


def windows(summary: dict) -> list[dict]:
    """The measured windows of a run: each measured segment after its settle time.

    A stepped or segmented run measures each segment that it marks as
    measured from its ``measured_start``. A staged run measures its
    ``measure`` phase. A window ends at the recorded stop when Locust
    stopped early.
    """
    stop = parse_utc(summary["test_stop_utc"]) if summary.get("test_stop_utc") else math.inf
    result = []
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
            result.append(
                {"window": phase["phase"], "users": phase.get("users"), "start": start, "end": end}
            )
    return result


def _nodes(telemetry: Telemetry, start: float, end: float, expected: int) -> dict | None:
    cpu = telemetry.by_entity("node_cpu_allocatable_percent", start, end)
    if not cpu:
        return None
    cores = telemetry.by_entity("node_cpu_cores", start, end)
    allocatable = telemetry.by_entity("node_cpu_allocatable_cores", start, end)
    memory = telemetry.by_entity("node_memory_allocatable_percent", start, end)
    full = {node for node, values in cpu.items() if len(values) >= FULL_SHARE * expected}
    rows = []
    for node in sorted(cpu):
        rows.append(
            {
                "node": node,
                "cpu_percent": _round(statistics.fmean(cpu[node])),
                "cpu_cores": _round(statistics.fmean(cores[node]), 3) if node in cores else None,
                "allocatable_cores": (
                    _round(statistics.fmean(allocatable[node]), 3) if node in allocatable else None
                ),
                "memory_percent": (
                    _round(statistics.fmean(memory[node])) if node in memory else None
                ),
                "whole_window": node in full,
            }
        )
    # The pool mean: the CPU of the nodes over their allocatable CPU, at each
    # grid timestamp, then the mean over the window.
    pool = None
    if cores and allocatable:
        per_tick: dict[int, list[float]] = defaultdict(lambda: [0.0, 0.0])
        for node in cores.keys() & allocatable.keys():
            used = telemetry.entities[("node_cpu_cores", node)]
            total = telemetry.entities[("node_cpu_allocatable_cores", node)]
            capacity = dict(zip(total.ts, total.values, strict=True))
            lo = bisect.bisect_left(used.ts, start)
            hi = bisect.bisect_left(used.ts, end)
            for ts, value in zip(used.ts[lo:hi], used.values[lo:hi], strict=True):
                if ts in capacity:
                    per_tick[ts][0] += value
                    per_tick[ts][1] += capacity[ts]
        ratios = [100 * u / c for u, c in per_tick.values() if c > 0]
        pool = _round(statistics.fmean(ratios)) if ratios else None
    measured = [row for row in rows if row["whole_window"]] or rows
    return {
        "count": len(rows),
        "whole_window": len(full),
        "cpu_percent": spread([row["cpu_percent"] for row in measured]),
        "pool_cpu_percent": pool,
        "memory_percent": spread(
            [row["memory_percent"] for row in measured if row["memory_percent"] is not None]
        ),
        "by_node": rows,
    }


def _pods(telemetry: Telemetry, start: float, end: float, expected: int, api: str) -> dict:
    """The API pods and the pods of each node in the window."""
    cpu = telemetry.by_entity("pod_cpu_cores", start, end)
    requests = telemetry.by_entity("api_pod_requests_per_s", start, end)
    attributes = telemetry.attributes("pod_cpu_cores")
    request_attributes = telemetry.attributes("api_pod_requests_per_s")
    per_node: dict[str, dict] = defaultdict(lambda: defaultdict(int))
    for pod, values in cpu.items():
        node = attributes.get(pod, {}).get("node_name")
        if node is None or len(values) < 0.5 * expected:
            continue
        deployment = pod_deployment(pod) or pod
        per_node[node][deployment] += 1
        per_node[node]["cpu_cores"] += statistics.fmean(values)
    api_pods = sorted(
        {pod for pod in cpu if pod_deployment(pod) == api} | set(requests),
    )
    rows = []
    for pod in api_pods:
        rate = requests.get(pod)
        # The pod's life in the window: every grid timestamp with a CPU or a
        # request value. A request series can lack the minutes without
        # requests, so the rate counts the rest of the life as zero requests.
        present = len(
            telemetry.ticks(("pod_cpu_cores", pod), start, end)
            | telemetry.ticks(("api_pod_requests_per_s", pod), start, end)
        )
        seconds = present * telemetry.interval
        node = attributes.get(pod, {}).get("node_name") or request_attributes.get(pod, {}).get(
            "node_name"
        )
        mean_rate = sum(rate) / present if rate else 0.0
        cores = statistics.fmean(cpu[pod]) if pod in cpu else None
        rows.append(
            {
                "pod": pod,
                "node": node,
                "requests": _round(mean_rate * seconds, 0),
                "requests_per_s": _round(mean_rate, 3),
                "cpu_cores": _round(cores, 3),
                # CPU time for each request, a sign of a pod that waits for its node.
                "cpu_ms_per_request": (
                    _round(1000 * cores / mean_rate, 1) if cores is not None and mean_rate else None
                ),
                "whole_window": present >= FULL_SHARE * expected,
            }
        )
    total = sum(row["requests"] or 0 for row in rows)
    for row in rows:
        row["share_percent"] = _round(100 * (row["requests"] or 0) / total) if total else None
    full = [row for row in rows if row["whole_window"]]
    api_summary = None
    if requests:
        api_summary = {
            "count": len(rows),
            "whole_window": len(full),
            "requests_per_s_total": _round(
                sum(row["requests"] or 0 for row in rows) / (end - start)
            ),
            "requests_per_s": spread([row["requests_per_s"] for row in full]),
            "even_share_percent": _round(100 / len(full)) if full else None,
            "share_percent": spread([row["share_percent"] for row in full]),
            "cpu_cores": spread([row["cpu_cores"] for row in full if row["cpu_cores"] is not None]),
            "by_pod": rows,
        }
    placement = {
        node: {
            key: (_round(value, 3) if key == "cpu_cores" else value) for key, value in kinds.items()
        }
        for node, kinds in sorted(per_node.items())
    }
    return {"api": api_summary, "placement": placement}


def _postgres(telemetry: Telemetry, start: float, end: float, machines: dict) -> dict | None:
    cpu = telemetry.mean("postgres_vm_cpu_percent", start, end)
    connections = telemetry.mean("postgres_connections", start, end)
    if cpu is None and connections is None:
        return None
    active = telemetry.values("postgres_active", start, end)
    busy = telemetry.by_entity("postgres_client_busy", start, end)
    open_by_client = telemetry.by_entity("postgres_client_connections", start, end)
    clients = None
    if busy:
        clients = {
            "count": len(busy),
            "busy_mean": spread([statistics.fmean(values) for values in busy.values()]),
            "busy_max": max(max(values) for values in busy.values()),
            "open_max": (
                max(max(values) for values in open_by_client.values()) if open_by_client else None
            ),
            "busiest_client": max(busy, key=lambda c: (max(busy[c]), statistics.fmean(busy[c]))),
        }
    return {
        "machine_type": machines.get("postgres"),
        "vm_cpu_percent": _round(cpu),
        "vm_memory_percent": _round(telemetry.mean("postgres_vm_memory_percent", start, end)),
        "connections": _round(connections, 1),
        "connections_percent": _round(telemetry.mean("postgres_connections_percent", start, end)),
        "active_mean": _round(statistics.fmean(active)) if active else None,
        "active_max": max(active) if active else None,
        "lock_waits_max": max(telemetry.values("postgres_lock_waits", start, end), default=None),
        "clients": clients,
    }


def machine_types(report: dict) -> dict:
    """The machine type of each role: ``node`` (a count by type), ``postgres``, ``redis``, ..."""
    machines = report.get("machines") or {}
    result: dict = {}
    nodes: dict[str, int] = defaultdict(int)
    for facts in (machines.get("instances") or {}).values():
        if facts.get("role") == "node":
            nodes[facts.get("machine_type") or "unknown"] += 1
        elif facts.get("role") not in (None, "other"):
            result[facts["role"]] = facts.get("machine_type")
    if not nodes:
        for facts in (machines.get("cluster_nodes") or {}).values():
            nodes[facts.get("machine_type") or "unknown"] += 1
    if nodes:
        result["node"] = dict(nodes)
    if not result.get("generator") and machines.get("generator_from_manifest"):
        result["generator"] = machines["generator_from_manifest"]
    return result


def _resources(window: dict, telemetry: Telemetry, start: float, end: float, types: dict) -> list:
    """The CPU utilization of each machine in the window, busiest first."""
    resources = []
    for row in (window.get("nodes") or {}).get("by_node", []):
        if row["whole_window"] and row["cpu_percent"] is not None:
            resources.append(
                {
                    "resource": f"node {_short(row['node'])}",
                    "kind": "node",
                    "cpu_percent": row["cpu_percent"],
                    "of": "allocatable CPU",
                }
            )
    vms = (
        ("postgres", "PostgreSQL VM", "postgres_vm_cpu_percent", "vCPU"),
        ("redis", "Redis VM", "redis_vm_cpu_percent", "reserved vCPU"),
        ("generator", "generator VM", "generator_vm_cpu_percent", "vCPU"),
    )
    for role, label, series, of in vms:
        value = telemetry.mean(series, start, end)
        if role == "generator" and value is None:
            value = telemetry.mean("generator_host_cpu_percent", start, end)
        if value is not None:
            resources.append(
                {
                    "resource": label,
                    "kind": role,
                    "cpu_percent": _round(value),
                    "of": of,
                    "machine_type": types.get(role),
                }
            )
    return sorted(resources, key=lambda r: -r["cpu_percent"])


def _verdict(window: dict) -> dict:
    nodes = (window.get("nodes") or {}).get("cpu_percent") or {}
    api = (window.get("api_pods") or {}).get("requests_per_s") or {}
    checks = {}
    if nodes.get("max_over_mean") is not None:
        checks["nodes_even"] = nodes["max_over_mean"] <= EVEN_LIMIT
    if api.get("max_over_mean") is not None:
        checks["api_requests_even"] = api["max_over_mean"] <= EVEN_LIMIT
    if not checks:
        return {"balanced": None, "checks": checks, "limit": EVEN_LIMIT}
    return {"balanced": all(checks.values()), "checks": checks, "limit": EVEN_LIMIT}


def evaluate(run_dir: Path, telemetry_dir: Path | None = None, api: str = "api") -> dict:
    """The balance report of one run directory."""
    summary_path = run_dir / "summary.json"
    summary = json.loads(summary_path.read_text()) if summary_path.exists() else {}
    manifest_path = run_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    telemetry = Telemetry.read(telemetry_dir or run_dir / "telemetry")
    result: dict = {
        "run_id": manifest.get("run_id") or run_dir.name,
        "even_limit": EVEN_LIMIT,
        "machines": {},
        "windows": [],
        "missing": [],
    }
    if telemetry is None:
        result["missing"].append("telemetry/telemetry.csv (run export_telemetry.py first)")
        return result
    types = machine_types(telemetry.report)
    result["machines"] = types
    if not telemetry.entities:
        result["missing"].append(
            "telemetry/telemetry_entities.csv: per-node and per-pod series "
            "(export again with this version of export_telemetry.py)"
        )
    sources = telemetry.report.get("sources", {})
    if sources.get("data_samples") in (None, "missing"):
        result["missing"].append("data_samples.jsonl: PostgreSQL and Redis activity")
    for item in windows(summary):
        start, end = item["start"], item["end"]
        expected = max(1, int((end - start) / telemetry.interval))
        window = {
            "window": item["window"],
            "users": item["users"],
            "start_utc": format_utc(start),
            "end_utc": format_utc(end),
            "http_requests_per_s_lb_api": _round(
                telemetry.mean("lb_api_requests_per_s", start, end)
            ),
            "nodes": _nodes(telemetry, start, end, expected),
        }
        pods = _pods(telemetry, start, end, expected, api)
        window["api_pods"] = pods["api"]
        window["pods_by_node"] = pods["placement"]
        window["postgres"] = _postgres(telemetry, start, end, types)
        redis = telemetry.mean("redis_vm_cpu_percent", start, end)
        window["redis"] = {
            "machine_type": types.get("redis"),
            "vm_cpu_percent": _round(redis),
            "process_cpu_percent": _round(telemetry.mean("redis_cpu_percent", start, end)),
            "vm_memory_percent": _round(telemetry.mean("redis_vm_memory_percent", start, end)),
        }
        window["generator"] = {
            "machine_type": types.get("generator"),
            "vm_cpu_percent": _round(telemetry.mean("generator_vm_cpu_percent", start, end)),
            "locust_process_cpu_percent": _round(
                telemetry.mean("generator_process_cpu_percent", start, end)
            ),
        }
        resources = _resources(window, telemetry, start, end, types)
        window["resources"] = resources
        window["busiest"] = resources[0] if resources else None
        window["idlest"] = resources[-1] if resources else None
        memory = [
            ("nodes (busiest)", (window["nodes"] or {}).get("memory_percent", {}) or {}),
            ("PostgreSQL VM", {"max": (window["postgres"] or {}).get("vm_memory_percent")}),
            ("Redis VM", {"max": window["redis"]["vm_memory_percent"]}),
        ]
        memory = [(name, values.get("max")) for name, values in memory if values.get("max")]
        window["memory_busiest"] = (
            dict(zip(("resource", "memory_percent"), max(memory, key=lambda m: m[1]), strict=True))
            if memory
            else None
        )
        window["verdict"] = _verdict(window)
        result["windows"].append(window)
    if not result["windows"]:
        result["missing"].append("summary.json with measured windows")
    return result


def _percent(value) -> str:
    return "-" if value is None else f"{value:.1f} %"


def _cell(value) -> str:
    return "-" if value is None else f"{value:g}"


def text_lines(result: dict) -> list[str]:
    """A short summary of each window for the terminal and eval.txt."""
    lines = []
    types = result.get("machines") or {}
    if types:
        nodes = ", ".join(f"{n} x {t}" for t, n in (types.get("node") or {}).items())
        lines.append(
            f"machines: nodes {nodes or '-'}; PostgreSQL {types.get('postgres') or '-'}; "
            f"Redis {types.get('redis') or '-'}; generator {types.get('generator') or '-'}"
        )
    for window in result["windows"]:
        verdict = window["verdict"]["balanced"]
        state = {True: "even", False: "UNEVEN", None: "not measured"}[verdict]
        lines.append(f"balance {window['window']} at {window['users']} users: {state}")
        busiest, idlest = window["busiest"], window["idlest"]
        if busiest:
            lines.append(
                f"  busiest {busiest['resource']} {_percent(busiest['cpu_percent'])} CPU, "
                f"idlest {idlest['resource']} {_percent(idlest['cpu_percent'])} CPU"
            )
        nodes = window["nodes"]
        if nodes and nodes["cpu_percent"]:
            cpu = nodes["cpu_percent"]
            lines.append(
                f"  nodes ({nodes['count']}) CPU min {_percent(cpu['min'])}, mean "
                f"{_percent(cpu['mean'])}, max {_percent(cpu['max'])}, CV {cpu['cv']}, "
                f"max/mean {cpu['max_over_mean']}; pool {_percent(nodes['pool_cpu_percent'])}"
            )
        api = window["api_pods"]
        if api and api["requests_per_s"]:
            rate = api["requests_per_s"]
            lines.append(
                f"  API pods ({api['whole_window']} whole window) requests/s min {rate['min']}, "
                f"mean {rate['mean']}, max {rate['max']}, CV {rate['cv']}, max/mean "
                f"{rate['max_over_mean']}; share max "
                f"{_percent((api['share_percent'] or {}).get('max'))}"
                f" (even {_percent(api['even_share_percent'])})"
            )
        placement = window["pods_by_node"]
        if placement:
            listed = ", ".join(
                f"{_short(node)} {kinds.get('api', 0)}" for node, kinds in placement.items()
            )
            lines.append(f"  API pods per node: {listed}")
        postgres = window["postgres"]
        if postgres:
            parts = [f"PostgreSQL VM CPU {_percent(postgres['vm_cpu_percent'])}"]
            if postgres["connections"] is not None:
                parts.append(
                    f"connections {postgres['connections']:g}, active mean "
                    f"{postgres['active_mean']}, max {postgres['active_max']:g}"
                )
            clients = postgres["clients"]
            if clients and clients.get("open_max") is not None:
                parts.append(
                    f"busy connections per process max {clients['busy_max']:g} of "
                    f"{clients['open_max']:g} open ({clients['count']} processes)"
                )
            lines.append("  " + ", ".join(parts))
        redis, generator = window["redis"], window["generator"]
        parts = []
        if redis["vm_cpu_percent"] is not None:
            parts.append(f"Redis VM CPU {_percent(redis['vm_cpu_percent'])} of its reserved vCPU")
        if redis["process_cpu_percent"] is not None:
            parts.append(f"redis-server {_percent(redis['process_cpu_percent'])} of one core")
        if generator["vm_cpu_percent"] is not None:
            parts.append(f"generator VM CPU {_percent(generator['vm_cpu_percent'])}")
        if generator["locust_process_cpu_percent"] is not None:
            parts.append(f"Locust {_percent(generator['locust_process_cpu_percent'])} of one core")
        if parts:
            lines.append("  " + ", ".join(parts))
    for item in result["missing"]:
        lines.append(f"not available: {item}")
    return lines


def markdown(result: dict) -> str:
    """The balance report as Markdown, with the per-node and per-pod tables of each window."""
    out = [f"# Balance of {result['run_id']}", ""]
    out.append(
        f"Even means that the busiest node and the busiest API pod are at most "
        f"{result['even_limit']} times the mean of their kind."
    )
    out.append("")
    for line in text_lines({**result, "windows": []}):
        out.append(f"- {line}")
    for window in result["windows"]:
        out += ["", f"## {window['window']} ({window['users']} users)", ""]
        out.append(f"Window {window['start_utc']} to {window['end_utc']}.")
        out.append("")
        out.append("| Resource | CPU | Of |")
        out.append("| --- | --- | --- |")
        for item in window["resources"]:
            out.append(f"| {item['resource']} | {_percent(item['cpu_percent'])} | {item['of']} |")
        nodes = window["nodes"]
        if nodes:
            out += [
                "",
                "| Node | CPU | Cores | Allocatable | Memory | Pod CPU | Pods |",
                "| --- | --- | --- | --- | --- | --- | --- |",
            ]
            for row in nodes["by_node"]:
                kinds = window["pods_by_node"].get(row["node"], {})
                pods = ", ".join(
                    f"{count} {name}"
                    for name, count in sorted(kinds.items())
                    if name != "cpu_cores"
                )
                partial = "" if row["whole_window"] else " (part of the window)"
                out.append(
                    f"| {_short(row['node'])}{partial} | {_percent(row['cpu_percent'])} | "
                    f"{_cell(row['cpu_cores'])} | {_cell(row['allocatable_cores'])} | "
                    f"{_percent(row['memory_percent'])} | {_cell(kinds.get('cpu_cores'))} | "
                    f"{pods or '-'} |"
                )
        api = window["api_pods"]
        if api:
            out += [
                "",
                "| API pod | Node | Requests/s | Share | CPU cores | CPU ms per request |",
                "| --- | --- | --- | --- | --- | --- |",
            ]
            for row in api["by_pod"]:
                partial = "" if row["whole_window"] else " (part of the window)"
                out.append(
                    f"| {row['pod']}{partial} | {_short(row['node'] or '-')} | "
                    f"{_cell(row['requests_per_s'])} | {_percent(row['share_percent'])} | "
                    f"{_cell(row['cpu_cores'])} | "
                    f"{_cell(row['cpu_ms_per_request'])} |"
                )
    out += ["", *[f"Not available: {item}" for item in result["missing"]]]
    return "\n".join(out).rstrip() + "\n"
