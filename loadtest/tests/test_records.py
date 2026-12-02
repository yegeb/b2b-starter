"""Tests of the measurement window, the journey tally and the run arguments."""

import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import run_load  # noqa: E402
from b2b_load.http import JourneyFailure  # noqa: E402
from b2b_load.plan import JourneyPicker, StagedProfile, data_random, parse_mix  # noqa: E402
from b2b_load.records import JourneyTally, MeasureWindow  # noqa: E402


class MeasureWindowTest(unittest.TestCase):
    def test_keeps_only_samples_that_end_inside_the_measurement_phase(self):
        # Ramp 0-5 s, warm-up 5-15 s, measurement 15-45 s, cooldown 45-55 s.
        profile = StagedProfile(users=10, spawn_rate=2, warmup_s=10, measure_s=30, cooldown_s=10)
        window = MeasureWindow(profile, start_ts=1000.0)
        for now, ms in ((1014.9, 900), (1015.0, 10), (1030.0, 20), (1044.9, 30), (1045.0, 800)):
            window.add(now, "GET", "/{country}", ms, True)
        window.add(1020.0, "JOURNEY", "cart", 5000, False)
        stats = {(s["type"], s["name"]): s for s in window.stats()}
        self.assertEqual(stats[("GET", "/{country}")]["count"], 3)
        self.assertEqual(stats[("GET", "/{country}")]["max_ms"], 30)
        self.assertEqual(stats[("JOURNEY", "cart")]["failures"], 1)


class JourneyTallyTest(unittest.TestCase):
    def test_counts_results_failures_and_side_effects(self):
        tally = JourneyTally()
        tally.add("cart", {"order": "o1"}, None, False)
        tally.add("quote", {"quote_revision": "r1"}, JourneyFailure("GET x", "no"), False)
        tally.add("approval", {"completing_cart": "c1"}, None, True)
        tally.add("browse", {}, None, False)
        self.assertEqual(tally.counts["cart"], {"ok": 1, "failed": 0, "interrupted": 0})
        self.assertEqual(tally.counts["quote"], {"ok": 0, "failed": 1, "interrupted": 0})
        self.assertEqual(tally.counts["approval"], {"ok": 0, "failed": 0, "interrupted": 1})
        self.assertEqual(tally.failures, {"quote: GET x": 1, "approval: interrupted": 1})
        self.assertEqual(tally.side_effects, {"orders": 1, "quote_sends": 1})
        self.assertEqual(
            tally.actual_mix(), {"browse": 25.0, "cart": 25.0, "approval": 25.0, "quote": 25.0}
        )


class SeparateGeneratorsTest(unittest.TestCase):
    def test_data_draws_do_not_change_the_journey_sequence(self):
        weights = parse_mix("browse=50,cart=25,approval=15,quote=10")
        quiet = JourneyPicker(weights, 48, 3)
        busy = JourneyPicker(weights, 48, 3)
        data = data_random(48, 3)
        sequence = []
        for _ in range(30):
            sequence.append(busy.pick())
            data.randint(1, 3)  # A journey draws its data from its own generator.
        self.assertEqual(sequence, [quiet.pick() for _ in range(30)])


class RunArgumentsTest(unittest.TestCase):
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

    def test_valid_measured_run(self):
        args, _fixtures, users, rid, profile = self.parse(
            "hpa", "--users", "10", "--async-triggers", "paused"
        )
        self.assertEqual((users, rid), (10, "3a14382-b1-hpa-u10-r1"))
        self.assertEqual(profile.users, 10)
        self.assertEqual(args.stop_timeout, 60)
        self.assertFalse((self.dir / "runs").exists())

    def test_calibration_uses_four_users_and_no_profile(self):
        _args, _fixtures, users, rid, profile = self.parse(
            "calibration", "--async-triggers", "absent"
        )
        self.assertEqual((users, profile), (4, None))
        self.assertEqual(rid, "3a14382-b1-calibration-u4-r1")

    def test_measured_runs_need_paused_async_triggers(self):
        self.assertIn(
            "--async-triggers paused", self.rejects("fixed", "--async-triggers", "active")
        )
        self.assertIn("required", self.rejects("fixed"))

    def test_rejects_more_users_than_slots(self):
        self.assertIn(
            "need 11 slots",
            self.rejects("hpa", "--users", "11", "--async-triggers", "paused"),
        )

    def test_rejects_an_invalid_mix_think_time_and_stop_timeout(self):
        base = ("smoke", "--async-triggers", "absent")
        self.assertIn("no weight for cart", self.rejects(*base, "--mix", "browse=1"))
        self.assertIn("--wait-min", self.rejects(*base, "--wait-min", "3", "--wait-max", "1"))
        self.assertIn("negative", self.rejects(*base, "--stop-timeout", "-1"))

    def test_inherited_load_variables_do_not_reach_locust(self):
        args, _fixtures, users, rid, _profile = self.parse(
            "smoke", "--users", "4", "--async-triggers", "absent"
        )
        inherited = {
            "PATH": "/bin",
            "LOAD_API_URL": "https://other.example",
            "LOAD_INSECURE_TLS": "1",
            "LOAD_PROFILE": "staged",
        }
        env = run_load.locust_env(args, users, self.dir / rid, inherited)
        self.assertEqual(env["PATH"], "/bin")
        self.assertNotIn("LOAD_API_URL", env)
        self.assertNotIn("LOAD_INSECURE_TLS", env)
        self.assertNotIn("LOAD_PROFILE", env)
        args, *_rest = self.parse(
            "smoke",
            "--repeat",
            "2",
            "--api-url",
            "https://api.example",
            "--insecure-tls",
            "--async-triggers",
            "absent",
        )
        env = run_load.locust_env(args, users, self.dir / rid, inherited)
        self.assertEqual(env["LOAD_API_URL"], "https://api.example")
        self.assertEqual(env["LOAD_INSECURE_TLS"], "1")

    def test_refuses_an_existing_run_directory(self):
        (self.dir / "runs" / "3a14382-b1-smoke-u4-r1").mkdir(parents=True)
        self.assertIn("exists", self.rejects("smoke", "--users", "4", "--async-triggers", "absent"))


if __name__ == "__main__":
    unittest.main()
