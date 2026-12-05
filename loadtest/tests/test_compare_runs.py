"""Tests for P2 analysis inputs and report artifacts."""

import csv
import io
import json
import math
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from analysis import compare_runs as report  # noqa: E402

LOADTEST = Path(__file__).resolve().parents[1]


class CompareRunsTest(unittest.TestCase):
    def make_run(
        self,
        root,
        mode,
        percentile,
        *,
        name=None,
        revision="abc123",
        stats=None,
        host="https://shop.example",
        stop="2026-12-02T00:00:12Z",
    ):
        name = name or mode
        path = root / name
        (path / "telemetry").mkdir(parents=True)
        manifest = {
            "run_id": f"run-{name}",
            "application_revision": revision,
            "loadtest_revision": "def456",
            "users": 10,
            "mode": mode,
            "host": host,
            "started_utc": "2026-12-02T00:00:00Z",
        }
        (path / "manifest.json").write_text(json.dumps(manifest))
        summary = {
            "test_stop_utc": stop,
            "phases_utc": [
                {"phase": "ramp", "start": "2026-12-02T00:00:00Z", "end": "2026-12-02T00:00:02Z"},
                {
                    "phase": "measure",
                    "start": "2026-12-02T00:00:02Z",
                    "end": "2026-12-02T00:00:12Z",
                },
            ],
            "measure_stats": [
                {
                    "type": "GET",
                    "name": "/store",
                    "count": 20,
                    "failures": 2,
                    "median_ms": percentile,
                    "p95_ms": percentile + 1,
                    "p99_ms": percentile + 2,
                }
            ]
            if stats is None
            else stats,
        }
        (path / "summary.json").write_text(json.dumps(summary))
        (path / "locust_stats.csv").write_text(
            "Type,Name,Request Count,Failure Count\nGET,/store,1000,500\n"
        )
        (path / "locust_stats_history.csv").write_text(
            "Timestamp,Type,Name,Requests/s,Failures/s,50%,95%,99%,Total Request Count\n"
            "1796169600,,Aggregated,0,0,0,0,0,0\n"
            "1796169602,,Aggregated,20,2,50,80,100,40\n"
            "1796169602,GET,/store,50,2,50,80,100,100\n"
        )
        (path / "requests.csv").write_text(
            "timestamp,type,name,response_time_ms,ok\n"
            "1796169601,GET,/store,3,1\n"
            "1796169602,GET,/store,999,0\n"
            "1796169602,JOURNEY,browse,30000,0\n"
        )
        (path / "telemetry" / "telemetry.csv").write_text(
            "timestamp,series,value,status\n"
            "1796169600,pending_pods,0,observed\n"
            "1796169601,pending_pods,999,gap\n"
            "1796169602,pending_pods,2,observed\n"
        )
        return path

    def test_committed_results_use_measurement_stats_only(self):
        paths = [
            LOADTEST / "results" / name
            for name in (
                "3a14382-p1cal3-calibration-u4-r1",
                "3a14382-p1smoke10b-smoke-u10-r1",
                "3a14382-p1smoke50b-smoke-u50-r1",
            )
        ]
        runs = [report.read_run(path) for path in paths]
        sums = {}
        for row in report.measurement_rows(runs):
            self.assertNotEqual(row["users"], 4)
            self.assertEqual(row["application_revision"], "3a14382")
            if row["type"] != "JOURNEY":
                sums[row["users"]] = sums.get(row["users"], 0) + row["samples_per_s"]
        self.assertAlmostEqual(sums[10], 18.7, delta=0.1)
        self.assertAlmostEqual(sums[50], 19.2, delta=0.1)
        self.assertTrue(all(not run.history and not run.telemetry for run in runs))

    def test_phase_boundaries_and_gaps(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = report.read_run(self.make_run(Path(tmp), "fixed", 17))
            self.assertEqual(run.phase_stats["ramp"][0]["median_ms"], 3)
            self.assertEqual(run.phase_stats["measure"][0]["median_ms"], 17)
            xs, ys = report.window(run, run.telemetry["pending_pods"], 1)
            self.assertEqual(xs, [0, 1, 2])
            self.assertEqual((ys[0], ys[2]), (0, 2))
            self.assertTrue(math.isnan(ys[1]))
            self.assertNotIn("node_cpu_cores", run.telemetry)
            values = report.history_series(run, "error_percent")
            self.assertTrue(math.isnan(values[1796169600]))
            self.assertEqual(values[1796169602], 10)

    def test_paired_figures_and_measurement_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixed = self.make_run(root, "fixed", 17)
            hpa = self.make_run(root, "hpa", 27)
            output = root / "report"
            report.main([str(fixed), str(hpa), "--output", str(output)])
            for name in (
                "locust",
                "scaling",
                "api",
                "worker",
                "storefront",
                "node",
                "node_utilization",
                "data_vms",
                "generator",
                "ramp_latency",
                "measure_latency",
            ):
                with (output / f"u10_{name}.png").open("rb") as figure:
                    self.assertEqual(figure.read(8), b"\x89PNG\r\n\x1a\n")
            for name in ("measurement_by_run", "measurement_by_configuration"):
                table = output / name
                markdown = table.with_suffix(".md").read_text()
                self.assertIn("run-fixed | app abc123 | load def456", markdown)
                self.assertIn("run-hpa | app abc123 | load def456", markdown)
                entries = list(csv.DictReader(io.StringIO(table.with_suffix(".csv").read_text())))
                self.assertEqual([entry["configuration"] for entry in entries], ["fixed", "hpa"])
                self.assertTrue(all(entry["count"] == "20" for entry in entries))
                self.assertTrue(all(entry["samples_per_s"] == "2.0" for entry in entries))
            criteria = list(csv.DictReader(io.StringIO((output / "pass_criteria.csv").read_text())))
            self.assertEqual({row["run_id"] for row in criteria}, {"run-fixed", "run-hpa"})
            # The runs have no outcome check, so the order criterion fails.
            reconciled = [row for row in criteria if row["criterion"] == "orders_reconciled"]
            self.assertEqual([row["status"] for row in reconciled], ["FAIL", "FAIL"])
            self.assertIn("| criterion | status |", (output / "pass_criteria.md").read_text())

    def test_a_segmented_run_is_named_for_the_session_report(self):
        def run(run_id, phases):
            return report.Run(
                {"run_id": run_id}, {"phases_utc": phases}, {}, [], {}, 5, {}, 5, {}, {}
            )

        segments = [{"phase": "step-50", "measured": True}, {"phase": "recovery", "measured": True}]
        self.assertEqual(
            list(report.unmeasured([run("cap", segments), run("cal", [{"phase": "ramp"}])])),
            [("cap", "segmented run: use session_report.py"), ("cal", "no measurement phase")],
        )

    def test_request_series_excludes_journeys(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = report.read_run(self.make_run(Path(tmp), "fixed", 17))
            self.assertEqual(
                [sample[1] for sample in run.requests], [3, 999], "journeys are not requests"
            )
            # Ticks start one interval after the run start (1796169600).
            p99 = report.request_series(run, "p99_ms", 1)
            self.assertEqual(p99[1796169601], 3)
            self.assertEqual(p99[1796169602], 999)
            rate = report.request_series(run, "samples_per_s", 1)
            self.assertEqual(rate[1796169602], 1.0)
            errors = report.request_series(run, "error_percent", 1)
            self.assertEqual(errors[1796169602], 50)
            # A window without requests has no throughput and blank percentiles.
            run.requests.append((1796169605.0, 4.0, True))
            quiet = report.request_series(run, "p99_ms", 1, rolling=1)
            self.assertTrue(math.isnan(quiet[1796169604]))
            self.assertEqual(quiet[1796169605], 4)
            self.assertEqual(report.request_series(run, "samples_per_s", 1, 1)[1796169604], 0)
            # The series runs to test_stop_utc, past the last request.
            tail = report.request_series(run, "samples_per_s", 1, rolling=1)
            self.assertEqual(max(tail), 1796169612)
            self.assertEqual(tail[1796169612], 0)
            p99_tail = report.request_series(run, "p99_ms", 1, rolling=1)
            self.assertTrue(math.isnan(p99_tail[1796169612]))

    def test_request_figure_falls_back_to_history_only_without_samples(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixed = report.read_run(self.make_run(root, "fixed", 17))
            hpa = report.read_run(self.make_run(root, "hpa", 27))
            source, title, fields = report.locust_source([fixed, hpa])
            self.assertEqual((source, fields[3]), ("requests", "samples_per_s"))
            self.assertIn("journeys excluded", title)
            hpa.requests = []
            source, title, fields = report.locust_source([fixed, hpa])
            self.assertEqual((source, fields[3]), ("history", "Requests/s"))
            self.assertIn("journeys included", title)

    def test_repeat_without_an_operation_keeps_its_run_time(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixed = self.make_run(root, "fixed", 17)
            fixed_again = self.make_run(root, "fixed", 18, name="fixed-2")
            first = self.make_run(root, "hpa", 27, name="hpa-1")
            second = self.make_run(
                root,
                "hpa",
                27,
                name="hpa-2",
                stats=[
                    {
                        "type": "POST",
                        "name": "/carts",
                        "count": 10,
                        "failures": 0,
                        "median_ms": 5,
                        "p95_ms": 6,
                        "p99_ms": 7,
                    }
                ],
            )
            output = root / "report"
            runs = [str(path) for path in (fixed, fixed_again, first, second)]
            report.main([*runs, "--output", str(output)])
            with (output / "measurement_by_configuration.csv").open() as source:
                entries = {
                    (entry["configuration"], entry["name"]): entry
                    for entry in csv.DictReader(source)
                }
            store = entries["hpa", "/store"]
            self.assertEqual((store["runs"], store["runs_with_samples"]), ("2", "1"))
            self.assertEqual(float(store["samples_per_s"]), 20 / 20)
            self.assertEqual(store["median_run_p50_ms"], "27")
            carts = entries["fixed", "/carts"]
            self.assertEqual((carts["count"], carts["samples_per_s"]), ("0", "0.0"))
            self.assertEqual(carts["median_run_p50_ms"], "")
            with (output / "measurement_by_run.csv").open() as source:
                zero = [
                    entry
                    for entry in csv.DictReader(source)
                    if (entry["run_id"], entry["name"]) == ("run-hpa-2", "/store")
                ]
            self.assertEqual(len(zero), 1)
            self.assertEqual((zero[0]["count"], zero[0]["error_percent"]), ("0", ""))
            self.assertEqual(zero[0]["p99_ms"], "")

    def test_mismatched_pairs_need_an_explicit_flag(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixed = self.make_run(root, "fixed", 17)
            hpa = self.make_run(root, "hpa", 27, revision="fff999")
            output = root / "report"
            with redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit):
                report.main([str(fixed), "--output", str(output)])
            self.assertIn("10 users: no hpa run", errors.getvalue())
            with redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit):
                report.main([str(fixed), str(hpa), "--output", str(output)])
            self.assertIn("application_revision differs", errors.getvalue())
            elsewhere = self.make_run(
                root, "hpa", 27, name="hpa-elsewhere", host="http://localhost"
            )
            with redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit):
                report.main([str(fixed), str(elsewhere), "--output", str(output)])
            self.assertIn("host differs", errors.getvalue())
            again = self.make_run(root, "fixed", 18, name="fixed-2")
            matched = self.make_run(root, "hpa", 27, name="hpa-matched")
            with redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit):
                report.main([str(fixed), str(again), str(matched), "--output", str(output)])
            self.assertIn("unequal repeats: 2 fixed, 1 hpa", errors.getvalue())
            self.assertFalse(output.exists())
            with redirect_stderr(io.StringIO()):
                report.main([str(fixed), str(hpa), "--output", str(output), "--allow-mismatch"])
            markdown = (output / "measurement_by_run.md").read_text()
            self.assertIn("Mismatches:", markdown)
            self.assertIn("application_revision differs", markdown)

    def test_runs_without_measurement_rows_are_named(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixed = self.make_run(root, "fixed", 17)
            hpa = self.make_run(root, "hpa", 27, stats=[])
            output = root / "report"
            report.main([str(fixed), str(hpa), "--output", str(output)])
            markdown = (output / "measurement_by_configuration.md").read_text()
            self.assertIn("- run-hpa: no measurement samples", markdown)
            self.assertNotIn("| hpa |", markdown)

    def test_committed_results_need_the_mismatch_flag(self):
        # The async check runs of P3 are not Locust runs and have no Locust statistics.
        stats = sorted((LOADTEST / "results").glob("*/locust_stats.csv"))
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "report"
            runs = [str(path.parent) for path in stats]
            with redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit):
                report.main([*runs, "--output", str(output)])
            self.assertIn("has mode smoke", errors.getvalue())
            with redirect_stderr(io.StringIO()):
                report.main([*runs, "--output", str(output), "--allow-mismatch"])
            markdown = (output / "measurement_by_run.md").read_text()
            self.assertIn("3a14382-p1cal3-calibration-u4-r1: no measurement phase", markdown)

    def test_incomplete_measurement_needs_an_explicit_flag(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixed = self.make_run(root, "fixed", 17)
            # The measurement phase runs from 00:00:02 to 00:00:12.
            hpa = self.make_run(root, "hpa", 27, stop="2026-12-02T00:00:07Z")
            output = root / "report"
            with redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit):
                report.main([str(fixed), str(hpa), "--output", str(output)])
            self.assertIn("run-hpa: stopped 5.0 s early", errors.getvalue())
            self.assertFalse(output.exists())
            with redirect_stderr(io.StringIO()):
                report.main([str(fixed), str(hpa), "--output", str(output), "--allow-incomplete"])
            with (output / "measurement_by_run.csv").open() as source:
                entries = {entry["configuration"]: entry for entry in csv.DictReader(source)}
            self.assertEqual(entries["fixed"]["measure_complete"], "True")
            self.assertEqual(entries["hpa"]["measure_complete"], "False")
            self.assertEqual(float(entries["hpa"]["measure_s"]), 5)
            self.assertEqual(float(entries["hpa"]["samples_per_s"]), 20 / 5)
            with (output / "measurement_by_configuration.csv").open() as source:
                configurations = {entry["configuration"]: entry for entry in csv.DictReader(source)}
            self.assertEqual(configurations["hpa"]["incomplete_runs"], "1")
            self.assertEqual(configurations["fixed"]["incomplete_runs"], "0")
            markdown = (output / "measurement_by_configuration.md").read_text()
            self.assertIn("Incomplete measurement, rates use the observed time:", markdown)
            self.assertIn("run-hpa | app abc123 | load def456 | INCOMPLETE: 5 of 10 s", markdown)

    def test_run_stopped_before_measurement_gives_no_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixed = self.make_run(root, "fixed", 17)
            hpa = self.make_run(root, "hpa", 27, stop="2026-12-02T00:00:01Z")
            output = root / "report"
            with redirect_stderr(io.StringIO()):
                report.main([str(fixed), str(hpa), "--output", str(output), "--allow-incomplete"])
            markdown = (output / "measurement_by_run.md").read_text()
            self.assertIn("- run-hpa: stopped before the measurement phase", markdown)
            self.assertNotIn("\n| run-hpa | abc123", markdown)


if __name__ == "__main__":
    unittest.main()
