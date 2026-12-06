"""Build the report tables and figures of a load test session with one command.

``report`` reads the run directories that a session file lists, or that the
command line names, and writes the capacity table with pass or fail per
criterion, the component limits, the errors around each event, the before
and after comparison of each defect, the projection and the figures.

``import`` copies a run directory into ``loadtest/results`` without the
files that can hold secrets, compresses the large files and replaces home
directory paths.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import criteria  # noqa: E402
import projection as projection_model  # noqa: E402
from runs import (  # noqa: E402
    REALISTIC_THINK_S,
    Event,
    node_usage,
    read_run,
    recovery,
    run_metrics,
    scaling_events,
    timestamp,
)

PRICING = Path(__file__).resolve().parent / "pricing.json"
# Seconds without a failed request after which a run counts as recovered.
QUIET_S = 60.0

CAPACITY_COLUMNS = (
    ("scenario", "Scenario"),
    ("users", "Users"),
    ("pace", "Pace"),
    ("realistic_shoppers_equivalent", "Realistic shoppers (equivalent)"),
    ("journeys_per_s", "Journeys/s"),
    ("orders_per_min", "Orders/min"),
    ("p50_ms", "p50 ms"),
    ("p95_ms", "p95 ms"),
    ("p99_ms", "p99 ms"),
    ("request_error_percent", "Request errors %"),
    ("journey_error_percent", "Journey errors %"),
    ("api_pods_max", "API pods max"),
    ("nodes_max", "Nodes max"),
    ("api_cpu_cores_mean", "API CPU cores"),
    ("node_cpu_percent_max", "Node CPU max %"),
    ("cost_per_hour_usd", "USD/h"),
    ("verdict", "Pass criteria"),
)

# Component, metric, default limit in percent.
COMPONENTS = (
    ("GKE node CPU (API, storefront, worker)", "node_cpu_percent_max", 90),
    ("PostgreSQL VM CPU", "postgres_cpu_percent_max", 80),
    ("Redis VM CPU", "redis_cpu_percent_max", 80),
    ("Load generator (Locust process, % of one core)", "generator_cpu_percent_max", 70),
)

# Run files that carry no secret. Fixture files, logs and the HTML report stay out.
IMPORTED = (
    "manifest.json",
    "summary.json",
    "outcomes.json",
    # The inputs of the async and scale-down criteria of the evaluator.
    "async_reconciliation.json",
    "locust_stats.csv",
    "locust_failures.csv",
    "locust_exceptions.csv",
    "generator_cpu.csv",
    "telemetry/telemetry_report.json",
    # The balance report of evaluate_run.py.
    "balance.json",
    "balance.md",
)
COMPRESSED = (
    "requests.csv",
    "journeys.jsonl",
    "telemetry/telemetry.csv",
    "telemetry/telemetry_entities.csv",
    "cluster_samples.jsonl",
    "data_samples.jsonl",
)
HOME = re.compile(r"/(?:home|Users)/[^/\"'\s]+")
FORBIDDEN = re.compile(
    r"password|passwd|secret|authorization|bearer|api[_-]?key|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}",
    re.IGNORECASE,
)


def cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, float):
        return f"{value:.3g}" if abs(value) < 100 else f"{value:,.0f}"
    if isinstance(value, int):
        return f"{value:,}"
    return str(value).replace("|", r"\|").replace("\n", " ")


def markdown_table(rows: list[dict], columns) -> str:
    columns = [(key, label) for key, label in columns]
    lines = [
        "| " + " | ".join(label for _key, label in columns) + " |",
        "| " + " | ".join("---" for _ in columns) + " |",
    ]
    for row in rows:
        lines.append("| " + " | ".join(cell(row.get(key)) for key, _label in columns) + " |")
    return "\n".join(lines) + "\n"


def write_csv(path: Path, rows: list[dict]):
    fields = list(dict.fromkeys(key for row in rows for key in row))
    with path.open("w", newline="", encoding="utf-8") as target:
        writer = csv.DictWriter(target, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def session_cost(pricing: dict):
    rates = pricing["session"]

    def cost(nodes: float) -> float:
        return (
            rates["gke_management_per_hour"]
            + nodes * rates["node_per_hour"]
            + rates["postgres_vm_per_hour"]
            + rates["redis_vm_per_hour"]
            + rates["nat_per_hour"]
        )

    return cost


def load_session(path: Path | None, run_dirs: list[Path]) -> dict:
    session = {"title": "Load test session", "runs": []}
    base = Path.cwd()
    if path:
        session.update(json.loads(path.read_text(encoding="utf-8")))
        base = path.parent
    for entry in session["runs"]:
        entry["dir"] = (base / entry["dir"]).resolve()
    session["runs"].extend({"dir": directory.resolve()} for directory in run_dirs)
    if not session["runs"]:
        raise SystemExit("No runs: pass run directories or a session file with runs.")
    return session


def first_limit(row: dict, limits: dict) -> dict:
    """Name the component closest to its limit and whether a request failed."""
    usage = []
    for name, field, default in COMPONENTS:
        value = row.get(field)
        limit = limits.get(field, default)
        if value is not None:
            usage.append((value / limit, name, value, limit))
    usage.sort(reverse=True)
    result = {"run_id": row["run_id"], "scenario": row["scenario"], "users": row["users"]}
    for _ratio, name, value, limit in usage:
        result[name] = f"{value:.0f} % (limit {limit} %)"
    ratio, name, _value, _limit = usage[0] if usage else (0, "no telemetry", 0, 0)
    result["first_limit"] = name if ratio >= 1 else f"none reached (highest: {name})"
    result["timeouts"] = row["timeouts_whole_run"]
    result["readiness_drops"] = row["api_readiness_drops"]
    result["failed_journeys_percent"] = row["journey_error_percent"]
    return result


def resolve_defects(defects: list[dict], rows_by_id: dict) -> list[dict]:
    """Fill the metric values of each side of a defect from its run, if it names one."""
    resolved = []
    for defect in defects:
        entry = {**defect}
        for side in ("before", "after"):
            spec = dict(defect.get(side) or {})
            values = dict(spec.get("values") or {})
            run = rows_by_id.get(spec.get("run"))
            if spec.get("run") and run is None:
                spec["label"] = f"{spec.get('label', spec['run'])} (run not in this session)"
            for metric in defect["metrics"]:
                if metric["key"] not in values and run is not None:
                    values[metric["key"]] = run.get(metric["key"])
            spec["values"] = values
            spec.setdefault("label", "pending")
            entry[side] = spec
        resolved.append(entry)
    return resolved


def defect_rows(defects: list[dict]) -> list[dict]:
    rows = []
    for defect in defects:
        for metric in defect["metrics"]:
            before = defect["before"]["values"].get(metric["key"])
            after = defect["after"]["values"].get(metric["key"])
            rows.append(
                {
                    "defect": defect["title"],
                    "metric": metric["label"],
                    "before": before,
                    "after": "pending" if after is None else after,
                    "change": (
                        f"{100 * (after - before) / before:+.0f} %"
                        if isinstance(before, int | float)
                        and isinstance(after, int | float)
                        and before
                        else ""
                    ),
                }
            )
    return rows


MARKER = "Generated by `loadtest/analysis/session_report.py`"
# The list of the files that the report wrote, in the output directory.
LISTING = "report_files.txt"


def prepare_output(output: Path):
    """Create the output directory, or delete the files of an earlier report in it.

    The report deletes only the files that the listing of an earlier report
    names. A directory with any other file is refused, so the command never
    deletes or mixes with files that it did not write.
    """
    output.mkdir(parents=True, exist_ok=True)
    present = sorted(path.name for path in output.iterdir())
    if not present:
        return
    listing = output / LISTING
    if not listing.is_file():
        raise SystemExit(f"{output} is not empty and holds no earlier report. Use a new directory.")
    written = {name for name in listing.read_text(encoding="utf-8").splitlines() if name}
    others = [name for name in present if name not in written | {LISTING}]
    if others:
        raise SystemExit(
            f"{output} holds files that no earlier report wrote: {', '.join(others)}. "
            "Move them or use a new directory."
        )
    for name in present:
        if (output / name).is_file():
            (output / name).unlink()


def write_listing(output: Path):
    names = sorted(path.name for path in output.iterdir() if path.name != LISTING)
    (output / LISTING).write_text("".join(f"{name}\n" for name in names), encoding="utf-8")


def report(args) -> int:
    session = load_session(args.session, args.runs)
    output = args.output
    prepare_output(output)
    pricing = json.loads((args.pricing or PRICING).read_text(encoding="utf-8"))
    evaluator = criteria.load(args.evaluator or session.get("evaluator"))
    cost = session_cost(pricing)
    think = session.get("realistic_think_time_s", [10, 30])
    cycle = sum(think) / len(think)
    runs, rows, results = [], [], []
    for entry in session["runs"]:
        run = read_run(entry["dir"])
        run.scenario = entry.get("scenario", "")
        run.series = entry.get("series", "")
        run.events = [
            Event(timestamp(event["at_utc"]), event["label"], event.get("kind", "disruption"))
            for event in entry.get("events", [])
        ]
        judged = None if evaluator is None else criteria.external(evaluator, run.directory)
        for window in run.windows or [None]:
            row = run_metrics(run, cost, cycle, window)
            if judged is None:
                checks = criteria.builtin(row)
            else:
                checks = criteria.for_window(judged, row["window"])
            row["verdict"] = criteria.verdict(checks)
            row["failed_criteria"] = ", ".join(c["criterion"] for c in checks if not c["passed"])
            for check in checks:
                results.append({"run_id": row["key"], "scenario": row["scenario"], **check})
            rows.append(row)
        runs.append(run)
    ids = [run.run_id for run in runs]
    if len(set(ids)) != len(ids):
        raise SystemExit("Run IDs must be unique in a session.")
    # A run with one measured window is named by its run ID, a stepped run's
    # windows by run ID/window name, in the defects and the projection.
    by_id = {row["key"]: row for row in rows}

    write_csv(output / "capacity.csv", rows)
    write_csv(output / "criteria.csv", results)
    limits = session.get("component_limits", {})
    components = [first_limit(row, limits) for row in rows]
    write_csv(output / "components.csv", components)

    event_rows = []
    charted = []
    for run in runs:
        listed = sorted(run.events, key=lambda event: event.at)
        failed = [request.end for request in run.requests if not request.ok]
        if not listed and failed:
            listed = [Event(failed[0], "first failed request (overload)", kind="overload")]
        if not listed:
            continue
        table = []
        for index, event in enumerate(listed):
            until = listed[index + 1].at if index + 1 < len(listed) else None
            table.append({"scenario": run.scenario, **recovery(run, event, until, QUIET_S)})
        event_rows += table
        events = sorted(listed + scaling_events(run), key=lambda event: event.at)
        charted.append((run, events, table))
    write_csv(output / "events.csv", event_rows)

    defects = resolve_defects(session.get("defects", []), by_id)
    write_csv(output / "defects.csv", defect_rows(defects))

    projection_rows, projection_inputs, projection_skipped = [], None, None
    settings = session.get("projection")
    if settings is not None:
        reference_ids = settings.get("reference_runs") or [
            row["key"] for row in rows if row["verdict"] == "PASS"
        ]
        reference = [by_id[run_id] for run_id in reference_ids if run_id in by_id]
        if not reference:
            projection_skipped = "no reference run is in the session"
        else:
            try:
                projection_rows, projection_inputs = projection_model.project(
                    reference, settings, pricing
                )
            except ValueError as error:
                projection_skipped = str(error)
        if projection_skipped:
            print(f"Warning: projection skipped: {projection_skipped}", file=sys.stderr)
        if projection_rows:
            projection_inputs["reference_runs"] = [row["key"] for row in reference]
            write_csv(output / "projection.csv", projection_rows)
            (output / "projection_inputs.json").write_text(
                json.dumps(projection_inputs, indent=2) + "\n", encoding="utf-8"
            )

    import figures

    figures.capacity_vs_users(rows, output, f"{session['title']}: capacity against users")
    figures.scaling_overview(runs, output)
    for run in runs:
        figures.scaling(run, output, run.events)
    for run, events, table in charted:
        figures.disruptions(run, output, events, table)
    runs_by_id = {run.run_id: run for run in runs}
    for defect in defects:
        figures.before_after(defect, output)
        if defect.get("figure") == "placement":
            sides = {}
            for side in ("before", "after"):
                run = runs_by_id.get(defect[side].get("run"))
                if run is not None:
                    sides[side] = node_usage(run, *run.measure_window)
            figures.placement(defect, sides, output)
    if projection_rows:
        figures.projection(projection_rows, output)

    write_markdown(
        output,
        session,
        rows,
        results,
        components,
        event_rows,
        defects,
        projection_rows,
        projection_inputs,
        pricing,
        evaluator,
        projection_skipped,
    )
    write_listing(output)
    print(f"Wrote the report of {len(runs)} runs to {output}")
    return 0


def first_rows(rows: list[dict]) -> list[dict]:
    """The first row of each run, in session order."""
    return list({row["run_id"]: row for row in reversed(rows)}.values())[::-1]


def write_markdown(
    output,
    session,
    rows,
    results,
    components,
    event_rows,
    defects,
    projection_rows,
    projection_inputs,
    pricing,
    evaluator,
    projection_skipped=None,
):
    """Write README.md: every table and figure of the report with its definitions."""
    rates = pricing["session"]
    think = session.get("realistic_think_time_s", [10, 30])
    blocks = [f"# {session['title']}"]
    if session.get("description"):
        blocks.append(session["description"].strip())
    blocks.append(f"{MARKER} from the run directories. Do not edit by hand.")
    blocks += [
        "## Capacity",
        "One row per measured window: the measurement phase of a run, or each measured "
        "segment after its settle time in a segmented run. Requests and journeys count when "
        "they ended inside the window. "
        "Latency percentiles are nearest-rank over the HTTP requests, without journey samples. "
        f"Pace is stress below a {REALISTIC_THINK_S:g} s think time and realistic from "
        f"{REALISTIC_THINK_S:g} s on. "
        "Realistic shoppers (equivalent) is the completed journey rate times "
        f"{sum(think) / len(think):g} s, the mean realistic think time: the realistic shoppers "
        "that would start the same journeys. "
        "Pods, nodes and CPU come from the run telemetry. "
        "USD/h is the list price of the session at the mean node count: GKE management "
        f"{rates['gke_management_per_hour']}, {rates['node_machine_type']} node "
        f"{rates['node_per_hour']} each, PostgreSQL VM {rates['postgres_vm_per_hour']}, "
        f"Redis VM {rates['redis_vm_per_hour']} and Cloud NAT {rates['nat_per_hour']} per hour. "
        "The load generator is not included.",
        markdown_table(rows, CAPACITY_COLUMNS),
        "Runs:\n\n"
        + "\n".join(
            f"- {row['run_scenario']}: `{row['run_id']}`, mode {row['mode']}, "
            f"application {row['application_revision']}, think time {row['think_time_s']} s, "
            f"{sum(r['measure_s'] for r in rows if r['run_id'] == row['run_id']):g} s measured."
            for row in first_rows(rows)
        ),
        "![Capacity against users](capacity_vs_users.png)",
        "![API pods and nodes against time](scaling_overview.png)",
        "## Pass criteria",
        "Evaluated with "
        + (
            "the built-in criteria of #239 in `criteria.py`."
            if evaluator is None
            else f"`{evaluator.__module__}.{evaluator.__name__}`."
        ),
        markdown_table(
            results,
            (
                ("scenario", "Scenario"),
                ("criterion", "Criterion"),
                ("observed", "Observed"),
                ("threshold", "Threshold"),
                ("status", "Result"),
                ("detail", "Detail"),
            ),
        ),
        "## First limit",
        "Peak utilization of each component in the measured window against its limit. "
        "The first limit is the component closest to or past its limit. "
        "Timeouts counts the requests that the load balancer ended with HTTP 504 in the whole run. "
        "Readiness drops counts the times that the ready API pods fell while the Deployment "
        "kept its pod count: a pod failed its readiness probe.",
        markdown_table(
            components,
            [
                ("scenario", "Scenario"),
                ("users", "Users"),
                *[(name, name) for name, _field, _limit in COMPONENTS],
                ("first_limit", "First limit"),
                ("timeouts", "Timeouts"),
                ("readiness_drops", "Readiness drops"),
                ("failed_journeys_percent", "Failed journeys %"),
            ],
        ),
        "## Errors around disruptions",
    ]
    if event_rows:
        blocks += [
            "A disruption is an event that the session file lists for a run. A run without "
            "listed events but with failed requests gets one overload row from its first "
            "failed request. Failures after an event count until the next listed event or the "
            "end of the run. Recovery is the time from the event to the last failure in that "
            f"span. Recovered means {QUIET_S:g} s without a failure follow that failure, or the "
            "event when nothing failed after it, inside the span: a shorter span does not "
            "confirm a recovery.",
            markdown_table(
                event_rows,
                (
                    ("scenario", "Scenario"),
                    ("event", "Event"),
                    ("at_s", "At s"),
                    ("failures_before", f"Failures {QUIET_S:g} s before"),
                    ("failures_after", "Failures after"),
                    ("recovery_s", "Recovery s"),
                    ("recovered", "Recovered"),
                ),
            ),
            "\n\n".join(
                f"![Errors around events: {run_id}](disruptions_{run_id}.png)"
                for run_id in dict.fromkeys(row["run_id"] for row in event_rows)
            ),
        ]
    else:
        blocks.append("No run has a listed disruption or a failed request.")
    blocks.append("## Defects found by testing")
    for defect in defects:
        blocks.append(f"### {defect['title']}")
        if defect.get("description"):
            blocks.append(defect["description"].strip())
        blocks.append(
            "\n".join(
                f"- {side.capitalize()}: {defect[side]['label']}."
                + (f" Source: {defect[side]['source']}." if defect[side].get("source") else "")
                for side in ("before", "after")
            )
        )
        blocks.append(
            markdown_table(
                defect_rows([defect]),
                (
                    ("metric", "Metric"),
                    ("before", "Before"),
                    ("after", "After"),
                    ("change", "Change"),
                ),
            )
        )
        blocks.append(f"![{defect['title']}](defect_{defect['id']}.png)")
        if defect.get("figure") == "placement":
            blocks.append(
                f"![{defect['title']}: CPU per node](defect_{defect['id']}_placement.png)"
            )
    if projection_rows:
        inputs = projection_inputs
        unit = inputs["per_journey"]
        changes = (session.get("projection") or {}).get("required_changes", [])
        blocks += [
            "## Projection (ESTIMATE)",
            "**This is an estimate, not a measurement.** It scales the CPU per completed "
            f"journey of the reference runs ({', '.join(inputs['reference_runs'])}) to "
            "realistic shoppers with a think time of "
            f"{'-'.join(str(value) for value in inputs['think_time_s'])} s.",
            f"Measured per completed journey: API {unit['api_core_s']} core-s, storefront "
            f"{unit['storefront_core_s']} core-s, worker {unit['worker_core_s']} core-s, "
            f"PostgreSQL {unit['postgres_core_s']} core-s and load generator "
            f"{unit['generator_core_s']} core-s, with {unit['requests_per_journey']} requests "
            f"and a read share of {unit['read_share']}. "
            f"One shopper starts {inputs['journeys_per_shopper_per_s']} journeys per second "
            f"({inputs['journeys_per_shopper_per_s_with_journey_time']} with the measured "
            f"journey time). Components are sized for {inputs['target_utilization']:.0%} "
            f"utilization on {inputs['node']['machine_type']} nodes at USD "
            f"{inputs['node_usd_per_hour']} per hour.",
            markdown_table(
                projection_rows,
                (
                    ("shoppers", "Shoppers"),
                    ("journeys_per_s", "Journeys/s"),
                    ("orders_per_min", "Orders/min"),
                    ("requests_per_s", "Requests/s"),
                    ("api_pods", "API pods"),
                    ("nodes", "Nodes"),
                    ("db_primary_vcpus", "DB primary vCPU"),
                    ("db_primary_fits", "Primary fits one instance"),
                    ("db_read_replicas", "DB read replicas"),
                    ("db_connections", "DB connections"),
                    ("redis_vcpus", "Redis vCPU"),
                    ("generator_vms", "Generator VMs"),
                    ("compute_vcpus_quota", "Compute vCPU quota"),
                    ("system_usd_per_hour", "System USD/h"),
                    ("generator_usd_per_hour", "Load test USD/h"),
                ),
            ),
            "Assumptions:\n\n" + "\n".join(f"- {line}" for line in inputs["assumptions"]),
        ]
        if changes:
            blocks.append("Required changes:\n\n" + "\n".join(f"- {line}" for line in changes))
        blocks.append("![Projection](projection.png)")
    elif projection_skipped:
        blocks += ["## Projection (ESTIMATE)", f"Not computed: {projection_skipped}."]
    blocks.append(
        "## Figures\n\n"
        + "\n".join(
            f"- [{path.stem}]({path.name}) ([SVG]({path.stem}.svg))"
            for path in sorted(output.glob("*.png"))
        )
    )
    text = "\n\n".join(block.strip("\n") for block in blocks) + "\n"
    (output / "README.md").write_text(text, encoding="utf-8")


def sanitize(text: str) -> str:
    return HOME.sub("~", text)


def import_run(args) -> int:
    source = args.run.resolve()
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    target = (args.dest / manifest["run_id"]).resolve()
    if target.exists() and not args.replace:
        raise SystemExit(f"{target} exists. Pass --replace to overwrite it.")
    staged = []
    for name in IMPORTED + COMPRESSED:
        path = source / name
        if path.exists():
            staged.append((name, sanitize(path.read_text(encoding="utf-8"))))
    if args.pods:
        staged.append(("workstation/pods.csv", sanitize(args.pods.read_text(encoding="utf-8"))))
    problems = [
        f"{name}: {match.group(0)!r}"
        for name, text in staged
        if name != "journeys.jsonl"
        for match in [FORBIDDEN.search(text)]
        if match
    ]
    # Journey records hold IDs only; search them for e-mail addresses and passwords too.
    for name, text in staged:
        if name == "journeys.jsonl" and (match := FORBIDDEN.search(text)):
            problems.append(f"{name}: {match.group(0)!r}")
    if problems:
        raise SystemExit("Refusing to import, possible secrets:\n  " + "\n  ".join(problems))
    if target.exists():
        shutil.rmtree(target)
    for name, text in staged:
        compress = name in COMPRESSED or name == "workstation/pods.csv"
        path = target / (f"{name}.gz" if compress else name)
        path.parent.mkdir(parents=True, exist_ok=True)
        if compress:
            with (
                path.open("wb") as raw,
                gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as archive,
            ):
                archive.write(text.encode("utf-8"))
        else:
            path.write_text(text, encoding="utf-8")
    print(f"Imported {manifest['run_id']} into {target}")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    build = commands.add_parser("report", help="write the tables and figures of a session")
    build.add_argument("runs", type=Path, nargs="*", help="run directories")
    build.add_argument("--session", type=Path, help="session file that lists runs and context")
    build.add_argument("--output", type=Path, required=True)
    build.add_argument("--pricing", type=Path, help=f"price list (default {PRICING.name})")
    build.add_argument(
        "--evaluator", help="pass criteria as module:function, relative to loadtest/"
    )
    build.set_defaults(handler=report)
    copy = commands.add_parser("import", help="copy a run into loadtest/results")
    copy.add_argument("run", type=Path)
    copy.add_argument("--dest", type=Path, required=True)
    copy.add_argument("--pods", type=Path, help="pods.csv of the workstation sampler")
    copy.add_argument("--replace", action="store_true")
    copy.set_defaults(handler=import_run)
    args = parser.parse_args(argv)
    return args.handler(args)


if __name__ == "__main__":
    sys.exit(main())
