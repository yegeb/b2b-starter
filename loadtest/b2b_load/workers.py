"""Run records of a generator with several Locust processes.

One Locust process uses one CPU core. At the realistic pace of 10-30 s think
time it sent about 160 requests a second at 500 users, at up to 57 % of the
core of an e2-standard-2 generator (cf8cd38-balf2-hpa-capacity-u500-r1), so
one process cannot drive the steps past about 700 users. ``run_load.py
--processes N`` starts Locust with a master process and N local worker
processes instead (``locust --processes N``).

The master runs the load shape and the step judge. The workers run the
users, and each writes its own records with a ``-w<index>`` suffix: the
journey journal, ``requests.csv``, ``generator_cpu.csv`` and a part of the
summary. Each worker also sends its request samples to the master, which
feeds the measure window and the step judge with them. When Locust has
exited, ``merge_worker_records`` writes the records of a one-process run
from the parts, so the outcome check, the evaluator and the telemetry export
read a multi-process run as any other run.

The module uses only the standard library, so the unit tests run without
Locust.
"""

from __future__ import annotations

import csv
import heapq
import json
import time
from collections.abc import Callable
from pathlib import Path

from .records import JourneyTally

# The message type of the request samples that a worker sends to the master.
SAMPLES_MESSAGE = "b2b_samples"

# The master judges a step this many seconds after its end, so the samples
# that the workers send once a second have arrived.
MASTER_JUDGE_LAG_S = 2.0


def global_user_number(local_number: int, worker_index: int, workers: int) -> int:
    """The user number of a worker's user across all workers.

    Worker ``i`` of ``n`` numbers its users ``i``, ``i + n``, ``i + 2n``, ...
    so no two users of different workers get the same fixture slot. The
    master gives the workers user counts that differ by at most one, so the
    highest number is below the user count plus ``workers - 1``.
    """
    if workers < 1 or not 0 <= worker_index < workers:
        raise ValueError(f"Worker {worker_index} of {workers} is not a valid worker.")
    return local_number * workers + worker_index


def slots_needed(users: int, workers: int) -> int:
    """The fixture slots that a run of ``users`` users over ``workers`` processes needs."""
    return users + max(workers, 1) - 1


def worker_path(run_dir: Path, name: str, worker_index: int) -> Path:
    """The record ``name`` of one worker, for example ``requests-w0.csv``."""
    stem, dot, suffix = name.partition(".")
    return run_dir / f"{stem}-w{worker_index}{dot}{suffix}"


def _parts(run_dir: Path, name: str) -> list[Path]:
    stem, dot, suffix = name.partition(".")

    def index(path: Path) -> int:
        return int(path.name[len(stem) + 2 : len(path.name) - len(dot + suffix)])

    return sorted(run_dir.glob(f"{stem}-w*{dot}{suffix}"), key=index)


def merge_journal(run_dir: Path) -> int:
    """Write ``journeys.jsonl`` from the worker journals, in order of the journey start."""
    entries = []
    for path in _parts(run_dir, "journeys.jsonl"):
        for line in path.read_text().splitlines():
            if line.strip():
                entries.append((json.loads(line)["start_utc"], line))
    entries.sort(key=lambda entry: entry[0])
    with (run_dir / "journeys.jsonl").open("w") as journal:
        for _start, line in entries:
            journal.write(line + "\n")
    return len(entries)


def merge_requests(run_dir: Path) -> int:
    """Write ``requests.csv`` from the worker files, in order of the timestamp.

    Each worker writes its samples in the order they end, so a merge of the
    sorted files keeps the order.
    """
    parts = _parts(run_dir, "requests.csv")
    header = None
    files = [path.open() for path in parts]
    try:
        streams = []
        for handle in files:
            first = handle.readline()
            header = header or first
            streams.append(line for line in handle if line.strip())
        count = 0
        with (run_dir / "requests.csv").open("w") as out:
            out.write(header or "timestamp,type,name,response_time_ms,ok\n")
            for line in heapq.merge(*streams, key=lambda text: float(text.split(",", 1)[0])):
                out.write(line if line.endswith("\n") else line + "\n")
                count += 1
    finally:
        for handle in files:
            handle.close()
    return count


def merge_generator_cpu(run_dir: Path, period_s: int) -> list[float]:
    """Write ``generator_cpu.csv`` with the busiest Locust process of each period.

    One process saturates at one core whatever the others do, so the
    process column holds the highest CPU of any worker in each period, and
    the host column the highest host CPU. Return the process column.
    """
    periods: dict[int, list[float]] = {}
    for path in _parts(run_dir, "generator_cpu.csv"):
        with path.open() as handle:
            for row in csv.DictReader(handle):
                bucket = int(float(row["timestamp"])) // period_s * period_s
                process = float(row["process_cpu_percent"])
                host = float(row["host_cpu_percent"])
                old = periods.get(bucket)
                periods[bucket] = (
                    [process, host] if old is None else [max(old[0], process), max(old[1], host)]
                )
    with (run_dir / "generator_cpu.csv").open("w") as out:
        out.write("timestamp,process_cpu_percent,host_cpu_percent\n")
        for bucket in sorted(periods):
            process, host = periods[bucket]
            out.write(f"{bucket},{process:.1f},{host:.1f}\n")
    return [periods[bucket][0] for bucket in sorted(periods)]


def merge_summary(run_dir: Path, workers: int, period_s: int, busiest: list[float]) -> dict:
    """Add the users, journeys and generator CPU of the worker parts to ``summary.json``."""
    path = run_dir / "summary.json"
    summary = json.loads(path.read_text())
    parts = [json.loads(p.read_text()) for p in _parts(run_dir, "worker.json")]
    users = dict(summary.get("users", {}))
    for key in ("started", "failed_to_start", "stopped"):
        users[key] = sum(part["users"][key] for part in parts)
    tally = JourneyTally()
    for part in parts:
        for name, counts in part["journeys"].items():
            target = tally.counts.setdefault(name, {"ok": 0, "failed": 0, "interrupted": 0})
            for result, count in counts.items():
                target[result] = target.get(result, 0) + count
        for key, count in part["journey_failures"].items():
            tally.failures[key] = tally.failures.get(key, 0) + count
        for key, count in part["side_effects"].items():
            tally.side_effects[key] = tally.side_effects.get(key, 0) + count
    summary.update(
        {
            "users": users,
            "journeys": tally.counts,
            "journey_failures": tally.failures,
            "actual_mix_percent": tally.actual_mix(),
            "side_effects": tally.side_effects,
            "generator_processes": workers,
            "generator_process_cpu_percent": {
                "samples": len(busiest),
                "interval_s": period_s,
                "mean": round(sum(busiest) / len(busiest), 1) if busiest else None,
                "max": max(busiest, default=None),
                "of": "the busiest Locust worker process in each period",
                "workers": [part["generator_process_cpu_percent"] for part in parts],
            },
        }
    )
    path.write_text(json.dumps(summary, indent=2) + "\n")
    return summary


def wait_for_worker_parts(
    run_dir: Path,
    workers: int,
    timeout_s: float,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """Wait until every worker has written its summary part; return how many did.

    The master waits for its workers when it ends a run. When it loses them
    instead (a missed heartbeat), it exits at once, and each worker writes
    its part only after it has stopped its users, which takes up to the stop
    timeout: 54 s in fd807a0-fsceil-hpa-ceiling-u1200-r1.
    """
    deadline = clock() + timeout_s
    while True:
        found = len(_parts(run_dir, "worker.json"))
        if found >= workers or clock() >= deadline:
            return found
        sleep(1.0)


def merge_worker_records(run_dir: Path, workers: int, period_s: int) -> dict:
    """Write the records of a one-process run from the worker parts.

    The merged journal and request files replace the worker copies; the
    worker CPU files and summary parts stay as evidence. Return what the
    merge found, for the manifest.
    """
    found = len(_parts(run_dir, "worker.json"))
    if found != workers:
        raise ValueError(
            f"{found} of {workers} Locust workers wrote their summary part. "
            "See locust.log: a worker that did not quit cleanly lost its counts."
        )
    journeys = merge_journal(run_dir)
    requests = merge_requests(run_dir)
    busiest = merge_generator_cpu(run_dir, period_s)
    merge_summary(run_dir, workers, period_s, busiest)
    for name in ("journeys.jsonl", "requests.csv"):
        for path in _parts(run_dir, name):
            path.unlink()
    return {"workers": workers, "journeys": journeys, "requests": requests}
