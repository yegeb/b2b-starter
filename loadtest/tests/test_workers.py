"""Tests of the records of a run with several Locust worker processes."""

import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import run_load  # noqa: E402
from b2b_load.plan import SegmentProfile  # noqa: E402
from b2b_load.records import StepJudge  # noqa: E402
from b2b_load.slo import FAIL, Thresholds  # noqa: E402
from b2b_load.workers import (  # noqa: E402
    global_user_number,
    merge_worker_records,
    slots_needed,
    wait_for_worker_parts,
    worker_path,
)


def write_lines(path: Path, lines: list[str]) -> None:
    path.write_text("".join(line + "\n" for line in lines))


class UserNumberTest(unittest.TestCase):
    def test_workers_number_their_users_without_overlap(self):
        numbers = [global_user_number(n, w, 2) for w in range(2) for n in range(5)]
        self.assertEqual(sorted(numbers), list(range(10)))

    def test_uneven_worker_shares_stay_within_the_slots_needed(self):
        # 5 users over 2 workers: the second worker may get the third user.
        highest = max(global_user_number(n, 1, 2) for n in range(3))
        self.assertEqual(highest, 5)
        self.assertLess(highest, slots_needed(5, 2))
        self.assertEqual(slots_needed(10, 1), 10)

    def test_rejects_an_index_outside_the_workers(self):
        with self.assertRaises(ValueError):
            global_user_number(0, 2, 2)

    def test_worker_files_carry_the_index(self):
        self.assertEqual(worker_path(Path("r"), "requests.csv", 1), Path("r/requests-w1.csv"))
        self.assertEqual(worker_path(Path("r"), "worker.json", 0), Path("r/worker-w0.json"))


class MergeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        header = "timestamp,type,name,response_time_ms,ok"
        write_lines(
            self.dir / "requests-w0.csv",
            [header, "100.000,GET,/a,10.0,1", "102.500,POST,/b,20.0,0"],
        )
        write_lines(
            self.dir / "requests-w1.csv",
            [header, "101.000,GET,/a,11.0,1", "103.000,JOURNEY,cart,900.0,1"],
        )
        journey = {"duration_ms": 1, "slot": 0, "journey": "cart", "ok": True, "error": None}
        write_lines(
            self.dir / "journeys-w0.jsonl",
            [json.dumps({**journey, "start_utc": "2026-12-08T10:00:02.000Z"})],
        )
        write_lines(
            self.dir / "journeys-w1.jsonl",
            [json.dumps({**journey, "slot": 1, "start_utc": "2026-12-08T10:00:01.000Z"})],
        )
        cpu = "timestamp,process_cpu_percent,host_cpu_percent"
        write_lines(self.dir / "generator_cpu-w0.csv", [cpu, "1001,40.0,30.0", "1006,50.0,35.0"])
        write_lines(self.dir / "generator_cpu-w1.csv", [cpu, "1003,45.0,32.0", "1008,20.0,36.0"])
        for index, (ok, failed) in enumerate(((3, 1), (2, 0))):
            part = {
                "worker_index": index,
                "users": {"planned": 4, "started": 2, "failed_to_start": index, "stopped": 2},
                "journeys": {"cart": {"ok": ok, "failed": failed, "interrupted": 0}},
                "journey_failures": {"cart: complete": failed} if failed else {},
                "side_effects": {"orders": ok, "quote_sends": 0},
                "generator_process_cpu_percent": {"mean": 40.0, "max": 50.0},
            }
            (self.dir / f"worker-w{index}.json").write_text(json.dumps(part))
        (self.dir / "summary.json").write_text(
            json.dumps({"users": {"planned": 4, "started": 0}, "steps": [{"step": "step-4"}]})
        )

    def tearDown(self):
        self.tmp.cleanup()

    def test_merges_the_worker_records_into_the_records_of_one_run(self):
        merged = merge_worker_records(self.dir, 2, 5)
        self.assertEqual(merged, {"workers": 2, "journeys": 2, "requests": 4})
        stamps = [
            line.split(",")[0] for line in (self.dir / "requests.csv").read_text().splitlines()[1:]
        ]
        self.assertEqual(stamps, ["100.000", "101.000", "102.500", "103.000"])
        slots = [
            json.loads(line)["slot"]
            for line in (self.dir / "journeys.jsonl").read_text().splitlines()
        ]
        self.assertEqual(slots, [1, 0])
        self.assertEqual(
            (self.dir / "generator_cpu.csv").read_text().splitlines(),
            [
                "timestamp,process_cpu_percent,host_cpu_percent",
                "1000,45.0,32.0",
                "1005,50.0,36.0",
            ],
        )
        summary = json.loads((self.dir / "summary.json").read_text())
        self.assertEqual(
            summary["users"], {"planned": 4, "started": 4, "failed_to_start": 1, "stopped": 4}
        )
        self.assertEqual(summary["journeys"]["cart"], {"ok": 5, "failed": 1, "interrupted": 0})
        self.assertEqual(summary["journey_failures"], {"cart: complete": 1})
        self.assertEqual(summary["side_effects"]["orders"], 5)
        self.assertEqual(summary["steps"], [{"step": "step-4"}])
        self.assertEqual(summary["generator_process_cpu_percent"]["max"], 50.0)
        self.assertEqual(summary["generator_process_cpu_percent"]["mean"], 47.5)
        self.assertEqual(summary["generator_processes"], 2)
        # The merged copies replace the worker journals and request files.
        self.assertFalse(list(self.dir.glob("requests-w*.csv")))
        self.assertFalse(list(self.dir.glob("journeys-w*.jsonl")))
        self.assertTrue((self.dir / "generator_cpu-w0.csv").exists())

    def test_refuses_a_run_with_a_missing_worker_part(self):
        (self.dir / "worker-w1.json").unlink()
        with self.assertRaisesRegex(ValueError, "1 of 2 Locust workers"):
            merge_worker_records(self.dir, 2, 5)
        self.assertTrue((self.dir / "requests-w1.csv").exists())


class WaitForPartsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.now = 0.0

    def tearDown(self):
        self.tmp.cleanup()

    def clock(self):
        return self.now

    def test_waits_for_a_worker_that_writes_its_part_late(self):
        (self.dir / "worker-w0.json").write_text("{}")

        def sleep(seconds):
            self.now += seconds
            if self.now >= 3:
                (self.dir / "worker-w1.json").write_text("{}")

        found = wait_for_worker_parts(self.dir, 2, 90, sleep=sleep, clock=self.clock)
        self.assertEqual(found, 2)
        self.assertEqual(self.now, 3)

    def test_gives_up_after_the_timeout(self):
        def sleep(seconds):
            self.now += seconds

        found = wait_for_worker_parts(self.dir, 2, 5, sleep=sleep, clock=self.clock)
        self.assertEqual(found, 0)
        self.assertEqual(self.now, 5)


class LaggedJudgeTest(unittest.TestCase):
    def test_a_lagged_judge_waits_for_late_samples_of_the_step(self):
        profile = SegmentProfile.from_json(
            [
                {"name": "step-4", "users": 4, "duration_s": 100, "spawn_rate": 5.0,
                 "settle_s": 10, "step": True},
                {"name": "step-8", "users": 8, "duration_s": 100, "spawn_rate": 5.0,
                 "settle_s": 10, "step": True},
            ]
        )  # fmt: skip
        judge = StepJudge(profile, 1000, Thresholds(), lag_s=2.0)
        for t in range(10, 100):
            judge.add(1000 + t, "GET", "/a", 100, True)
            judge.add(1000 + t, "JOURNEY", "cart", 100, True)
        # Until the verdict the shape keeps the users of the step.
        self.assertEqual(judge.tick(1101), (4, 5.0))
        self.assertEqual(judge.results, [])
        # A sample of the step that arrives after its end still counts.
        judge.add(1099.5, "GET", "/a", 100, False)
        self.assertIsNone(judge.tick(1102))
        self.assertEqual(judge.results[0]["result"], FAIL)


class ProcessesArgumentTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.fixtures = self.dir / "fixtures.json"
        self.fixtures.write_text(json.dumps({"batch": "b1", "slots": [{}] * 10}))

    def tearDown(self):
        self.tmp.cleanup()

    def parse(self, *extra):
        argv = [
            "--host",
            "https://shop.example",
            "--fixtures",
            str(self.fixtures),
            "--revision",
            "3a14382",
            "--out-dir",
            str(self.dir / "runs"),
            *extra,
        ]
        return run_load.parse_args(argv)

    def rejects(self, *argv):
        with redirect_stderr(StringIO()) as err, self.assertRaises(SystemExit):
            self.parse(*argv)
        return err.getvalue()

    def test_workers_need_one_slot_more_for_each_extra_process(self):
        args, _fixtures, users, rid, _profile = self.parse(
            "hpa", "--users", "9", "--processes", "2", "--async-triggers", "paused"
        )
        env = run_load.locust_env(args, users, self.dir / rid, {})
        self.assertEqual(env["LOAD_PROCESSES"], "2")
        self.assertIn(
            "need 11 slots",
            self.rejects("hpa", "--users", "10", "--processes", "2", "--async-triggers", "paused"),
        )

    def test_calibration_and_invalid_counts_use_one_process(self):
        self.assertIn(
            "runs one process",
            self.rejects("calibration", "--processes", "2", "--async-triggers", "absent"),
        )
        self.assertIn(
            "at least 1",
            self.rejects("smoke", "--processes", "0", "--async-triggers", "absent"),
        )


if __name__ == "__main__":
    unittest.main()
