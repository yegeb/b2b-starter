"""Pass criteria of a run, with an adapter point for an external evaluator.

The built-in criteria follow issue #239: an error rate of at most 0.1 %,
p95 latency below 2 s for read requests and below 5 s for writes, and
every journal record reconciled with the backend by check_outcomes.py.

An external evaluator replaces them. By default the report uses the #239
evaluator ``b2b_load.slo:evaluate`` when it exists. ``--evaluator
module:function`` or the ``evaluator`` key of the session file names
another one, and ``builtin`` forces the built-in criteria. The function
receives the run directory as a ``Path``. It returns a report with
``to_json()`` (criteria with ``name``, ``status``, ``value`` and ``limit``,
and ``steps``), or an iterable of mappings with ``criterion``, ``passed``,
``observed`` and ``threshold``. A module path is resolved relative to
``loadtest/``.
"""

from __future__ import annotations

import contextlib
import gzip
import importlib
import shutil
import sys
import tempfile
from pathlib import Path

LOADTEST = Path(__file__).resolve().parents[1]

MAX_ERROR_PERCENT = 0.1
MAX_READ_P95_MS = 2000
MAX_WRITE_P95_MS = 5000


def builtin(metrics: dict) -> list[dict]:
    """Evaluate the run metrics of ``runs.run_metrics`` against the #239 criteria."""

    def check(criterion, observed, threshold, passed, detail=""):
        passed = bool(passed) if observed is not None else False
        return {
            "criterion": criterion,
            "status": "PASS" if passed else "FAIL",
            "observed": observed,
            "threshold": threshold,
            "passed": passed,
            "detail": detail if observed is not None else "no data",
        }

    # The limit is judged on the exact share: the rounded percentages of the
    # capacity table would let 1 failure in 999 requests (0.1001 %) pass.
    shares = [
        failed / total
        for failed, total in (
            (metrics.get("failed_requests"), metrics.get("requests")),
            (metrics.get("failed_journeys"), metrics.get("journeys")),
        )
        if failed is not None and total
    ]
    share = max(shares, default=None)
    errors = None if share is None else round(100 * share, 3)
    backend, journal = metrics.get("backend_orders"), metrics.get("journal_orders")
    matched = metrics.get("orders_reconciled")
    orders = None if matched is None else f"{journal} journal / {backend} backend"
    read_p95, write_p95 = metrics.get("read_p95_ms"), metrics.get("write_p95_ms")
    return [
        check(
            "error rate",
            errors,
            f"<= {MAX_ERROR_PERCENT} %",
            share is not None and share <= MAX_ERROR_PERCENT / 100,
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
        check(
            "orders reconciled",
            orders,
            "every journal record in the backend",
            matched,
            metrics.get("reconciliation_problems") or "",
        ),
    ]


AUTO = "b2b_load.slo:evaluate"


def load(spec: str | None):
    """Return the external evaluator of ``spec``, or None for the built-in criteria.

    ``spec`` is ``module:function``, ``builtin``, or empty or ``auto``. Auto
    uses the #239 evaluator ``b2b_load.slo:evaluate`` when that module exists,
    and the built-in criteria otherwise.
    """
    if spec == "builtin":
        return None
    if str(LOADTEST) not in sys.path:
        sys.path.insert(0, str(LOADTEST))
    if not spec or spec == "auto":
        module_name, _, function = AUTO.partition(":")
        try:
            module = importlib.import_module(module_name)
        except ModuleNotFoundError as error:
            if error.name not in ("b2b_load", module_name):
                raise
            return None
        return getattr(module, function)
    module_name, _, function = spec.partition(":")
    if not function:
        raise ValueError(f"Evaluator {spec!r} must have the form module:function.")
    return getattr(importlib.import_module(module_name), function)


@contextlib.contextmanager
def readable(run_directory: Path):
    """Yield the run directory, or a copy with plain files where it has only .gz files.

    ``loadtest/results`` stores the large run files compressed, and an
    external evaluator reads the plain names.
    """
    packed = [
        path
        for path in run_directory.rglob("*.gz")
        if not path.with_name(path.name[: -len(".gz")]).exists()
    ]
    if not packed:
        yield run_directory
        return
    with tempfile.TemporaryDirectory() as temp:
        copy = Path(temp) / run_directory.name
        shutil.copytree(run_directory, copy)
        for path in copy.rglob("*.gz"):
            with gzip.open(path, "rb") as source:
                path.with_name(path.name[: -len(".gz")]).write_bytes(source.read())
        yield copy


def entry(item) -> dict:
    """One criterion of an external evaluator as a mapping of the report."""
    if not isinstance(item, dict):
        item = vars(item)
    status = item.get("status") or ("PASS" if item.get("passed") else "FAIL")
    return {
        "criterion": str(item.get("criterion") or item.get("name")),
        "status": status,
        "observed": item.get("observed", item.get("value")),
        "threshold": item.get("threshold", item.get("limit")),
        "passed": status != "FAIL",
        "detail": item.get("detail") or "",
    }


def external(evaluator, run_directory: Path) -> dict:
    """Run an external evaluator once for a run.

    The evaluator returns an iterable of criteria, or a report with
    ``to_json()`` as the #239 evaluator does. The result holds the criteria
    of the run and, for a stepped run, the criteria of each step by name.
    """
    # Read the whole result while the directory exists: a generator or a
    # report may read the files only when asked for its criteria.
    with readable(Path(run_directory)) as directory:
        result = evaluator(directory)
        if hasattr(result, "to_json"):
            result = result.to_json()
        if isinstance(result, dict):
            return {
                "run": [entry(item) for item in result.get("criteria") or []],
                "steps": {
                    row["step"]: [entry(item) for item in row.get("criteria") or []]
                    for row in result.get("steps") or []
                },
            }
        return {"run": [entry(item) for item in result], "steps": {}}


def for_window(result: dict, window: str) -> list[dict]:
    """The criteria of one measured window: its step's, else the run's."""
    return result["steps"].get(window) or result["run"]


def verdict(results: list[dict]) -> str:
    """FAIL when a criterion failed or none was judged; INFO criteria do not fail."""
    return "PASS" if results and all(result["passed"] for result in results) else "FAIL"
