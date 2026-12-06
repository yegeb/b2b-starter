#!/usr/bin/env python3
"""Delete an API pod, drain a node or roll out the API during a load run (P8).

The driver runs the actions of a schedule one at a time, at their offsets
from its start, and appends one JSON line for each action to the record
file: the action, its target, the kubectl commands and the UTC start and
end. An action ends when the API Deployment is ready again. The stress
analysis counts the request errors of each action window.

    # Show what the driver would do, with the guard and the target choice.
    python3 loadtest/disrupt.py --context gke_b2b-starter-48a_us-central1-a_b2b-gke \\
        --project b2b-starter-48a --schedule delete-pod@300,drain-node@600,rollout@900 \\
        --record ~/load/runs/<run id>/disruptions.jsonl --dry-run

    # Run it beside the load: start both at the same time.
    python3 loadtest/disrupt.py --context gke_b2b-starter-48a_us-central1-a_b2b-gke \\
        --project b2b-starter-48a --schedule delete-pod@300,drain-node@600,rollout@900 \\
        --record ~/load/runs/<run id>/disruptions.jsonl

The driver refuses to start when the context or the project differ from
the targets file, when the current kubectl context is another one, or
when a node of the cluster belongs to another project or zone. A dry run
checks the same guard and reads the cluster, but changes nothing.

Actions:
    delete-pod   delete the first ready API pod by name, without waiting
    drain-node   cordon and drain the node with the most ready API pods,
                 honouring the PodDisruptionBudget, then uncordon it once
                 the API is ready again
    rollout      kubectl rollout restart of the API Deployment: a rolling
                 release of the same image through a new ReplicaSet
"""

from __future__ import annotations

import argparse
import json
import signal
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load.disruption import (  # noqa: E402
    DisruptionError,
    Kubectl,
    check_guard,
    choose_node,
    choose_pod,
    expected_context,
    parse_schedule,
    run_command,
    wait_ready,
)
from b2b_load.telemetry import format_utc  # noqa: E402

DEFAULT_TARGETS = HERE / "telemetry_targets.json"


class Stop(Exception):
    """SIGINT or SIGTERM: stop before the next action."""


def current_context(runner) -> str | None:
    code, out, _ = runner(["kubectl", "config", "current-context"], 30)
    return out.strip() or None if code == 0 else None


def guard(args, targets: dict, kubectl: Kubectl, runner) -> dict:
    """Check that the driver may act on this cluster. Return the record of the check."""
    namespace = targets["cluster"]["namespace"]
    nodes = kubectl.read_json(["get", "nodes"])
    deployments = kubectl.read_json(["-n", namespace, "get", "deployments"])
    current = current_context(runner)
    problems = check_guard(targets, args.context, args.project, current, nodes, deployments)
    record = {
        "kind": "guard",
        "ts": round(time.time(), 3),
        "utc": format_utc(time.time()),
        "context": args.context,
        "current_context": current,
        "project": args.project,
        "expected_context": expected_context(targets),
        "nodes": [n["metadata"]["name"] for n in nodes.get("items", [])],
        "passed": not problems,
        "problems": problems,
        "dry_run": args.dry_run,
        "schedule": [{"action": step.action, "at_s": step.at_s} for step in args.steps],
    }
    return record


def uncordon(kubectl: Kubectl, node: str, record: dict) -> None:
    """Uncordon a drained node and record it.

    The cluster autoscaler can remove a drained node before the uncordon: it
    runs no pod that keeps it, and in the failures-under-load rehearsal of
    6 December it was gone 8 minutes after the drain started (#69). A node
    that no longer exists needs no uncordon, so that is recorded as such and
    is not an error.
    """
    try:
        kubectl.act(["uncordon", node])
    except DisruptionError as error:
        if f'nodes "{node}" not found' not in str(error):
            raise
        record["node_removed"] = True
    record["uncordoned"] = node


def run_action(action: str, args, targets: dict, kubectl: Kubectl, record: dict) -> dict:
    """Run one action and fill in its record. The record holds the error of a failed action.

    The caller owns the record, so a stop during the action still leaves
    its start, its commands and its end. A drain uncordons the node also then.
    """
    namespace = targets["cluster"]["namespace"]
    api = targets["deployments"]["api"]
    kubectl.commands = []
    started = time.time()
    record.update(
        {
            "kind": "action",
            "action": action,
            "start_ts": round(started, 3),
            "start_utc": format_utc(started),
            "dry_run": args.dry_run,
        }
    )
    cordoned = None
    try:
        if action == "delete-pod":
            pods = kubectl.read_json(["-n", namespace, "get", "pods"])
            record["target"] = choose_pod(pods, targets)
            kubectl.act(["-n", namespace, "delete", "pod", record["target"], "--wait=false"])
        elif action == "drain-node":
            pods = kubectl.read_json(["-n", namespace, "get", "pods"])
            nodes = kubectl.read_json(["get", "nodes"])
            record["target"] = choose_node(pods, nodes, targets, args.allow_single_node)
            cordoned = record["target"]
            record["drain_target"] = cordoned
            kubectl.act(
                [
                    "drain",
                    record["target"],
                    "--ignore-daemonsets",
                    "--delete-emptydir-data",
                    f"--timeout={args.timeout}s",
                ],
                timeout=args.timeout + 60,
            )
        elif action == "rollout":
            record["target"] = f"deployment/{api}"
            kubectl.act(["-n", namespace, "rollout", "restart", f"deployment/{api}"])
            kubectl.act(
                [
                    "-n",
                    namespace,
                    "rollout",
                    "status",
                    f"deployment/{api}",
                    f"--timeout={args.timeout}s",
                ],
                timeout=args.timeout + 60,
            )
        # Give the controller time to see the change before reading readiness.
        if not args.dry_run:
            time.sleep(args.settle)
        ready = wait_ready(kubectl, api, args.timeout)
        record["api_ready_utc"] = format_utc(ready)
        record["result"] = "ok"
    except DisruptionError as error:
        record["result"] = "error"
        record["error"] = str(error)
    finally:
        stopped = None
        if cordoned is not None:
            try:
                try:
                    uncordon(kubectl, cordoned, record)
                except Stop as stop:
                    # The stop came during the uncordon: the main loop ignores
                    # further signals, so run it again to completion.
                    stopped = stop
                    uncordon(kubectl, cordoned, record)
            except DisruptionError as error:
                record["result"] = "error"
                record["error"] = f"{record.get('error', '')} uncordon failed: {error}".strip()
        ended = time.time()
        record["end_ts"] = round(ended, 3)
        record["end_utc"] = format_utc(ended)
        record["commands"] = kubectl.commands
        if stopped is not None:
            raise stopped
    return record


def parse_args(argv: list[str] | None):
    parser = argparse.ArgumentParser(
        description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--context", required=True, help="the kubectl context of the cluster")
    parser.add_argument("--project", required=True, help="the Google Cloud project of the cluster")
    parser.add_argument("--schedule", required=True, help="action@seconds pairs, comma separated")
    parser.add_argument("--record", required=True, type=Path, help="JSON lines file to append to")
    parser.add_argument("--targets", type=Path, default=DEFAULT_TARGETS)
    parser.add_argument(
        "--timeout", type=int, default=900, help="seconds for a drain or rollout to finish"
    )
    parser.add_argument(
        "--settle", type=float, default=10, help="seconds between an action and the ready check"
    )
    parser.add_argument("--allow-single-node", action="store_true")
    parser.add_argument("--dry-run", action="store_true", help="check and plan, change nothing")
    args = parser.parse_args(argv)
    try:
        args.steps = parse_schedule(args.schedule)
    except DisruptionError as error:
        parser.error(str(error))
    if args.timeout < 1 or args.settle < 0:
        parser.error("--timeout must be positive and --settle cannot be negative.")
    return args


def main(argv: list[str] | None = None, runner=run_command, sleep=time.sleep) -> int:
    args = parse_args(argv)
    targets = json.loads(args.targets.read_text())
    kubectl = Kubectl(args.context, targets["cluster"]["namespace"], args.dry_run, runner)
    args.record.parent.mkdir(parents=True, exist_ok=True)

    def write(record: dict) -> None:
        with args.record.open("a") as handle:
            handle.write(json.dumps(record) + "\n")

    try:
        check = guard(args, targets, kubectl, runner)
    except DisruptionError as error:
        print(f"Refused: the cluster cannot be read ({error}).", file=sys.stderr)
        return 2
    write(check)
    if not check["passed"]:
        for problem in check["problems"]:
            print(f"Refused: {problem}", file=sys.stderr)
        return 2
    mode = "Dry run" if args.dry_run else "Driver"
    print(f"{mode}: guard passed for {args.context} ({len(check['nodes'])} nodes)", flush=True)

    def stop(*_):
        # Stop once. Ignore later signals, so the uncordon and the records finish.
        for signum in (signal.SIGINT, signal.SIGTERM):
            signal.signal(signum, signal.SIG_IGN)
        raise Stop()

    previous = {signum: signal.signal(signum, stop) for signum in (signal.SIGINT, signal.SIGTERM)}
    try:
        return run_schedule(args, targets, kubectl, write, sleep)
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)


def run_schedule(args, targets: dict, kubectl: Kubectl, write, sleep) -> int:
    """Run the actions at their offsets. Return the exit code."""
    started = time.time()
    failed = 0
    record: dict = {}
    try:
        for step in args.steps:
            wait = started + step.at_s - time.time()
            if wait > 0 and not args.dry_run:
                sleep(wait)
            record = {"planned_at_s": step.at_s}
            run_action(step.action, args, targets, kubectl, record)
            record["late_s"] = round(record["start_ts"] - started - step.at_s, 1)
            write(record)
            done, record = record, {}
            failed += done["result"] != "ok"
            print(
                f"{done['start_utc']} {step.action} {done.get('target')}: {done['result']}"
                + (f" ({done['error']})" if done.get("error") else "")
                + f", API ready {done.get('api_ready_utc')}",
                flush=True,
            )
            for entry in done["commands"]:
                prefix = "would run" if entry["dry_run"] else "ran"
                print(f"  {prefix}: {' '.join(entry['command'])}", flush=True)
    except Stop:
        target = record.get("drain_target")
        if target and record.get("uncordoned") != target:
            # The stop came before the uncordon of the action could start.
            try:
                uncordon(kubectl, target, record)
            except DisruptionError as error:
                record["error"] = f"{record.get('error', '')} uncordon failed: {error}".strip()
        if "start_ts" in record:
            # Stopped during an action: keep what it did.
            record["result"] = "stopped"
            record.setdefault("commands", kubectl.commands)
            write(record)
        write({"kind": "stopped", "ts": round(time.time(), 3), "utc": format_utc(time.time())})
        print("Stopped.", file=sys.stderr)
        return 130
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
