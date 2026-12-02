"""Tests for P2 analysis inputs and report artifacts."""

import csv
import io
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from analysis import compare_runs as report  # noqa: E402

LOADTEST = Path(__file__).resolve().parents[1]


class CompareRunsTest(unittest.TestCase):
    def make_run(self, root, mode, percentile):
        path = root / mode
        (path / "telemetry").mkdir(parents=True)
        manifest = {
            "run_id": f"run-{mode}",
            "application_revision": "abc123",
            "loadtest_revision": "def456",
            "users": 10,
            "mode": mode,
            "started_utc": "2026-12-02T00:00:00Z",
        }
        (path / "manifest.json").write_text(json.dumps(manifest))
        summary = {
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
            ],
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


if __name__ == "__main__":
    unittest.main()
