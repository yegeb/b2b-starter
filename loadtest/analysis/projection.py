"""Estimate the hardware and cost for many concurrent realistic shoppers.

The model scales the CPU that the measured runs used per completed journey.
It is an estimate: it assumes that the CPU per journey stays constant, that
the journey mix stays the same, and that every component scales out. The
report states each assumption next to the numbers.
"""

from __future__ import annotations

import math
from statistics import fmean

DEFAULTS = {
    "shoppers": [10000, 100000],
    # Realistic think time between journeys, issue #239.
    "think_time_s": [10, 30],
    # Planned peak utilization of every scaled component.
    "target_utilization": 0.6,
    # One API pod runs one Node.js event loop, which saturates at one core.
    "api_pod_cores": 1.0,
    "node": {
        "machine_type": "e2-standard-8",
        "vcpus": 8,
        "memory_gib": 32,
        "disk_gib": 50,
        # GKE reserves CPU from each node; the rest is allocatable.
        "allocatable_cores": 7.91,
        # Measured requests of the per-node system pods (08-gke.md).
        "system_cores": 0.613,
    },
    # The measured PostgreSQL VM: its vCPUs convert its CPU percentage to cores.
    "postgres_vcpus_measured": 2,
    "postgres_machine_type_measured": "e2-medium",
    "database": {
        "memory_gib_per_vcpu": 4,
        "replica_vcpus": 16,
        "high_availability": True,
        # Assumption, not measured: connections that one API pod keeps open.
        "connections_per_api_pod": 10,
    },
    # Assumption, not measured: the Redis VM CPU did not follow the throughput in
    # the runs, so Redis is sized by request rate instead of measured CPU.
    "redis": {"requests_per_vcpu": 10000, "min_vcpus": 2, "memory_gib_per_vcpu": 4},
    "generator": {
        "machine_type": "e2-standard-8",
        "vcpus": 8,
        "memory_gib": 32,
        # Keep Locust workers below this share of a core.
        "max_core_share": 0.7,
    },
}

ASSUMPTIONS = (
    "The CPU per completed journey stays at the highest value of the reference runs.",
    "The journey mix and the requests per journey stay as in the reference runs.",
    "A realistic shopper starts one journey per mean think time: the journey time is "
    "left out, which gives the highest journey rate and so the largest hardware.",
    "Database CPU splits into reads and writes in the ratio of read and write requests. "
    "Replicas take the reads and the primary takes the writes.",
    "Redis is sized at one vCPU per 10,000 requests per second, at least 2 vCPU: the Redis VM "
    "CPU stayed at 11-22 % at every load and did not follow the throughput.",
    "List prices before credits, committed use or sustained use discounts.",
    "Load balancer, network egress, storage and logging costs are not included.",
)

# Machine types whose vCPUs share a physical core.
SHARED_CORE_MACHINE_TYPES = {"e2-micro", "e2-small", "e2-medium", "f1-micro", "g1-small"}


def assumptions(params: dict) -> list[str]:
    """The assumptions of the projection, with the measured database VM of the session."""
    vcpus = params["postgres_vcpus_measured"]
    machine = params.get("postgres_machine_type_measured")
    if machine:
        shared = "shared-core " if machine in SHARED_CORE_MACHINE_TYPES else ""
        vm = f"the {shared}{machine} VM with {vcpus} vCPUs"
    else:
        vm = f"a VM with {vcpus} vCPUs"
    database = (
        f"The measured database ran on {vm}, not on Cloud SQL. "
        f"Its CPU share counts against all {vcpus} vCPUs of the VM."
    )
    return [*ASSUMPTIONS[:4], database, *ASSUMPTIONS[4:]]


def merged(params: dict | None) -> dict:
    result = {
        key: (dict(value) if isinstance(value, dict) else value) for key, value in DEFAULTS.items()
    }
    for key, value in (params or {}).items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key].update(value)
        else:
            result[key] = value
    return result


def per_journey(reference: list[dict], params: dict) -> dict:
    """CPU-seconds per completed journey of each component, the highest of the references."""

    def highest(function):
        values = [function(row) for row in reference]
        values = [value for value in values if value is not None and math.isfinite(value)]
        return max(values) if values else None

    def per(field, scale=1.0):
        def value(row):
            rate, used = row.get("journeys_per_s"), row.get(field)
            return used * scale / rate if rate and used is not None else None

        return highest(value)

    return {
        "api_core_s": per("api_cpu_cores_mean"),
        "storefront_core_s": per("storefront_cpu_cores_mean"),
        "worker_core_s": per("worker_cpu_cores_mean"),
        "postgres_core_s": per(
            "postgres_cpu_percent_mean", params["postgres_vcpus_measured"] / 100
        ),
        "generator_core_s": per("generator_cpu_percent_max", 1 / 100),
        "requests_per_journey": highest(lambda row: row.get("requests_per_journey")),
        "orders_per_journey": highest(
            lambda row: row["orders_per_min"] / 60 / row["journeys_per_s"]
            if row.get("orders_per_min") is not None and row.get("journeys_per_s")
            else None
        ),
        "read_share": highest(lambda row: row.get("read_share")),
        "journey_seconds": highest(lambda row: row.get("journey_seconds_mean")),
    }


def e2_price(pricing: dict, vcpus: float, memory_gib: float, disk_gib: float = 0) -> float:
    e2 = pricing["e2"]
    disk = disk_gib * e2["balanced_disk_gib_per_month"] / e2["hours_per_month"]
    return vcpus * e2["core_per_hour"] + memory_gib * e2["ram_gib_per_hour"] + disk


def even_vcpus(cores: float) -> int:
    """Round a CPU demand up to a Cloud SQL shape: 1 or an even vCPU count."""
    if cores <= 1:
        return 1
    return 2 * math.ceil(cores / 2)


def project(reference: list[dict], params: dict | None, pricing: dict) -> tuple[list[dict], dict]:
    given = params or {}
    params = merged(params)
    # A session that sets the vCPUs but not the machine type measured another VM
    # than the default one: do not name the default machine type for it.
    if "postgres_vcpus_measured" in given and "postgres_machine_type_measured" not in given:
        params["postgres_machine_type_measured"] = None
    unit = per_journey(reference, params)
    missing = [key for key, value in unit.items() if value is None]
    if missing:
        raise ValueError("The reference runs lack " + ", ".join(missing))
    think = fmean(params["think_time_s"])
    rate = 1 / think
    target = params["target_utilization"]
    node = params["node"]
    database = params["database"]
    sql = pricing["cloud_sql_enterprise"]
    usable = node["allocatable_cores"] - node["system_cores"]
    node_price = e2_price(pricing, node["vcpus"], node["memory_gib"], node["disk_gib"])
    rows = []
    for shoppers in params["shoppers"]:
        journeys = shoppers * rate
        api = journeys * unit["api_core_s"]
        app = journeys * (unit["api_core_s"] + unit["storefront_core_s"] + unit["worker_core_s"])
        nodes = math.ceil(app / target / usable)
        pods = math.ceil(api / target / params["api_pod_cores"])
        postgres = journeys * unit["postgres_core_s"] / target
        writes = postgres * (1 - unit["read_share"])
        reads = postgres * unit["read_share"]
        primary = even_vcpus(writes)
        replicas = math.ceil(reads / database["replica_vcpus"]) if reads else 0

        def sql_price(vcpus):
            return vcpus * sql["vcpu_per_hour"] + (
                vcpus * database["memory_gib_per_vcpu"] * sql["memory_gib_per_hour"]
            )

        factor = sql["high_availability_factor"] if database["high_availability"] else 1
        database_cost = factor * sql_price(primary) + replicas * sql_price(
            database["replica_vcpus"]
        )
        settings = params["redis"]
        redis = max(
            settings["min_vcpus"],
            even_vcpus(
                journeys * unit["requests_per_journey"] / settings["requests_per_vcpu"] / target
            ),
        )
        redis_cost = e2_price(pricing, redis, redis * settings["memory_gib_per_vcpu"])
        generator = params["generator"]
        generator_cores = journeys * unit["generator_core_s"] / generator["max_core_share"]
        generators = math.ceil(generator_cores / generator["vcpus"])
        generator_cost = generators * e2_price(pricing, generator["vcpus"], generator["memory_gib"])
        cluster_cost = pricing["session"]["gke_management_per_hour"] + nodes * node_price
        rows.append(
            {
                "shoppers": shoppers,
                "journeys_per_s": round(journeys, 1),
                "orders_per_min": round(journeys * unit["orders_per_journey"] * 60),
                "requests_per_s": round(journeys * unit["requests_per_journey"]),
                "app_cores_used": round(app, 1),
                "api_pods": pods,
                "nodes": nodes,
                "node_type": node["machine_type"],
                "db_connections": pods * database["connections_per_api_pod"],
                "db_cores_needed": round(postgres, 1),
                "db_primary_vcpus": primary,
                "db_primary_fits": primary <= sql["max_vcpus"],
                "db_read_replicas": replicas,
                "db_replica_vcpus": database["replica_vcpus"],
                "redis_vcpus": redis,
                "generator_vms": generators,
                "compute_vcpus_quota": nodes * node["vcpus"]
                + redis
                + generators * generator["vcpus"],
                "cluster_usd_per_hour": round(cluster_cost, 2),
                "database_usd_per_hour": round(database_cost, 2),
                "redis_usd_per_hour": round(redis_cost, 2),
                "system_usd_per_hour": round(cluster_cost + database_cost + redis_cost, 2),
                "generator_usd_per_hour": round(generator_cost, 2),
            }
        )
    inputs = {
        "per_journey": {key: round(value, 4) for key, value in unit.items()},
        "think_time_s": params["think_time_s"],
        "journeys_per_shopper_per_s": round(rate, 4),
        "journeys_per_shopper_per_s_with_journey_time": round(
            1 / (think + unit["journey_seconds"]), 4
        ),
        "target_utilization": target,
        "node": node,
        "node_usd_per_hour": round(node_price, 4),
        "database": database,
        "assumptions": assumptions(params),
    }
    return rows, inputs
