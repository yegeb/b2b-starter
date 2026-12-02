"""Run records that do not depend on Locust: the measurement window and the
journey tally. The locustfile feeds them, and the unit tests drive them with
their own clock."""

from __future__ import annotations

from .plan import JOURNEYS, StagedProfile, latency_summary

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
        self.counts = {name: {"ok": 0, "failed": 0, "interrupted": 0} for name in JOURNEYS}
        self.failures: dict[str, int] = {}
        # Orders and quote sends feed the notification and quote document
        # functions, which have project-wide caps (see loadtest/README.md).
        self.side_effects = {"orders": 0, "quote_sends": 0}

    def add(self, name: str, ids: dict, error: Exception | None, interrupted: bool) -> None:
        result = "interrupted" if interrupted else ("failed" if error else "ok")
        self.counts[name][result] += 1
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
