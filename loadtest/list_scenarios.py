#!/usr/bin/env python3
"""Print the scenario catalogue with the duration and cost of each scenario.

The durations and costs follow from the profiles in b2b_load/scenarios.py
at a capacity in realistic users: the capacity scenario measures it, and
before that the catalogue uses its estimate. A stepped scenario shows the
time of all its steps; it is shorter when a step fails. --markdown prints
the table of loadtest/SCENARIOS.md.

Example:
    python3 loadtest/list_scenarios.py --capacity 240 --markdown
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from b2b_load import scenarios  # noqa: E402

COLUMNS = (
    ("name", "Scenario"),
    ("issue", "Issue"),
    ("start", "Start"),
    ("peak_users", "Peak users"),
    ("think_s", "Think time (s)"),
    ("triggers", "Triggers"),
    ("load_min", "Load (min)"),
    ("session_min", "With overhead (min)"),
    ("cost_usd", "Cost (USD)"),
    ("drop_order", "Drop order"),
)


def cell(key: str, value) -> str:
    if key == "name":
        return f"`{value}`"
    if key == "cost_usd":
        return f"{value:.2f}"
    return str(value)


def markdown(capacity: int) -> str:
    rows = scenarios.catalogue_rows(capacity)
    lines = [
        "| " + " | ".join(title for _key, title in COLUMNS) + " |",
        "| " + " | ".join("---" for _ in COLUMNS) + " |",
    ]
    for row in rows:
        lines.append("| " + " | ".join(cell(key, row[key]) for key, _title in COLUMNS) + " |")
    total_min = sum(row["session_min"] for row in rows)
    total_usd = sum(row["cost_usd"] for row in rows)
    lines.append(
        f"| All | | | | | | {sum(row['load_min'] for row in rows):.1f} | {total_min:.1f} | "
        f"{total_usd:.2f} | |"
    )
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--capacity",
        type=int,
        default=scenarios.CAPACITY_ESTIMATE,
        help=f"capacity in realistic users (default: the estimate, {scenarios.CAPACITY_ESTIMATE})",
    )
    parser.add_argument("--markdown", action="store_true", help="print the SCENARIOS.md table")
    args = parser.parse_args(argv)
    if args.markdown:
        print(markdown(args.capacity), end="")
        return 0
    for row in scenarios.catalogue_rows(args.capacity):
        print(
            f"{row['name']:20} {row['start']:8} {row['peak_users']:4} users  "
            f"think {row['think_s']:>6} s  load {row['load_min']:5.1f} min  "
            f"session {row['session_min']:5.1f} min  USD {row['cost_usd']:.2f}  "
            f"drop order {row['drop_order']}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
