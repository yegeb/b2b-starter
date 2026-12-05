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

# The journeys of the measurement contract. A mix names each of them.
CORE_JOURNEYS = ("browse", "cart", "approval", "quote")

# Journeys for one scenario only. A mix that omits one gives it no weight,
# so the manifests of runs without it keep the mix of the contract.
OPTIONAL_JOURNEYS = ("stock",)

JOURNEYS = CORE_JOURNEYS + OPTIONAL_JOURNEYS

# The proposed mix of completed journeys in 09-evaluation.md, in percent.
DEFAULT_MIX = "browse=50,cart=25,approval=15,quote=10"

RUN_MODES = ("calibration", "smoke", "fixed", "hpa")

_SCENARIO = re.compile(r"^[a-z][a-z0-9-]*$")

_RUN_ID_PART = re.compile(r"^[a-z0-9][a-z0-9.]*$")


class PlanError(ValueError):
    """A run parameter is not valid."""


def parse_mix(text: str) -> dict[str, int]:
    """Parse ``name=weight`` pairs into journey weights.

    Every core journey must appear once with a non-negative integer weight,
    and the weights must not all be zero. An optional journey appears in
    the result only when the text names it.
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
    missing = [name for name in CORE_JOURNEYS if name not in weights]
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
        self._names = [name for name in JOURNEYS if weights.get(name, 0) > 0]
        self._weights = [weights[name] for name in self._names]
        self.random = random.Random(f"{seed}:{slot}:mix")

    def pick(self) -> str:
        return self.random.choices(self._names, weights=self._weights, k=1)[0]


def data_random(seed: int, slot: int) -> random.Random:
    """The generator of the products and quantities of one user."""
    return random.Random(f"{seed}:{slot}:data")


def calibration_journey(slot: int) -> str:
    """Give each calibration user one journey: slot 0 browses, slot 1 buys..."""
    return CORE_JOURNEYS[slot % len(CORE_JOURNEYS)]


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


def run_id(
    revision: str, batch: str, mode: str, users: int, repeat: int, scenario: str | None = None
) -> str:
    """Compose the run ID of the measurement contract.

    The ID contains the revision, the fixture batch, the fixed/HPA mode, the
    user count and the repeat number, for example
    ``3a14382-b20261205a-hpa-u25-r2``. A run of a catalogue scenario also
    names the scenario after the mode, for example
    ``3a14382-b20261206c-hpa-capacity-u400-r1``. Its user count is the peak.
    """
    revision = revision[:7].lower()
    batch = batch.lower()
    if not _RUN_ID_PART.match(revision) or not _RUN_ID_PART.match(batch):
        raise PlanError("The revision and the batch may contain only letters, digits and dots.")
    if mode not in RUN_MODES:
        raise PlanError(f"The mode must be one of {', '.join(RUN_MODES)}.")
    if users < 1 or repeat < 1:
        raise PlanError("The user count and the repeat number start at 1.")
    if scenario is not None:
        if not _SCENARIO.match(scenario):
            raise PlanError("A scenario name may contain only lowercase letters, digits and -.")
        mode = f"{mode}-{scenario}"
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


@dataclass(frozen=True)
class Segment:
    """One part of a segmented load profile.

    Locust moves to ``users`` at ``spawn_rate`` users per second when the
    segment starts and keeps that count until the segment ends. The first
    ``settle_s`` seconds are not measured: they hold the transition and the
    reaction of the autoscaler to it. A ``step`` segment is judged at its
    end. When it fails, the profile skips the remaining step segments.
    """

    name: str
    users: int
    duration_s: int
    spawn_rate: float
    settle_s: int = 0
    measured: bool = True
    step: bool = False

    def to_json(self) -> dict:
        return {
            "name": self.name,
            "users": self.users,
            "duration_s": self.duration_s,
            "spawn_rate": self.spawn_rate,
            "settle_s": self.settle_s,
            "measured": self.measured,
            "step": self.step,
        }


_SEGMENT_NAME = re.compile(r"^[a-z][a-z0-9-]*$")


@dataclass(frozen=True)
class SegmentProfile:
    """A load profile of consecutive segments: steps, a spike, a taper.

    The step segments must be consecutive. When a step fails its judgement,
    the run continues with the segments after the steps, for example a
    recovery segment and a cooldown, from the end of the failed step.
    """

    segments: tuple[Segment, ...]

    def __post_init__(self):
        if not self.segments:
            raise PlanError("A segmented profile needs at least one segment.")
        names = [segment.name for segment in self.segments]
        if len(set(names)) != len(names):
            raise PlanError("Each segment needs its own name.")
        for segment in self.segments:
            if not _SEGMENT_NAME.match(segment.name):
                raise PlanError(f"Segment name {segment.name!r}: use lowercase letters, digits, -.")
            if segment.users < 0 or segment.duration_s < 1 or segment.spawn_rate <= 0:
                raise PlanError(
                    f"Segment {segment.name}: use users >= 0, a duration of at least 1 s "
                    "and a positive spawn rate."
                )
            if not 0 <= segment.settle_s < segment.duration_s:
                raise PlanError(f"Segment {segment.name}: the settle time must be shorter.")
        steps = [index for index, segment in enumerate(self.segments) if segment.step]
        if steps and steps != list(range(steps[0], steps[-1] + 1)):
            raise PlanError("The step segments must be consecutive.")
        if max(segment.users for segment in self.segments) < 1:
            raise PlanError("A segmented profile needs at least one user in one segment.")

    @property
    def users(self) -> int:
        """The peak user count, which the run ID and the fixture slots use."""
        return max(segment.users for segment in self.segments)

    def peak_users(self, stopped_at: str | None = None) -> int:
        """The most users of the segments that run when the steps stop at ``stopped_at``."""
        return max(part["users"] for part in self.timeline(stopped_at))

    def timeline(self, stopped_at: str | None = None) -> list[dict]:
        """The segments with their start, end and measured start in seconds.

        ``stopped_at`` names a failed step: the timeline then ends the step
        sequence with it and continues with the segments after the steps.
        """
        if stopped_at is not None and not any(
            segment.step and segment.name == stopped_at for segment in self.segments
        ):
            raise PlanError(f"{stopped_at!r} is not a step segment.")
        timeline = []
        clock = 0.0
        skipping = False
        for segment in self.segments:
            if skipping and segment.step:
                continue
            end = clock + segment.duration_s
            timeline.append(
                {
                    **segment.to_json(),
                    "start": clock,
                    "end": end,
                    "measured_start": clock + segment.settle_s,
                }
            )
            clock = end
            if segment.name == stopped_at:
                skipping = True
        return timeline

    def phases(self, stopped_at: str | None = None) -> list[tuple[str, float, float]]:
        return [(part["name"], part["start"], part["end"]) for part in self.timeline(stopped_at)]

    def duration_s(self, stopped_at: str | None = None) -> float:
        return self.timeline(stopped_at)[-1]["end"]

    def tick(self, run_time: float, stopped_at: str | None = None) -> tuple[int, float] | None:
        """Return the target users and spawn rate, or None to stop the run."""
        for part in self.timeline(stopped_at):
            if run_time < part["end"]:
                return (part["users"], part["spawn_rate"])
        return None

    def to_json(self) -> list[dict]:
        return [segment.to_json() for segment in self.segments]

    @classmethod
    def from_json(cls, data: list[dict]) -> SegmentProfile:
        try:
            return cls(tuple(Segment(**item) for item in data))
        except TypeError as error:
            raise PlanError(f"A segment is not valid: {error}") from None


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
