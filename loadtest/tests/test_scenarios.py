"""Tests of the segmented profile, the step judge, the scenario catalogue and
the scenario runs of run_load.py. No test needs Locust or a cluster."""

import copy
import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

from test_preflight import RECORDED, RunLoadPreflightTest, fixed, hpa_baseline  # noqa: E402

import list_scenarios  # noqa: E402
from b2b_load import scenarios  # noqa: E402
from b2b_load.plan import (  # noqa: E402
    PlanError,
    Segment,
    SegmentProfile,
    StagedProfile,
    parse_mix,
    run_id,
)
from b2b_load.preflight import FIXED_REPLICAS, preflight  # noqa: E402
from b2b_load.records import StepJudge  # noqa: E402
from b2b_load.slo import FAIL, PASS, Thresholds  # noqa: E402

DOCS = HERE.parent / "SCENARIOS.md"


def profile():
    return SegmentProfile(
        (
            Segment("step-10", 10, 100, 5.0, settle_s=20, step=True),
            Segment("step-20", 20, 100, 5.0, settle_s=20, step=True),
            Segment("step-30", 30, 100, 5.0, settle_s=20, step=True),
            Segment("recovery", 5, 60, 5.0),
            Segment("cooldown", 0, 30, 5.0, measured=False),
        )
    )


class SegmentProfileTest(unittest.TestCase):
    def test_the_timeline_runs_the_segments_in_order(self):
        timeline = profile().timeline()
        self.assertEqual(
            [(p["name"], p["start"], p["end"], p["measured_start"]) for p in timeline],
            [
                ("step-10", 0, 100, 20),
                ("step-20", 100, 200, 120),
                ("step-30", 200, 300, 220),
                ("recovery", 300, 360, 300),
                ("cooldown", 360, 390, 360),
            ],
        )
        self.assertEqual(profile().users, 30)

    def test_a_failed_step_skips_the_later_steps(self):
        timeline = profile().timeline("step-20")
        self.assertEqual(
            [(p["name"], p["start"]) for p in timeline],
            [("step-10", 0), ("step-20", 100), ("recovery", 200), ("cooldown", 260)],
        )
        self.assertEqual(profile().tick(150, "step-20"), (20, 5.0))
        self.assertEqual(profile().tick(210, "step-20"), (5, 5.0))
        self.assertEqual(profile().tick(270, "step-20"), (0, 5.0))
        self.assertIsNone(profile().tick(290, "step-20"))
        self.assertEqual(profile().tick(250), (30, 5.0))

    def test_the_planned_users_end_at_the_failed_step(self):
        self.assertEqual(profile().peak_users(), 30)
        self.assertEqual(profile().peak_users("step-20"), 20)
        self.assertEqual(profile().peak_users("step-10"), 10)

    def test_rejects_invalid_profiles(self):
        with self.assertRaisesRegex(PlanError, "consecutive"):
            SegmentProfile(
                (
                    Segment("a", 1, 10, 1.0, step=True),
                    Segment("b", 1, 10, 1.0),
                    Segment("c", 1, 10, 1.0, step=True),
                )
            )
        with self.assertRaisesRegex(PlanError, "own name"):
            SegmentProfile((Segment("a", 1, 10, 1.0), Segment("a", 1, 10, 1.0)))
        with self.assertRaisesRegex(PlanError, "settle"):
            SegmentProfile((Segment("a", 1, 10, 1.0, settle_s=10),))
        with self.assertRaisesRegex(PlanError, "not a step"):
            profile().timeline("recovery")

    def test_round_trips_through_json(self):
        self.assertEqual(SegmentProfile.from_json(profile().to_json()), profile())


class StepJudgeTest(unittest.TestCase):
    def feed(self, judge, start, end, ms, ok=True):
        t = start
        while t < end:
            judge.add(1000 + t, "GET", "/a", ms, ok)
            judge.add(1000 + t, "POST", "/b", ms, True)
            judge.add(1000 + t, "JOURNEY", "cart", ms, True)
            t += 1

    def test_the_first_failed_step_starts_the_recovery(self):
        judge = StepJudge(profile(), 1000, Thresholds())
        self.feed(judge, 0, 100, 300)
        self.assertEqual(judge.tick(1100), (20, 5.0))
        self.assertIsNone(judge.stopped_at)
        # Slow reads in the settle time do not count, in the measured time they do.
        self.feed(judge, 100, 120, 9000)
        self.feed(judge, 120, 200, 2500)
        self.assertEqual(judge.tick(1200), (5, 5.0))
        self.assertEqual(judge.stopped_at, "step-20")
        self.assertEqual([r["result"] for r in judge.results], [PASS, FAIL])
        self.assertIn("FAIL p95_read_ms 2500 ", " ".join(judge.results[1]["criteria"]))
        self.assertEqual(judge.tick(1270), (0, 5.0))
        self.assertIsNone(judge.tick(1300))

    def test_steps_that_pass_keep_the_steps_going(self):
        judge = StepJudge(profile(), 1000, Thresholds())
        self.feed(judge, 0, 300, 300)
        judge.tick(1100)
        judge.tick(1200)
        self.assertEqual(judge.tick(1300), (5, 5.0))
        self.assertEqual([r["result"] for r in judge.results], [PASS] * 3)
        self.assertIsNone(judge.stopped_at)


class RunIdTest(unittest.TestCase):
    def test_a_scenario_run_names_the_scenario_after_the_mode(self):
        self.assertEqual(
            run_id("3a14382ff", "b6", "hpa", 400, 1, "capacity"), "3a14382-b6-hpa-capacity-u400-r1"
        )
        self.assertEqual(run_id("3a14382", "b6", "hpa", 25, 1), "3a14382-b6-hpa-u25-r1")
        with self.assertRaises(PlanError):
            run_id("3a14382", "b6", "hpa", 25, 1, "Soak_1")


class OptionalJourneyTest(unittest.TestCase):
    def test_the_stock_journey_is_optional_in_a_mix(self):
        self.assertNotIn("stock", parse_mix("browse=50,cart=25,approval=15,quote=10"))
        self.assertEqual(parse_mix("browse=0,cart=0,approval=0,quote=0,stock=100")["stock"], 100)


class CatalogueTest(unittest.TestCase):
    def test_the_catalogue_covers_the_scenarios_of_issue_239(self):
        for name in (
            "capacity",
            "spike",
            "soak",
            "mix-read-heavy",
            "mix-write-heavy",
            "mix-approval-heavy",
            "mix-quote-heavy",
            "async-active",
            "stock",
            "scale-down",
        ):
            self.assertIn(name, scenarios.CATALOGUE)

    def test_every_scenario_builds_at_small_and_large_capacities(self):
        for scenario in scenarios.CATALOGUE.values():
            for capacity in (4, 240, 600):
                with self.subTest(scenario=scenario.name, capacity=capacity):
                    built = scenario.build(capacity)
                    self.assertIsInstance(built, StagedProfile | SegmentProfile)
                    self.assertGreater(scenario.load_s(capacity), 0)

    def test_capacity_steps_run_at_realistic_pace_and_end_with_a_recovery(self):
        capacity = scenarios.get("capacity")
        self.assertEqual(capacity.wait, (10.0, 30.0))
        built = capacity.build(240)
        steps = [s for s in built.segments if s.step]
        self.assertEqual([s.users for s in steps], list(scenarios.CAPACITY_STEPS))
        self.assertEqual([s.name for s in built.segments[-2:]], ["recovery", "cooldown"])
        self.assertIn("recovery", capacity.checks)
        self.assertTrue(capacity.cold_start)

    def test_the_ceiling_warms_up_then_steps_past_the_capacity_steps(self):
        ceiling = scenarios.get("ceiling")
        built = ceiling.build(240)
        self.assertEqual(built.segments[0].name, "warm-up")
        self.assertFalse(built.segments[0].measured)
        steps = [s for s in built.segments if s.step]
        self.assertEqual([s.users for s in steps], list(scenarios.CEILING_STEPS))
        self.assertGreater(steps[0].users, max(scenarios.CAPACITY_STEPS) - 1)
        self.assertTrue(all(s.duration_s == 300 and s.settle_s == 60 for s in steps))
        self.assertEqual([s.name for s in built.segments[-2:]], ["recovery", "cooldown"])
        self.assertEqual((ceiling.wait, ceiling.step_limits), ((10.0, 30.0), "slo"))
        self.assertFalse(ceiling.cold_start)

    def test_the_split_check_warms_up_then_steps_around_the_capacity(self):
        check = scenarios.get("split-check")
        built = check.build(1200)
        self.assertEqual((built.segments[0].name, built.segments[0].users), ("warm-up", 600))
        self.assertFalse(built.segments[0].measured)
        steps = [s for s in built.segments if s.step]
        self.assertEqual([s.users for s in steps], [960, 1200, 1320, 1440, 1560])
        self.assertTrue(all(s.duration_s == 300 for s in steps))
        # At five users a second the ramps of 360 and 240 users take 72 and 48
        # seconds, so those steps are measured from 30 seconds after them; the
        # ramps of 120 users end in time for the minimum of 60 seconds.
        self.assertEqual([s.settle_s for s in steps], [102, 78, 60, 60, 60])
        self.assertEqual([(s.name, s.users) for s in built.segments[-1:]], [("cooldown", 0)])
        self.assertEqual(check.load_s(1200), 420 + 5 * 300 + 120)
        self.assertEqual((check.modes, check.checks, check.step_limits), (("hpa",), (), "slo"))

    def test_every_split_check_step_is_measured_after_its_ramp(self):
        for capacity in (100, 1300, 2000):
            built = scenarios.get("split-check").build(capacity)
            previous = built.segments[0].users
            for segment in (s for s in built.segments if s.step):
                ramp_s = abs(segment.users - previous) / segment.spawn_rate
                self.assertGreaterEqual(segment.settle_s, ramp_s + 30, (capacity, segment.name))
                self.assertLess(segment.settle_s, segment.duration_s, (capacity, segment.name))
                previous = segment.users

    def test_the_target_steps_start_from_the_baseline_and_step_to_900_users(self):
        target = scenarios.get("target-steps")
        built = target.build(1300)
        steps = [s for s in built.segments if s.step]
        self.assertEqual([s.users for s in steps], [150, 300, 450, 600, 900])
        self.assertEqual(steps[0], built.segments[0])
        # Each ramp of 150 users takes 30 seconds, the last one of 300 users 60.
        self.assertEqual([s.settle_s for s in steps], [60, 60, 60, 60, 90])
        self.assertTrue(all(s.duration_s == 300 for s in steps))
        self.assertEqual([(s.name, s.users) for s in built.segments[-1:]], [("cooldown", 0)])
        self.assertEqual(target.load_s(1300), 5 * 300 + 120)
        self.assertEqual(built.users, target.build(240).users)
        self.assertTrue(target.cold_start)
        self.assertEqual((target.modes, target.step_limits), (("hpa", "fixed"), "slo"))

    def test_the_overload_jumps_past_the_capacity_and_recovers_at_half_of_it(self):
        built = scenarios.get("overload").build(800)
        self.assertEqual(
            [(s.name, s.users, s.step) for s in built.segments],
            [
                ("step-400", 400, True),
                ("step-1200", 1200, True),
                ("recovery", 400, False),
                ("cooldown", 0, False),
            ],
        )
        self.assertGreaterEqual(built.segments[1].spawn_rate, 20.0)
        self.assertIn("recovery", scenarios.get("overload").checks)

    def test_the_plateau_holds_80_percent_after_a_slow_ramp(self):
        plateau = scenarios.get("plateau")
        built = plateau.build(800)
        self.assertEqual((built.users, built.spawn_rate), (640, 2.0))
        self.assertEqual((built.warmup_s, built.measure_s, built.cooldown_s), (180, 420, 60))
        self.assertEqual((plateau.modes, plateau.mix), (("hpa",), scenarios.DEFAULT_MIX))

    def test_the_spike_jumps_from_a_quarter_to_the_capacity_at_a_high_rate(self):
        spike = scenarios.get("spike").build(240).segments
        self.assertEqual([(s.name, s.users) for s in spike[:2]], [("baseline", 60), ("spike", 240)])
        self.assertGreaterEqual(spike[1].spawn_rate, 50)

    def test_the_soak_holds_70_percent_for_30_to_45_minutes(self):
        soak = scenarios.get("soak").build(240)
        self.assertEqual(soak.users, 168)
        self.assertTrue(1800 <= soak.measure_s <= 2700)
        self.assertIn("drift", scenarios.get("soak").checks)

    def test_the_mixes_lean_towards_their_journeys(self):
        for name, journey in (
            ("mix-read-heavy", "browse"),
            ("mix-write-heavy", "cart"),
            ("mix-approval-heavy", "approval"),
            ("mix-quote-heavy", "quote"),
        ):
            mix = parse_mix(scenarios.get(name).mix)
            self.assertEqual(max(mix, key=mix.get), journey, name)

    def test_the_async_scenario_runs_with_active_triggers(self):
        scenario = scenarios.get("async-active")
        self.assertEqual(scenario.async_triggers, "active")
        self.assertIn("async", scenario.checks)

    def test_the_stock_scenario_runs_only_the_stock_journey_with_less_stock_than_buyers(self):
        scenario = scenarios.get("stock")
        self.assertEqual(
            parse_mix(scenario.mix),
            {"browse": 0, "cart": 0, "approval": 0, "quote": 0, "stock": 100},
        )
        self.assertLess(scenario.stock_units, scenario.build(240).users)

    def test_the_scale_down_warms_up_tapers_and_then_idles_long_enough_for_the_hpa(self):
        segments = scenarios.get("scale-down").build(240).segments
        # A quarter of the capacity before the capacity, then the taper.
        self.assertEqual(
            [(s.name, s.users) for s in segments[:2]], [("warm-up", 60), ("load", 240)]
        )
        users = [s.users for s in segments[1:]]
        self.assertEqual(users, sorted(users, reverse=True))
        # 16 pods at one a minute after the 5-minute window.
        self.assertGreaterEqual(segments[-1].duration_s, 300 + 16 * 60)

    def test_the_scale_down_scenario_needs_the_hpa(self):
        self.assertEqual(scenarios.get("scale-down").modes, ("hpa",))
        with self.assertRaisesRegex(PlanError, "needs the HPA mode"):
            scenarios.Scenario(
                "x",
                "X",
                "#0",
                "x",
                lambda c: StagedProfile(c, 1, 0, 1, 0),
                checks=("scale_down",),
            )

    def test_a_scenario_rejects_an_unknown_check(self):
        with self.assertRaisesRegex(PlanError, "unknown checks"):
            scenarios.Scenario(
                "x", "X", "#0", "x", lambda c: StagedProfile(c, 1, 0, 1, 0), checks=("nope",)
            )

    def test_the_costs_use_the_trial_maximum_rate(self):
        soak = scenarios.get("soak")
        hours = (soak.load_s(240) + scenarios.RUN_OVERHEAD_S) / 3600
        self.assertEqual(soak.cost_usd(240), round(hours * 1.50, 2))


class DocumentationTest(unittest.TestCase):
    def test_the_catalogue_table_of_scenarios_md_is_current(self):
        table = list_scenarios.markdown(scenarios.CAPACITY_ESTIMATE)
        self.assertIn(table, DOCS.read_text())


class ScenarioRunTest(unittest.TestCase):
    """run_load.py --scenario: the profile, the environment and the preflight."""

    # The helpers of the preflight tests, without running those tests again.
    setUp = RunLoadPreflightTest.setUp
    tearDown = RunLoadPreflightTest.tearDown
    argv = RunLoadPreflightTest.argv
    rejects = RunLoadPreflightTest.rejects
    run_main = RunLoadPreflightTest.run_main

    def test_a_scenario_sets_the_profile_and_refuses_its_own_options(self):
        args, _fx, users, rid, built = run_load_args(
            self, "soak", "--capacity", "8", "--sample-cluster"
        )
        self.assertEqual((users, rid), (6, "3a14382-b1-hpa-soak-u6-r1"))
        self.assertEqual((args.wait_min, args.wait_max), (10.0, 30.0))
        self.assertEqual(built.measure_s, 1800)
        self.assertIn("Leave them out", self.rejects("hpa", "--scenario", "soak", "--users", "5"))
        self.assertIn("only for --scenario", self.rejects("hpa", "--capacity", "8"))
        self.assertIn("only for fixed and hpa", self.rejects("smoke", "--scenario", "soak"))

    def test_a_scenario_with_cluster_checks_needs_the_sampler(self):
        for name in ("spike", "soak", "scale-down"):
            self.assertIn(
                "Pass --sample-cluster",
                self.rejects("hpa", "--scenario", name, "--capacity", "8"),
            )
        self.assertFalse(scenarios.get("capacity").needs_cluster_samples)

    def test_a_fixed_run_refuses_an_hpa_only_scenario(self):
        self.assertIn(
            "runs only in hpa mode",
            self.rejects("fixed", "--api-replicas", "4", "--scenario", "scale-down"),
        )

    def test_the_trigger_state_and_the_stock_fixture_must_match_the_scenario(self):
        self.assertIn(
            "--async-triggers active",
            self.rejects("hpa", "--scenario", "async-active", "--capacity", "8"),
        )
        self.fixtures.write_text(json.dumps({"batch": "b1", "slots": [{}] * 100}))
        self.assertIn(
            "--stock-units 50", self.rejects("hpa", "--scenario", "stock", "--capacity", "8")
        )
        stocked = {"batch": "b1", "slots": [{}] * 100, "stock": {"initial_stock": 50}}
        self.fixtures.write_text(json.dumps(stocked))
        args = run_load_args(self, "stock")[0]
        self.assertEqual(args.mix, "browse=0,cart=0,approval=0,quote=0,stock=100")

    def test_a_segmented_scenario_passes_its_segments_to_locust(self):
        status, _calls, locust, _out, _err = self.run_main(
            ["hpa", "--scenario", "spike", "--capacity", "8", "--sample-cluster"], hpa_baseline()
        )
        self.assertEqual(status, 0)
        env = locust.call_args.kwargs["env"]
        self.assertEqual(env["LOAD_PROFILE"], "segments")
        self.assertEqual(env["LOAD_USERS"], "8")
        self.assertEqual(
            [s["name"] for s in json.loads(env["LOAD_SEGMENTS"])],
            ["baseline", "spike", "recovery", "cooldown"],
        )
        manifest = json.loads(
            (self.dir / "runs" / "3a14382-b1-hpa-spike-u8-r1" / "manifest.json").read_text()
        )
        self.assertEqual(manifest["scenario"]["name"], "spike")
        self.assertEqual(manifest["scenario"]["checks"], ["autoscaler", "recovery"])
        self.assertEqual(manifest["scenario"]["capacity_users"], 8)

    def test_a_staged_scenario_passes_its_own_phases_to_locust(self):
        status, _calls, locust, _out, _err = self.run_main(
            ["hpa", "--scenario", "soak", "--capacity", "8", "--sample-cluster"], RECORDED
        )
        self.assertEqual(status, 0)
        env = locust.call_args.kwargs["env"]
        self.assertEqual(
            (env["LOAD_PROFILE"], env["LOAD_MEASURE_S"], env["LOAD_WAIT_MIN"]),
            ("staged", "1800", "10.0"),
        )

    def test_a_cold_start_scenario_needs_the_baseline_and_a_warm_one_does_not(self):
        # The recorded cluster still has its second node after a run.
        status, _calls, locust, _out, err = self.run_main(
            ["hpa", "--scenario", "spike", "--capacity", "8", "--sample-cluster"], RECORDED
        )
        self.assertEqual(status, 2)
        self.assertIn("the cluster has 2 nodes, not 1", err)
        locust.assert_not_called()
        status, *_ = self.run_main(
            ["hpa", "--scenario", "soak", "--capacity", "8", "--sample-cluster"], RECORDED
        )
        self.assertEqual(status, 0)


def run_load_args(test, scenario, *extra):
    import run_load

    return run_load.parse_args(test.argv("hpa", "--scenario", scenario, *extra))


class WarmPreflightTest(unittest.TestCase):
    def check(self, objects, warm):
        return preflight(objects, "hpa", None, "b2b", "api", "api", warm)

    def test_a_warm_start_accepts_any_scaled_state_with_a_complete_rollout(self):
        scaled = copy.deepcopy(RECORDED)
        api = next(
            i
            for i in scaled["items"]
            if i["metadata"].get("name") == "api" and i["kind"] == "Deployment"
        )
        api["spec"]["replicas"] = 6
        api["status"].update(replicas=6, updatedReplicas=6, readyReplicas=6)
        self.assertTrue(self.check(scaled, True)["passed"])
        self.assertFalse(self.check(scaled, False)["passed"])

    def test_a_warm_start_still_needs_the_hpa_and_a_finished_rollout(self):
        self.assertFalse(self.check(fixed(4), True)["passed"])
        rolling = copy.deepcopy(RECORDED)
        api = next(
            i
            for i in rolling["items"]
            if i["metadata"].get("name") == "api" and i["kind"] == "Deployment"
        )
        api["status"].update(readyReplicas=0)
        found = self.check(rolling, True)["differences"]
        self.assertIn("Wait for the rollout to end", found[0])

    def test_a_fixed_run_accepts_the_trial_maximum_replica_counts(self):
        self.assertEqual(FIXED_REPLICAS[-1], 20)
        self.assertTrue(preflight(fixed(20), "fixed", 20, "b2b", "api", "api")["passed"])


if __name__ == "__main__":
    unittest.main()
