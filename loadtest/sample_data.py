#!/usr/bin/env python3
"""Sample PostgreSQL and Redis on their VMs during a run (P8).

The sampler opens one IAP SSH session to each data VM and runs a
read-only probe loop there (b2b_load/data_probe.py). It writes one JSON
line for each sample to the output file, which export_telemetry.py turns
into series. It runs until it gets SIGINT or SIGTERM, or for --duration
seconds:

    python3 loadtest/sample_data.py --out ~/load/runs/<run id>/data_samples.jsonl

``run_load.py --sample-data`` starts and stops it beside Locust.
``--dry-run`` prints the commands and the probe scripts and connects to
nothing. The sessions use the gcloud account of the caller, which needs
IAP tunnel access and OS Login administrator access to the data VMs, as
for infra/scripts/backup-restore-check.sh.
"""

from __future__ import annotations

import argparse
import json
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load.data_probe import DEFAULT_MAX_S, SCRIPTS, parse_line, ssh_command  # noqa: E402
from b2b_load.telemetry import format_utc  # noqa: E402

DEFAULT_TARGETS = HERE / "telemetry_targets.json"
DEFAULT_INTERVAL_S = 5.0


def probes(targets: dict, interval: float, max_s: int) -> dict[str, tuple[list[str], str]]:
    """The SSH command and the probe script of each data VM."""
    cluster = targets["cluster"]
    planned = {}
    for source, build in SCRIPTS.items():
        script = build(interval, max_s)
        vm = targets["vms"][source]
        planned[source] = (
            ssh_command(vm, cluster["location"], targets["project"], script),
            script,
        )
    return planned


class Writer:
    """Append records to the output file from several threads."""

    def __init__(self, handle):
        self._handle = handle
        self._lock = threading.Lock()
        self.samples = {source: 0 for source in SCRIPTS}
        self.errors = {source: 0 for source in SCRIPTS}

    def write(self, record: dict) -> None:
        record.setdefault("utc", format_utc(record["ts"]))
        with self._lock:
            self._handle.write(json.dumps(record) + "\n")
            self._handle.flush()
            if record.get("kind") == "sample":
                self.samples[record["source"]] += 1
                self.errors[record["source"]] += "error" in record


def run_probe(source: str, command: list[str], writer: Writer, stop) -> None:
    """Run one probe session and record its lines until ``stop`` is set.

    A session that ends early is recorded and started again after a pause,
    so a dropped IAP tunnel costs only the samples of the pause. The
    standard input of the session stays open and empty: the probe loop on
    the VM ends when it closes.

    Lines without a time before the first sample of a session are the
    output of the SSH setup, not of the probe: on the first IAP SSH from a
    VM, gcloud creates its key and prints "Generating public/private rsa
    key pair." (#69). They are recorded as notes, not as failed samples or
    dropped sessions, so a run does not refuse to start on them and its
    manifest does not count them as gaps.
    """
    while not stop.is_set():
        started = time.time()
        try:
            process = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
        except OSError as error:
            writer.write(
                {"kind": "session", "source": source, "ts": time.time(), "error": str(error)}
            )
            stop.wait(10)
            continue
        with process:
            watcher = threading.Thread(target=_stop_on, args=(stop, process), daemon=True)
            watcher.start()
            try:
                probing = False
                for line in process.stdout:
                    if not line.strip():
                        continue
                    record = parse_line(source, line)
                    if not probing and record.get("error", "").startswith("no timestamp"):
                        writer.write(
                            {
                                "kind": "note",
                                "source": source,
                                "ts": record["ts"],
                                "note": f"before the probe: {line.strip()[:200]}",
                            }
                        )
                        continue
                    probing = True
                    writer.write(record)
            except Exception as error:  # Any failure must leave a record.
                # Record the failure and start a new session, so the thread
                # does not end silently and the VM keeps its telemetry.
                writer.write(
                    {"kind": "session", "source": source, "ts": time.time(), "error": repr(error)}
                )
                process.terminate()
            process.wait()
            stderr = process.stderr.read().strip().splitlines()
        if stop.is_set():
            break
        writer.write(
            {
                "kind": "session",
                "source": source,
                "ts": time.time(),
                "error": f"the session ended with {process.returncode} after "
                f"{round(time.time() - started)} s: {stderr[-1][:300] if stderr else ''}",
            }
        )
        stop.wait(10)


def _stop_on(stop: threading.Event, process: subprocess.Popen) -> None:
    stop.wait()
    if process.poll() is None:
        # Closing the channel ends the loop on the VM; then stop the client.
        process.stdin.close()
        try:
            process.wait(timeout=10)
            return
        except subprocess.TimeoutExpired:
            pass
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", type=Path, help="JSON lines file to append to")
    parser.add_argument("--targets", type=Path, default=DEFAULT_TARGETS)
    parser.add_argument("--interval", type=float, default=DEFAULT_INTERVAL_S)
    parser.add_argument("--duration", type=float, help="stop after this many seconds")
    parser.add_argument(
        "--dry-run", action="store_true", help="print the commands and scripts, connect to nothing"
    )
    args = parser.parse_args(argv)
    if args.interval <= 0:
        parser.error("--interval must be positive.")
    targets = json.loads(args.targets.read_text())
    # The loops on the VMs end a minute after a bounded run in any case.
    max_s = int(args.duration) + 60 if args.duration else DEFAULT_MAX_S
    planned = probes(targets, args.interval, max_s)
    if args.dry_run:
        for source, (command, script) in planned.items():
            shown = [
                "--command=<script>" if part.startswith("--command=") else part for part in command
            ]
            print(f"# {source}: {' '.join(shown)}")
            print("# The command passes this script as base64 and runs it with sudo bash -c.")
            print(script)
        return 0
    if args.out is None:
        parser.error("--out is required unless --dry-run is given.")

    stop = threading.Event()
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, lambda *_: stop.set())
    args.out.parent.mkdir(parents=True, exist_ok=True)
    started = time.time()
    with args.out.open("a") as handle:
        writer = Writer(handle)
        writer.write(
            {
                "kind": "start",
                "ts": round(started, 3),
                "interval_s": args.interval,
                "vms": {source: targets["vms"][source] for source in planned},
            }
        )
        threads = [
            threading.Thread(target=run_probe, args=(source, command, writer, stop), daemon=True)
            for source, (command, _script) in planned.items()
        ]
        for thread in threads:
            thread.start()
        stop.wait(args.duration)
        stop.set()
        for thread in threads:
            thread.join(timeout=30)
        writer.write(
            {
                "kind": "stop",
                "ts": round(time.time(), 3),
                "samples": writer.samples,
                "samples_with_errors": writer.errors,
            }
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
