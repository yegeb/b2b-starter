"""Cloud Monitoring queries of the P6 telemetry export.

The export reads time series with ``projects.timeSeries.list`` of the
Cloud Monitoring API v3. Each query aligns the points to one period and
reduces the matching time series to one series. The export only reads:
it never writes metrics, log sinks or collection settings.

The client saves every response, so a later export can replay the
recorded responses without Google Cloud. The unit tests use the same
replay path.
"""

from __future__ import annotations

import json
import math
import ssl
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from b2b_load.telemetry import (
    Series,
    TelemetryError,
    deployment_pod_regex,
    format_utc,
    parse_utc,
    window_observation,
)

API = "https://monitoring.googleapis.com/v3"


@dataclass(frozen=True)
class MetricQuery:
    """One series of the export and the time series list request that reads it."""

    series: str
    unit: str
    filter: str
    aligner: str
    reducer: str | None
    # Factor applied to each value, for example 100 for a ratio in percent.
    scale: float = 1.0
    group_by: tuple[str, ...] = ()
    # Seconds before the window that the request also reads. A point in
    # them shows that the source reports this metric.
    lookback_s: int = 0
    # The source writes no point while the value is zero. A period without a
    # point then counts as zero, if the source reported a point in the
    # lookback or the window.
    absent_is_zero: bool = False
    # An alignment period for this query instead of the export's period.
    period_s: int | None = None
    # The source writes no point for a period without events, such as a
    # period without a 5xx response. A period without a point is zero, but
    # only when this companion series of the same source has a point, which
    # shows that the name is right (apply_companions).
    zero_with: str = ""
    # The group-by field that names the entity of a per-entity query, such
    # as ``resource.labels.node_name``. Such a query gives one series for
    # each entity (response_entity_series) instead of one reduced series.
    entity: str = ""

    @property
    def record_name(self) -> str:
        """The name of the recorded response file, unique among the queries."""
        if not self.entity:
            return self.series
        return f"{self.series}_by_{self.entity.rsplit('.', 1)[-1]}"


# Ingested bytes are reported in hourly batches.
VOLUME_PERIOD_S = 3600

# Cloud Run writes no instance point while a function has no instance.
FUNCTION_LOOKBACK_S = 6 * 3600


def _quote(value: str) -> str:
    if '"' in value or "\\" in value:
        raise TelemetryError(f"A target name cannot contain quotes or backslashes: {value!r}.")
    return f'"{value}"'


def _node_filter(targets: dict) -> str:
    cluster = targets["cluster"]
    return (
        f'resource.type="k8s_node" resource.labels.cluster_name={_quote(cluster["name"])} '
        f"resource.labels.location={_quote(cluster['location'])}"
    )


def _container_filter(targets: dict) -> str:
    cluster = targets["cluster"]
    return (
        f'resource.type="k8s_container" resource.labels.cluster_name={_quote(cluster["name"])} '
        f"resource.labels.location={_quote(cluster['location'])} "
        f"resource.labels.namespace_name={_quote(cluster['namespace'])}"
    )


def build_queries(targets: dict) -> list[MetricQuery]:
    """The Monitoring queries for the deployed targets in ``telemetry_targets.json``."""
    node = _node_filter(targets)
    container = _container_filter(targets)
    queries = [
        MetricQuery(
            "node_count",
            "count",
            f'metric.type="kubernetes.io/node/cpu/allocatable_cores" {node}',
            "ALIGN_MEAN",
            "REDUCE_COUNT",
        ),
        MetricQuery(
            "node_cpu_cores",
            "cores",
            f'metric.type="kubernetes.io/node/cpu/core_usage_time" {node}',
            "ALIGN_RATE",
            "REDUCE_SUM",
        ),
        MetricQuery(
            "node_cpu_allocatable_percent_max",
            "percent",
            f'metric.type="kubernetes.io/node/cpu/allocatable_utilization" {node}',
            "ALIGN_MEAN",
            "REDUCE_MAX",
            scale=100,
        ),
        MetricQuery(
            "node_memory_bytes",
            "bytes",
            f'metric.type="kubernetes.io/node/memory/used_bytes" {node} '
            'metric.labels.memory_type="non-evictable"',
            "ALIGN_MEAN",
            "REDUCE_SUM",
        ),
        MetricQuery(
            "node_memory_allocatable_percent_max",
            "percent",
            f'metric.type="kubernetes.io/node/memory/allocatable_utilization" {node} '
            'metric.labels.memory_type="non-evictable"',
            "ALIGN_MEAN",
            "REDUCE_MAX",
            scale=100,
        ),
    ]
    for key, name in targets["deployments"].items():
        pods = (
            f'resource.labels.pod_name=monitoring.regex.full_match("{deployment_pod_regex(name)}")'
        )
        queries += [
            MetricQuery(
                f"{key}_cpu_cores",
                "cores",
                f'metric.type="kubernetes.io/container/cpu/core_usage_time" {container} {pods}',
                "ALIGN_RATE",
                "REDUCE_SUM",
            ),
            MetricQuery(
                f"{key}_memory_bytes",
                "bytes",
                f'metric.type="kubernetes.io/container/memory/used_bytes" {container} {pods} '
                'metric.labels.memory_type="non-evictable"',
                "ALIGN_MEAN",
                "REDUCE_SUM",
            ),
        ]
    for key, name in targets["vms"].items():
        if not name:
            continue
        queries.append(
            MetricQuery(
                f"{key}_vm_cpu_percent",
                "percent",
                'metric.type="compute.googleapis.com/instance/cpu/utilization" '
                f'resource.type="gce_instance" metric.labels.instance_name={_quote(name)}',
                "ALIGN_MEAN",
                "REDUCE_MEAN",
                scale=100,
            )
        )
        if key in targets.get("ops_agent_vms", []):
            # Compute Engine reports no guest memory. The Ops Agent (G4) does.
            agent = (
                f'resource.type="gce_instance" metadata.system_labels.name={_quote(name)} '
                'metric.labels.state="used"'
            )
            queries += [
                MetricQuery(
                    f"{key}_vm_memory_percent",
                    "percent",
                    f'metric.type="agent.googleapis.com/memory/percent_used" {agent}',
                    "ALIGN_MEAN",
                    "REDUCE_MEAN",
                ),
                MetricQuery(
                    f"{key}_vm_memory_bytes",
                    "bytes",
                    f'metric.type="agent.googleapis.com/memory/bytes_used" {agent}',
                    "ALIGN_MEAN",
                    "REDUCE_MEAN",
                ),
            ]
    for key, name in targets["functions"].items():
        revision = f'resource.type="cloud_run_revision" resource.labels.service_name={_quote(name)}'
        # One series for each instance state. The maximum of each state in a
        # period is added only across revisions, so an instance that changes
        # from idle to active in a period is not counted twice.
        for state in ("active", "idle"):
            queries.append(
                MetricQuery(
                    f"{key}_function_instances_{state}",
                    "count",
                    f'metric.type="run.googleapis.com/container/instance_count" {revision} '
                    f'metric.labels.state="{state}"',
                    "ALIGN_MAX",
                    "REDUCE_SUM",
                    lookback_s=FUNCTION_LOOKBACK_S,
                    absent_is_zero=True,
                )
            )
        queries.append(
            MetricQuery(
                f"{key}_function_billable_instance_s_per_s",
                "s/s",
                f'metric.type="run.googleapis.com/container/billable_instance_time" {revision}',
                "ALIGN_RATE",
                "REDUCE_SUM",
                lookback_s=FUNCTION_LOOKBACK_S,
                absent_is_zero=True,
            )
        )
    return queries + stress_queries(targets)


def _regex(value: str) -> str:
    _quote(value)
    return f'monitoring.regex.full_match("{value}")'


def stress_queries(targets: dict) -> list[MetricQuery]:
    """The load balancer, Pub/Sub, function error and Cloud NAT series of P8.

    Each event count (5xx responses, refused pushes, failed function
    requests, dropped packets) has no point in a period without events, so
    such a period counts as zero when its companion series (the request
    rate, the backlog, the billable time or the allocated ports) has a point,
    which shows that the names are right.
    """
    queries = []
    for key, pattern in targets.get("load_balancer", {}).get("backends", {}).items():
        rule = (
            f'resource.type="https_lb_rule" resource.labels.backend_target_name={_regex(pattern)}'
        )
        count = f'metric.type="loadbalancing.googleapis.com/https/request_count" {rule}'
        queries += [
            # No point while the backend has no request. A point in the
            # lookback shows that the name is right, so a period without one is zero.
            MetricQuery(
                f"lb_{key}_requests_per_s",
                "1/s",
                count,
                "ALIGN_RATE",
                "REDUCE_SUM",
                lookback_s=FUNCTION_LOOKBACK_S,
                absent_is_zero=True,
            ),
            MetricQuery(
                f"lb_{key}_5xx_per_s",
                "1/s",
                f"{count} metric.labels.response_code_class=500",
                "ALIGN_RATE",
                "REDUCE_SUM",
                zero_with=f"lb_{key}_requests_per_s",
            ),
            # The load balancer answers 504 when the backend passes its timeout.
            MetricQuery(
                f"lb_{key}_504_per_s",
                "1/s",
                f'{count} metric.labels.response_code="504"',
                "ALIGN_RATE",
                "REDUCE_SUM",
                zero_with=f"lb_{key}_requests_per_s",
            ),
            MetricQuery(
                f"lb_{key}_latency_p95_ms",
                "ms",
                f'metric.type="loadbalancing.googleapis.com/https/total_latencies" {rule}',
                "ALIGN_DELTA",
                "REDUCE_PERCENTILE_95",
            ),
        ]
    async_targets = targets.get("async", {})
    region = async_targets.get("region")
    for key, trigger in async_targets.get("triggers", {}).items():
        subscription = (
            'resource.type="pubsub_subscription" resource.labels.subscription_id='
            + _regex(f"eventarc-{region}-{trigger}-sub-.*")
        )
        queries += [
            MetricQuery(
                f"{key}_backlog_messages",
                "count",
                'metric.type="pubsub.googleapis.com/subscription/num_undelivered_messages" '
                + subscription,
                "ALIGN_MAX",
                "REDUCE_SUM",
            ),
            MetricQuery(
                f"{key}_oldest_unacked_s",
                "s",
                'metric.type="pubsub.googleapis.com/subscription/oldest_unacked_message_age" '
                + subscription,
                "ALIGN_MAX",
                "REDUCE_MAX",
            ),
            MetricQuery(
                f"{key}_push_errors_per_s",
                "1/s",
                'metric.type="pubsub.googleapis.com/subscription/push_request_count" '
                f'{subscription} metric.labels.response_class!="ack"',
                "ALIGN_RATE",
                "REDUCE_SUM",
                zero_with=f"{key}_backlog_messages",
            ),
        ]
    for key, name in targets["functions"].items():
        queries.append(
            MetricQuery(
                f"{key}_function_errors_per_s",
                "1/s",
                'metric.type="run.googleapis.com/request_count" resource.type="cloud_run_revision" '
                f"resource.labels.service_name={_quote(name)} "
                'metric.labels.response_code_class!="2xx"',
                "ALIGN_RATE",
                "REDUCE_SUM",
                zero_with=f"{key}_function_billable_instance_s_per_s",
            )
        )
    nat = targets.get("nat")
    if nat:
        gateway = (
            f'resource.type="nat_gateway" resource.labels.gateway_name={_quote(nat["gateway"])}'
        )
        queries += [
            # The most connections of one VM to one destination, and the ports of the VM.
            MetricQuery(
                "nat_port_usage_max",
                "count",
                f'metric.type="router.googleapis.com/nat/port_usage" {gateway}',
                "ALIGN_MAX",
                "REDUCE_MAX",
            ),
            MetricQuery(
                "nat_allocated_ports_max",
                "count",
                f'metric.type="router.googleapis.com/nat/allocated_ports" {gateway}',
                "ALIGN_MAX",
                "REDUCE_MAX",
            ),
            MetricQuery(
                "nat_dropped_out_of_resources_per_s",
                "1/s",
                f'metric.type="router.googleapis.com/nat/dropped_sent_packets_count" {gateway} '
                'metric.labels.reason="OUT_OF_RESOURCES"',
                "ALIGN_RATE",
                "REDUCE_SUM",
                zero_with="nat_allocated_ports_max",
            ),
        ]
    return queries


def volume_queries() -> list[MetricQuery]:
    """The chargeable log and metric bytes that the project ingested, by resource type.

    The P4 cost ledger records them for each run. Cloud Logging reports its
    ingestion in hourly batches, so these queries align to one hour. The
    share of a run is then an estimate (see ``volume_totals``).
    """
    return [
        MetricQuery(
            f"{kind}_bytes_ingested",
            "bytes",
            f'metric.type="{kind}.googleapis.com/billing/bytes_ingested"',
            "ALIGN_DELTA",
            "REDUCE_SUM",
            group_by=("metric.labels.resource_type",),
            period_s=VOLUME_PERIOD_S,
        )
        for kind in ("logging", "monitoring")
    ]


NODE = "resource.labels.node_name"
POD = "resource.labels.pod_name"
POD_NODE = "metadata.system_labels.node_name"
INSTANCE = "metric.labels.instance_name"
MACHINE_TYPE = "metadata.system_labels.machine_type"


def entity_queries(targets: dict) -> list[MetricQuery]:
    """The per-entity series: each node, each pod and the requests of each API pod.

    The node series group by node and reduce nothing across nodes, so the
    export keeps every node over time, not only the sum and the busiest
    node. The pod series also carry the node of each pod, from the metadata
    of the container.

    ``api_pod_requests_per_s`` counts the log lines of each API pod. The API
    (Medusa) writes one JSON access log line for each request, except the
    health checks. Under load the access lines are all the lines of an API
    pod: a 10 s sample of the f-cap plateau of 6 December had 1,076 lines,
    all of them access lines. A minute without a line inside the life of
    a pod is a minute without a request, so it counts as zero.
    """
    node = _node_filter(targets)
    container = _container_filter(targets)
    by_node = {"group_by": (NODE,), "entity": NODE}
    by_pod = {"group_by": (POD, POD_NODE), "entity": POD}
    api_pods = (
        "resource.labels.pod_name=monitoring.regex.full_match("
        f'"{deployment_pod_regex(targets["deployments"]["api"])}")'
    )
    return [
        MetricQuery(
            "node_cpu_cores",
            "cores",
            f'metric.type="kubernetes.io/node/cpu/core_usage_time" {node}',
            "ALIGN_RATE",
            "REDUCE_SUM",
            **by_node,
        ),
        MetricQuery(
            "node_cpu_allocatable_cores",
            "cores",
            f'metric.type="kubernetes.io/node/cpu/allocatable_cores" {node}',
            "ALIGN_MEAN",
            "REDUCE_MEAN",
            **by_node,
        ),
        MetricQuery(
            "node_cpu_allocatable_percent",
            "percent",
            f'metric.type="kubernetes.io/node/cpu/allocatable_utilization" {node}',
            "ALIGN_MEAN",
            "REDUCE_SUM",
            scale=100,
            **by_node,
        ),
        MetricQuery(
            "node_memory_bytes",
            "bytes",
            f'metric.type="kubernetes.io/node/memory/used_bytes" {node} '
            'metric.labels.memory_type="non-evictable"',
            "ALIGN_MEAN",
            "REDUCE_SUM",
            **by_node,
        ),
        MetricQuery(
            "node_memory_allocatable_percent",
            "percent",
            f'metric.type="kubernetes.io/node/memory/allocatable_utilization" {node} '
            'metric.labels.memory_type="non-evictable"',
            "ALIGN_MEAN",
            "REDUCE_SUM",
            scale=100,
            **by_node,
        ),
        MetricQuery(
            "pod_cpu_cores",
            "cores",
            f'metric.type="kubernetes.io/container/cpu/core_usage_time" {container}',
            "ALIGN_RATE",
            "REDUCE_SUM",
            **by_pod,
        ),
        MetricQuery(
            "api_pod_requests_per_s",
            "1/s",
            f'metric.type="logging.googleapis.com/log_entry_count" {container} {api_pods}',
            "ALIGN_RATE",
            "REDUCE_SUM",
            absent_is_zero=True,
            **by_pod,
        ),
    ]


def inventory_query(targets: dict) -> MetricQuery:
    """The machine type and the reserved vCPU of each VM and node during the window.

    Compute Engine reports the reserved cores of each instance, and the
    metadata of the time series names its machine type. A shared-core
    machine such as e2-small reserves part of a vCPU (0.5), and its CPU
    utilization is a share of that part.
    """
    names = [name for name in targets["vms"].values() if name]
    # GKE names the node VMs gke-<cluster>-<node pool>-<hash>-<suffix>.
    pattern = "|".join([*names, f"gke-{targets['cluster']['name']}-.*"])
    return MetricQuery(
        "instance_reserved_cores",
        "cores",
        'metric.type="compute.googleapis.com/instance/cpu/reserved_cores" '
        f'resource.type="gce_instance" {INSTANCE}={_regex(pattern)}',
        "ALIGN_MEAN",
        "REDUCE_MEAN",
        group_by=(INSTANCE, MACHINE_TYPE),
        entity=INSTANCE,
    )


def _label(time_series: dict, field: str) -> str | None:
    """The value of a group-by field, such as ``metadata.system_labels.node_name``, in a series."""
    places = {
        "metadata.system_labels.": lambda: (time_series.get("metadata") or {}).get("systemLabels"),
        "metadata.user_labels.": lambda: (time_series.get("metadata") or {}).get("userLabels"),
        "resource.labels.": lambda: (time_series.get("resource") or {}).get("labels"),
        "metric.labels.": lambda: (time_series.get("metric") or {}).get("labels"),
    }
    for prefix, labels_of in places.items():
        if field.startswith(prefix):
            name = field[len(prefix) :]
            labels = labels_of() or {}
            break
    else:
        raise TelemetryError(f"Not a group-by field: {field!r}.")
    value = labels.get(name)
    return None if value is None else str(value)


def response_entity_series(query: MetricQuery, pages: list[dict], period_s: int) -> list[Series]:
    """Turn the response pages of a per-entity query into one series for each entity.

    The other group-by fields become attributes of the entity, for example
    the node of a pod. A time series without the entity field is left out.
    """
    by_entity: dict[str, Series] = {}
    for page in pages:
        for time_series in page.get("timeSeries", []):
            entity = _label(time_series, query.entity)
            if entity is None:
                continue
            series = by_entity.setdefault(
                entity,
                Series(
                    query.series,
                    query.unit,
                    "cloud_monitoring",
                    resolution_s=period_s,
                    entity=entity,
                    absent_value=0.0 if query.absent_is_zero else None,
                ),
            )
            for field in query.group_by:
                value = _label(time_series, field) if field != query.entity else None
                if value is not None:
                    series.attributes[field.rsplit(".", 1)[-1]] = value
            for point in time_series.get("points", []):
                value = point_value(point)
                if value is None:
                    continue
                end = parse_utc(point["interval"]["endTime"])
                series.observations.append(window_observation(end, period_s, value * query.scale))
    return [by_entity[name] for name in sorted(by_entity)]


def machine_inventory(pages: list[dict], targets: dict, start: float, end: float) -> dict:
    """The machine type and the reserved cores of each instance during the window.

    Each instance gets its role: ``node``, or the key of its VM in the
    targets (``postgres``, ``redis``, ``generator``). An instance that
    changed its machine type during the window lists every type in
    ``machine_types``, the earliest first, and ``machine_type`` is the type
    of its last point. A point that ends before the window or more than two
    minutes after it does not count.
    """
    roles = {name: key for key, name in targets["vms"].items() if name}
    inventory: dict[str, dict] = {}
    # The first and the last point time of each machine type of an instance.
    seen: dict[str, dict[str, list[float]]] = {}
    for page in pages:
        for time_series in page.get("timeSeries", []):
            name = _label(time_series, INSTANCE)
            if name is None:
                continue
            points = [
                (parse_utc(point["interval"]["endTime"]), point_value(point))
                for point in time_series.get("points", [])
            ]
            points = [(t, v) for t, v in points if start < t <= end + 120 and v is not None]
            if not points:
                continue
            entry = inventory.setdefault(
                name,
                {
                    "role": roles.get(name, "node" if name.startswith("gke-") else "other"),
                    "reserved_cores": None,
                },
            )
            entry["reserved_cores"] = max(entry["reserved_cores"] or 0.0, *(v for _, v in points))
            machine_type = _label(time_series, MACHINE_TYPE) or "unknown"
            times = [t for t, _ in points]
            span = seen.setdefault(name, {}).setdefault(machine_type, [min(times), max(times)])
            span[0], span[1] = min(span[0], *times), max(span[1], *times)
    for name, entry in inventory.items():
        spans = sorted(seen[name].items(), key=lambda item: item[1])
        entry["machine_types"] = [machine_type for machine_type, _ in spans]
        entry["machine_type"] = max(seen[name].items(), key=lambda item: item[1][1])[0]
    return {name: inventory[name] for name in sorted(inventory)}


def request_params(
    query: MetricQuery, start: float, end: float, period_s: int, page_token: str | None = None
) -> list[tuple[str, str]]:
    """The query parameters of one ``timeSeries.list`` request.

    The request interval starts one period before the window and ends one
    period after it, rounded up to whole periods, so the first and the last
    grid timestamps fall inside an aligned point. A query with a lookback
    starts that much earlier.
    """
    end_time = math.ceil(end / period_s) * period_s + period_s
    params = [
        ("filter", query.filter),
        ("interval.startTime", format_utc(start - max(period_s, query.lookback_s))),
        ("interval.endTime", format_utc(end_time)),
        ("aggregation.alignmentPeriod", f"{period_s}s"),
        ("aggregation.perSeriesAligner", query.aligner),
    ]
    if query.reducer:
        params.append(("aggregation.crossSeriesReducer", query.reducer))
    for label in query.group_by:
        params.append(("aggregation.groupByFields", label))
    if page_token:
        params.append(("pageToken", page_token))
    return params


def point_value(point: dict) -> float | None:
    value = point.get("value", {})
    if "doubleValue" in value:
        return float(value["doubleValue"])
    if "int64Value" in value:
        return float(value["int64Value"])
    return None


def response_series(query: MetricQuery, pages: list[dict], period_s: int) -> Series:
    """Turn the response pages of one query into a series.

    A reduced query returns at most one time series. No time series means
    that the source reported no point in the interval: every grid timestamp
    becomes a gap.

    For a query with ``absent_is_zero``, a grid timestamp without a point
    gets zero, but only when the response has a point in the lookback or
    the window. Without any point, the export cannot tell an idle function
    from a wrong name, so the timestamps stay gaps.
    """
    series = Series(query.series, query.unit, "cloud_monitoring", resolution_s=period_s)
    time_series = [ts for page in pages for ts in page.get("timeSeries", [])]
    if len(time_series) > 1:
        raise TelemetryError(
            f"{query.series}: expected one reduced time series, got {len(time_series)}."
        )
    for ts in time_series:
        for point in ts.get("points", []):
            value = point_value(point)
            if value is None:
                continue
            end = parse_utc(point["interval"]["endTime"])
            series.observations.append(window_observation(end, period_s, value * query.scale))
    if (query.absent_is_zero and series.observations) or (query.zero_with and series.observations):
        series.absent_value = 0.0
    return series


def apply_companions(queries: list[MetricQuery], series: list[Series]) -> list[str]:
    """Count the periods without a point of an event series as zero.

    An event series without any point is zero only when its companion
    series has a point: then the source reports, and no event happened. If
    the companion has no point either, the name in the targets file may be
    wrong, so the series stays a gap. Return a warning for each such series.
    """
    by_name = {s.name: s for s in series}
    warnings = []
    for query in queries:
        if not query.zero_with or query.series not in by_name:
            continue
        own, companion = by_name[query.series], by_name.get(query.zero_with)
        if own.observations:
            continue
        if companion is not None and companion.observations:
            own.absent_value = 0.0
        else:
            own.absent_value = None
            warnings.append(
                f"{query.series}: no point, and its companion {query.zero_with} has none "
                "either. The name in the targets file may be wrong, so the series stays a gap."
            )
    return warnings


def volume_totals(pages: list[dict], start: float, end: float, period_s: int) -> dict[str, int]:
    """The ingested bytes of each resource type during the window ``start`` to ``end``.

    Each aligned point holds the bytes of the period that ends at its
    point. The request interval reaches past the window, so a period that
    lies partly in the window adds the part of its bytes that matches the
    overlap. A period outside the window adds nothing. With hourly periods,
    this assumes that the bytes of an hour are spread evenly over it, so the
    result is an estimate of the run's share.
    """
    totals: dict[str, float] = {}
    for page in pages:
        for ts in page.get("timeSeries", []):
            label = ts.get("metric", {}).get("labels", {}).get("resource_type", "unknown")
            for point in ts.get("points", []):
                point_end = parse_utc(point["interval"]["endTime"])
                overlap = min(point_end, end) - max(point_end - period_s, start)
                if overlap <= 0:
                    continue
                share = min(overlap, period_s) / period_s
                totals[label] = totals.get(label, 0.0) + (point_value(point) or 0) * share
    return {label: round(value) for label, value in totals.items()}


def access_token() -> str:
    """An access token from the application default credentials of gcloud.

    The token stays in memory. The export never writes or prints it.
    """
    try:
        return subprocess.run(
            ["gcloud", "auth", "application-default", "print-access-token"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError) as error:
        raise TelemetryError(
            "Cannot get application default credentials from gcloud. "
            "Run `gcloud auth application-default login` first."
        ) from error


class MonitoringClient:
    """Read time series pages and record each response.

    With ``replay_dir`` the client reads the recorded responses instead of
    calling the API. ``fetch`` takes a URL and headers and returns the
    response body; the default sends an HTTPS request.
    """

    def __init__(
        self,
        project: str,
        record_dir: Path | None = None,
        replay_dir: Path | None = None,
        fetch: Callable[[str, dict], bytes] | None = None,
    ):
        self.project = project
        self.record_dir = record_dir
        self.replay_dir = replay_dir
        self._fetch = fetch or _https_get
        self._token: str | None = None
        self.calls = 0
        self.response_bytes = 0
        self.time_series = 0
        self.points = 0

    def pages(self, query: MetricQuery, start: float, end: float, period_s: int) -> list[dict]:
        if self.replay_dir is not None:
            path = self.replay_dir / f"{query.record_name}.json"
            if not path.exists():
                raise TelemetryError(
                    f"No recorded response for {query.record_name} in {self.replay_dir}."
                )
            recorded = json.loads(path.read_text())
            pages = recorded["pages"]
        else:
            pages = []
            token = None
            while True:
                params = request_params(query, start, end, period_s, token)
                url = f"{API}/projects/{self.project}/timeSeries?{urllib.parse.urlencode(params)}"
                body = self._fetch(url, self._headers())
                self.calls += 1
                self.response_bytes += len(body)
                page = json.loads(body)
                pages.append(page)
                token = page.get("nextPageToken")
                if not token:
                    break
            if self.record_dir is not None:
                self.record_dir.mkdir(parents=True, exist_ok=True)
                recorded = {
                    "series": query.record_name,
                    "params": request_params(query, start, end, period_s),
                    "pages": pages,
                }
                (self.record_dir / f"{query.record_name}.json").write_text(
                    json.dumps(recorded, indent=1) + "\n"
                )
        for page in pages:
            for ts in page.get("timeSeries", []):
                self.time_series += 1
                self.points += len(ts.get("points", []))
        return pages

    def _headers(self) -> dict:
        if self._token is None:
            self._token = access_token()
        return {
            "Authorization": f"Bearer {self._token}",
            # User credentials need a quota project for the Monitoring API.
            "x-goog-user-project": self.project,
        }


RETRY_STATUS = {429, 500, 502, 503, 504}
RETRY_DELAYS_S = (1, 2, 4, 8)


def _https_get(url: str, headers: dict, sleep: Callable[[float], None] = time.sleep) -> bytes:
    """Send one GET request. Retry a rate limit, a server error or a network error.

    The request is sent at most ``len(RETRY_DELAYS_S) + 1`` times. Any other
    HTTP error, or the last failure, raises ``TelemetryError``.
    """
    request = urllib.request.Request(url, headers=headers)
    for attempt in range(len(RETRY_DELAYS_S) + 1):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")[:500]
            failure = f"Cloud Monitoring returned HTTP {error.code}: {detail}"
            if error.code not in RETRY_STATUS:
                raise TelemetryError(failure) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if isinstance(getattr(error, "reason", None), ssl.SSLCertVerificationError):
                # Not a network failure: this Python finds no CA certificates.
                # The python.org build on macOS has none until its Install
                # Certificates command runs.
                raise TelemetryError(
                    f"Cannot verify the certificate of Cloud Monitoring: {error.reason}. "
                    "Python finds no CA certificates: set SSL_CERT_FILE to a CA bundle "
                    "(for example /etc/ssl/cert.pem on macOS)."
                ) from None
            failure = f"Cannot reach Cloud Monitoring: {error}"
        if attempt < len(RETRY_DELAYS_S):
            sleep(RETRY_DELAYS_S[attempt])
    raise TelemetryError(f"{failure} (after {len(RETRY_DELAYS_S) + 1} attempts)")
