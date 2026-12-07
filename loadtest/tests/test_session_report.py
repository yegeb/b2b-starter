"""Tests for the session report: run metrics, pass criteria, projection and import."""

import contextlib
import csv
import gzip
import io
import json
import math
import shutil
import sys
import tempfile
import textwrap
import unittest
import warnings
from pathlib import Path
from unittest import mock

ANALYSIS = Path(__file__).resolve().parents[1] / "analysis"
sys.path.insert(0, str(ANALYSIS))

import criteria  # noqa: E402
import figures  # noqa: E402
import projection  # noqa: E402
import runs  # noqa: E402
import session_report  # noqa: E402

START = 1796169600  # 2026-12-02T00:00:00Z


def utc(offset):
    from datetime import UTC, datetime

    return datetime.fromtimestamp(START + offset, UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def write_run(
    root,
    run_id="abc-batch-hpa-u10-r1",
    *,
    mode="hpa",
    users=10,
    think=(1.0, 3.0),
    requests=None,
    journeys=None,
    telemetry=None,
    outcomes=None,
    failures="",
    pods=None,
    compress=False,
    phases=None,
):
    """Write a run with a 10-110 s measurement window and a 130 s stop."""
    path = Path(root) / run_id
    (path / "telemetry").mkdir(parents=True)
    manifest = {
        "run_id": run_id,
        "mode": mode,
        "users": users,
        "application_revision": "abc1234",
        "think_time_s": list(think),
        "started_utc": utc(0),
        "cluster_sampler": {"targets": "/home/someone_example/b2b/telemetry_targets.json"},
    }
    summary = {
        "test_start_utc": utc(0),
        "test_stop_utc": utc(130),
        "phases_utc": phases
        or [
            {"phase": "ramp", "start": utc(0), "end": utc(10)},
            {"phase": "measure", "start": utc(10), "end": utc(110)},
            {"phase": "cooldown", "start": utc(110), "end": utc(130)},
        ],
    }
    if requests is None:
        # 100 requests in the window: 50 GETs of 100-149 ms, 50 POSTs of 1000-1049 ms.
        requests = [(10 + i, "GET", "/store/products", 100 + i, True) for i in range(50)]
        requests += [(60 + i, "POST", "/store/carts", 1000 + i, True) for i in range(50)]
        requests += [(5, "GET", "/store/products", 99999, False)]  # ramp: ignored
    if journeys is None:
        journeys = [
            {"start": 20, "duration_ms": 2000, "journey": "cart", "ok": True, "order": "o1"},
            {"start": 30, "duration_ms": 1000, "journey": "browse", "ok": True},
            {"start": 40, "duration_ms": 1000, "journey": "cart", "ok": False},
            {"start": 108, "duration_ms": 5000, "journey": "cart", "ok": True, "order": "o2"},
        ]
    if telemetry is None:
        telemetry = {
            "api_replicas_ready": [(0, 1), (20, 2), (50, 1), (60, 2), (120, 2)],
            "api_replicas_spec": [(0, 2), (120, 2)],
            "cluster_nodes": [(0, 1), (30, 2), (120, 2)],
            "api_cpu_cores": [(10, 1.0), (60, 3.0), (120, 9.0)],
            "storefront_cpu_cores": [(10, 0.2)],
            "worker_cpu_cores": [(10, 0.1)],
            "generator_process_cpu_percent": [(10, 5.0)],
            "postgres_vm_cpu_percent": [(10, 20.0), (60, 40.0)],
        }
    files = {
        "manifest.json": json.dumps(manifest),
        "summary.json": json.dumps(summary),
        "requests.csv": "timestamp,type,name,response_time_ms,ok\n"
        + "".join(
            f"{START + at},{method},{name},{ms},{1 if ok else 0}\n"
            for at, method, name, ms, ok in requests
        ),
        "journeys.jsonl": "".join(
            json.dumps(
                {
                    "start_utc": utc(item["start"]),
                    "duration_ms": item["duration_ms"],
                    "journey": item["journey"],
                    "ok": item["ok"],
                    "ids": {"order": item["order"]} if "order" in item else {},
                }
            )
            + "\n"
            for item in journeys
        ),
        "telemetry/telemetry.csv": "timestamp,utc,phase,series,unit,value,status,source_utc\n"
        + "".join(
            # A value of None is a gap of the sampler.
            f"{START + at},{utc(at)},run,{series},count,"
            f"{'' if value is None else value},{'gap' if value is None else 'ok'},{utc(at)}\n"
            for series, values in telemetry.items()
            for at, value in values
        ),
        "locust_failures.csv": "Method,Name,Error,Occurrences,First Seen,Last Seen\n" + failures,
    }
    if outcomes is not None:
        files["outcomes.json"] = json.dumps(outcomes)
    if pods is not None:
        files["workstation/pods.csv"] = pods
    for name, text in files.items():
        target = path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if compress and name in ("requests.csv", "journeys.jsonl", "telemetry/telemetry.csv"):
            with gzip.open(target.with_name(target.name + ".gz"), "wt") as archive:
                archive.write(text)
        else:
            target.write_text(text)
    return path


class RunMetricsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def metrics(self, **kwargs):
        return runs.run_metrics(runs.read_run(write_run(self.root, **kwargs)), lambda n: n)

    def test_counts_only_the_measurement_window(self):
        row = self.metrics()
        self.assertEqual(row["measure_s"], 100)
        self.assertEqual(row["requests"], 100)
        self.assertEqual(row["requests_per_s"], 1.0)
        self.assertEqual(row["failed_requests"], 0)
        # Journeys that ended in the window: cart ok, browse ok, cart failed; the
        # fourth ends at 113 s, after the window.
        self.assertEqual(row["journeys"], 3)
        self.assertEqual(row["journeys_ok"], 2)
        self.assertEqual(row["journeys_per_s"], 0.02)
        self.assertEqual(row["orders_per_min"], 0.6)
        self.assertAlmostEqual(row["journey_error_percent"], 33.333)

    def test_nearest_rank_percentiles_by_request_class(self):
        row = self.metrics()
        self.assertEqual(row["p50_ms"], 149)
        self.assertEqual(row["p95_ms"], 1044)
        self.assertEqual(row["read_p95_ms"], 147)
        self.assertEqual(row["write_p95_ms"], 1047)
        self.assertEqual(row["read_share"], 0.5)

    def test_cluster_metrics_and_cost(self):
        row = self.metrics()
        self.assertEqual(row["api_pods_max"], 2)
        self.assertEqual(row["nodes_max"], 2)
        # Telemetry points at 10 and 60 s are in the window; 120 s is not.
        self.assertEqual(row["api_cpu_cores_mean"], 2.0)
        self.assertEqual(row["postgres_cpu_percent_max"], 40.0)
        self.assertEqual(row["cost_per_hour_usd"], row["nodes_mean"])
        self.assertEqual(row["seconds_to_peak_pods"], 20)
        # Ready fell from 2 to 1 at 50 s while the spec stayed at 2.
        self.assertEqual(row["api_readiness_drops"], 1)

    def test_scale_down_is_not_a_readiness_drop(self):
        telemetry = {
            "api_replicas_ready": [(0, 2), (50, 1)],
            "api_replicas_spec": [(0, 2), (40, 1)],
        }
        self.assertEqual(self.metrics(telemetry=telemetry)["api_readiness_drops"], 0)

    def test_reads_gzip_files(self):
        plain = self.metrics()
        compressed = runs.run_metrics(
            runs.read_run(write_run(self.root, "gz-run", compress=True)), lambda n: n
        )
        for key in ("run_id", "key", "scenario", "run_scenario"):
            plain.pop(key)
            compressed.pop(key)
        self.assertEqual(plain, compressed)

    def test_segmented_run_has_one_row_per_measured_segment(self):
        phases = [
            {
                "phase": "step-1",
                "start": utc(0),
                "end": utc(60),
                "measured_start": utc(10),
                "measured": True,
                "step": True,
                "users": 5,
            },
            {
                "phase": "step-2",
                "start": utc(60),
                "end": utc(120),
                "measured_start": utc(70),
                "measured": True,
                "step": True,
                "users": 10,
            },
            {
                "phase": "cooldown",
                "start": utc(120),
                "end": utc(130),
                "measured_start": utc(120),
                "measured": False,
                "step": False,
                "users": 0,
            },
        ]
        run = runs.read_run(write_run(self.root, phases=phases))
        windows = run.windows
        self.assertEqual([(w.name, w.users) for w in windows], [("step-1", 5), ("step-2", 10)])
        # The second window ends at the recorded stop of Locust, not at 120 s.
        self.assertEqual(windows[1].end - run.start, 120)
        rows = [runs.run_metrics(run, window=window) for window in windows]
        self.assertEqual(
            [row["key"] for row in rows], [f"{run.run_id}/step-1", f"{run.run_id}/step-2"]
        )
        self.assertEqual([row["users"] for row in rows], [5, 10])
        # 10-59 s: the 50 GETs; 70-119 s: the POSTs of 70-109 s. Those of 60-69 s settle.
        self.assertEqual([row["requests"] for row in rows], [50, 40])
        self.assertTrue(rows[0]["scenario"].endswith(", step-1"))

    def test_search_post_is_a_read(self):
        self.assertFalse(runs.is_write("POST", "/store/search"))
        self.assertTrue(runs.is_write("POST", "/store/carts"))
        self.assertFalse(runs.is_write("GET", "/store/carts"))

    def test_timeouts_and_pod_placement(self):
        failures = (
            "POST,/store/carts,\"CatchResponseError('HTTP 504, expected 200')\",3,a,b\n"
            "JOURNEY,cart,JourneyFailure('HTTP 504'),3,a,b\n"
            "GET,/store,\"CatchResponseError('HTTP 400')\",1,a,b\n"
        )
        pods = "utc,pod,phase,ready,restarts,last_termination_reason,node,cpu_m,mem_mi\n" + "".join(
            f"{utc(at)[:19]}Z,{pod},Running,true,0,,{node},100,100\n"
            for at, pod, node in (
                (20, "api-a", "n1"),
                (20, "api-b", "n1"),
                (20, "api-c", "n1"),
                (20, "worker-a", "n1"),
                (200, "api-d", "n1"),
                (50, "api-a", "n1"),
                (50, "api-b", "n2"),
                # Four placeholders of the API headroom (#69) are not API pods.
                *((50, f"api-headroom-7d9f8c6b5-qz4t{x}", "n3") for x in "bcdf"),
            )
        )
        row = self.metrics(failures=failures, pods=pods)
        self.assertEqual(row["timeouts_whole_run"], 3)
        self.assertEqual(row["api_pods_per_node_max"], 3)

    def test_node_usage_by_workload(self):
        pods = "utc,pod,phase,ready,restarts,last_termination_reason,node,cpu_m,mem_mi\n" + "".join(
            f"{utc(at)[:19]}Z,{pod},Running,true,0,,gke-pool-{node},{cpu},100\n"
            for at, pod, node, cpu in (
                (20, "api-a", "n1", 800),
                (20, "api-b", "n1", 600),
                (20, "worker-a", "n2", 100),
                (50, "api-a", "n1", 400),
                (50, "storefront-a", "n2", ""),
                (50, "api-headroom-7d9f8c6b5-qz4tw", "n1", 2),
                (200, "api-a", "n1", 9000),
            )
        )
        run = runs.read_run(write_run(self.root, pods=pods))
        usage = runs.node_usage(run, *run.measure_window)
        # Two samples in the window: api on n1 is (1.4 + 0.4) / 2, the worker
        # ran in one of them, and a sample without CPU counts nothing.
        self.assertEqual(usage, {"n1": {"api": 0.9, "api-headroom": 0.001}, "n2": {"worker": 0.05}})

    def test_pace_follows_the_think_time(self):
        self.assertEqual(self.metrics()["pace"], "stress")
        realistic = runs.read_run(write_run(self.root, "slow", think=(10, 30)))
        self.assertEqual(realistic.pace, "realistic")

    def test_recovery_of_an_event(self):
        requests = [(10 + i, "GET", "/store", 100, i not in (5, 6, 30)) for i in range(100)]
        run = runs.read_run(write_run(self.root, requests=requests))
        event = runs.Event(START + 14, "pod deleted")
        row = runs.recovery(run, event, quiet_s=60)
        self.assertEqual(row["failures_before"], 0)
        self.assertEqual(row["failures_after"], 3)
        self.assertEqual(row["recovery_s"], 26)
        self.assertTrue(row["recovered"])
        # The next event at 45 s ends the span: the 60 s without failures after
        # the last failure at 40 s do not fit into it.
        bounded = runs.recovery(run, event, until=START + 45, quiet_s=60)
        self.assertEqual(bounded["failures_after"], 3)
        self.assertEqual(bounded["recovery_s"], 26)
        self.assertFalse(bounded["recovered"])

    def test_recovery_needs_the_quiet_interval_without_failures(self):
        run = runs.read_run(write_run(self.root))
        # No request fails after 100 s, but the run stops at 130 s: 30 s
        # without a failure do not confirm a recovery.
        late = runs.recovery(run, runs.Event(START + 100, "pod deleted"), quiet_s=60)
        self.assertEqual(late["failures_after"], 0)
        self.assertFalse(late["recovered"])
        early = runs.recovery(run, runs.Event(START + 20, "pod deleted"), quiet_s=60)
        self.assertTrue(early["recovered"])

    def test_telemetry_gaps_stay_as_breaks(self):
        telemetry = {"api_replicas_ready": [(0, 1), (30, None), (60, 2), (90, 2)]}
        run = runs.read_run(write_run(self.root, telemetry=telemetry))
        import figures

        _x, y = figures.telemetry_xy(run, "api_replicas_ready")
        self.assertEqual(len(y), 4)
        self.assertTrue(math.isnan(y[1]))
        self.assertEqual(run.window_values("api_replicas_ready", START, START + 100), [1, 2, 2])
        self.assertEqual(
            [event.label for event in runs.scaling_events(run)], ["API pods ready 1 to 2"]
        )

    def test_scaling_events(self):
        run = runs.read_run(write_run(self.root))
        labels = [event.label for event in runs.scaling_events(run)]
        self.assertEqual(
            labels,
            [
                "API pods ready 1 to 2",
                "nodes 1 to 2",
                "API pods ready 2 to 1",
                "API pods ready 1 to 2",
            ],
        )


class CriteriaTest(unittest.TestCase):
    def row(self, **changes):
        row = {
            "requests": 2000,
            "failed_requests": 0,
            "journeys": 2000,
            "failed_journeys": 1,
            "read_p95_ms": 1999,
            "write_p95_ms": 4999,
            "backend_orders": 10,
            "journal_orders": 10,
            "orders_reconciled": True,
            "reconciliation_problems": "",
        }
        row.update(changes)
        return row

    def test_builtin_pass_and_fail(self):
        results = criteria.builtin(self.row())
        self.assertEqual(criteria.verdict(results), "PASS")
        self.assertEqual(results[0]["observed"], 0.05)
        failing = criteria.builtin(
            self.row(
                failed_journeys=4,
                read_p95_ms=2000,
                orders_reconciled=False,
                reconciliation_problems="The journal records 1 orders that the backend lacks.",
            )
        )
        failed = [result["criterion"] for result in failing if not result["passed"]]
        self.assertEqual(failed, ["error rate", "read p95", "orders reconciled"])
        self.assertIn("backend lacks", failing[3]["detail"])
        self.assertEqual(criteria.verdict(failing), "FAIL")

    def test_error_limit_uses_the_exact_share(self):
        # 1 in 999 is 0.1001 %, which rounds to the 0.1 % limit but exceeds it.
        results = criteria.builtin(self.row(requests=999, failed_requests=1, failed_journeys=0))
        self.assertEqual(results[0]["observed"], 0.1)
        self.assertFalse(results[0]["passed"])
        results = criteria.builtin(self.row(requests=1000, failed_requests=1, failed_journeys=0))
        self.assertTrue(results[0]["passed"])

    def test_missing_data_fails(self):
        results = criteria.builtin(
            self.row(write_p95_ms=None, orders_reconciled=None, requests=0, journeys=None)
        )
        failed = [result["criterion"] for result in results if not result["passed"]]
        self.assertEqual(failed, ["error rate", "write p95", "orders reconciled"])
        self.assertEqual(results[3]["detail"], "no data")

    def test_reconciliation_follows_check_outcomes(self):
        explained = {"result": "fail", "problems": ["Locust exited with 1."]}
        self.assertTrue(runs.reconciled(explained))
        lost = {
            "result": "fail",
            "problems": [
                "Locust exited with 1.",
                "The journal records 1 orders that the backend lacks.",
            ],
        }
        self.assertFalse(runs.reconciled(lost))
        self.assertEqual(
            runs.reconciliation_problems(lost),
            ["The journal records 1 orders that the backend lacks."],
        )
        self.assertTrue(runs.reconciled({"result": "pass", "problems": []}))
        self.assertIsNone(runs.reconciled(None))

    def test_external_evaluator_adapter(self):
        with tempfile.TemporaryDirectory() as temp:
            module = Path(temp) / "external_criteria_fixture.py"
            module.write_text(
                textwrap.dedent(
                    """
                    def evaluate(run_directory):
                        yield {"criterion": "custom", "passed": run_directory.name == "ok",
                               "observed": 1, "threshold": 2}
                    """
                )
            )
            sys.path.insert(0, temp)
            try:
                evaluator = criteria.load("external_criteria_fixture:evaluate")
                results = criteria.external(evaluator, Path("ok"))
            finally:
                sys.path.remove(temp)
        self.assertEqual(
            results["run"],
            [
                {
                    "criterion": "custom",
                    "status": "PASS",
                    "observed": 1,
                    "threshold": 2,
                    "passed": True,
                    "detail": "",
                }
            ],
        )
        self.assertEqual(results["steps"], {})
        self.assertIsNone(criteria.load("builtin"))
        with self.assertRaises(ValueError):
            criteria.load("no_function")

    def test_auto_uses_the_239_evaluator(self):
        from b2b_load import slo

        self.assertIs(criteria.load(None), slo.evaluate)
        self.assertIs(criteria.load("auto"), slo.evaluate)

    def test_auto_uses_the_builtin_criteria_without_the_evaluator_module(self):
        with mock.patch.object(criteria, "AUTO", "absent_slo_module_fixture:evaluate"):
            self.assertIsNone(criteria.load(None))
            self.assertIsNone(criteria.load("auto"))

    def test_report_with_steps_and_compressed_files(self):
        class Report:
            def __init__(self, directory):
                self.directory = directory

            def to_json(self):
                rows = (self.directory / "requests.csv").read_text().splitlines()[1:]
                return {
                    "criteria": [
                        {"name": "requests", "status": "INFO", "value": len(rows), "limit": None},
                        {"name": "steps", "status": "FAIL", "value": "1 of 2", "limit": None},
                    ],
                    "steps": [
                        {
                            "step": "step-1",
                            "criteria": [
                                {
                                    "name": "read_p95_ms",
                                    "status": "PASS",
                                    "value": 140,
                                    "limit": 2000,
                                }
                            ],
                        },
                    ],
                }

        with tempfile.TemporaryDirectory() as temp:
            run = write_run(temp, compress=True)
            self.assertFalse((run / "requests.csv").exists())
            result = criteria.external(Report, run)
        self.assertEqual(result["run"][0]["observed"], 101)
        self.assertTrue(result["run"][0]["passed"])
        self.assertEqual(criteria.verdict(result["run"]), "FAIL")
        step = criteria.for_window(result, "step-1")
        self.assertEqual(criteria.verdict(step), "PASS")
        self.assertEqual(step[0]["threshold"], 2000)
        self.assertIs(criteria.for_window(result, "measure"), result["run"])


class ProjectionTest(unittest.TestCase):
    PRICING = json.loads((ANALYSIS / "pricing.json").read_text())

    def reference(self, **changes):
        row = {
            "journeys_per_s": 2.0,
            "api_cpu_cores_mean": 2.0,
            "storefront_cpu_cores_mean": 0.2,
            "worker_cpu_cores_mean": 0.2,
            "postgres_cpu_percent_mean": 50.0,
            "generator_cpu_percent_max": 10.0,
            "requests_per_journey": 7.0,
            "orders_per_min": 60.0,
            "read_share": 0.5,
            "journey_seconds_mean": 5.0,
        }
        row.update(changes)
        return row

    def test_scales_cpu_per_journey(self):
        rows, inputs = projection.project(
            [self.reference(), self.reference(api_cpu_cores_mean=1.0)],
            {"shoppers": [1000], "think_time_s": [10, 30]},
            self.PRICING,
        )
        row = rows[0]
        # The highest API CPU per journey wins: 2 cores / 2 journeys/s = 1 core-s.
        self.assertEqual(inputs["per_journey"]["api_core_s"], 1.0)
        self.assertEqual(inputs["journeys_per_shopper_per_s"], 0.05)
        self.assertEqual(inputs["journeys_per_shopper_per_s_with_journey_time"], 0.04)
        self.assertEqual(row["journeys_per_s"], 50.0)
        self.assertEqual(row["orders_per_min"], 1500)
        self.assertEqual(row["requests_per_s"], 350)
        # API: 50 core at 60 % on one-core pods.
        self.assertEqual(row["api_pods"], 84)
        # App: 50 * 1.2 = 60 cores at 60 % on 7.297 usable cores per node.
        self.assertEqual(row["nodes"], 14)
        # PostgreSQL: 50 * 0.5 core-s = 25 cores at 60 % = 41.7, half writes.
        self.assertEqual(row["db_primary_vcpus"], 22)
        self.assertTrue(row["db_primary_fits"])
        self.assertEqual(row["db_read_replicas"], 2)
        self.assertEqual(row["redis_vcpus"], 2)
        self.assertEqual(row["db_connections"], 840)
        self.assertGreater(row["system_usd_per_hour"], row["cluster_usd_per_hour"])

    def test_database_assumption_names_the_measured_vm(self):
        _rows, inputs = projection.project([self.reference()], {}, self.PRICING)
        self.assertIn(
            "The measured database ran on the shared-core e2-medium VM with 2 vCPUs, "
            "not on Cloud SQL. Its CPU share counts against all 2 vCPUs of the VM.",
            inputs["assumptions"],
        )
        _rows, inputs = projection.project(
            [self.reference()],
            {"postgres_vcpus_measured": 4, "postgres_machine_type_measured": "e2-standard-4"},
            self.PRICING,
        )
        self.assertIn(
            "The measured database ran on the e2-standard-4 VM with 4 vCPUs, not on Cloud SQL. "
            "Its CPU share counts against all 4 vCPUs of the VM.",
            inputs["assumptions"],
        )
        self.assertFalse(any("e2-medium" in line for line in inputs["assumptions"]))
        # 50 % of 4 vCPUs is 2 cores per 2 journeys/s: 1 core-s per journey.
        self.assertEqual(inputs["per_journey"]["postgres_core_s"], 1.0)
        _rows, inputs = projection.project(
            [self.reference()], {"postgres_vcpus_measured": 4}, self.PRICING
        )
        self.assertIn(
            "The measured database ran on a VM with 4 vCPUs, not on Cloud SQL. "
            "Its CPU share counts against all 4 vCPUs of the VM.",
            inputs["assumptions"],
        )

    def test_flags_a_primary_beyond_one_instance(self):
        rows, _inputs = projection.project([self.reference()], {"shoppers": [100000]}, self.PRICING)
        self.assertFalse(rows[0]["db_primary_fits"])

    def test_missing_reference_data_is_an_error(self):
        with self.assertRaises(ValueError):
            projection.project([self.reference(postgres_cpu_percent_mean=None)], {}, self.PRICING)


class SessionReportTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_projection_without_reference_data_is_skipped(self):
        write_run(self.root, "abc-b1-hpa-u10-r1", telemetry={"api_replicas_ready": [(0, 1)]})
        session = {"runs": [{"dir": "abc-b1-hpa-u10-r1"}], "projection": {}}
        (self.root / "session.json").write_text(json.dumps(session))
        output = self.root / "report"
        stderr = io.StringIO()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(stderr):
            session_report.main(
                ["report", "--session", str(self.root / "session.json"), "--output", str(output)]
            )
        self.assertIn("projection skipped", stderr.getvalue())
        self.assertIn(
            "Not computed: no reference run is in the session", (output / "README.md").read_text()
        )
        self.assertFalse((output / "projection.png").exists())

    def test_rerun_removes_stale_outputs_and_keeps_other_files(self):
        run = write_run(self.root, "abc-b1-hpa-u10-r1")
        output = self.root / "report"
        arguments = ["report", str(run), "--output", str(output)]
        old = write_run(self.root, "abc-b0-hpa-u10-r1")
        with contextlib.redirect_stdout(io.StringIO()):
            session_report.main(["report", str(old), str(run), "--output", str(output)])
            self.assertTrue((output / "scaling_abc-b0-hpa-u10-r1.png").exists())
            session_report.main(arguments)
        self.assertFalse((output / "scaling_abc-b0-hpa-u10-r1.png").exists())
        self.assertNotIn("abc-b0", (output / "README.md").read_text())
        self.assertNotIn("abc-b0", (output / "report_files.txt").read_text())
        # A file that no report wrote, even with a report's extension, stops a rerun.
        (output / "notes.csv").write_text("keep")
        with self.assertRaises(SystemExit):
            session_report.main(arguments)
        self.assertEqual((output / "notes.csv").read_text(), "keep")
        self.assertTrue((output / "README.md").exists())
        other = self.root / "other"
        other.mkdir()
        (other / "notes.txt").write_text("keep")
        with self.assertRaises(SystemExit):
            session_report.main(["report", str(run), "--output", str(other)])
        self.assertEqual((other / "notes.txt").read_text(), "keep")

    def test_import_redacts_paths_and_compresses(self):
        source = write_run(self.root / "raw", outcomes={"backend_orders": 1})
        (source / "report.html").write_text("<html>")
        dest = self.root / "results"
        with contextlib.redirect_stdout(io.StringIO()):
            session_report.main(["import", str(source), "--dest", str(dest)])
        target = dest / "abc-batch-hpa-u10-r1"
        self.assertTrue((target / "requests.csv.gz").exists())
        self.assertFalse((target / "requests.csv").exists())
        self.assertFalse((target / "report.html").exists())
        manifest = (target / "manifest.json").read_text()
        self.assertNotIn("someone_example", manifest)
        self.assertIn("~/b2b/telemetry_targets.json", manifest)
        self.assertEqual(
            runs.run_metrics(runs.read_run(target))["requests"],
            runs.run_metrics(runs.read_run(source))["requests"],
        )
        with self.assertRaises(SystemExit):
            session_report.main(["import", str(source), "--dest", str(dest)])

    def test_import_keeps_the_inputs_of_the_evaluator(self):
        # An archived run must reproduce its verdict: the async check and the
        # cluster samples are evaluator inputs.
        source = write_run(self.root / "raw", outcomes={"backend_orders": 1})
        (source / "async_reconciliation.json").write_text('{"result": "pass"}')
        (source / "cluster_samples.jsonl").write_text('{"kind": "sample"}\n')
        # The balance inputs and report: the data samples, the per-entity series.
        (source / "data_samples.jsonl").write_text('{"kind": "start"}\n')
        (source / "telemetry").mkdir(exist_ok=True)
        (source / "telemetry" / "telemetry_entities.csv").write_text("timestamp,entity\n")
        (source / "balance.json").write_text('{"windows": []}')
        dest = self.root / "results"
        with contextlib.redirect_stdout(io.StringIO()):
            session_report.main(["import", str(source), "--dest", str(dest)])
        target = dest / "abc-batch-hpa-u10-r1"
        self.assertEqual((target / "async_reconciliation.json").read_text(), '{"result": "pass"}')
        self.assertEqual((target / "balance.json").read_text(), '{"windows": []}')
        self.assertTrue((target / "data_samples.jsonl.gz").exists())
        self.assertTrue((target / "telemetry" / "telemetry_entities.csv.gz").exists())
        with gzip.open(target / "cluster_samples.jsonl.gz", "rt") as samples:
            self.assertEqual(samples.read(), '{"kind": "sample"}\n')
        with criteria.readable(target) as readable:
            self.assertTrue((readable / "cluster_samples.jsonl").exists())

    def test_import_refuses_secrets(self):
        source = write_run(self.root / "raw")
        (source / "locust_failures.csv").write_text("Error\nlogin failed for buyer@example.com\n")
        with self.assertRaises(SystemExit) as raised:
            session_report.main(["import", str(source), "--dest", str(self.root / "out")])
        self.assertIn("possible secrets", str(raised.exception))
        self.assertFalse((self.root / "out").exists())

    def test_report_from_a_session_file(self):
        runs_dir = self.root / "session"
        write_run(
            runs_dir,
            "abc-b1-fixed-u10-r1",
            mode="fixed",
            journeys=[
                {"start": 20, "duration_ms": 2000, "journey": "cart", "ok": True, "order": "o1"},
                {"start": 30, "duration_ms": 1000, "journey": "browse", "ok": True},
            ],
            outcomes={"backend_orders": 1, "journal_orders": 1, "result": "pass"},
        )
        failing = [(10 + i, "GET", "/store", 100, i != 50) for i in range(100)]
        write_run(runs_dir, "abc-b2-hpa-u20-r1", users=20, requests=failing)
        write_run(
            runs_dir,
            "abc-b3-hpa-u30-r1",
            users=30,
            phases=[
                {
                    "phase": name,
                    "start": utc(start),
                    "end": utc(start + 60),
                    "measured_start": utc(start + 10),
                    "measured": True,
                    "step": True,
                    "users": users,
                }
                for name, start, users in (("step-1", 0, 15), ("step-2", 60, 30))
            ],
        )
        session = {
            "title": "Test session",
            # This test covers the built-in criteria. The #239 evaluator would
            # fail these fixture runs: they have no users and no outcome check.
            "evaluator": "builtin",
            "runs": [
                {"dir": "abc-b1-fixed-u10-r1", "scenario": "Fixed", "series": "Fixed"},
                {
                    "dir": "abc-b2-hpa-u20-r1",
                    "scenario": "HPA",
                    "series": "HPA",
                    "events": [{"at_utc": utc(40), "label": "pod deleted"}],
                },
                {"dir": "abc-b3-hpa-u30-r1", "scenario": "Steps", "series": "HPA"},
            ],
            "defects": [
                {
                    "id": "example",
                    "figure": "placement",
                    "title": "Example defect",
                    "metrics": [{"key": "p95_ms", "label": "p95"}],
                    "before": {"run": "abc-b1-fixed-u10-r1", "label": "before run"},
                    "after": {"run": "abc-b3-hpa-u30-r1/step-2", "label": "second step"},
                }
            ],
            "projection": {"reference_runs": ["abc-b1-fixed-u10-r1"], "shoppers": [100]},
        }
        (runs_dir / "session.json").write_text(json.dumps(session))
        output = self.root / "report"
        with contextlib.redirect_stdout(io.StringIO()):
            session_report.main(
                ["report", "--session", str(runs_dir / "session.json"), "--output", str(output)]
            )
        with (output / "capacity.csv").open() as source:
            capacity = list(csv.DictReader(source))
        self.assertEqual(
            [(row["scenario"], row["users"]) for row in capacity],
            [("Fixed", "10"), ("HPA", "20"), ("Steps, step-1", "15"), ("Steps, step-2", "30")],
        )
        self.assertEqual([row["verdict"] for row in capacity], ["PASS", "FAIL", "FAIL", "FAIL"])
        with (output / "events.csv").open() as source:
            events = list(csv.DictReader(source))
        # The fixed run has no listed event, but a request failed in its ramp, so it
        # gets an overload row; the HPA run gets a row for its listed event only.
        self.assertEqual(
            [(row["run_id"], row["event"], row["failures_after"]) for row in events],
            [
                ("abc-b1-fixed-u10-r1", "first failed request (overload)", "1"),
                ("abc-b2-hpa-u20-r1", "pod deleted", "1"),
                ("abc-b3-hpa-u30-r1", "first failed request (overload)", "1"),
            ],
        )
        readme = (output / "README.md").read_text()
        self.assertIn("## Projection (ESTIMATE)", readme)
        # The after side reads the second step: its window holds the POSTs of 70-109 s.
        self.assertIn("| p95 | 1,044 | 1,047 | +0 % |", readme)
        self.assertEqual(readme.count("`abc-b3-hpa-u30-r1`"), 1)
        self.assertNotIn("\u2014", readme)
        for name in (
            "capacity_vs_users",
            "scaling_overview",
            "scaling_abc-b2-hpa-u20-r1",
            "disruptions_abc-b2-hpa-u20-r1",
            "defect_example",
            "defect_example_placement",
            "projection",
        ):
            self.assertTrue((output / f"{name}.png").exists(), name)
            self.assertTrue((output / f"{name}.svg").exists(), name)
        self.assertIn("| 100 | 5 | 150 | 250 |", readme)
        first = (output / "capacity_vs_users.svg").read_bytes()
        with contextlib.redirect_stdout(io.StringIO()):
            session_report.main(
                ["report", "--session", str(runs_dir / "session.json"), "--output", str(output)]
            )
        self.assertEqual(first, (output / "capacity_vs_users.svg").read_bytes())

    def report_figures(self, *run_dirs):
        """Run the report and return its figures by name, with every warning it raised."""
        drawn = {}
        save = figures.save

        def keep(figure, output, slug):
            drawn[slug] = figure
            return save(figure, output, slug)

        with (
            warnings.catch_warnings(record=True) as raised,
            mock.patch.object(figures, "save", side_effect=keep),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            warnings.simplefilter("always")
            session_report.main(
                ["report", *map(str, run_dirs), "--output", str(self.root / "report")]
            )
        return drawn, [str(warning.message) for warning in raised]

    def test_figures_of_a_run_without_telemetry(self):
        local = write_run(
            self.root,
            "abc-local-hpa-u30-r1",
            users=30,
            phases=[
                {
                    "phase": name,
                    "start": utc(start),
                    "end": utc(start + 60),
                    "measured_start": utc(start + 10),
                    "measured": True,
                    "step": True,
                    "users": users,
                }
                for name, start, users in (("step-1", 0, 15), ("step-2", 60, 30))
            ],
        )
        shutil.rmtree(local / "telemetry")
        cluster = write_run(self.root, "abc-b1-hpa-u10-r1")
        for run_dirs in ((local,), (local, cluster)):
            with self.subTest(runs=len(run_dirs)):
                drawn, raised = self.report_figures(*run_dirs)
                self.assertEqual(raised, [])
                # Other figures use empty lines on purpose, as legend keys of line styles.
                for slug, figure in drawn.items():
                    if not slug.startswith(("scaling", "disruptions")):
                        continue
                    plotted = {
                        line.get_label()
                        for axis in figure.axes
                        for line in axis.get_lines()
                        if len(line.get_xdata())
                    }
                    for legend in [*figure.legends, *(a.get_legend() for a in figure.axes)]:
                        for text in legend.get_texts() if legend else ():
                            self.assertIn(text.get_text(), plotted, slug)
                panels = [
                    (drawn["scaling_abc-local-hpa-u30-r1"].axes[1], "API pods and nodes"),
                    (drawn["disruptions_abc-local-hpa-u30-r1"].axes[1], "API pods ready"),
                    (drawn["scaling_overview"].axes[0], "API pods ready"),
                ]
                for axis, series in panels:
                    self.assertIn(
                        figures.NO_TELEMETRY, [text.get_text() for text in axis.texts], series
                    )
                    self.assertIsNone(axis.get_legend(), series)
                    if len(run_dirs) == 1:
                        self.assertEqual(list(axis.get_yticks()), [], series)
                self.assertEqual(
                    list(drawn["scaling_abc-local-hpa-u30-r1"].axes[0].get_yticks()), []
                )
                if len(run_dirs) == 2:
                    # The run with telemetry keeps its count ticks, and the shared axis
                    # reaches its two pods and nodes after the empty panel before it.
                    overview = drawn["scaling_overview"].axes[1]
                    self.assertTrue(len(overview.get_yticks()))
                    self.assertGreaterEqual(overview.get_ylim()[1], 2)


if __name__ == "__main__":
    unittest.main()
