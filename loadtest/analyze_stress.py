#!/usr/bin/env python3
"""Name the first component to saturate or fail, and check the recovery (P8).

Run it after ``check_outcomes.py`` and ``export_telemetry.py``. It reads one
run directory:

* ``telemetry/telemetry.csv``: the onset of each saturation and failure
  signal of each component (b2b_load/stress.py, ``build_rules``);
* the pass criteria of ``b2b_load/slo.py`` (#239) for a Locust run: the
  steps, the client failures by kind, the recovery after an overload, the
  orders and, with ``async_reconciliation.json``, the messages;
* ``disruptions.jsonl`` of ``disrupt.py``, when the run has one: the
  errors in each disruption window and the recovery after each action;
* ``cluster_samples.jsonl``: crash loops and restarts at the end;
* ``reconciliation.json`` of an ``async_check.py`` run (the function
  burst): lost or duplicated messages.

It writes ``stress_analysis.json`` to the run directory and prints a
report. It exits with 0 when every recovery criterion passes, 1 when one
fails and 2 when an input is missing.

    python3 loadtest/analyze_stress.py --run-dir ~/load/runs/<run id>
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load import slo  # noqa: E402
from b2b_load.stress import (  # noqa: E402
    build_rules,
    disruption_recovery,
    disruption_windows,
    first_component,
    grid_interval,
    onsets,
    read_telemetry,
)
from b2b_load.telemetry import format_utc  # noqa: E402

DEFAULT_TARGETS = HERE / "telemetry_targets.json"

# The criteria of slo.py that show the recovery and the data, not the load.
# A stress run fails the error and latency limits on purpose.
RECOVERY_CRITERIA = (
    "measurement_complete",
    "overload_recovery",
    "orders_reconciled",
    "orders_not_duplicated",
    "async_effects",
    "stock_no_oversell",
    "run_records",
)


def read_json(path: Path) -> dict | None:
    return json.loads(path.read_text()) if path.exists() else None


def read_lines(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def with_utc(item: dict | None) -> dict | None:
    if item is None:
        return None
    return {**item, "onset_utc": format_utc(item["onset_ts"])}


def crash_loops(samples: list[dict]) -> dict:
    """The pods in a crash loop and the restarts in the last cluster sample."""
    last = next(
        (
            r
            for r in reversed(samples)
            if r.get("kind") == "sample" and "pods" in r.get("summary", {})
        ),
        None,
    )
    if last is None:
        return {"passed": False, "reason": "no cluster sample with pods: use --sample-cluster"}
    pods = last["summary"]["pods"]
    looping = {key: entry["crashloop"] for key, entry in pods.items() if entry["crashloop"]}
    return {
        "sample_utc": last["utc"],
        "crashloop_pods": looping,
        "restarts": {key: entry["restarts"] for key, entry in pods.items()},
        "passed": not looping,
    }


def async_check_reconciliation(report: dict) -> dict:
    """The verdict of ``async_check.py reconcile`` and its lost and duplicated jobs."""
    totals = report.get("totals") or {}
    return {
        "passed": not (
            report.get("problems")
            or report.get("coverage_problems")
            or report.get("unexpected_states")
        ),
        "duplicates": {kind: t.get("duplicates") for kind, t in totals.items()},
        "outstanding": {kind: t.get("outstanding") for kind, t in totals.items()},
        "problems": report.get("problems"),
        "coverage_problems": report.get("coverage_problems"),
    }


def driver_coverage(records: list[dict]) -> dict:
    """Did the failure driver pass its guard and run its whole schedule?

    The record file may hold several driver starts. The last guard record
    and the records after it count.
    """
    start = max((i for i, r in enumerate(records) if r.get("kind") == "guard"), default=None)
    if start is None:
        return {"passed": False, "reason": "no driver record: run disrupt.py beside the load"}
    guard, later = records[start], records[start + 1 :]
    schedule = guard.get("schedule") or []
    actions = [r for r in later if r.get("kind") == "action"]
    stopped = any(r.get("kind") == "stopped" for r in later)
    problems = []
    if not guard.get("passed"):
        problems.append(f"the guard refused: {'; '.join(guard.get('problems') or [])}")
    if guard.get("dry_run"):
        problems.append("the driver ran as a dry run")
    if not schedule:
        problems.append("the guard record has no schedule")
    if len(actions) < len(schedule):
        problems.append(f"{len(actions)} of {len(schedule)} scheduled actions ran")
    if stopped:
        problems.append("the driver was stopped")
    return {
        "scheduled": [step["action"] for step in schedule],
        "ran": [action["action"] for action in actions],
        "problems": problems,
        "passed": not problems,
    }


def analyze(args) -> tuple[dict, list[str]]:
    run_dir: Path = args.run_dir
    telemetry_path = run_dir / "telemetry" / "telemetry.csv"
    if not telemetry_path.exists():
        return {}, ["telemetry/telemetry.csv (run export_telemetry.py first)"]
    summary = read_json(run_dir / "summary.json")
    reconciliation = read_json(run_dir / "reconciliation.json")
    if summary is None and reconciliation is None:
        # Not a Locust run, so a function burst: its verdict is the reconciliation.
        return {}, ["reconciliation.json (run async_check.py reconcile first)"]
    targets = json.loads(args.targets.read_text())
    telemetry = read_telemetry(telemetry_path)
    export = read_json(run_dir / "telemetry" / "telemetry_report.json") or {}
    interval = grid_interval(telemetry, export.get("interval_s"))
    found, unobserved = onsets(
        build_rules(targets["deployments"], targets["functions"]), telemetry, interval
    )
    first = first_component(found)
    criteria: dict[str, dict] = {}
    report: dict = {
        "run_dir": str(run_dir),
        "grid_interval_s": interval,
        "first": with_utc(first["first"]),
        "first_saturation": with_utc(first["first_saturation"]),
        "first_failure": with_utc(first["first_failure"]),
        "generator_saturated_first": first["generator_saturated_first"],
        "timeline": [with_utc(item) for item in found],
        "signals_without_data": unobserved,
        "criteria": criteria,
    }

    if summary is not None:
        # A Locust run: reuse the pass criteria of #239.
        evaluation = slo.evaluate(run_dir)
        report["slo"] = evaluation.to_json()
        report["steps"] = evaluation.steps
        report["capacity_users"] = evaluation.capacity_users
        report["client_failures_by_kind"] = slo.failure_breakdown(run_dir / "locust_failures.csv")
        for criterion in evaluation.criteria:
            if criterion.name.startswith(RECOVERY_CRITERIA):
                criteria[criterion.name] = {
                    **asdict(criterion),
                    "passed": criterion.status != slo.FAIL,
                }
        samples = slo.read_samples(run_dir / "requests.csv")
        records = read_lines(run_dir / "disruptions.jsonl")
        manifest = read_json(run_dir / "manifest.json") or {}
        scenario = (manifest.get("scenario") or {}).get("name")
        if records or scenario == "failures-under-load":
            # A run with failures must show that the driver did its work.
            criteria["disruption_schedule"] = driver_coverage(records)
        start = max((i for i, r in enumerate(records) if r.get("kind") == "guard"), default=-1)
        actions = [r for r in records[start + 1 :] if r.get("kind") == "action"]
        if actions:
            report["disruptions"] = disruption_windows(samples, actions, args.grace)
            after = disruption_recovery(
                samples,
                actions,
                slo.parse_utc(summary["test_stop_utc"]),
                args.recovery_deadline,
            )
            report["disruption_recovery"] = after
            seen: dict[str, int] = {}
            for item in after:
                # A schedule may repeat an action: each occurrence keeps its verdict.
                seen[item["action"]] = seen.get(item["action"], 0) + 1
                suffix = f"_{seen[item['action']]}" if seen[item["action"]] > 1 else ""
                criteria[f"disruption_recovery_{item['action']}{suffix}"] = item

    if reconciliation is not None:
        criteria["messages_reconciled"] = async_check_reconciliation(reconciliation)

    if (run_dir / "cluster_samples.jsonl").exists() or summary is not None:
        criteria["no_crash_loop"] = crash_loops(read_lines(run_dir / "cluster_samples.jsonl"))

    backlog = {}
    for key in targets["functions"]:
        values = [v for _, v in telemetry.get(f"{key}_backlog_messages", []) if v is not None]
        if values:
            backlog[key] = values[-1]
    if backlog:
        criteria["backlog_drained"] = {"last_values": backlog, "passed": not any(backlog.values())}

    report["passed"] = all(c.get("passed") for c in criteria.values())
    return report, []


def print_report(report: dict) -> None:
    def describe(item: dict | None) -> str:
        if item is None:
            return "none"
        return (
            f"{item['component']} at {item['onset_utc']}: {item['how']} "
            f"({item['series']} = {item['value']:g}, peak {item['peak']:g}, "
            f"held {item['held_s']} s)"
        )

    for step in report.get("steps") or []:
        print(f"Step {step.get('step')}: {step.get('users')} users: {step.get('result')}")
    if report.get("capacity_users") is not None:
        print(f"Last passing step: {report['capacity_users']} users")
    print(f"First component: {describe(report['first'])}")
    print(f"  first saturation: {describe(report['first_saturation'])}")
    print(f"  first failure: {describe(report['first_failure'])}")
    if report["generator_saturated_first"]:
        print("  The generator saturated first: the run measured the generator, not the system.")
    if "client_failures_by_kind" in report:
        print(f"Client failures by kind: {report['client_failures_by_kind']}")
    for item in report.get("disruptions", []):
        print(
            f"Disruption {item['action']} {item['target']}: {item['failures']} of "
            f"{item['requests']} requests failed in {item['window_s']} s"
        )
    for name, criterion in report["criteria"].items():
        verdict = "PASS" if criterion.get("passed") else "FAIL"
        detail = {k: v for k, v in criterion.items() if k not in ("passed", "name", "status")}
        print(f"{verdict} {name}: {detail}")
    if report["signals_without_data"]:
        print(f"Signals without data: {', '.join(report['signals_without_data'])}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--targets", type=Path, default=DEFAULT_TARGETS)
    parser.add_argument(
        "--recovery-deadline",
        type=float,
        default=slo.Thresholds().overload_recovery_s,
        help="seconds after a disruption ends by which request errors must stop",
    )
    parser.add_argument(
        "--grace", type=float, default=60, help="seconds after an action that its window includes"
    )
    args = parser.parse_args(argv)
    report, missing = analyze(args)
    if missing:
        print(f"Missing in {args.run_dir}: {', '.join(missing)}", file=sys.stderr)
        return 2
    (args.run_dir / "stress_analysis.json").write_text(json.dumps(report, indent=2) + "\n")
    print_report(report)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
