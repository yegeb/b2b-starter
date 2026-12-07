#!/usr/bin/env python3
"""Join a run's API pod samples, Kubernetes events, and Gateway request logs."""

from __future__ import annotations

import argparse
import gzip
import json
import sys
from collections import defaultdict
from pathlib import Path
from statistics import median

from b2b_load.telemetry import TelemetryError, format_utc, parse_utc
from export_telemetry import DEFAULT_TARGETS, read_json, run_window

EVENT_STAGE = {
    "Scheduled": "scheduled",
    "Pulling": "pull_started",
    "Pulled": "image_ready",
    "Started": "container_started",
    "FailedMount": "mount_failure",
}
DURATION_PAIRS = {
    "creation_to_scheduled": ("created", "scheduled"),
    "first_seen_to_scheduled": ("first_seen", "scheduled"),
    "scheduled_to_pull": ("scheduled", "pull_started"),
    "image_pull": ("pull_started", "image_ready"),
    "image_to_container_start": ("image_ready", "container_started"),
    "container_start_to_ready": ("container_started", "ready"),
    "container_start_to_ready_observed": ("container_started", "ready_observed"),
    "scheduled_to_first_request": ("scheduled", "first_request"),
    "window_start_to_first_request": ("window_start", "first_request"),
}


def remember(stages: dict[str, float], key: str, value: float) -> None:
    stages[key] = min(value, stages.get(key, value))


def report(samples, events, requests, start: float, end: float, namespace: str) -> dict:
    stages: dict[str, dict[str, float]] = defaultdict(dict)
    uids = {}
    nodes = {}
    preexisting = set()
    addressed: dict[str, float] = {}
    address_spans: dict[str, dict[str, list[float]]] = defaultdict(dict)
    for record in sorted(samples, key=lambda sample: sample["ts"]):
        at = record["ts"]
        if at > end:
            break
        for pod, facts in (record.get("summary") or {}).get("placement", {}).items():
            if facts.get("deployment") != "api":
                continue
            lifecycle = facts.get("lifecycle") or {}
            created = lifecycle.get("created")
            if at < start or (created and parse_utc(created) < start):
                preexisting.add(pod)
            if address := facts.get("ip"):
                span = address_spans[address].setdefault(pod, [at, at])
                span[1] = at
            if pod in preexisting:
                continue
            times = stages[pod]
            remember(times, "first_seen", at)
            if address:
                addressed[pod] = at
            if lifecycle.get("uid"):
                uids[pod] = lifecycle["uid"]
            if facts.get("node"):
                nodes[pod] = facts["node"]
            if facts.get("ready"):
                remember(times, "ready_observed", at)
            for stage in ("created", "scheduled", "ready"):
                if lifecycle.get(stage):
                    remember(times, stage, parse_utc(lifecycle[stage]))

    for pod in preexisting:
        stages.pop(pod, None)

    for entry in events:
        payload = entry.get("jsonPayload") or {}
        involved = payload.get("involvedObject") or {}
        pod = involved.get("name")
        stage = EVENT_STAGE.get(payload.get("reason"))
        if pod not in stages or stage is None:
            continue
        if involved.get("kind") != "Pod" or involved.get("namespace") != namespace:
            continue
        if pod in uids and involved.get("uid") != uids[pod]:
            continue
        if involved.get("fieldPath") not in (None, "", "spec.containers{api}"):
            continue
        stamp = payload.get("eventTime") or payload.get("firstTimestamp") or entry.get("timestamp")
        if stamp and start <= (at := parse_utc(stamp)) <= end:
            remember(stages[pod], stage, at)

    logged = [parse_utc(entry["timestamp"]) for entry in requests if entry.get("timestamp")]
    for entry in requests:
        http = entry.get("httpRequest") or {}
        status = http.get("status") or 0
        if not 200 <= status < 400 or not entry.get("timestamp"):
            continue
        if (entry.get("jsonPayload") or {}).get("statusDetails") != "response_sent_by_backend":
            continue
        at = parse_utc(entry["timestamp"])
        if not start <= at <= end:
            continue
        pods = [
            pod
            for pod, (first, last) in address_spans.get(http.get("serverIp"), {}).items()
            if first <= at <= last
        ]
        if len(pods) == 1 and pods[0] in stages:
            remember(stages[pods[0]], "first_request", at)

    rows = []
    for pod, times in sorted(stages.items(), key=lambda item: (item[1]["first_seen"], item[0])):
        times["window_start"] = start
        durations = {}
        for label, (begin, finish) in DURATION_PAIRS.items():
            if begin in times and finish in times and times[begin] <= times[finish]:
                durations[label] = round(times[finish] - times[begin], 3)
        rows.append(
            {
                "pod": pod,
                "node": nodes.get(pod),
                "utc": {stage: format_utc(value) for stage, value in sorted(times.items())},
                "seconds": durations,
            }
        )

    summary = {}
    for label in DURATION_PAIRS:
        values = [row["seconds"][label] for row in rows if label in row["seconds"]]
        summary[label] = {
            "observations": len(values),
            "median_s": round(median(values), 3) if values else None,
            "max_s": max(values) if values else None,
        }
    last_logged = max(logged, default=None)
    return {
        "window_utc": [format_utc(start), format_utc(end)],
        "gateway_logs": {
            "entries": len(logged),
            "first_utc": format_utc(min(logged)) if logged else None,
            "last_utc": format_utc(last_logged) if logged else None,
            # New pods without a first request whose sampled address outlasts
            # the last entry: a truncated export, not a missing request.
            "unmatched_pods_after_last_entry": sorted(
                pod
                for pod, at in addressed.items()
                if pod in stages
                and "first_request" not in stages[pod]
                and (last_logged is None or at > last_logged)
            ),
        },
        "pods": rows,
        "summary": summary,
    }


def read_samples(path: Path) -> list[dict]:
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as source:
        records = [json.loads(line) for line in source if line.strip()]
    return [record for record in records if record.get("kind") == "sample"]


def read_log_entries(paths: list[Path]) -> list[dict]:
    """The Cloud Logging entries of one or more ``gcloud logging read`` JSON exports."""
    entries = []
    for path in paths:
        exported = json.loads(path.read_text())
        if not isinstance(exported, list) or not all(isinstance(e, dict) for e in exported):
            raise TelemetryError(f"{path} must contain an array of Cloud Logging entries.")
        entries.extend(exported)
    return entries


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument(
        "--pod-events", required=True, nargs="+", type=Path, help="API pod event exports in JSON"
    )
    parser.add_argument(
        "--gateway-logs",
        required=True,
        nargs="+",
        type=Path,
        help="API Gateway log exports in JSON",
    )
    parser.add_argument("--cluster-samples", type=Path, help="sampler file outside the run dir")
    parser.add_argument("--targets", default=DEFAULT_TARGETS, type=Path)
    parser.add_argument("--phase", help="Restrict the report to a named Locust phase")
    args = parser.parse_args(argv)
    try:
        directory = args.run_dir
        summary = read_json(directory / "summary.json") or {}
        start, end = run_window(read_json(directory / "manifest.json"), summary, None, None)
        if args.phase:
            phase = next(
                (row for row in summary.get("phases_utc", []) if row["phase"] == args.phase),
                None,
            )
            if phase is None:
                raise TelemetryError(f"Unknown Locust phase {args.phase!r}.")
            start = max(start, parse_utc(phase["start"]))
            end = min(end, parse_utc(phase["end"]))
        if start >= end:
            raise TelemetryError("The selected window has no recorded time.")
        samples = args.cluster_samples or directory / "cluster_samples.jsonl"
        if not samples.exists() and args.cluster_samples is None:
            samples = samples.with_suffix(".jsonl.gz")
        targets = read_json(args.targets)
        result = report(
            read_samples(samples),
            read_log_entries(args.pod_events),
            read_log_entries(args.gateway_logs),
            start,
            end,
            targets["cluster"]["namespace"],
        )
        output = directory / "scale-up-timeline.json"
        output.write_text(json.dumps(result, indent=2) + "\n")
    except (OSError, ValueError, TypeError, KeyError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 2
    print(f"Wrote {len(result['pods'])} API pod timelines to {output}.")
    if late := result["gateway_logs"]["unmatched_pods_after_last_entry"]:
        print(
            f"Warning: the Gateway logs end at {result['gateway_logs']['last_utc']}, while "
            f"{len(late)} new API pods without a first request still had their address. "
            "If the export reached its limit, export the rest of the window and pass both files.",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
