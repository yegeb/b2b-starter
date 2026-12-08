"""Tests of the P6 telemetry export: series assembly, gaps, alignment and the sampler.

The fixtures under fixtures/telemetry hold the records of the local
calibration run 3a14382-p1cal3-calibration-u4-r1, recorded kubectl answers
and a cluster sampler file. The Cloud Monitoring responses follow the
``timeSeries.list`` response format. No test needs Google Cloud.
"""

import csv
import json
import os
import shutil
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
from contextlib import redirect_stdout
from io import BytesIO, StringIO
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import export_telemetry  # noqa: E402
import run_load  # noqa: E402
from b2b_load import monitoring  # noqa: E402
from b2b_load.telemetry import (  # noqa: E402
    Series,
    TelemetryError,
    address_resolver,
    check_alignment,
    cluster_nodes,
    cluster_series,
    deployment_of,
    entity_lives,
    entity_rows,
    format_utc,
    gaps,
    grid,
    instant_observation,
    parse_duration,
    parse_quantity,
    parse_utc,
    phase_lookup,
    pod_deployment,
    row_status,
    sample,
    summarize_cluster,
    window_observation,
)

FIXTURES = HERE / "fixtures" / "telemetry"
RUN = FIXTURES / "run"
TARGETS = json.loads((HERE.parent / "telemetry_targets.json").read_text())
DEPLOYMENTS = TARGETS["deployments"]
# The calibration run: the Locust test ran from 14:41:43.154 to 14:41:53.761.
FIRST, LAST = 1796222503, 1796222513


def kubectl_fixture(name):
    return json.loads((FIXTURES / "kubectl" / f"{name}.json").read_text())


def page(points, metric_type="kubernetes.io/node/cpu/core_usage_time", labels=None):
    """One ``timeSeries.list`` page with one reduced time series."""
    return {
        "timeSeries": [
            {
                "metric": {"type": metric_type, "labels": labels or {}},
                "resource": {"type": "k8s_node", "labels": {"project_id": "b2b-starter-48a"}},
                "metricKind": "GAUGE",
                "valueType": "DOUBLE",
                "points": [
                    {"interval": {"startTime": end, "endTime": end}, "value": value}
                    for end, value in points
                ],
            }
        ],
        "unit": "1",
    }


class TimeTest(unittest.TestCase):
    def test_parses_monitoring_and_locust_timestamps(self):
        self.assertEqual(parse_utc("2026-12-02T14:41:43Z"), 1796222503.0)
        self.assertAlmostEqual(parse_utc("2026-12-02T14:41:43.154Z"), 1796222503.154, places=6)
        self.assertAlmostEqual(
            parse_utc("2026-12-02T14:41:43.123456789Z"), 1796222503.123456789, places=6
        )
        self.assertEqual(parse_utc("2026-12-02T14:41:42+00:00"), 1796222502.0)
        self.assertEqual(parse_utc("2026-12-02T17:41:43+03:00"), 1796222503.0)
        with self.assertRaises(TelemetryError):
            parse_utc("2026-12-02 14:41:43")

    def test_grid_uses_the_whole_seconds_of_the_window(self):
        self.assertEqual(
            grid(1796222503.154, 1796222506.9, 1), [FIRST, 1796222504, 1796222505, 1796222506]
        )
        self.assertEqual(grid(1000.5, 1010.0, 5), [1000, 1005, 1010])
        with self.assertRaises(TelemetryError):
            grid(10, 5, 1)
        with self.assertRaises(TelemetryError):
            grid(0, 5, 0)


class SampleTest(unittest.TestCase):
    def test_an_aligned_point_covers_its_period_and_not_the_next(self):
        series = Series("node_cpu_cores", "cores", "cloud_monitoring", resolution_s=60)
        series.observations = [window_observation(1060, 60, 0.5), window_observation(1120, 60, 0.9)]
        rows = sample(series, [1000, 1001, 1060, 1061, 1120, 1121])
        self.assertEqual(
            [(t, v) for t, v, _ in rows],
            [(1000, None), (1001, 0.5), (1060, 0.5), (1061, 0.9), (1120, 0.9), (1121, None)],
        )
        self.assertEqual(rows[1][2], 1060)

    def test_a_sample_covers_its_own_second_and_expires_after_its_maximum_age(self):
        series = Series("api_hpa_desired_replicas", "count", "cluster", resolution_s=10)
        series.observations = [instant_observation(1000, 10, 2), instant_observation(1005, 10, 3)]
        values = [v for _, v, _ in sample(series, range(999, 1017))]
        self.assertEqual(values, [None] + [2] * 5 + [3] * 11 + [None])

    def test_a_series_without_observations_is_all_gaps(self):
        rows = sample(Series("redis_vm_memory_percent", "percent", "cloud_monitoring"), [1, 2, 3])
        self.assertEqual([v for _, v, _ in rows], [None, None, None])
        self.assertEqual(
            gaps(rows, 1),
            [
                {
                    "start_utc": "1970-01-01T00:00:01.000Z",
                    "end_utc": "1970-01-01T00:00:03.000Z",
                    "seconds": 3,
                }
            ],
        )

    def test_a_request_count_covers_the_whole_life_of_its_pod(self):
        # The pod runs from 1000 to 1600, but writes access lines only in its
        # last minute. The minutes without requests count as zero, not as
        # outside the life of the pod.
        cpu = Series("pod_cpu_cores", "cores", "cloud_monitoring", resolution_s=60)
        cpu.entity = "api-1"
        cpu.observations = [window_observation(t, 60, 0.5) for t in range(1060, 1601, 60)]
        requests = Series("api_pod_requests_per_s", "1/s", "cloud_monitoring", resolution_s=60)
        requests.entity = "api-1"
        requests.absent_value = 0.0
        requests.observations = [window_observation(1600, 60, 10.0)]
        idle = Series("node_cpu_cores", "cores", "cloud_monitoring", resolution_s=60)
        idle.entity = "node-a"
        ticks = list(range(900, 1700, 10))
        lives = entity_lives([cpu, requests, idle], ticks)
        self.assertEqual(lives, {"api-1": (1010, 1600)})
        rows = entity_rows(requests, ticks, lives["api-1"])
        self.assertEqual((rows[0][0], rows[-1][0]), (1010, 1600))
        self.assertEqual(sum(1 for _, value, _ in rows if value == 0.0), 54)
        self.assertEqual(sum(value for _, value, _ in rows) / len(rows), 10.0 * 6 / 60)
        # Without the life, the rows end where the observations end.
        rows = entity_rows(requests, ticks)
        self.assertEqual((rows[0][0], rows[-1][0]), (1550, 1600))
        # A series that writes a point while its entity lives has gaps, not zeros.
        self.assertEqual(entity_rows(cpu, ticks, (900, 1690))[0][0], 1010)

    def test_gaps_lists_each_run_of_missing_values(self):
        rows = [(10, None, None), (11, 1.0, 11), (12, None, None), (13, None, None), (14, 2.0, 14)]
        self.assertEqual([g["seconds"] for g in gaps(rows, 1)], [1, 2])


class AlignmentTest(unittest.TestCase):
    def test_the_calibration_history_aligns_with_the_grid(self):
        ticks = grid(
            parse_utc("2026-12-02T14:41:43.154Z"), parse_utc("2026-12-02T14:41:53.761Z"), 1
        )
        result = check_alignment(list(range(FIRST, LAST + 1)), ticks, 1)
        self.assertTrue(result["passed"], result)
        self.assertEqual((result["max_offset_s"], result["start_offset_s"]), (0, 0))

    def test_a_history_that_starts_late_fails(self):
        result = check_alignment(list(range(FIRST + 3, LAST + 1)), list(range(FIRST, LAST + 1)), 1)
        self.assertFalse(result["passed"])
        self.assertEqual(result["start_offset_s"], 3)

    def test_history_between_coarse_grid_points_passes_within_one_interval(self):
        result = check_alignment([1001, 1003, 1007, 1009], [1000, 1005, 1010], 5)
        self.assertTrue(result["passed"], result)
        self.assertEqual(result["max_offset_s"], 2)

    def test_an_empty_history_fails(self):
        self.assertFalse(check_alignment([], [1, 2], 1)["passed"])


class PhaseTest(unittest.TestCase):
    def test_names_the_phase_of_a_timestamp(self):
        lookup = phase_lookup(
            [
                {
                    "phase": "ramp",
                    "start": "2026-12-02T14:41:58.153Z",
                    "end": "2026-12-02T14:42:03.153Z",
                },
                {
                    "phase": "measure",
                    "start": "2026-12-02T14:42:03.153Z",
                    "end": "2026-12-02T14:42:33.153Z",
                },
            ]
        )
        self.assertEqual(lookup(parse_utc("2026-12-02T14:41:59Z")), "ramp")
        self.assertEqual(lookup(parse_utc("2026-12-02T14:42:04Z")), "measure")
        self.assertEqual(lookup(parse_utc("2026-12-02T14:42:40Z")), "run")
        self.assertEqual(phase_lookup(None)(0), "run")


class ClusterSummaryTest(unittest.TestCase):
    def test_parses_kubernetes_quantities(self):
        self.assertAlmostEqual(parse_quantity("181234567n"), 0.181234567)
        self.assertEqual(parse_quantity("250m"), 0.25)
        self.assertEqual(parse_quantity("2"), 2)
        self.assertEqual(parse_quantity("262144Ki"), 256 * 2**20)
        self.assertEqual(parse_quantity("1Gi"), 2**30)
        with self.assertRaises(TelemetryError):
            parse_quantity("12XB")

    def test_attributes_pods_to_deployments_by_name(self):
        self.assertEqual(deployment_of("api-7d9f8c6b5-qz4tw", DEPLOYMENTS), "api")
        self.assertEqual(deployment_of("storefront-6b7c8d9f5-x2k4m", DEPLOYMENTS), "storefront")
        # The pod of a Job named "api-migrate" is not an API pod.
        self.assertIsNone(deployment_of("api-migrate-x9z8w", DEPLOYMENTS))
        self.assertIsNone(deployment_of("kube-dns-6f8d5b7c9-hx2lm", DEPLOYMENTS))
        # The placeholders of the API headroom (#69) are not API pods.
        self.assertIsNone(deployment_of("api-headroom-7d9f8c6b5-qz4tw", DEPLOYMENTS))

    def test_names_the_deployment_of_a_pod(self):
        self.assertEqual(pod_deployment("api-7d9f8c6b5-qz4tw"), "api")
        self.assertEqual(pod_deployment("api-headroom-7d9f8c6b5-qz4tw"), "api-headroom")
        self.assertIsNone(pod_deployment("api-migrate-x9z8w"))
        self.assertIsNone(pod_deployment("api-a"))

    def test_summarizes_hpa_deployments_pending_pods_nodes_and_usage(self):
        summary = summarize_cluster(
            kubectl_fixture("objects"),
            kubectl_fixture("pending"),
            kubectl_fixture("usage"),
            DEPLOYMENTS,
            "api",
            "b2b",
        )
        self.assertEqual((summary["nodes"]["count"], summary["nodes"]["ready"]), (2, 1))
        # The machine type and the allocatable CPU and memory of each node.
        self.assertEqual(
            summary["nodes"]["by_name"]["gke-b2b-gke-default-pool-1a2b3c4d-x7k2"],
            {
                "machine_type": "e2-standard-4",
                "zone": "us-central1-a",
                "allocatable_cpu_cores": 3.92,
                "allocatable_memory_bytes": 13134472 * 2**10,
                "ready": True,
                "unschedulable": False,
            },
        )
        self.assertIsNone(
            summary["nodes"]["by_name"]["gke-b2b-gke-default-pool-1a2b3c4d-p9q4"]["machine_type"]
        )
        self.assertEqual(summary["hpa"]["desired"], 3)
        self.assertEqual(summary["hpa"]["current"], 2)
        # The CPU metric, not the memory metric that comes first.
        self.assertEqual(summary["hpa"]["cpu_utilization_percent"], 87)
        self.assertEqual(summary["hpa"]["scaling_limited"], "False")
        self.assertEqual(
            summary["deployments"]["api"], {"spec": 3, "ready": 2, "available": 2, "updated": 3}
        )
        self.assertEqual(summary["deployments"]["storefront"]["ready"], 0)
        # The cluster has three Pending pods and an evicted placeholder. Only one
        # is an API pod of the namespace. That pod has no node. The other two have
        # a node and are starting. The placeholder is counted apart.
        self.assertEqual(
            summary["pending"],
            {
                "total": 3,
                "unschedulable": 1,
                "starting": 2,
                "placeholders": 1,
                "by_deployment": {"api": 1, "worker": 0, "storefront": 0},
                "unschedulable_by_deployment": {"api": 1, "worker": 0, "storefront": 0},
            },
        )
        self.assertAlmostEqual(summary["usage"]["api"]["cpu_cores"], 0.431234567)
        self.assertEqual(summary["usage"]["api"]["memory_bytes"], 556 * 2**20)
        self.assertEqual(summary["usage"]["api"]["pods"], 2)
        self.assertEqual(summary["usage"]["api"]["ts"], parse_utc("2026-12-02T14:41:40Z"))
        self.assertEqual(summary["usage"]["api"]["window_s"], 15)
        self.assertEqual(summary["usage"]["worker"]["pods"], 1)
        # The storefront pod has no measurement, which is not the same as no use.
        self.assertNotIn("storefront", summary["usage"])

    def test_records_the_node_and_the_address_of_each_pod(self):
        summary = summarize_cluster(
            kubectl_fixture("objects"),
            None,
            None,
            DEPLOYMENTS,
            "api",
            "b2b",
            pods=kubectl_fixture("pods"),
        )
        placement = summary["placement"]
        # A pod that is being deleted is left out; a pod without a node stays.
        self.assertEqual(
            set(placement),
            {"api-7d9f8c6b5-k2m8p", "api-headroom-669776497d-gfkrl", "api-7d9f8c6b5-q8r2t"},
        )
        self.assertEqual(
            placement["api-7d9f8c6b5-k2m8p"],
            {
                "deployment": "api",
                "node": "gke-b2b-gke-default-pool-1a2b3c4d-x7k2",
                "ip": "10.20.4.20",
                "phase": "Running",
                "ready": True,
                "priority": 0,
                "lifecycle": {"uid": "u-api-1"},
            },
        )
        # A placeholder is named by its own Deployment, not counted as an API pod.
        headroom = placement["api-headroom-669776497d-gfkrl"]
        self.assertEqual((headroom["deployment"], headroom["priority"]), ("api-headroom", -1))
        self.assertIsNone(placement["api-7d9f8c6b5-q8r2t"]["node"])
        self.assertEqual(summary["pods"]["api"]["pods"], 2)

    def test_records_api_pod_lifecycle_transitions(self):
        pods = kubectl_fixture("pods")
        pod = next(
            item for item in pods["items"] if item["metadata"]["name"] == "api-7d9f8c6b5-k2m8p"
        )
        pod["metadata"].update(uid="one-pod", creationTimestamp=format_utc(FIRST))
        pod["status"]["conditions"] = [
            {"type": "PodScheduled", "status": "True", "lastTransitionTime": format_utc(FIRST + 1)},
            {"type": "Ready", "status": "False", "lastTransitionTime": format_utc(FIRST + 2)},
        ]
        summary = summarize_cluster(None, None, None, DEPLOYMENTS, "api", "b2b", pods=pods)
        lifecycle = summary["placement"][pod["metadata"]["name"]]["lifecycle"]
        self.assertEqual(
            lifecycle,
            {"uid": "one-pod", "created": format_utc(FIRST), "scheduled": format_utc(FIRST + 1)},
        )

    def test_resolves_a_client_address_to_the_pod_that_had_it_at_that_time(self):
        def record(ts, placement):
            return {"kind": "sample", "ts": ts, "utc": format_utc(ts), "summary": placement}

        first = {"placement": {"api-7d9f8c6b5-k2m8p": {"ip": "10.20.4.20", "node": "n1"}}}
        later = {
            "placement": {
                "api-7d9f8c6b5-q8r2t": {"ip": "10.20.4.20", "node": "n2", "deployment": "api"}
            }
        }
        resolve = address_resolver(
            [record(100, first), record(110, first), record(200, later), {"kind": "sample"}]
        )
        self.assertEqual(resolve("10.20.4.20", 105), ("api-7d9f8c6b5-k2m8p", {"node": "n1"}))
        self.assertEqual(
            resolve("10.20.4.20", 190), ("api-7d9f8c6b5-q8r2t", {"deployment": "api", "node": "n2"})
        )
        self.assertEqual(resolve("10.20.9.9", 105), ("10.20.9.9", {}))

    def test_lists_each_node_with_its_facts_and_when_it_was_seen(self):
        summary = summarize_cluster(
            kubectl_fixture("objects"), None, None, DEPLOYMENTS, "api", "b2b"
        )
        records = [
            {"kind": "sample", "ts": 1, "utc": "a", "summary": summary},
            {"kind": "sample", "ts": 2, "utc": "b", "summary": {}},
            {"kind": "sample", "ts": 3, "utc": "c", "summary": summary},
        ]
        nodes = cluster_nodes(records)
        node = nodes["gke-b2b-gke-default-pool-1a2b3c4d-x7k2"]
        self.assertEqual((node["first_utc"], node["last_utc"]), ("a", "c"))
        self.assertEqual(node["machine_type"], "e2-standard-4")

    def test_a_failed_source_leaves_its_fields_out(self):
        summary = summarize_cluster(
            None, kubectl_fixture("pending"), None, DEPLOYMENTS, "api", "b2b"
        )
        self.assertEqual(set(summary), {"pending"})

    def test_parses_go_durations(self):
        self.assertEqual(parse_duration("15s"), 15)
        self.assertAlmostEqual(parse_duration("15.071s"), 15.071)
        self.assertEqual(parse_duration("1m0s"), 60)
        self.assertEqual(parse_duration("500ms"), 0.5)
        with self.assertRaises(TelemetryError):
            parse_duration("15 s")

    def test_a_repeated_measurement_does_not_renew_its_value(self):
        def record(ts, measured):
            usage = {"cpu_cores": 0.5, "memory_bytes": 1.0, "pods": 1}
            usage.update(ts=measured, window_s=15.0)
            return {"ts": ts, "summary": {"usage": {"api": usage}}}

        samples = [record(1000, 995), record(1005, 1000), record(1010, 1000), record(1015, 1000)]
        series = cluster_series(samples, {"api": "api"}, max_age=10)
        usage = next(s for s in series if s.name == "api_cpu_cores_metrics_api")
        self.assertEqual([o.source_ts for o in usage.observations], [995, 1000])
        values = [v for _, v, _ in sample(usage, [980, 981, 1000, 1010, 1011])]
        self.assertEqual(values, [None, 0.5, 0.5, 0.5, None])


class MonitoringTest(unittest.TestCase):
    def query(self, name):
        return next(q for q in monitoring.build_queries(TARGETS) if q.series == name)

    def test_builds_one_query_for_each_series_of_the_brief(self):
        names = {q.series for q in monitoring.build_queries(TARGETS)}
        for key in DEPLOYMENTS:
            self.assertIn(f"{key}_cpu_cores", names)
            self.assertIn(f"{key}_memory_bytes", names)
        for name in ("node_count", "node_cpu_cores", "node_memory_bytes"):
            self.assertIn(name, names)
        for vm in ("postgres", "redis"):
            for suffix in ("cpu_percent", "memory_percent", "memory_bytes"):
                self.assertIn(f"{vm}_vm_{suffix}", names)
        # The generator VM has no Ops Agent, so it has no memory series.
        self.assertIn("generator_vm_cpu_percent", names)
        self.assertNotIn("generator_vm_memory_percent", names)
        for function in TARGETS["functions"]:
            self.assertIn(f"{function}_function_instances_active", names)
            self.assertIn(f"{function}_function_instances_idle", names)
            self.assertIn(f"{function}_function_billable_instance_s_per_s", names)

    def test_filters_select_the_deployment_pods_and_the_ops_agent_memory(self):
        api = self.query("api_cpu_cores")
        self.assertIn('resource.labels.namespace_name="b2b"', api.filter)
        self.assertIn(
            'resource.labels.pod_name=monitoring.regex.full_match("api-[bcdfghjklmnpqrstvwxz2456789]{1,10}-'
            '[bcdfghjklmnpqrstvwxz2456789]{5}")',
            api.filter,
        )
        self.assertNotIn("\\", api.filter)
        memory = self.query("postgres_vm_memory_percent")
        self.assertIn('metric.type="agent.googleapis.com/memory/percent_used"', memory.filter)
        self.assertIn('metadata.system_labels.name="b2b-postgres"', memory.filter)
        self.assertIn('metric.labels.state="used"', memory.filter)

    def test_entity_queries_keep_every_node_and_pod_apart(self):
        queries = {q.series: q for q in monitoring.entity_queries(TARGETS)}
        for name in (
            "node_cpu_cores",
            "node_cpu_allocatable_cores",
            "node_cpu_allocatable_percent",
            "node_memory_bytes",
            "node_memory_allocatable_percent",
        ):
            self.assertEqual(queries[name].group_by, ("resource.labels.node_name",), name)
            self.assertEqual(queries[name].record_name, f"{name}_by_node_name")
        pods = queries["pod_cpu_cores"]
        self.assertEqual(
            pods.group_by, ("resource.labels.pod_name", "metadata.system_labels.node_name")
        )
        self.assertIn('resource.labels.namespace_name="b2b"', pods.filter)
        requests = queries["api_pod_requests_per_s"]
        self.assertIn('metric.type="logging.googleapis.com/log_entry_count"', requests.filter)
        self.assertIn("monitoring.regex.full_match", requests.filter)
        self.assertTrue(requests.absent_is_zero)
        # A per-entity query does not overwrite the recording of the pool query.
        self.assertEqual(self.query("node_cpu_cores").record_name, "node_cpu_cores")
        params = dict(monitoring.request_params(requests, 0, 120, 60))
        self.assertEqual(params["aggregation.crossSeriesReducer"], "REDUCE_SUM")

    def test_entity_series_carry_their_attributes_and_count_a_minute_without_lines_as_zero(self):
        query = next(
            q for q in monitoring.entity_queries(TARGETS) if q.series == "api_pod_requests_per_s"
        )
        pages = [
            grouped_page({"api-7d9f8c6b5-k2m8p": (6.0, NODE_A)}, "pod_name"),
            # The second page, and a series without a pod name, which is left out.
            {"timeSeries": [{"resource": {"labels": {}}, "points": []}]},
        ]
        pages[0]["timeSeries"][0]["points"].append(
            {"interval": {"endTime": "2026-12-02T14:40:00Z"}, "value": {"int64Value": "3"}}
        )
        (series,) = monitoring.response_entity_series(query, pages, 60)
        self.assertEqual(
            (series.entity, series.attributes), ("api-7d9f8c6b5-k2m8p", {"node_name": NODE_A})
        )
        start = parse_utc("2026-12-02T14:39:00Z")
        rows = sample(series, [int(start) + 30, int(start) + 90, int(start) + 150])
        # 14:40:00-14:41:00 has no point inside the life of the pod: no request.
        self.assertEqual([v for _, v, _ in rows], [3.0, 0.0, 6.0])

    def test_reads_a_metadata_label_and_refuses_an_unknown_field(self):
        item = {"metadata": {"systemLabels": {"node_name": "n1"}}, "resource": {"labels": {}}}
        self.assertEqual(monitoring._label(item, "metadata.system_labels.node_name"), "n1")
        self.assertIsNone(monitoring._label(item, "resource.labels.pod_name"))
        with self.assertRaises(TelemetryError):
            monitoring._label(item, "node_name")

    def test_the_inventory_names_each_role_and_a_resize_in_the_window(self):
        query = monitoring.inventory_query(TARGETS)
        self.assertIn("b2b-postgres|b2b-redis|b2b-locust|gke-b2b-gke-.*", query.filter)
        start, end = parse_utc("2026-12-02T14:40:00Z"), parse_utc("2026-12-02T14:50:00Z")

        def series(name, machine, points):
            return {
                "metric": {"labels": {"instance_name": name}},
                "metadata": {"systemLabels": {"machine_type": machine}},
                "points": [
                    {"interval": {"endTime": t}, "value": {"doubleValue": v}} for t, v in points
                ],
            }

        pages = [
            {
                "timeSeries": [
                    # The response lists the newer machine type first.
                    series("b2b-postgres", "e2-standard-4", [("2026-12-02T14:48:00Z", 4.0)]),
                    series("b2b-postgres", "e2-medium", [("2026-12-02T14:42:00Z", 2.0)]),
                    # A point an hour before the window does not count.
                    series("b2b-locust", "e2-standard-8", [("2026-12-02T13:40:00Z", 8.0)]),
                    series(
                        "gke-b2b-gke-pool-1-abcd", "e2-standard-4", [("2026-12-02T14:41:00Z", 4)]
                    ),
                ]
            }
        ]
        inventory = monitoring.machine_inventory(pages, TARGETS, start, end)
        self.assertEqual(set(inventory), {"b2b-postgres", "gke-b2b-gke-pool-1-abcd"})
        self.assertEqual(inventory["b2b-postgres"]["role"], "postgres")
        self.assertEqual(inventory["b2b-postgres"]["machine_types"], ["e2-medium", "e2-standard-4"])
        self.assertEqual(inventory["b2b-postgres"]["machine_type"], "e2-standard-4")
        self.assertEqual(inventory["b2b-postgres"]["reserved_cores"], 4.0)
        self.assertEqual(inventory["gke-b2b-gke-pool-1-abcd"]["role"], "node")

    def test_a_target_name_with_a_quote_is_refused(self):
        targets = json.loads(json.dumps(TARGETS))
        targets["vms"]["redis"] = 'b2b"redis'
        with self.assertRaises(TelemetryError):
            monitoring.build_queries(targets)

    def test_request_interval_pads_one_period_on_each_side(self):
        params = dict(
            monitoring.request_params(
                self.query("node_cpu_cores"), 1796222503.154, 1796222513.761, 60
            )
        )
        self.assertEqual(params["interval.startTime"], "2026-12-02T14:40:43.154Z")
        self.assertEqual(params["interval.endTime"], "2026-12-02T14:43:00.000Z")
        self.assertEqual(params["aggregation.alignmentPeriod"], "60s")
        self.assertEqual(params["aggregation.perSeriesAligner"], "ALIGN_RATE")
        self.assertEqual(params["aggregation.crossSeriesReducer"], "REDUCE_SUM")

    def test_parses_double_and_int64_points_and_scales_ratios(self):
        cpu = self.query("postgres_vm_cpu_percent")
        series = monitoring.response_series(
            cpu,
            [
                page(
                    [
                        ("2026-12-02T14:42:00Z", {"doubleValue": 0.125}),
                        ("2026-12-02T14:41:00Z", {"doubleValue": 0.5}),
                    ]
                )
            ],
            60,
        )
        rows = sample(series, [FIRST, LAST])
        self.assertEqual([v for _, v, _ in rows], [12.5, 12.5])
        nodes = monitoring.response_series(
            self.query("node_count"), [page([("2026-12-02T14:42:00Z", {"int64Value": "2"})])], 60
        )
        self.assertEqual(nodes.observations[0].value, 2.0)

    def test_an_empty_response_is_a_series_of_gaps(self):
        series = monitoring.response_series(self.query("node_count"), [{}], 60)
        self.assertEqual([v for _, v, _ in sample(series, [FIRST])], [None])

    def test_instance_counts_are_split_by_state(self):
        # An instance that is idle and then active in one minute is in both
        # series, but no series adds the two states.
        for state in ("active", "idle"):
            query = self.query(f"image_function_instances_{state}")
            self.assertIn(f'metric.labels.state="{state}"', query.filter)
            self.assertEqual((query.aligner, query.reducer), ("ALIGN_MAX", "REDUCE_SUM"))

    def test_a_function_without_a_point_is_zero_only_when_it_reported_before(self):
        query = self.query("image_function_instances_active")
        params = dict(monitoring.request_params(query, FIRST, LAST, 60))
        self.assertEqual(params["interval.startTime"], format_utc(FIRST - 6 * 3600))
        earlier = page([("2026-12-02T12:00:00Z", {"int64Value": "1"})])
        idle = monitoring.response_series(query, [earlier], 60)
        rows = sample(idle, [FIRST, LAST])
        self.assertEqual(rows, [(FIRST, 0.0, None), (LAST, 0.0, None)])
        self.assertEqual(row_status(*rows[0][1:]), "no_point_zero")
        unknown = monitoring.response_series(query, [{}], 60)
        self.assertEqual(row_status(*sample(unknown, [FIRST])[0][1:]), "gap")

    def test_more_than_one_reduced_series_is_an_error(self):
        two = page([("2026-12-02T14:42:00Z", {"doubleValue": 1})])
        two["timeSeries"] *= 2
        with self.assertRaises(TelemetryError):
            monitoring.response_series(self.query("node_cpu_cores"), [two], 60)

    def test_sums_ingested_bytes_by_resource_type_over_pages(self):
        first = page(
            [("2026-12-02T14:42:00Z", {"int64Value": "1000"})],
            labels={"resource_type": "gce_instance"},
        )
        second = page(
            [("2026-12-02T14:43:00Z", {"int64Value": "500"})],
            labels={"resource_type": "gce_instance"},
        )
        # The window holds 30 s of the first period and 15 s of the second.
        start, end = parse_utc("2026-12-02T14:41:30Z"), parse_utc("2026-12-02T14:42:15Z")
        self.assertEqual(
            monitoring.volume_totals([first, second], start, end, 60), {"gce_instance": 625}
        )
        outside = page(
            [("2026-12-02T14:41:00Z", {"int64Value": "9000"})],
            labels={"resource_type": "gce_instance"},
        )
        self.assertEqual(monitoring.volume_totals([outside], start, end, 60), {})

    def test_client_follows_page_tokens_records_and_replays(self):
        query = self.query("node_cpu_cores")
        first = page([("2026-12-02T14:41:00Z", {"doubleValue": 0.3})])
        first["nextPageToken"] = "next"
        second = page([("2026-12-02T14:42:00Z", {"doubleValue": 0.4})])
        calls = []

        def fetch(url, headers):
            calls.append(url)
            return json.dumps(second if "pageToken=next" in url else first).encode()

        with tempfile.TemporaryDirectory() as tmp:
            client = monitoring.MonitoringClient(
                "b2b-starter-48a", record_dir=Path(tmp), fetch=fetch
            )
            client._token = "test"
            pages = client.pages(query, FIRST, LAST, 60)
            self.assertEqual((len(calls), client.calls, client.points), (2, 2, 2))
            self.assertIn("/projects/b2b-starter-48a/timeSeries?", calls[0])
            recorded = json.loads((Path(tmp) / "node_cpu_cores.json").read_text())
            self.assertNotIn("test", json.dumps(recorded))
            replay = monitoring.MonitoringClient("b2b-starter-48a", replay_dir=Path(tmp))
            self.assertEqual(replay.pages(query, FIRST, LAST, 60), pages)
            with self.assertRaises(TelemetryError):
                replay.pages(self.query("node_count"), FIRST, LAST, 60)


NODE_A = "gke-b2b-gke-default-pool-1a2b3c4d-x7k2"
NODE_B = "gke-b2b-gke-default-pool-1a2b3c4d-p9q4"
NODE_POINTS = {NODE_A: (0.9, None), NODE_B: (0.3, None)}
POD_POINTS = {
    "api-7d9f8c6b5-k2m8p": (0.6, NODE_A),
    "api-7d9f8c6b5-w4x9z": (0.2, NODE_B),
    "api-headroom-669776497d-gfkrl": (0.0, NODE_B),
}
REQUEST_POINTS = {"api-7d9f8c6b5-k2m8p": (6.0, NODE_A), "api-7d9f8c6b5-w4x9z": (2.0, NODE_B)}
INVENTORY = {
    "timeSeries": [
        {
            "metric": {"labels": {"instance_name": name}},
            "metadata": {"systemLabels": {"machine_type": machine}},
            "points": [
                {
                    "interval": {"endTime": "2026-12-02T14:42:00Z"},
                    "value": {"doubleValue": cores},
                }
            ],
        }
        for name, machine, cores in (
            ("b2b-postgres", "e2-standard-4", 4),
            ("b2b-redis", "e2-small", 0.5),
            (NODE_A, "e2-standard-4", 4),
        )
    ]
}


def grouped_page(points: dict, label: str) -> dict:
    """One ``timeSeries.list`` page grouped by a resource label, with the node of a pod."""
    series = []
    for name, (value, node) in points.items():
        item = {
            "resource": {"labels": {"project_id": "b2b-starter-48a", label: name}},
            "points": [
                {"interval": {"endTime": "2026-12-02T14:42:00Z"}, "value": {"doubleValue": value}}
            ],
        }
        if node:
            item["metadata"] = {"systemLabels": {"node_name": node}}
        series.append(item)
    return {"timeSeries": series}


def fake_monitoring(url, headers):
    """Answer each Monitoring request like the API would for the calibration window.

    The image function reported no point, and the Redis Ops Agent stopped
    after 14:41:00, so those series have gaps. The notification function
    last had an instance at 13:00, so it was idle during the run.
    """
    from urllib.parse import parse_qs, urlparse

    query = parse_qs(urlparse(url).query)
    flt = query["filter"][0]
    groups = query.get("aggregation.groupByFields", [])
    if "resource.labels.node_name" in groups:
        return json.dumps(grouped_page(NODE_POINTS, "node_name")).encode()
    if "resource.labels.pod_name" in groups:
        points = REQUEST_POINTS if "log_entry_count" in flt else POD_POINTS
        return json.dumps(grouped_page(points, "pod_name")).encode()
    if "metric.labels.instance_name" in groups:
        return json.dumps(INVENTORY).encode()
    if 'service_name="b2b-image"' in flt:
        return b"{}"
    if 'service_name="b2b-notification"' in flt:
        return json.dumps(page([("2026-12-02T13:00:00Z", {"int64Value": "1"})])).encode()
    if "agent.googleapis.com" in flt and "b2b-redis" in flt:
        return json.dumps(page([("2026-12-02T14:41:00Z", {"doubleValue": 31.5})])).encode()
    if "billing/bytes_ingested" in flt:
        return json.dumps(
            page(
                [("2026-12-02T15:00:00Z", {"int64Value": "3600000"})],
                metric_type="logging.googleapis.com/billing/bytes_ingested",
                labels={"resource_type": "gce_instance"},
            )
        ).encode()
    return json.dumps(
        page(
            [
                ("2026-12-02T14:42:00Z", {"doubleValue": 0.25}),
                ("2026-12-02T14:41:00Z", {"doubleValue": 0.2}),
            ]
        )
    ).encode()


class ExportTest(unittest.TestCase):
    def export(self, *extra):
        out = StringIO()
        with redirect_stdout(out):
            code = export_telemetry.main(["--run-dir", str(RUN), "--out", str(self.out), *extra])
        return code, out.getvalue()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = Path(self.tmp.name) / "telemetry"

    def tearDown(self):
        self.tmp.cleanup()

    def rows(self):
        with (self.out / "telemetry.csv").open(newline="") as handle:
            return list(csv.DictReader(handle))

    def values(self, series):
        return [
            (int(r["timestamp"]), r["value"], r["status"])
            for r in self.rows()
            if r["series"] == series
        ]

    def test_exports_the_calibration_run_from_recorded_responses(self):
        # Record the Monitoring responses once, then export again from the recording.
        args = export_telemetry.parse_args(["--run-dir", str(RUN), "--out", str(self.out)])
        with (
            mock.patch.object(monitoring, "_https_get", fake_monitoring),
            mock.patch.object(monitoring, "access_token", return_value="test"),
        ):
            first = export_telemetry.export(args)
        self.assertEqual(
            first["volume"]["monitoring_reads"]["api_calls"],
            len(list(self.out.glob("monitoring/*.json"))),
        )
        replay = Path(self.tmp.name) / "recorded"
        (self.out / "monitoring").rename(replay)
        code, printed = self.export("--replay", str(replay))
        self.assertEqual(code, 0, printed)
        self.assertEqual(
            self.out.joinpath("telemetry.csv").read_bytes().count(b"\n") - 1, len(self.rows())
        )
        report = json.loads((self.out / "telemetry_report.json").read_text())

        # The grid has one point each second of the Locust test, aligned with the history.
        self.assertEqual(report["run_id"], "3a14382-p1cal3-calibration-u4-r1")
        self.assertEqual(report["grid_points"], LAST - FIRST + 1)
        self.assertTrue(report["alignment"]["passed"])
        self.assertEqual(report["alignment"]["history_rows"], 11)
        self.assertEqual(
            self.values("locust_users")[:3],
            [(FIRST, "0", "ok"), (FIRST + 1, "4", "ok"), (FIRST + 2, "4", "ok")],
        )
        self.assertEqual({r["phase"] for r in self.rows()}, {"run"})

        # The HPA and the Deployment status lost the samples of 14:41:51 to 14:41:53.
        hpa = self.values("api_hpa_desired_replicas")
        self.assertEqual([v for _, v, _ in hpa[:8]], ["3"] * 8)
        self.assertEqual([s for _, _, s in hpa[8:]], ["gap"] * 3)
        by_series = {s["series"]: s for s in report["series"]}
        self.assertEqual(by_series["api_hpa_desired_replicas"]["gaps"][0]["seconds"], 3)
        self.assertFalse(by_series["api_hpa_desired_replicas"]["covers_window_end"])
        # The metrics API failed at 14:41:44 and then repeated its measurement of 14:41:45.
        # That measurement expires 4 s later, so usage has a 4 s gap at the end.
        self.assertEqual(
            [s["seconds"] for s in by_series["api_cpu_cores_metrics_api"]["gaps"]], [4]
        )
        usage = next(r for r in self.rows() if r["series"] == "api_cpu_cores_metrics_api")
        self.assertEqual(usage["source_utc"], "2026-12-02T14:41:45.000Z")
        self.assertEqual(by_series["storefront_cpu_cores_metrics_api"]["coverage_percent"], 0.0)
        self.assertEqual(
            report["sources"]["cluster_samples"]["failed_requests"], {"usage": 1, "objects": 1}
        )
        # The generator CPU period ends at 14:41:48, so the first second has no value.
        self.assertEqual(self.values("generator_process_cpu_percent")[0], (FIRST, "", "gap"))
        self.assertEqual(self.values("generator_process_cpu_percent")[1][1], "1.6")

        # Cloud Monitoring series: complete, a 60 s point that ended too early, and no data.
        self.assertTrue(by_series["node_cpu_cores"]["covers_window_start"])
        self.assertEqual(by_series["node_cpu_cores"]["coverage_percent"], 100.0)
        self.assertEqual(by_series["postgres_vm_cpu_percent"]["resolution_s"], 60)
        self.assertEqual(self.values("postgres_vm_cpu_percent")[0][1], "25")
        self.assertEqual(by_series["redis_vm_memory_percent"]["coverage_percent"], 0.0)
        self.assertEqual(by_series["image_function_instances_active"]["gap_seconds"], 11)
        self.assertTrue(
            any("image_function_instances_active: no point" in w for w in report["warnings"])
        )
        idle = by_series["notification_function_instances_active"]
        self.assertEqual((idle["gap_seconds"], idle["no_point_zero_seconds"]), (0, 11))
        self.assertEqual(
            self.values("notification_function_billable_instance_s_per_s")[0],
            (FIRST, "0", "no_point_zero"),
        )
        # Every value sits within its resolution of its source time.
        self.assertEqual(report["alignment"]["series_outside_resolution"], [])
        self.assertEqual(by_series["node_cpu_cores"]["lag_s"], [-17, -7])
        self.assertTrue(report["sources"]["cluster_samples"]["stop_record"])
        gap_row = next(r for r in self.rows() if r["series"] == "image_function_instances_active")
        self.assertEqual(
            (gap_row["value"], gap_row["status"], gap_row["source_utc"]), ("", "gap", "")
        )
        ok_row = next(r for r in self.rows() if r["series"] == "node_cpu_cores")
        self.assertEqual(ok_row["source_utc"], "2026-12-02T14:42:00.000Z")

        # The volume figures for the P4 ledger.
        self.assertEqual(
            report["volume"]["ingested_bytes"]["by_resource_type"]["logging_bytes_ingested"],
            # 3,600,000 bytes in the hour that ends at 15:00, of which 10.607 s are in the window.
            {"gce_instance": 10607},
        )
        self.assertEqual(report["volume"]["ingested_bytes"]["allocation_period_s"], 3600)
        recorded = json.loads((replay / "logging_bytes_ingested.json").read_text())
        self.assertIn(["aggregation.alignmentPeriod", "3600s"], recorded["params"])
        self.assertEqual(report["sources"]["cloud_monitoring"]["replayed_from"], str(replay))
        self.assertIn("redis_vm_memory_percent: 0.0% covered", printed)

        # Each node and each pod over time, with no reduction across nodes.
        with (self.out / "telemetry_entities.csv").open(newline="") as handle:
            entities = list(csv.DictReader(handle))
        node_rows = [r for r in entities if r["series"] == "node_cpu_cores"]
        self.assertEqual({r["entity"] for r in node_rows}, {NODE_A, NODE_B})
        self.assertEqual(len(node_rows), 2 * (LAST - FIRST + 1))
        busy = next(r for r in node_rows if r["entity"] == NODE_A)
        self.assertEqual((busy["value"], busy["status"], busy["phase"]), ("0.9", "ok", "run"))
        requests = {
            r["entity"]: r["value"] for r in entities if r["series"] == "api_pod_requests_per_s"
        }
        self.assertEqual(requests, {"api-7d9f8c6b5-k2m8p": "6", "api-7d9f8c6b5-w4x9z": "2"})
        items = {(i["series"], i["entity"]): i for i in report["entity_series"]}
        pod = items[("pod_cpu_cores", "api-7d9f8c6b5-k2m8p")]
        self.assertEqual(pod["attributes"], {"node_name": NODE_A})
        self.assertEqual(pod["coverage_percent"], 100.0)
        # The pool sum stays in telemetry.csv, once.
        self.assertEqual([i["series"] for i in report["series"]].count("node_cpu_cores"), 1)
        self.assertIn("api_pod_requests_per_s (2)", printed)
        # The machine types of the window, from Cloud Monitoring and the cluster samples.
        instances = report["machines"]["instances"]
        self.assertEqual(
            instances["b2b-redis"],
            {
                "role": "redis",
                "machine_types": ["e2-small"],
                "reserved_cores": 0.5,
                "machine_type": "e2-small",
            },
        )
        self.assertEqual(instances[NODE_A]["role"], "node")
        self.assertIn("redis b2b-redis: e2-small, 0.5 reserved cores", printed)
        # The sampler file of this run is older than the node facts, so it lists no node.
        self.assertEqual(report["machines"]["cluster_nodes"], {})
        self.assertTrue((replay / "node_cpu_cores_by_node_name.json").exists())

    def test_a_replay_of_an_older_recording_without_entity_queries_warns(self):
        args = export_telemetry.parse_args(["--run-dir", str(RUN), "--out", str(self.out)])
        with (
            mock.patch.object(monitoring, "_https_get", fake_monitoring),
            mock.patch.object(monitoring, "access_token", return_value="test"),
        ):
            export_telemetry.export(args)
        replay = Path(self.tmp.name) / "recorded"
        (self.out / "monitoring").rename(replay)
        for query in [*monitoring.entity_queries(TARGETS), monitoring.inventory_query(TARGETS)]:
            (replay / f"{query.record_name}.json").unlink()
        code, printed = self.export("--replay", str(replay))
        self.assertEqual(code, 0, printed)
        report = json.loads((self.out / "telemetry_report.json").read_text())
        self.assertEqual(report["entity_series"], [])
        self.assertNotIn("instances", report["machines"])
        self.assertIn("no response for node_cpu_cores_by_node_name", printed)

    def test_the_data_samples_beside_a_workstation_cluster_sampler_file_are_found(self):
        arm = Path(self.tmp.name) / "arm"
        arm.mkdir()
        shutil.copy(RUN / "cluster_samples.jsonl", arm / "cluster_samples.jsonl")
        (arm / "data_samples.jsonl").write_text(
            json.dumps({"kind": "start", "ts": FIRST, "interval_s": 5})
            + "\n"
            + json.dumps(
                {
                    "kind": "sample",
                    "source": "postgres",
                    "ts": FIRST + 1,
                    "values": {"connections": 6},
                    "clients": [
                        {
                            "addr": "10.20.4.20",
                            "connections": 5,
                            "active": 1,
                            "idle_in_transaction": 0,
                        }
                    ],
                }
            )
            + "\n"
        )
        code, printed = self.export(
            "--no-monitoring", "--cluster-samples", str(arm / "cluster_samples.jsonl")
        )
        self.assertEqual(code, 0, printed)
        report = json.loads((self.out / "telemetry_report.json").read_text())
        self.assertEqual(report["sources"]["data_samples"]["file"], str(arm / "data_samples.jsonl"))
        clients = [i for i in report["entity_series"] if i["series"] == "postgres_client_busy"]
        self.assertEqual([c["entity"] for c in clients], ["10.20.4.20"])
        self.assertEqual(self.values("postgres_connections")[1][1], "6")

    def test_a_local_run_exports_without_monitoring(self):
        code, printed = self.export("--no-monitoring")
        self.assertEqual(code, 0, printed)
        report = json.loads((self.out / "telemetry_report.json").read_text())
        self.assertEqual(report["sources"]["cloud_monitoring"], "skipped")
        self.assertNotIn("node_cpu_cores", {s["series"] for s in report["series"]})
        self.assertTrue(any("no data samples" in w for w in report["warnings"]))
        # Without Cloud Monitoring the entity file holds only its header.
        self.assertEqual(
            (self.out / "telemetry_entities.csv").read_text().splitlines(),
            ["timestamp,utc,phase,series,entity,unit,value,status,source_utc"],
        )

    def test_a_window_outside_the_history_fails_the_alignment_check(self):
        code, printed = self.export("--no-monitoring", "--start", "2026-12-02T14:41:30Z")
        self.assertEqual(code, 1)
        self.assertIn("FAILED", printed)

    def test_a_coarser_grid_still_aligns(self):
        code, _ = self.export("--no-monitoring", "--interval", "5")
        self.assertEqual(code, 0)
        self.assertEqual(
            sorted({ts for ts, _, _ in self.values("locust_users")}), [FIRST, FIRST + 5, FIRST + 10]
        )


def wait_for_samples(path: Path, count: int, timeout: float = 30.0) -> None:
    """Wait until the sampler has written ``count`` samples.

    Each sample starts three kubectl stand-in processes, so on a busy machine
    a sample can take longer than the sampling interval. Waiting for the
    samples instead of a fixed time keeps the tests independent of the speed.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = run_load.read_records(path)
        if sum(1 for r in records if r.get("kind") == "sample") >= count:
            return
        time.sleep(0.05)
    raise AssertionError(f"the sampler wrote fewer than {count} samples in {timeout} s")


class SamplerTest(unittest.TestCase):
    """Run the real sampler process against a kubectl stand-in."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        bin_dir = self.dir / "bin"
        bin_dir.mkdir()
        kubectl = bin_dir / "kubectl"
        kubectl.write_text(
            f"#!{sys.executable}\n"
            "import os, sys\n"
            "if os.environ.get('FAKE_KUBECTL_FAIL'):\n"
            "    sys.stderr.write('error: You must be logged in to the server (Unauthorized)\\n')\n"
            "    sys.exit(1)\n"
            "args = ' '.join(sys.argv[1:])\n"
            "name = 'usage' if '--raw' in args else 'pending' if 'Pending' in args else 'objects'\n"
            "bad = os.environ.get('FAKE_KUBECTL_BAD_ONCE')\n"
            "if bad and name == 'usage' and not os.path.exists(bad):\n"
            "    open(bad, 'w').close()\n"
            '    sys.stdout.write(\'{"items": [{"metadata": {"name": "api-7d9f8c6b5-k2m8p"}}]}\')\n'
            "    sys.exit(0)\n"
            f"fixtures = {str(FIXTURES / 'kubectl')!r}\n"
            "sys.stdout.write(open(os.path.join(fixtures, name + '.json')).read())\n"
        )
        kubectl.chmod(kubectl.stat().st_mode | stat.S_IEXEC)
        # A gcloud stand-in, so that no data sampler of a test reaches a real VM.
        # It prints one probe line for the VM in its command and waits for the
        # end of its input, as the probe loop on a VM does.
        gcloud = bin_dir / "gcloud"
        gcloud.write_text(
            f"#!{sys.executable}\n"
            "import json, sys, time\n"
            "args = ' '.join(sys.argv[1:])\n"
            "values = {'ping_ms': 0.4, 'connected_clients': 5}\n"
            "if 'b2b-postgres' in args:\n"
            "    client = {'addr': '10.20.4.20', 'connections': 5, 'active': 2,\n"
            "              'idle_in_transaction': 1}\n"
            "    values = {'connections': 5, 'max_connections': 150, 'clients': [client]}\n"
            "print(f'{time.time():.3f}\\t{json.dumps(values)}', flush=True)\n"
            "sys.stdin.read()\n"
        )
        gcloud.chmod(gcloud.stat().st_mode | stat.S_IEXEC)
        self.env = {"PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"}
        targets = dict(TARGETS, cluster_sample_interval_s=0.2)
        self.targets = self.dir / "targets.json"
        self.targets.write_text(json.dumps(targets))
        self.args = mock.Mock(telemetry_targets=self.targets)

    def tearDown(self):
        self.tmp.cleanup()

    def test_run_load_starts_and_stops_the_sampler(self):
        with mock.patch.dict(os.environ, self.env):
            process, error = run_load.start_sampler(self.args, self.dir)
            self.assertIsNone(error)
            wait_for_samples(self.dir / "cluster_samples.jsonl", 2)
            self.assertEqual(run_load.stop_sampler(process), 0)
        records = run_load.read_records(self.dir / "cluster_samples.jsonl")
        kinds = [r["kind"] for r in records]
        self.assertEqual((kinds[0], kinds[-1]), ("start", "stop"))
        samples = [r for r in records if r["kind"] == "sample"]
        self.assertGreaterEqual(len(samples), 2)
        self.assertEqual(samples[0]["summary"]["hpa"]["desired"], 3)
        self.assertEqual(records[-1]["samples"], len(samples))

    def test_the_cluster_sampler_starts_and_stops_the_data_sampler(self):
        out = self.dir / "arm" / "cluster_samples.jsonl"
        with mock.patch.dict(os.environ, self.env):
            process = subprocess.Popen(
                [
                    sys.executable,
                    str(HERE.parent / "sample_cluster.py"),
                    "--out",
                    str(out),
                    "--targets",
                    str(self.targets),
                ]
            )
            try:
                wait_for_samples(out, 2)
                data = out.parent / "data_samples.jsonl"
                deadline = time.time() + 20
                while time.time() < deadline and len(run_load.read_records(data)) < 3:
                    time.sleep(0.1)
            finally:
                self.assertEqual(run_load.stop_sampler(process), 0)
        records = run_load.read_records(out)
        self.assertEqual(records[0]["data_sampler"]["file"], str(data))
        self.assertEqual(records[-1]["data_sampler_exit_code"], 0)
        data_records = run_load.read_records(data)
        samples = {r["source"]: r for r in data_records if r["kind"] == "sample"}
        self.assertEqual(samples["postgres"]["clients"][0]["addr"], "10.20.4.20")
        self.assertEqual(samples["redis"]["values"]["connected_clients"], 5)
        # The data sampler wrote its stop record, so it stopped normally.
        self.assertEqual(data_records[-1]["kind"], "stop")

    def test_run_load_leaves_the_data_sampler_to_its_own_option(self):
        with mock.patch.dict(os.environ, self.env):
            process, error = run_load.start_sampler(self.args, self.dir)
            self.assertIsNone(error)
            self.assertEqual(run_load.stop_sampler(process), 0)
        header = run_load.read_records(self.dir / "cluster_samples.jsonl")[0]
        self.assertEqual(header["data_sampler"], {"skipped": "--no-data-samples"})
        self.assertFalse((self.dir / "data_samples.jsonl").exists())

    def test_a_sampler_that_cannot_read_the_cluster_stops_the_run_before_load(self):
        with (
            mock.patch.dict(os.environ, {**self.env, "FAKE_KUBECTL_FAIL": "1"}),
            mock.patch.object(run_load, "SAMPLER_START_TIMEOUT_S", 2),
        ):
            process, error = run_load.start_sampler(self.args, self.dir)
        self.assertIsNone(process)
        self.assertIn("Unauthorized", error)
        self.assertIn("no sample without errors in 2 s", error)

    def test_a_first_sample_with_errors_is_retried(self):
        # The metrics API answers badly once, as while metrics-server moves.
        marker = self.dir / "bad-answer-sent"
        with mock.patch.dict(os.environ, {**self.env, "FAKE_KUBECTL_BAD_ONCE": str(marker)}):
            process, error = run_load.start_sampler(self.args, self.dir)
            self.assertIsNone(error)
            self.assertEqual(run_load.stop_sampler(process), 0)
        self.assertTrue(marker.exists())
        samples = [
            r
            for r in run_load.read_records(self.dir / "cluster_samples.jsonl")
            if r["kind"] == "sample"
        ]
        self.assertIn("usage", samples[0]["errors"])

    def test_an_unexpected_answer_is_recorded_and_sampling_goes_on(self):
        marker = self.dir / "bad-answer-sent"
        with mock.patch.dict(os.environ, {**self.env, "FAKE_KUBECTL_BAD_ONCE": str(marker)}):
            process = subprocess.Popen(
                [
                    sys.executable,
                    str(HERE.parent / "sample_cluster.py"),
                    "--out",
                    str(self.dir / "samples.jsonl"),
                    "--targets",
                    str(self.targets),
                    "--no-data-samples",
                ]
            )
            try:
                wait_for_samples(self.dir / "samples.jsonl", 2)
            finally:
                self.assertEqual(run_load.stop_sampler(process), 0)
        samples = [
            r for r in run_load.read_records(self.dir / "samples.jsonl") if r["kind"] == "sample"
        ]
        self.assertGreaterEqual(len(samples), 2)
        # The pod measurement without a timestamp cost only the usage of the first sample.
        self.assertIn("unexpected answer: KeyError", samples[0]["errors"]["usage"])
        self.assertNotIn("usage", samples[0]["summary"])
        self.assertEqual(samples[0]["summary"]["hpa"]["desired"], 3)
        self.assertIn("usage", samples[-1]["summary"])
        self.assertNotIn("errors", samples[-1])

    def test_the_manifest_says_when_the_sampler_stopped_before_locust(self):
        with mock.patch.dict(os.environ, self.env):
            process, _ = run_load.start_sampler(self.args, self.dir)
            process.kill()
            process.wait()
            outcome = run_load.sampler_outcome(process, self.dir)
        self.assertTrue(outcome["stopped_before_locust_ended"])
        self.assertGreaterEqual(outcome["samples"], 1)
        self.assertIn("stopped before Locust ended", outcome["warning"])

    def test_read_records_ignores_a_line_that_is_still_being_written(self):
        path = self.dir / "partial.jsonl"
        path.write_text('{"kind": "start"}\n{"kind": "sam')
        self.assertEqual(run_load.read_records(path), [{"kind": "start"}])


class GeneratorMachineTest(unittest.TestCase):
    def test_reads_the_machine_type_from_the_metadata_server(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = (
            b"projects/123/machineTypes/e2-standard-2"
        )
        with mock.patch("urllib.request.urlopen", return_value=response) as urlopen:
            self.assertEqual(run_load.generator_machine_type(), "e2-standard-2")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_header("Metadata-flavor"), "Google")

    def test_outside_compute_engine_the_type_is_unknown(self):
        failure = urllib.error.URLError("no route to host")
        with mock.patch("urllib.request.urlopen", side_effect=failure):
            self.assertIsNone(run_load.generator_machine_type())


class WindowTest(unittest.TestCase):
    def test_explicit_bounds_need_no_recorded_times(self):
        start, end = export_telemetry.run_window(
            {}, None, "2026-12-02T14:41:00Z", "2026-12-02T14:42:00Z"
        )
        self.assertEqual(end - start, 60)

    def test_a_missing_bound_names_its_flag(self):
        with self.assertRaisesRegex(TelemetryError, "--end"):
            export_telemetry.run_window(
                {"started_utc": "2026-12-02T14:41:00+00:00"}, None, None, None
            )


class RetryTest(unittest.TestCase):
    def response(self, body=b"{}"):
        answer = mock.MagicMock()
        answer.__enter__.return_value.read.return_value = body
        return answer

    def http_error(self, code):
        return urllib.error.HTTPError("https://x", code, "error", {}, BytesIO(b'{"error": 1}'))

    def test_retries_a_rate_limit_and_a_server_error(self):
        sleeps = []
        answers = [self.http_error(429), self.http_error(503), self.response(b'{"ok": 1}')]
        with mock.patch("urllib.request.urlopen", side_effect=answers):
            body = monitoring._https_get("https://x", {}, sleep=sleeps.append)
        self.assertEqual((body, sleeps), (b'{"ok": 1}', [1, 2]))

    def test_does_not_retry_a_client_error(self):
        sleeps = []
        with mock.patch("urllib.request.urlopen", side_effect=[self.http_error(403)]):
            with self.assertRaisesRegex(TelemetryError, "HTTP 403"):
                monitoring._https_get("https://x", {}, sleep=sleeps.append)
        self.assertEqual(sleeps, [])

    def test_a_network_error_ends_with_a_clear_error_after_bounded_retries(self):
        sleeps = []
        failure = urllib.error.URLError("Name or service not known")
        with mock.patch("urllib.request.urlopen", side_effect=failure) as urlopen:
            with self.assertRaisesRegex(
                TelemetryError, "Cannot reach Cloud Monitoring.*5 attempts"
            ):
                monitoring._https_get("https://x", {}, sleep=sleeps.append)
        self.assertEqual((urlopen.call_count, sleeps), (5, [1, 2, 4, 8]))

    def test_a_missing_ca_bundle_stops_at_once_with_a_hint(self):
        sleeps = []
        reason = ssl.SSLCertVerificationError("unable to get local issuer certificate")
        failure = urllib.error.URLError(reason)
        with mock.patch("urllib.request.urlopen", side_effect=failure) as urlopen:
            with self.assertRaisesRegex(TelemetryError, "SSL_CERT_FILE"):
                monitoring._https_get("https://x", {}, sleep=sleeps.append)
        self.assertEqual((urlopen.call_count, sleeps), (1, []))


if __name__ == "__main__":
    unittest.main()
