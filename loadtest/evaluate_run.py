#!/usr/bin/env python3
"""Judge one or more run directories against the pass criteria.

The script prints PASS, FAIL or INFO for each criterion of each run, writes
slo.json to each run directory and exits with 1 when a run fails. The
criteria and their thresholds are in b2b_load/slo.py and in
loadtest/SCENARIOS.md. Run check_outcomes.py first: the order criteria
read its outcomes.json.

Example:
    python3 loadtest/evaluate_run.py ~/load/runs/<run id> [<run id> ...]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from b2b_load.slo import PASS, Thresholds, evaluate  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("run_dirs", nargs="+", type=Path)
    parser.add_argument(
        "--no-write", action="store_true", help="print the result only, do not write slo.json"
    )
    args = parser.parse_args(argv)
    failed = 0
    for run_dir in args.run_dirs:
        if not (run_dir / "manifest.json").exists():
            print(f"{run_dir}: not a run directory (no manifest.json)", file=sys.stderr)
            failed += 1
            continue
        report = evaluate(run_dir, Thresholds())
        print(f"== {report.run_id}" + (f" ({report.scenario})" if report.scenario else ""))
        for criterion in report.criteria:
            print(f"  {criterion.line()}")
        for row in report.steps:
            figures = ", ".join(
                f"{c['name']} {c['value']}" for c in row["criteria"] if c["value"] is not None
            )
            print(
                f"  step {row['step']} at {row['users']} users: {row['result']} "
                f"({row['requests_per_s']} requests/s; {figures})"
            )
        if report.capacity_users is not None:
            print(f"  capacity: {report.capacity_users} users")
        print(f"  result: {report.result}")
        if not args.no_write:
            (run_dir / "slo.json").write_text(json.dumps(report.to_json(), indent=2) + "\n")
        failed += report.result != PASS
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
