"""Run records that do not depend on Locust: the measurement window and the
journey tally. The locustfile feeds them, and the unit tests drive them with
their own clock."""

from __future__ import annotations

from .plan import CORE_JOURNEYS, SegmentProfile, StagedProfile, latency_summary
from .slo import FAIL, PASS, Sample, Thresholds, judge_window

INTERRUPTED = "interrupted: Locust stopped the user during the journey"


class MeasureWindow:
    """Collect request and journey samples that end inside the measurement
    phase of a staged profile.

    Locust reports a sample when the request or journey ends, so the window
    holds every sample whose end time falls inside the phase, including a
    long journey that started before it.
    """

    def __init__(self, profile: StagedProfile, start_ts: float):
        _phase, start, end = profile.phases()[2]
        self.start_ts = start_ts + start
        self.end_ts = start_ts + end
        self._samples: dict[tuple[str, str], list[tuple[float, bool]]] = {}

    def add(self, now: float, request_type: str, name: str, response_time: float, ok: bool):
        if self.start_ts <= now < self.end_ts:
            self._samples.setdefault((request_type, name), []).append((response_time, ok))

    def stats(self) -> list[dict]:
        return [
            {"type": request_type, "name": name, **latency_summary(samples)}
            for (request_type, name), samples in sorted(self._samples.items())
        ]


class JourneyTally:
    """Count journeys by result and the side effects that they created."""

    def __init__(self):
        # An optional journey gets its counts when it first runs, so a run
        # without it keeps the summary of the measurement contract.
        self.counts = {name: {"ok": 0, "failed": 0, "interrupted": 0} for name in CORE_JOURNEYS}
        self.failures: dict[str, int] = {}
        # Orders and quote sends feed the notification and quote document
        # functions, which have project-wide caps (see loadtest/README.md).
        self.side_effects = {"orders": 0, "quote_sends": 0}

    def add(self, name: str, ids: dict, error: Exception | None, interrupted: bool) -> None:
        result = "interrupted" if interrupted else ("failed" if error else "ok")
        self.counts.setdefault(name, {"ok": 0, "failed": 0, "interrupted": 0})[result] += 1
        if interrupted:
            key = f"{name}: interrupted"
            self.failures[key] = self.failures.get(key, 0) + 1
        elif error:
            key = f"{name}: {getattr(error, 'step', 'unknown')}"
            self.failures[key] = self.failures.get(key, 0) + 1
        if "order" in ids:
            self.side_effects["orders"] += 1
        if "quote_revision" in ids:
            self.side_effects["quote_sends"] += 1

    def actual_mix(self) -> dict[str, float]:
        totals = {name: sum(c.values()) for name, c in self.counts.items()}
        total = sum(totals.values())
        if not total:
            return {}
        return {name: round(100 * count / total, 1) for name, count in totals.items()}


class StepJudge:
    """Judge each step of a segmented profile when it ends, during the run.

    The judge keeps the samples that end in the measured part of a step.
    When a step ends, it judges them with the pass criteria of
    ``b2b_load.slo``. The first failed step stops the step sequence: the
    profile then continues with its segments after the steps, such as a
    recovery segment and a cooldown.

    ``lag_s`` delays the verdict of a step after its end, for samples that
    arrive late: the master of a multi-process run gets them from its
    workers about once a second (b2b_load.workers).
    """

    def __init__(
        self, profile: SegmentProfile, start_ts: float, limits: Thresholds, lag_s: float = 0.0
    ):
        self.profile = profile
        self.start_ts = start_ts
        self.limits = limits
        self.lag_s = lag_s
        self.stopped_at: str | None = None
        self.results: list[dict] = []
        self._judged: set[str] = set()
        self._samples: list[Sample] = []
        # The step timeline changes only when a step fails, so add() does not
        # rebuild it for each of the hundreds of samples a second.
        self._steps_cache: list[dict] | None = None

    def _steps(self) -> list[dict]:
        return [part for part in self.profile.timeline(self.stopped_at) if part["step"]]

    def add(self, now: float, request_type: str, name: str, response_time: float, ok: bool):
        run_time = now - self.start_ts
        if self._steps_cache is None:
            self._steps_cache = self._steps()
        for part in self._steps_cache:
            if (
                part["name"] not in self._judged
                and part["measured_start"] <= run_time < part["end"]
            ):
                self._samples.append(Sample(run_time, request_type, name, response_time, ok))
                return

    def tick(self, now: float) -> tuple[int, float] | None:
        """Judge the steps that have ended and return the target of the shape."""
        run_time = now - self.start_ts
        for part in self._steps():
            if part["name"] in self._judged or run_time < part["end"]:
                continue
            if run_time < part["end"] + self.lag_s:
                # Hold the users of the step until its verdict, so a failed
                # step does not start the users of the next one.
                return (part["users"], part["spawn_rate"])
            window = [s for s in self._samples if part["measured_start"] <= s.ts < part["end"]]
            criteria = judge_window(window, self.limits)
            failed = any(c.status == FAIL for c in criteria)
            self.results.append(
                {
                    "step": part["name"],
                    "users": part["users"],
                    "result": FAIL if failed else PASS,
                    "criteria": [c.line() for c in criteria],
                }
            )
            self._judged.add(part["name"])
            self._samples = [s for s in self._samples if s.ts >= part["end"]]
            if failed and self.stopped_at is None:
                self.stopped_at = part["name"]
                self._steps_cache = None
                break
        return self.profile.tick(run_time, self.stopped_at)
