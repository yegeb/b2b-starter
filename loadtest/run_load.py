#!/usr/bin/env python3
"""Run one Locust measurement or calibration and record its parameters.

The script composes the run ID, writes manifest.json, and runs Locust
headless with CSV output and full CSV history in ``<out-dir>/<run-id>/``.
Locust adds journeys.jsonl and summary.json to the same directory.

Examples:
    # Calibration: one user per journey, each journey once.
    python3 loadtest/run_load.py calibration --host http://localhost:26500 \\
        --fixtures ~/load/fixtures-b1.json --revision 3a14382 --out-dir ~/load/runs

    # Measured run: ramp, 2 min warm-up, 5 min measurement, 2 min cooldown.
    python3 loadtest/run_load.py hpa --users 25 --repeat 1 --host https://shop.example \\
        --fixtures ~/load/fixtures-b2.json --revision 3a14382 --out-dir ~/load/runs
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load.plan import DEFAULT_MIX, PlanError, StagedProfile, parse_mix, run_id  # noqa: E402

CALIBRATION_USERS = 4
ASYNC_TRIGGERS = ("paused", "active", "absent")


def git_revision() -> str | None:
    try:
        return subprocess.run(
            ["git", "-C", str(HERE), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def locust_version() -> str:
    from importlib.metadata import PackageNotFoundError, version

    try:
        return version("locust")
    except PackageNotFoundError:
        return "not installed"


def parse_args(argv: list[str] | None):
    """Parse and check the arguments without side effects.

    Return the arguments, the fixtures, the user count, the run ID and the
    staged profile (None for calibration).
    """
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("mode", choices=["calibration", "smoke", "fixed", "hpa"])
    parser.add_argument(
        "--host", required=True, help="storefront base URL (one hostname: the shop URL)"
    )
    parser.add_argument("--api-url", help="Medusa base URL when it differs from --host")
    parser.add_argument("--fixtures", required=True, type=Path, help="file from seed_fixtures.py")
    parser.add_argument("--revision", required=True, help="application revision under test")
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--users", type=int, default=CALIBRATION_USERS)
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--spawn-rate", type=float, default=2.0, help="users started per second")
    parser.add_argument("--warmup", type=int, default=120, help="seconds")
    parser.add_argument("--measure", type=int, default=300, help="seconds")
    parser.add_argument("--cooldown", type=int, default=120, help="seconds")
    parser.add_argument("--iterations", type=int, default=1, help="journeys per calibration user")
    parser.add_argument("--seed", type=int, default=48)
    parser.add_argument("--mix", default=DEFAULT_MIX)
    parser.add_argument("--wait-min", type=float, default=1.0, help="think time, seconds")
    parser.add_argument("--wait-max", type=float, default=3.0, help="think time, seconds")
    parser.add_argument(
        "--stop-timeout",
        type=int,
        default=60,
        help="seconds that a stopping user gets to finish its journey",
    )
    parser.add_argument(
        "--async-triggers",
        required=True,
        choices=ASYNC_TRIGGERS,
        help="state of the notification and quote document function triggers during the run: "
        "paused (P2), active, or absent (no functions, as in the local stack)",
    )
    parser.add_argument(
        "--insecure-tls",
        action="store_true",
        help="skip TLS certificate checks, only for a local stack with a self-signed certificate",
    )
    args = parser.parse_args(argv)

    fixtures = json.loads(args.fixtures.read_text())
    calibration = args.mode == "calibration"
    users = CALIBRATION_USERS if calibration else args.users
    try:
        rid = run_id(args.revision, fixtures["batch"], args.mode, users, args.repeat)
        parse_mix(args.mix)
        profile = None
        if not calibration:
            profile = StagedProfile(
                users, args.spawn_rate, args.warmup, args.measure, args.cooldown
            )
    except PlanError as error:
        parser.error(str(error))
    if users > len(fixtures["slots"]):
        parser.error(f"{users} users need {users} slots. The batch has {len(fixtures['slots'])}.")
    if args.wait_min < 0 or args.wait_max < args.wait_min:
        parser.error("Use 0 <= --wait-min <= --wait-max.")
    if args.stop_timeout < 0:
        parser.error("--stop-timeout cannot be negative.")
    if args.mode in ("fixed", "hpa") and args.async_triggers == "active":
        parser.error(
            "P2 runs measure the synchronous API. Pause the notification and quote document "
            "function triggers and pass --async-triggers paused (see loadtest/README.md)."
        )
    if (args.out_dir / rid).exists():
        parser.error(f"{args.out_dir / rid} exists. Use a new repeat number or fixture batch.")
    return args, fixtures, users, rid, profile


def locust_env(args, users: int, run_dir: Path, inherited) -> dict[str, str]:
    """The environment of the Locust process.

    It starts from the caller's environment without its LOAD_* variables, so
    an inherited value cannot override what the arguments and the manifest
    say.
    """
    calibration = args.mode == "calibration"
    env = {
        **{key: value for key, value in inherited.items() if not key.startswith("LOAD_")},
        "LOAD_FIXTURES": str(args.fixtures.resolve()),
        "LOAD_OUT_DIR": str(run_dir.resolve()),
        "LOAD_MODE": "calibration" if calibration else "mix",
        "LOAD_MIX": args.mix,
        "LOAD_SEED": str(args.seed),
        "LOAD_WAIT_MIN": str(args.wait_min),
        "LOAD_WAIT_MAX": str(args.wait_max),
        "LOAD_ITERATIONS": str(args.iterations),
        "LOAD_USERS": str(users),
    }
    if args.insecure_tls:
        env["LOAD_INSECURE_TLS"] = "1"
    if args.api_url:
        env["LOAD_API_URL"] = args.api_url
    return env


def main(argv: list[str] | None = None) -> int:
    args, fixtures, users, rid, profile = parse_args(argv)
    calibration = args.mode == "calibration"
    run_dir = args.out_dir / rid
    run_dir.mkdir(parents=True)

    env = locust_env(args, users, run_dir, os.environ)
    command = [
        sys.executable,
        "-m",
        "locust",
        "-f",
        str(HERE / "locustfile.py"),
        "--headless",
        "--host",
        args.host,
        "--csv",
        str(run_dir / "locust"),
        "--csv-full-history",
        "--html",
        str(run_dir / "report.html"),
        "--logfile",
        str(run_dir / "locust.log"),
        "--loglevel",
        "INFO",
        # Let a stopping user finish its journey, so the journal records
        # every order that the run creates.
        "--stop-timeout",
        str(args.stop_timeout),
    ]
    if calibration:
        # Each user stops after its journeys and the last one ends the run.
        # The run time is only a limit for a journey that hangs.
        command += ["--users", str(users), "--spawn-rate", str(users), "--run-time", "10m"]
    else:
        env.update(
            {
                "LOAD_PROFILE": "staged",
                "LOAD_SPAWN_RATE": str(args.spawn_rate),
                "LOAD_WARMUP_S": str(args.warmup),
                "LOAD_MEASURE_S": str(args.measure),
                "LOAD_COOLDOWN_S": str(args.cooldown),
            }
        )

    manifest = {
        "run_id": rid,
        "mode": args.mode,
        "application_revision": args.revision,
        "loadtest_revision": git_revision(),
        "fixture_batch": fixtures["batch"],
        "fixture_created_at": fixtures.get("created_at"),
        "host": args.host,
        "api_url": args.api_url or args.host,
        "users": users,
        "repeat": args.repeat,
        "spawn_rate": None if calibration else args.spawn_rate,
        "phases_s": profile.phases() if profile else None,
        "iterations_per_user": args.iterations if calibration else None,
        "seed": args.seed,
        "mix": parse_mix(args.mix),
        "think_time_s": [args.wait_min, args.wait_max],
        "stop_timeout_s": args.stop_timeout,
        "async_triggers": args.async_triggers,
        "tls_verified": not args.insecure_tls,
        "locust": locust_version(),
        "python": platform.python_version(),
        "generator_platform": platform.platform(),
        "generator_cpus": os.cpu_count(),
        "csv_stats_interval_s": 1,
        "started_utc": datetime.now(UTC).isoformat(timespec="seconds"),
    }
    manifest_path = run_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Run {rid}: writing {run_dir}", flush=True)

    status = subprocess.run(command, env=env).returncode

    manifest["finished_utc"] = datetime.now(UTC).isoformat(timespec="seconds")
    manifest["locust_exit_code"] = status
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Run {rid}: Locust exited with {status}", flush=True)
    return status


if __name__ == "__main__":
    sys.exit(main())
