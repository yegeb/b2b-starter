"""Tests of the balance report (b2b_load/balance.py) and its place in evaluate_run.py.

Each test writes a small telemetry export: two measured steps of 60 s,
three nodes, three API pods, a placeholder and a storefront pod. No test
needs Google Cloud.
"""

import csv
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import evaluate_run  # noqa: E402
from b2b_load import balance  # noqa: E402
from b2b_load.telemetry import format_utc  # noqa: E402

T0 = 1796222400
NODE_A = "gke-b2b-gke-b2b-pool-3fefaf71-km9k"
NODE_B = "gke-b2b-gke-b2b-pool-3fefaf71-s2bn"
NODE_C = "gke-b2b-gke-b2b-pool-3fefaf71-pt5c"
API_1 = "api-6777d9f79-cnbql"
API_2 = "api-6777d9f79-5kjnb"
API_3 = "api-6777d9f79-mf2n9"
HEADROOM = "api-headroom-669776497d-gfkrl"
STOREFRONT = "storefront-9c577cd4f-94qd7"


def summary() -> dict:
    """A stepped run: two steps of 120 s with a 60 s settle time each, and a cooldown."""

    def phase(name, start, users, measured=True, step=True):
        return {
            "phase": name,
            "start": format_utc(T0 + start),
            "end": format_utc(T0 + start + 120),
            "measured_start": format_utc(T0 + start + 60),
            "measured": measured,
            "step": step,
            "users": users,
        }

    return {
        "test_start_utc": format_utc(T0),
        "test_stop_utc": format_utc(T0 + 360),
        "phases_utc": [
            phase("step-50", 0, 50),
            phase("step-100", 120, 100),
            phase("cooldown", 240, 0, measured=False, step=False),
        ],
    }


def write_run(directory: Path, entities: bool = True, data: bool = True) -> None:
    """A run directory with manifest, summary and a telemetry export."""
    telemetry = directory / "telemetry"
    telemetry.mkdir(parents=True)
    (directory / "manifest.json").write_text(json.dumps({"run_id": "r1-balance"}))
    (directory / "summary.json").write_text(json.dumps(summary()))
    ticks = range(T0, T0 + 361)
    flat = {
        "postgres_vm_cpu_percent": lambda t: 40.0,
        "postgres_vm_memory_percent": lambda t: 25.0,
        "postgres_connections": lambda t: 105.0,
        "postgres_active": lambda t: 1.0 if t % 2 else 3.0,
        "redis_vm_cpu_percent": lambda t: 30.0,
        "redis_cpu_percent": lambda t: 8.0,
        "generator_vm_cpu_percent": lambda t: 12.0,
        "generator_process_cpu_percent": lambda t: 9.0,
        "lb_api_requests_per_s": lambda t: 5.0,
    }
    with (telemetry / "telemetry.csv").open("w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            ["timestamp", "utc", "phase", "series", "unit", "value", "status", "source_utc"]
        )
        for tick in ticks:
            for name, value in flat.items():
                writer.writerow([tick, format_utc(tick), "x", name, "u", value(tick), "ok", ""])
    rows = []

    def entity(series, name, value, start=0, end=360):
        for tick in range(T0 + start, T0 + end + 1):
            rows.append([tick, format_utc(tick), "x", series, name, "u", value, "ok", ""])

    # Step 2 (180 s to 240 s): A at 90 %, B at 60 %, and C, which joins at 210 s, at 30 %.
    for node, percent, start in ((NODE_A, 90.0, 0), (NODE_B, 60.0, 0), (NODE_C, 30.0, 210)):
        entity("node_cpu_allocatable_percent", node, percent, start)
        entity("node_cpu_cores", node, round(3.92 * percent / 100, 4), start)
        entity("node_cpu_allocatable_cores", node, 3.92, start)
        entity("node_memory_allocatable_percent", node, percent / 4, start)
    for pod, _node, cores in (
        (API_1, NODE_A, 0.8),
        (API_2, NODE_A, 0.6),
        (API_3, NODE_B, 0.5),
        (HEADROOM, NODE_B, 0.0),
        (STOREFRONT, NODE_A, 0.5),
    ):
        entity("pod_cpu_cores", pod, cores)
    entity("api_pod_requests_per_s", API_1, 6.0)
    entity("api_pod_requests_per_s", API_2, 4.0)
    # API_3 writes no access log line: it got no request, which is the worst imbalance.
    if data:
        entity("postgres_client_busy", API_1, 2.0)
        entity("postgres_client_busy", API_2, 1.0)
        entity("postgres_client_connections", API_1, 5.0)
        entity("postgres_client_connections", API_2, 5.0)
    if entities:
        with (telemetry / "telemetry_entities.csv").open("w", newline="") as handle:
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
            writer.writerows(rows)
    attributes = [
        {"series": "pod_cpu_cores", "entity": pod, "attributes": {"node_name": node}}
        for pod, node in (
            (API_1, NODE_A),
            (API_2, NODE_A),
            (API_3, NODE_B),
            (HEADROOM, NODE_B),
            (STOREFRONT, NODE_A),
        )
    ]
    report = {
        "interval_s": 1,
        "entity_series": attributes if entities else [],
        "sources": {"data_samples": {"file": "x"} if data else "missing"},
        "machines": {
            "instances": {
                NODE_A: {"role": "node", "machine_type": "e2-standard-4"},
                NODE_B: {"role": "node", "machine_type": "e2-standard-4"},
                "b2b-postgres": {"role": "postgres", "machine_type": "e2-standard-4"},
                "b2b-redis": {"role": "redis", "machine_type": "e2-small"},
            },
            "generator_from_manifest": "e2-standard-2",
        },
    }
    (telemetry / "telemetry_report.json").write_text(json.dumps(report))


class PodLifeTest(unittest.TestCase):
    def test_a_pod_without_requests_in_part_of_its_life_has_a_lower_rate(self):
        # Both pods run for the whole 600 s window at 10 requests/s while they
        # get requests: API_1 for 60 s, API_2 for 600 s. The request series of
        # API_1 has rows only for its busy minute, as an export without the
        # life of the pod writes it.
        window = range(T0, T0 + 600)
        busy = range(T0 + 540, T0 + 600)

        def track(ticks, value):
            return balance.Track("u", list(ticks), [value] * len(ticks))

        telemetry = balance.Telemetry(
            series={},
            entities={
                ("pod_cpu_cores", API_1): track(window, 0.5),
                ("pod_cpu_cores", API_2): track(window, 0.5),
                ("api_pod_requests_per_s", API_1): track(busy, 10.0),
                ("api_pod_requests_per_s", API_2): track(window, 10.0),
            },
            report={},
            interval=1,
        )
        api = balance._pods(telemetry, T0, T0 + 600, 600, "api")["api"]
        rows = {row["pod"]: row for row in api["by_pod"]}
        self.assertEqual(rows[API_1]["requests_per_s"], 1.0)
        self.assertEqual(rows[API_1]["requests"], 600)
        self.assertEqual(rows[API_2]["requests_per_s"], 10.0)
        self.assertEqual(
            (rows[API_1]["share_percent"], rows[API_2]["share_percent"]), (9.09, 90.91)
        )
        self.assertEqual(rows[API_1]["cpu_ms_per_request"], 500.0)
        self.assertTrue(rows[API_1]["whole_window"])
        self.assertEqual(api["requests_per_s_total"], 11.0)
        self.assertEqual(api["requests_per_s"]["max_over_mean"], 1.818)


class NoTrafficTest(unittest.TestCase):
    def test_a_window_without_api_requests_has_no_request_share(self):
        # The pods got requests elsewhere in the run, so the export has
        # zero-filled request rows in this window, and no request at all.
        window = range(T0, T0 + 600)
        telemetry = balance.Telemetry(
            series={},
            entities={
                (series, pod): balance.Track("u", list(window), [value] * len(window))
                for pod in (API_1, API_2)
                for series, value in (("pod_cpu_cores", 0.1), ("api_pod_requests_per_s", 0.0))
            },
            report={},
            interval=1,
        )
        api = balance._pods(telemetry, T0, T0 + 600, 600, "api")["api"]
        self.assertEqual(api["whole_window"], 2)
        self.assertEqual(api["requests_per_s_total"], 0.0)
        self.assertIsNone(api["share_percent"])
        self.assertEqual([row["share_percent"] for row in api["by_pod"]], [None, None])
        self.assertIsNone(api["requests_per_s"]["cv"])

    def test_spread_leaves_out_undefined_values(self):
        self.assertIsNone(balance.spread([None, None]))
        self.assertEqual(balance.spread([None, 2.0, 4.0])["count"], 2)


class BalanceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.run = Path(self.tmp.name) / "run"

    def tearDown(self):
        self.tmp.cleanup()

    def window(self, result, name):
        return next(w for w in result["windows"] if w["window"] == name)

    def test_spread_gives_the_coefficient_of_variation_and_the_maximum_over_the_mean(self):
        self.assertEqual(
            balance.spread([90.0, 60.0, 30.0]),
            {"count": 3, "min": 30.0, "mean": 60.0, "max": 90.0, "cv": 0.408, "max_over_mean": 1.5},
        )
        self.assertEqual(balance.spread([5.0])["cv"], 0.0)
        self.assertIsNone(balance.spread([]))
        self.assertIsNone(balance.spread([0.0, 0.0])["cv"])

    def test_the_windows_are_the_measured_steps_after_their_settle_time(self):
        windows = balance.windows(summary())
        self.assertEqual(
            [(w["window"], w["users"], w["start"] - T0, w["end"] - T0) for w in windows],
            [("step-50", 50, 60, 120), ("step-100", 100, 180, 240)],
        )

    def test_nodes_pool_pods_and_data_tier_of_each_window(self):
        write_run(self.run)
        result = balance.evaluate(self.run)
        self.assertEqual(result["missing"], [])
        self.assertEqual(
            result["machines"],
            {
                "node": {"e2-standard-4": 2},
                "postgres": "e2-standard-4",
                "redis": "e2-small",
                "generator": "e2-standard-2",
            },
        )
        window = self.window(result, "step-100")
        nodes = window["nodes"]
        # Node C joined during the window: it is listed, not counted in the spread.
        self.assertEqual((nodes["count"], nodes["whole_window"]), (3, 2))
        self.assertEqual(nodes["cpu_percent"]["max"], 90.0)
        self.assertEqual(nodes["cpu_percent"]["max_over_mean"], 1.2)
        # The pool mean is the mean over the window of the CPU of the nodes over their
        # allocatable CPU: 75 % with nodes A and B, then 60 % with node C as well.
        self.assertEqual(nodes["pool_cpu_percent"], 67.5)
        api = window["api_pods"]
        self.assertEqual(api["count"], 3)
        by_pod = {row["pod"]: row for row in api["by_pod"]}
        self.assertEqual(by_pod[API_1]["share_percent"], 60.0)
        self.assertEqual(by_pod[API_3]["requests_per_s"], 0.0)
        self.assertEqual(by_pod[API_3]["node"], NODE_B)
        self.assertEqual(by_pod[API_1]["cpu_ms_per_request"], round(1000 * 0.8 / 6, 1))
        self.assertEqual(api["requests_per_s"]["max_over_mean"], 1.8)
        self.assertEqual(api["even_share_percent"], 33.33)
        self.assertEqual(api["requests_per_s_total"], 10.0)
        self.assertEqual(
            window["pods_by_node"][NODE_A], {"api": 2, "storefront": 1, "cpu_cores": 1.9}
        )
        self.assertEqual(window["pods_by_node"][NODE_B]["api-headroom"], 1)
        # The busiest and the idlest machine.
        self.assertEqual(window["busiest"]["resource"], "node km9k")
        self.assertEqual(window["idlest"]["resource"], "generator VM")
        self.assertEqual(window["idlest"]["machine_type"], "e2-standard-2")
        self.assertEqual(
            [r["resource"] for r in window["resources"]],
            ["node km9k", "node s2bn", "PostgreSQL VM", "Redis VM", "generator VM"],
        )
        self.assertEqual(window["memory_busiest"]["resource"], "PostgreSQL VM")
        postgres = window["postgres"]
        self.assertEqual((postgres["active_mean"], postgres["active_max"]), (2.0, 3.0))
        self.assertEqual(postgres["clients"]["busy_max"], 2.0)
        self.assertEqual(postgres["clients"]["busiest_client"], API_1)
        self.assertEqual(window["redis"]["process_cpu_percent"], 8.0)
        self.assertEqual(
            window["verdict"],
            {
                "balanced": False,
                "checks": {"nodes_even": True, "api_requests_even": False},
                "limit": balance.EVEN_LIMIT,
            },
        )

    def test_the_text_and_the_markdown_name_the_busiest_and_the_idlest_resource(self):
        write_run(self.run)
        result = balance.evaluate(self.run)
        text = "\n".join(balance.text_lines(result))
        self.assertIn(
            "machines: nodes 2 x e2-standard-4; PostgreSQL e2-standard-4; Redis e2-small; "
            "generator e2-standard-2",
            text,
        )
        self.assertIn("balance step-100 at 100 users: UNEVEN", text)
        self.assertIn("busiest node km9k 90.0 % CPU, idlest generator VM 12.0 % CPU", text)
        self.assertIn("API pods per node: km9k 2, s2bn 1", text)
        self.assertIn("busy connections per process max 2 of 5 open (2 processes)", text)
        page = balance.markdown(result)
        self.assertIn("| km9k | 90.0 % | 3.528 | 3.92 | 22.5 % | 1.9 | 2 api, 1 storefront |", page)
        self.assertIn(f"| {API_3} | s2bn | 0 | 0.0 % | 0.5 | - |", page)
        # A node that joined during the window is marked, as it is not in the spread.
        self.assertIn("| pt5c (part of the window) | 30.0 % |", page)

    def test_a_run_without_entity_series_or_data_samples_names_what_is_missing(self):
        write_run(self.run, entities=False, data=False)
        result = balance.evaluate(self.run)
        self.assertEqual(len(result["missing"]), 2)
        self.assertIn("telemetry_entities.csv", result["missing"][0])
        self.assertIn("PostgreSQL and Redis activity", result["missing"][1])
        window = self.window(result, "step-100")
        self.assertIsNone(window["nodes"])
        self.assertIsNone(window["api_pods"])
        self.assertIsNone(window["verdict"]["balanced"])
        # The VMs still give their utilization.
        self.assertEqual(window["busiest"]["resource"], "PostgreSQL VM")
        self.assertIn("balance step-50 at 50 users: not measured", balance.text_lines(result))

    def test_a_run_without_telemetry_has_no_windows(self):
        self.run.mkdir()
        result = balance.evaluate(self.run)
        self.assertEqual(result["windows"], [])
        self.assertIn("run export_telemetry.py first", result["missing"][0])


class EvaluateRunTest(unittest.TestCase):
    def test_the_run_report_prints_the_balance_and_writes_its_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            write_run(run)
            out = Path(tmp) / "out"
            printed = StringIO()
            with redirect_stdout(printed):
                code = evaluate_run.main([str(run), "--out-dir", str(out)])
            # The run has no requests.csv, so its criteria fail; the balance is reported anyway.
            self.assertEqual(code, 1)
            self.assertIn("  balance step-100 at 100 users: UNEVEN", printed.getvalue())
            self.assertEqual(json.loads((out / "balance.json").read_text())["run_id"], "r1-balance")
            self.assertTrue((out / "balance.md").read_text().startswith("# Balance of r1-balance"))
            self.assertTrue((out / "slo.json").exists())
            self.assertFalse((run / "slo.json").exists())

    def test_a_fault_in_the_balance_report_keeps_the_verdict(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            write_run(run)
            out = Path(tmp) / "out"
            failure = mock.patch.object(balance, "evaluate", side_effect=ValueError("bad export"))
            with failure, redirect_stdout(StringIO()), self.assertRaises(ValueError):
                evaluate_run.main([str(run), "--out-dir", str(out)])
            self.assertTrue((out / "slo.json").exists())
            self.assertFalse((out / "balance.json").exists())

    def test_the_options_for_one_run_refuse_several_runs(self):
        with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
            evaluate_run.main(["a", "b", "--out-dir", "x"])


if __name__ == "__main__":
    unittest.main()
