"""Unit tests of the run parameters. They need only the standard library."""

import sys
import unittest
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from b2b_load.plan import (  # noqa: E402
    CORE_JOURNEYS,
    DEFAULT_MIX,
    JourneyPicker,
    PlanError,
    StagedProfile,
    calibration_journey,
    latency_summary,
    parse_mix,
    run_id,
    slot_for,
)


class ParseMixTest(unittest.TestCase):
    def test_default_mix_is_the_proposed_mix(self):
        self.assertEqual(
            parse_mix(DEFAULT_MIX), {"browse": 50, "cart": 25, "approval": 15, "quote": 10}
        )

    def test_rejects_an_unknown_journey(self):
        with self.assertRaisesRegex(PlanError, "Unknown mix entry"):
            parse_mix("browse=50,cart=25,approval=15,quote=5,search=5")

    def test_rejects_a_missing_journey(self):
        with self.assertRaisesRegex(PlanError, "no weight for quote"):
            parse_mix("browse=50,cart=25,approval=25")

    def test_rejects_a_repeated_journey(self):
        with self.assertRaisesRegex(PlanError, "twice"):
            parse_mix("browse=50,browse=5,cart=25,approval=15,quote=10")

    def test_rejects_negative_and_all_zero_weights(self):
        with self.assertRaises(PlanError):
            parse_mix("browse=-1,cart=25,approval=15,quote=10")
        with self.assertRaisesRegex(PlanError, "zero"):
            parse_mix("browse=0,cart=0,approval=0,quote=0")


class JourneyPickerTest(unittest.TestCase):
    def test_same_seed_and_slot_repeat_the_sequence(self):
        weights = parse_mix(DEFAULT_MIX)
        a = JourneyPicker(weights, 48, 3)
        b = JourneyPicker(weights, 48, 3)
        self.assertEqual([a.pick() for _ in range(50)], [b.pick() for _ in range(50)])

    def test_slots_get_different_sequences(self):
        weights = parse_mix(DEFAULT_MIX)
        a = JourneyPicker(weights, 48, 0)
        b = JourneyPicker(weights, 48, 1)
        self.assertNotEqual([a.pick() for _ in range(50)], [b.pick() for _ in range(50)])

    def test_picks_follow_the_weights(self):
        picker = JourneyPicker(parse_mix(DEFAULT_MIX), 48, 0)
        counts = Counter(picker.pick() for _ in range(20000))
        for name, percent in (("browse", 50), ("cart", 25), ("approval", 15), ("quote", 10)):
            self.assertAlmostEqual(counts[name] / 200, percent, delta=1.5)

    def test_zero_weight_journey_is_never_picked(self):
        picker = JourneyPicker(parse_mix("browse=1,cart=0,approval=0,quote=0"), 48, 0)
        self.assertEqual({picker.pick() for _ in range(200)}, {"browse"})


class SlotTest(unittest.TestCase):
    def test_each_user_gets_its_own_slot(self):
        self.assertEqual([slot_for(n, 10) for n in range(4)], [0, 1, 2, 3])

    def test_stops_when_the_batch_has_too_few_slots(self):
        with self.assertRaisesRegex(PlanError, "Seed more slots"):
            slot_for(5, 5)

    def test_calibration_gives_each_of_four_users_another_journey(self):
        self.assertEqual([calibration_journey(s) for s in range(4)], list(CORE_JOURNEYS))


class RunIdTest(unittest.TestCase):
    def test_contains_revision_batch_mode_users_and_repeat(self):
        self.assertEqual(
            run_id("3a1438242fb3", "B20261205a", "hpa", 25, 2), "3a14382-b20261205a-hpa-u25-r2"
        )

    def test_rejects_unknown_modes_and_unsafe_parts(self):
        with self.assertRaises(PlanError):
            run_id("3a14382", "b1", "autoscale", 25, 1)
        with self.assertRaises(PlanError):
            run_id("3a14382", "../b1", "hpa", 25, 1)
        with self.assertRaises(PlanError):
            run_id("3a14382", "b1", "hpa", 0, 1)


class StagedProfileTest(unittest.TestCase):
    def setUp(self):
        self.profile = StagedProfile(
            users=10, spawn_rate=2, warmup_s=120, measure_s=300, cooldown_s=60
        )

    def test_phases_follow_the_ramp(self):
        self.assertEqual(
            self.profile.phases(),
            [
                ("ramp", 0.0, 5.0),
                ("warmup", 5.0, 125.0),
                ("measure", 125.0, 425.0),
                ("cooldown", 425.0, 485.0),
            ],
        )

    def test_tick_holds_the_users_then_cools_down_then_stops(self):
        self.assertEqual(self.profile.tick(0), (10, 2))
        self.assertEqual(self.profile.tick(424.9), (10, 2))
        self.assertEqual(self.profile.tick(425), (0, 2))
        self.assertIsNone(self.profile.tick(485))

    def test_rejects_invalid_profiles(self):
        with self.assertRaises(PlanError):
            StagedProfile(users=0, spawn_rate=2, warmup_s=1, measure_s=1, cooldown_s=1)
        with self.assertRaises(PlanError):
            StagedProfile(users=1, spawn_rate=2, warmup_s=-1, measure_s=1, cooldown_s=1)


class LatencySummaryTest(unittest.TestCase):
    def test_nearest_rank_percentiles_over_exactly_the_given_samples(self):
        samples = [(float(ms), ms != 7) for ms in range(1, 101)]
        self.assertEqual(
            latency_summary(samples),
            {
                "count": 100,
                "failures": 1,
                "median_ms": 50.0,
                "p95_ms": 95.0,
                "p99_ms": 99.0,
                "max_ms": 100.0,
            },
        )

    def test_one_sample_and_no_samples(self):
        self.assertEqual(latency_summary([(12.34, True)])["p95_ms"], 12.3)
        self.assertEqual(
            latency_summary([]),
            {
                "count": 0,
                "failures": 0,
                "median_ms": None,
                "p95_ms": None,
                "p99_ms": None,
                "max_ms": None,
            },
        )


if __name__ == "__main__":
    unittest.main()
