#!/usr/bin/env python3
"""Sample the HPA, Deployment, pod and node status of the cluster during a run.

The cluster API keeps no history, so this sampler must run beside Locust.
``run_load.py --sample-cluster`` starts and stops it. It can also run on
its own until it gets SIGINT or SIGTERM:

    python3 loadtest/sample_cluster.py --out ~/load/runs/<run id>/cluster_samples.jsonl

Each sample sends four read-only kubectl requests in parallel and writes
one JSON line with a summary of the answers. kubectl uses the current
context, which ``gcloud container clusters get-credentials`` sets. The
sampler writes no credentials and no object other than the summary.

The sampler also starts ``sample_data.py`` (PostgreSQL and Redis) and
stops it at its own end, so a run that samples the cluster also samples
the data VMs. It writes ``data_samples.jsonl`` and ``data_sampler.log``
beside ``--out``. ``--no-data-samples`` leaves it out, for example on a
generator VM that has no IAP SSH access to the data VMs.
"""

from __future__ import annotations

import argparse
import json
import signal
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load.telemetry import format_utc, summarize_cluster  # noqa: E402

DEFAULT_TARGETS = HERE / "telemetry_targets.json"


def kubectl_json(args: list[str], timeout: float) -> tuple[dict | None, str | None]:
    """Run one read-only kubectl command and parse its JSON output."""
    try:
        done = subprocess.run(
            ["kubectl", *args], capture_output=True, text=True, timeout=timeout, check=False
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return None, type(error).__name__
    if done.returncode != 0:
        return None, done.stderr.strip().splitlines()[-1][:300] if done.stderr.strip() else "error"
    try:
        return json.loads(done.stdout), None
    except json.JSONDecodeError:
        return None, "kubectl output is not JSON"


def requests_for(namespace: str) -> dict[str, list[str]]:
    return {
        "objects": ["get", "nodes,hpa,deployments", "-n", namespace, "-o", "json"],
        "pending": ["get", "pods", "-A", "--field-selector=status.phase=Pending", "-o", "json"],
        "usage": ["get", "--raw", f"/apis/metrics.k8s.io/v1beta1/namespaces/{namespace}/pods"],
        "pods": ["get", "pods", "-n", namespace, "-o", "json"],
    }


def take_sample(targets: dict, pool: ThreadPoolExecutor, timeout: float) -> dict:
    ts = time.time()
    futures = {
        name: pool.submit(kubectl_json, args, timeout)
        for name, args in requests_for(targets["cluster"]["namespace"]).items()
    }
    answers = {name: future.result() for name, future in futures.items()}
    errors = {name: error for name, (_, error) in answers.items() if error}
    summary = summarize_cluster(
        answers["objects"][0],
        answers["pending"][0],
        answers["usage"][0],
        targets["deployments"],
        targets["hpa"],
        targets["cluster"]["namespace"],
        errors,
        pods=answers["pods"][0],
    )
    record = {
        "kind": "sample",
        "ts": round(ts, 3),
        "utc": format_utc(ts),
        "duration_s": round(time.time() - ts, 3),
        "summary": summary,
    }
    if errors:
        record["errors"] = errors
    return record


DATA_SAMPLER_STOP_S = 45


def start_data_sampler(args) -> tuple[subprocess.Popen | None, dict]:
    """Start sample_data.py beside the cluster sampler. Return the process and its record."""
    if args.no_data_samples:
        return None, {"skipped": "--no-data-samples"}
    out = args.data_out or args.out.parent / "data_samples.jsonl"
    log = out.parent / "data_sampler.log"
    command = [
        sys.executable,
        str(HERE / "sample_data.py"),
        "--out",
        str(out),
        "--targets",
        str(args.targets),
    ]
    if args.data_interval:
        command += ["--interval", str(args.data_interval)]
    if args.duration is not None:
        command += ["--duration", str(args.duration)]
    out.parent.mkdir(parents=True, exist_ok=True)
    try:
        with log.open("a") as handle:
            process = subprocess.Popen(command, stdout=handle, stderr=subprocess.STDOUT)
    except OSError as error:
        return None, {"file": str(out), "error": f"{type(error).__name__}: {error}"[:300]}
    return process, {"file": str(out), "log": str(log), "pid": process.pid}


def stop_data_sampler(process: subprocess.Popen | None) -> int | None:
    """Stop the data sampler: it closes its SSH sessions and writes its stop record."""
    if process is None:
        return None
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=DATA_SAMPLER_STOP_S)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
    return process.returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", required=True, type=Path, help="JSON lines file to append to")
    parser.add_argument("--targets", type=Path, default=DEFAULT_TARGETS)
    parser.add_argument("--interval", type=float, help="seconds between samples")
    parser.add_argument("--duration", type=float, help="stop after this many seconds")
    parser.add_argument(
        "--data-out",
        type=Path,
        help="file of the data sampler (default: data_samples.jsonl beside --out)",
    )
    parser.add_argument(
        "--data-interval", type=float, help="seconds between data samples (default 5)"
    )
    parser.add_argument(
        "--no-data-samples",
        action="store_true",
        help="do not start sample_data.py, for a host without IAP SSH access to the data VMs",
    )
    args = parser.parse_args(argv)

    targets = json.loads(args.targets.read_text())
    interval = args.interval or targets["cluster_sample_interval_s"]
    if interval <= 0:
        parser.error("--interval must be positive.")
    stop = threading.Event()
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, lambda *_: stop.set())

    started = time.time()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    data_sampler, data_record = start_data_sampler(args)
    with args.out.open("a") as out, ThreadPoolExecutor(max_workers=4) as pool:
        header = {
            "kind": "start",
            "ts": round(started, 3),
            "utc": format_utc(started),
            "interval_s": interval,
            "cluster": targets["cluster"],
            "deployments": targets["deployments"],
            "hpa": targets["hpa"],
            "data_sampler": data_record,
        }
        out.write(json.dumps(header) + "\n")
        out.flush()
        samples = 0
        next_at = started
        while not stop.is_set():
            try:
                record = take_sample(targets, pool, timeout=max(interval, 10))
            except Exception as error:
                # One bad sample must not end the sampling. Record it and go on.
                now = time.time()
                record = {
                    "kind": "sample",
                    "ts": round(now, 3),
                    "utc": format_utc(now),
                    "summary": {},
                    "errors": {"sample": f"{type(error).__name__}: {error}"[:300]},
                }
            out.write(json.dumps(record) + "\n")
            out.flush()
            samples += 1
            if args.duration is not None and time.time() - started >= args.duration:
                break
            # A slow sample delays the next one instead of causing a burst.
            next_at = max(next_at + interval, time.time())
            stop.wait(max(0.0, next_at - time.time()))
        stop_record = {"kind": "stop", "ts": round(time.time(), 3), "samples": samples}
        if data_sampler is not None:
            stop_record["data_sampler_exit_code"] = stop_data_sampler(data_sampler)
        out.write(json.dumps(stop_record) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
