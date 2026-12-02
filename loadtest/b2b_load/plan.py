"""Run parameters that do not depend on Locust.

The helpers in this module parse the journey mix, assign fixture slots to
virtual users, compose run IDs and compute the staged load profile. They use
only the standard library, so the unit tests run without Locust.
"""

from __future__ import annotations

import math
import random
import re
from dataclasses import dataclass

JOURNEYS = ("browse", "cart", "approval", "quote")

# The proposed mix of completed journeys in 09-evaluation.md, in percent.
DEFAULT_MIX = "browse=50,cart=25,approval=15,quote=10"

RUN_MODES = ("calibration", "smoke", "fixed", "hpa")

_RUN_ID_PART = re.compile(r"^[a-z0-9][a-z0-9.]*$")


class PlanError(ValueError):
    """A run parameter is not valid."""


def parse_mix(text: str) -> dict[str, int]:
    """Parse ``name=weight`` pairs into journey weights.

    Every journey must appear once with a non-negative integer weight, and
    the weights must not all be zero.
    """
    weights: dict[str, int] = {}
    for part in text.split(","):
        name, sep, value = part.strip().partition("=")
        name = name.strip()
        if not sep or name not in JOURNEYS:
            raise PlanError(f"Unknown mix entry {part.strip()!r}. Use {DEFAULT_MIX}.")
        if name in weights:
            raise PlanError(f"The mix names {name} twice.")
        try:
            weight = int(value)
        except ValueError:
            raise PlanError(f"The weight of {name} is not an integer: {value!r}.") from None
        if weight < 0:
            raise PlanError(f"The weight of {name} is negative.")
        weights[name] = weight
    missing = [name for name in JOURNEYS if name not in weights]
    if missing:
        raise PlanError(f"The mix has no weight for {', '.join(missing)}.")
    if sum(weights.values()) == 0:
        raise PlanError("All mix weights are zero.")
    return weights


class JourneyPicker:
    """Pick journeys in proportion to their weights with a seeded generator.

    Each virtual user has its own picker. The seed and the user's slot make
    the sequence of each user repeatable across runs. The journeys draw
    their data from a separate generator (``data_random``), so a journey
    that fails early does not change the later picks.
    """

    def __init__(self, weights: dict[str, int], seed: int, slot: int):
        self._names = [name for name in JOURNEYS if weights[name] > 0]
        self._weights = [weights[name] for name in self._names]
        self.random = random.Random(f"{seed}:{slot}:mix")

    def pick(self) -> str:
        return self.random.choices(self._names, weights=self._weights, k=1)[0]


def data_random(seed: int, slot: int) -> random.Random:
    """The generator of the products and quantities of one user."""
    return random.Random(f"{seed}:{slot}:data")


def calibration_journey(slot: int) -> str:
    """Give each calibration user one journey: slot 0 browses, slot 1 buys..."""
    return JOURNEYS[slot % len(JOURNEYS)]


def slot_for(user_number: int, slot_count: int) -> int:
    """Return the fixture slot of a virtual user.

    ``user_number`` counts the users of the Locust process from zero. Each
    user gets its own slot, so no two users share a company and its records.
    """
    if user_number >= slot_count:
        raise PlanError(
            f"User {user_number + 1} needs a slot, but the fixture batch has "
            f"{slot_count} slots. Seed more slots."
        )
    return user_number


def run_id(revision: str, batch: str, mode: str, users: int, repeat: int) -> str:
    """Compose the run ID of the measurement contract.

    The ID contains the revision, the fixture batch, the fixed/HPA mode, the
    user count and the repeat number, for example
    ``3a14382-b20261205a-hpa-u25-r2``.
    """
    revision = revision[:7].lower()
    batch = batch.lower()
    if not _RUN_ID_PART.match(revision) or not _RUN_ID_PART.match(batch):
        raise PlanError("The revision and the batch may contain only letters, digits and dots.")
    if mode not in RUN_MODES:
        raise PlanError(f"The mode must be one of {', '.join(RUN_MODES)}.")
    if users < 1 or repeat < 1:
        raise PlanError("The user count and the repeat number start at 1.")
    return f"{revision}-{batch}-{mode}-u{users}-r{repeat}"


@dataclass(frozen=True)
class StagedProfile:
    """Ramp, warm up, measure and cool down at a fixed user count.

    The ramp starts users at ``spawn_rate`` per second. Warm-up starts when
    the ramp ends. During cooldown no users run, so the deployment can return
    to its baseline while Locust and the telemetry export keep sampling.
    """

    users: int
    spawn_rate: float
    warmup_s: int
    measure_s: int
    cooldown_s: int

    def __post_init__(self):
        if self.users < 1 or self.spawn_rate <= 0:
            raise PlanError("The profile needs at least one user and a positive spawn rate.")
        if min(self.warmup_s, self.measure_s, self.cooldown_s) < 0:
            raise PlanError("Phase durations cannot be negative.")

    def phases(self) -> list[tuple[str, float, float]]:
        """Return (phase, start, end) in seconds from the start of the run."""
        ramp_end = self.users / self.spawn_rate
        warm_end = ramp_end + self.warmup_s
        measure_end = warm_end + self.measure_s
        return [
            ("ramp", 0.0, ramp_end),
            ("warmup", ramp_end, warm_end),
            ("measure", warm_end, measure_end),
            ("cooldown", measure_end, measure_end + self.cooldown_s),
        ]

    def tick(self, run_time: float) -> tuple[int, float] | None:
        """Return the target users and spawn rate, or None to stop the run."""
        for phase, _start, end in self.phases():
            if run_time < end:
                if phase == "cooldown":
                    return (0, self.spawn_rate)
                return (self.users, self.spawn_rate)
        return None


def latency_summary(samples: list[tuple[float, bool]]) -> dict:
    """Summarize (response time in ms, success) samples of one request name.

    Percentiles use the nearest-rank method over all samples, so the values
    describe exactly the samples given, for example one measurement phase.
    """
    times = sorted(time for time, _ok in samples)
    count = len(times)

    def rank(percent: float) -> float | None:
        if not count:
            return None
        return round(times[max(0, math.ceil(percent / 100 * count) - 1)], 1)

    return {
        "count": count,
        "failures": sum(1 for _time, ok in samples if not ok),
        "median_ms": rank(50),
        "p95_ms": rank(95),
        "p99_ms": rank(99),
        "max_ms": round(times[-1], 1) if count else None,
    }
