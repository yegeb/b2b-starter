"""Pass criteria of a run, with an adapter point for an external evaluator.

The built-in criteria follow issue #239: an error rate of at most 0.1 %,
p95 latency below 2 s for read requests and below 5 s for writes, and
every order reconciled between the journey journal and the backend.

An external evaluator replaces them with ``--evaluator module:function``
or the ``evaluator`` key of the session file. The function receives the
run directory as a ``Path`` and returns an iterable of mappings with the
keys ``criterion`` (str), ``passed`` (bool), ``observed`` and
``threshold``. A module path is resolved relative to ``loadtest/``.
"""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

LOADTEST = Path(__file__).resolve().parents[1]

MAX_ERROR_PERCENT = 0.1
MAX_READ_P95_MS = 2000
MAX_WRITE_P95_MS = 5000


def builtin(metrics: dict) -> list[dict]:
    """Evaluate the run metrics of ``runs.run_metrics`` against the #239 criteria."""

    def check(criterion, observed, threshold, passed):
        return {
            "criterion": criterion,
            "observed": observed,
            "threshold": threshold,
            "passed": bool(passed) if observed is not None else False,
        }

    request_errors = metrics.get("request_error_percent")
    journey_errors = metrics.get("journey_error_percent")
    errors = max(
        (value for value in (request_errors, journey_errors) if value is not None),
        default=None,
    )
    backend, journal = metrics.get("backend_orders"), metrics.get("journal_orders")
    reconciled = None if backend is None or journal is None else f"{journal} of {backend}"
    read_p95, write_p95 = metrics.get("read_p95_ms"), metrics.get("write_p95_ms")
    return [
        check(
            "error rate",
            errors,
            f"<= {MAX_ERROR_PERCENT} %",
            errors is not None and errors <= MAX_ERROR_PERCENT,
        ),
        check(
            "read p95",
            read_p95,
            f"< {MAX_READ_P95_MS} ms",
            read_p95 is not None and read_p95 < MAX_READ_P95_MS,
        ),
        check(
            "write p95",
            write_p95,
            f"< {MAX_WRITE_P95_MS} ms",
            write_p95 is not None and write_p95 < MAX_WRITE_P95_MS,
        ),
        check("orders reconciled", reconciled, "all", reconciled and backend == journal),
    ]


def load(spec: str | None):
    """Return an evaluator for ``module:function``, or None for the built-in criteria."""
    if not spec:
        return None
    module_name, _, function = spec.partition(":")
    if not function:
        raise ValueError(f"Evaluator {spec!r} must have the form module:function.")
    if str(LOADTEST) not in sys.path:
        sys.path.insert(0, str(LOADTEST))
    return getattr(importlib.import_module(module_name), function)


def evaluate(evaluator, run_directory: Path, metrics: dict) -> list[dict]:
    if evaluator is None:
        return builtin(metrics)
    results = []
    for item in evaluator(Path(run_directory)):
        results.append(
            {
                "criterion": str(item["criterion"]),
                "observed": item.get("observed"),
                "threshold": item.get("threshold"),
                "passed": bool(item["passed"]),
            }
        )
    return results


def verdict(results: list[dict]) -> str:
    return "PASS" if results and all(result["passed"] for result in results) else "FAIL"
