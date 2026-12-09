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

    # Measured run with four fixed API replicas.
    python3 loadtest/run_load.py fixed --api-replicas 4 --users 25 --repeat 1 \\
        --host https://shop.example --fixtures ~/load/fixtures-b2.json --revision 3a14382 \\
        --out-dir ~/load/runs

    # A scenario of the catalogue (loadtest/SCENARIOS.md) at a measured capacity.
    python3 loadtest/run_load.py hpa --scenario soak --capacity 240 --repeat 1 \
        --async-triggers paused --sample-cluster --host https://shop.example \
        --fixtures ~/load/fixtures-b3.json --revision 3a14382 --out-dir ~/load/runs

A run past about 600 realistic users needs more than the one CPU core of one
Locust process: --processes N runs a Locust master and N local worker
processes, and the script merges their records after the run
(b2b_load/workers.py).

Before a fixed or hpa run, the script checks that the cluster runs that API
scaling mode at its start state (b2b_load/preflight.py). It starts no load
and creates no run directory when the check fails.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import subprocess
import sys
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load import scenarios  # noqa: E402
from b2b_load.plan import (  # noqa: E402
    DEFAULT_MIX,
    PlanError,
    SegmentProfile,
    StagedProfile,
    parse_mix,
    run_id,
)
from b2b_load.preflight import (  # noqa: E402
    AUTOSCALER_STATUS,
    FIXED_REPLICAS,
    PREFLIGHT_MODES,
    PreflightError,
    only_transient,
    preflight,
)
from b2b_load.workers import (  # noqa: E402
    merge_worker_records,
    slots_needed,
    wait_for_worker_parts,
)
from sample_cluster import kubectl_json  # noqa: E402

CALIBRATION_USERS = 4
# The sampling period of generator_cpu.csv in the locustfile.
CPU_SAMPLE_S = 5
ASYNC_TRIGGERS = ("paused", "active", "absent")

# The options that a scenario sets. A scenario run refuses them.
SCENARIO_OPTIONS = {
    "users": None,
    "spawn_rate": 2.0,
    "warmup": 120,
    "measure": 300,
    "cooldown": 120,
    "mix": DEFAULT_MIX,
    "wait_min": 1.0,
    "wait_max": 3.0,
}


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


METADATA_MACHINE_TYPE = "http://169.254.169.254/computeMetadata/v1/instance/machine-type"


def generator_machine_type(timeout: float = 1.0) -> str | None:
    """The machine type of the generator VM from the Compute Engine metadata server.

    The metadata server needs no credentials. Outside Compute Engine, as on
    a workstation, it does not answer and the type is None.
    """
    request = urllib.request.Request(METADATA_MACHINE_TYPE, headers={"Metadata-Flavor": "Google"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            # projects/<number>/machineTypes/<type>
            return response.read().decode().rsplit("/", 1)[-1] or None
    except (OSError, ValueError):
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
    profile (None for calibration): a staged profile, or the profile of the
    scenario.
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
    parser.add_argument("--users", type=int)
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--spawn-rate", type=float, help="users started per second (default 2)")
    parser.add_argument("--warmup", type=int, help="seconds (default 120)")
    parser.add_argument("--measure", type=int, help="seconds (default 300)")
    parser.add_argument("--cooldown", type=int, help="seconds (default 120)")
    parser.add_argument("--iterations", type=int, default=1, help="journeys per calibration user")
    parser.add_argument("--seed", type=int, default=48)
    parser.add_argument(
        "--processes",
        type=int,
        default=1,
        help="Locust worker processes on this machine (default 1: one local process). "
        "One process uses one CPU core; use one for each core of the generator when "
        "its process CPU nears 70 %% of a core.",
    )
    parser.add_argument("--mix", help=f"journey weights (default {DEFAULT_MIX})")
    parser.add_argument("--wait-min", type=float, help="think time, seconds (default 1)")
    parser.add_argument("--wait-max", type=float, help="think time, seconds (default 3)")
    parser.add_argument(
        "--scenario",
        choices=list(scenarios.CATALOGUE),
        help="fixed and hpa modes: run a scenario of the catalogue (loadtest/SCENARIOS.md), "
        "which sets the profile, the mix and the think time",
    )
    parser.add_argument(
        "--capacity",
        type=int,
        help="with --scenario: the capacity in realistic users from the capacity scenario "
        f"(default: the estimate of {scenarios.CAPACITY_ESTIMATE})",
    )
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
        "--api-replicas",
        type=int,
        choices=FIXED_REPLICAS,
        help="fixed mode only, required: the API replica count that the fixed release runs "
        f"(B2B_API_REPLICAS of deploy-release.sh, {FIXED_REPLICAS[0]} to "
        f"{FIXED_REPLICAS[-1]}). The preflight refuses another count.",
        metavar="N",
    )
    parser.add_argument(
        "--skip-credentials",
        action="store_true",
        help="fixed and hpa modes: use the current kubectl context instead of getting the "
        "cluster credentials with gcloud before the preflight",
    )
    parser.add_argument(
        "--sample-cluster",
        action="store_true",
        help="run sample_cluster.py beside Locust for the P6 telemetry export",
    )
    parser.add_argument(
        "--sample-data",
        action="store_true",
        help="run sample_data.py beside Locust: PostgreSQL and Redis through IAP SSH (P8)",
    )
    parser.add_argument(
        "--telemetry-targets",
        type=Path,
        default=HERE / "telemetry_targets.json",
        help="cluster namespace, Deployments and HPA that the preflight and --sample-cluster read",
    )
    parser.add_argument(
        "--insecure-tls",
        action="store_true",
        help="skip TLS certificate checks, only for a local stack with a self-signed certificate",
    )
    args = parser.parse_args(argv)

    fixtures = json.loads(args.fixtures.read_text())
    calibration = args.mode == "calibration"
    scenario = None
    if args.scenario:
        if args.mode not in PREFLIGHT_MODES:
            parser.error("--scenario is only for fixed and hpa runs.")
        given = [
            "--" + name.replace("_", "-")
            for name in SCENARIO_OPTIONS
            if getattr(args, name) is not None
        ]
        if given:
            parser.error(f"--scenario sets {', '.join(given)}. Leave them out.")
        scenario = scenarios.get(args.scenario)
        if args.mode not in scenario.modes:
            parser.error(
                f"The {scenario.name} scenario runs only in {' or '.join(scenario.modes)} mode."
            )
        if scenario.needs_cluster_samples and not args.sample_cluster:
            parser.error(
                f"The {scenario.name} scenario reads the cluster samples. Pass --sample-cluster."
            )
        args.mix = scenario.mix
        args.wait_min, args.wait_max = scenario.wait
    elif args.capacity is not None:
        parser.error("--capacity is only for --scenario runs.")
    for name, default in SCENARIO_OPTIONS.items():
        if getattr(args, name) is None:
            setattr(args, name, default)
    if args.users is None:
        args.users = CALIBRATION_USERS
    capacity = args.capacity or scenarios.CAPACITY_ESTIMATE
    try:
        parse_mix(args.mix)
        profile = None
        if scenario is not None:
            profile = scenario.build(capacity)
            users = profile.users
            args.spawn_rate = None
        else:
            users = CALIBRATION_USERS if calibration else args.users
            if not calibration:
                profile = StagedProfile(
                    users, args.spawn_rate, args.warmup, args.measure, args.cooldown
                )
        rid = run_id(args.revision, fixtures["batch"], args.mode, users, args.repeat, args.scenario)
    except PlanError as error:
        parser.error(str(error))
    args.capacity = capacity if scenario else None
    if args.processes < 1:
        parser.error("--processes must be at least 1.")
    if calibration and args.processes != 1:
        parser.error("A calibration run stops when its users finish, so it runs one process.")
    needed = slots_needed(users, args.processes)
    if needed > len(fixtures["slots"]):
        parser.error(
            f"{users} users over {args.processes} processes need {needed} slots. "
            f"The batch has {len(fixtures['slots'])}."
        )
    if args.wait_min < 0 or args.wait_max < args.wait_min:
        parser.error("Use 0 <= --wait-min <= --wait-max.")
    if args.stop_timeout < 0:
        parser.error("--stop-timeout cannot be negative.")
    if scenario is not None:
        if args.async_triggers != scenario.async_triggers:
            parser.error(
                f"The {scenario.name} scenario runs with the function triggers "
                f"{scenario.async_triggers}. Set them so and pass --async-triggers "
                f"{scenario.async_triggers}."
            )
        if scenario.stock_units and fixtures.get("stock", {}).get("initial_stock") != (
            scenario.stock_units
        ):
            parser.error(
                f"The {scenario.name} scenario needs a batch seeded with --stock-units "
                f"{scenario.stock_units}."
            )
    elif args.mode in ("fixed", "hpa") and args.async_triggers == "active":
        parser.error(
            "P2 runs measure the synchronous API. Pause the notification and quote document "
            "function triggers and pass --async-triggers paused (see loadtest/README.md)."
        )
    if args.mode == "fixed" and args.api_replicas is None:
        parser.error(
            "A fixed run needs --api-replicas, the replica count of the fixed release "
            f"({FIXED_REPLICAS[0]} to {FIXED_REPLICAS[-1]}): 4 for the main P2 arm, "
            "up to 20 for the trial-maximum profile."
        )
    if args.mode != "fixed" and args.api_replicas is not None:
        parser.error("--api-replicas is only for fixed runs. The HPA sets the count of hpa runs.")
    if args.skip_credentials and args.mode not in PREFLIGHT_MODES:
        parser.error("--skip-credentials is only for fixed and hpa runs, which check the cluster.")
    if (args.out_dir / rid).exists():
        parser.error(f"{args.out_dir / rid} exists. Use a new repeat number or fixture batch.")
    return args, fixtures, users, rid, profile


def warm_start(args) -> bool:
    """A scenario that does not measure the reaction from the baseline starts warm."""
    return (
        bool(args.scenario) and args.mode == "hpa" and not scenarios.get(args.scenario).cold_start
    )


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
        "LOAD_PROCESSES": str(args.processes),
    }
    if args.insecure_tls:
        env["LOAD_INSECURE_TLS"] = "1"
    if args.api_url:
        env["LOAD_API_URL"] = args.api_url
    return env


KUBECTL_TIMEOUT_S = 60


def cluster_credentials(cluster: dict, project: str) -> str | None:
    """Get the kubectl credentials of the cluster like infra/scripts/lib.sh.

    The DNS endpoint needs no network path to the control plane, only IAM.
    Return None, or the reason when gcloud fails.
    """
    command = [
        "gcloud",
        "container",
        "clusters",
        "get-credentials",
        cluster["name"],
        f"--zone={cluster['location']}",
        f"--project={project}",
        "--dns-endpoint",
    ]
    try:
        done = subprocess.run(
            command, capture_output=True, text=True, timeout=KUBECTL_TIMEOUT_S, check=False
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"gcloud failed: {type(error).__name__}"
    if done.returncode != 0:
        lines = done.stderr.strip().splitlines()
        return f"gcloud failed: {lines[-1][:300] if lines else done.returncode}"
    return None


def current_context() -> str | None:
    try:
        done = subprocess.run(
            ["kubectl", "config", "current-context"],
            capture_output=True,
            text=True,
            timeout=KUBECTL_TIMEOUT_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if done.returncode != 0:
        return None
    return done.stdout.strip() or None


# The longest wait for a scale-in to end before a run: the grace period of
# an API pod, 90 s (infra/kubernetes/api.yaml), and a margin.
TERMINATING_WAIT_S = 120


def check_cluster(args) -> tuple[dict | None, str | None]:
    """Run the scaling mode preflight of a fixed or hpa run.

    Return the record for the manifest, and the reason when the run must
    not start: the cluster cannot be read or differs from the start state
    of the mode. The kubectl requests only read.
    """
    targets = json.loads(args.telemetry_targets.read_text())
    cluster = targets["cluster"]
    if not args.skip_credentials:
        error = cluster_credentials(cluster, targets["project"])
        if error:
            return None, f"the cluster credentials are not available ({error})"
    # The node pool minimum is part of the baseline (#341). Without the
    # autoscaler status the preflight expects the baseline nodes alone.
    namespace, name = AUTOSCALER_STATUS
    autoscaler_status, _ = kubectl_json(
        ["get", "configmap", name, "-n", namespace, "-o", "json"], KUBECTL_TIMEOUT_S
    )
    deadline = time.monotonic() + TERMINATING_WAIT_S
    while True:
        objects, error = kubectl_json(
            ["get", "nodes,hpa,deployments", "-n", cluster["namespace"], "-o", "json"],
            KUBECTL_TIMEOUT_S,
        )
        if error:
            return None, f"kubectl cannot read the cluster ({error})"
        try:
            record = preflight(
                objects,
                args.mode,
                args.api_replicas,
                cluster["namespace"],
                targets["deployments"]["api"],
                targets["hpa"],
                warm_start(args),
                autoscaler_status,
            )
        except PreflightError as error:
            return None, f"the cluster answer is not usable ({error})"
        # A pod that the HPA removed keeps serving through its preStop delay
        # and grace period (#333), and the Deployment counts it until then:
        # wait for the scale-in to end instead of refusing the run.
        if not only_transient(record["differences"]) or time.monotonic() >= deadline:
            break
        time.sleep(5)
    record["context"] = current_context()
    record["credentials"] = "current context" if args.skip_credentials else "gcloud dns endpoint"
    record["checked_utc"] = datetime.now(UTC).isoformat(timespec="seconds")
    if not record["passed"]:
        listed = "\n".join(f"  - {item}" for item in record["differences"])
        return record, f"the cluster is not at the start state of the {args.mode} mode:\n{listed}"
    return record, None


SAMPLER_START_TIMEOUT_S = 60


def start_sampler(args, run_dir: Path) -> tuple[subprocess.Popen | None, str | None]:
    """Start the cluster sampler and wait for its first sample.

    The cluster API keeps no history, so the sampler must run during the
    whole Locust run. Return the sampler process, or None and the reason
    when the sampler cannot read the cluster.

    A sample with errors is not yet a refusal: the metrics API is away for
    about a minute while the cluster autoscaler moves metrics-server, and a
    rehearsal run of 6 December started no load on that (#69). The run
    starts on the first sample without errors within SAMPLER_START_TIMEOUT_S,
    and is refused with the errors of the last sample otherwise.
    """
    samples = run_dir / "cluster_samples.jsonl"
    with (run_dir / "cluster_sampler.log").open("w") as log:
        process = subprocess.Popen(
            [
                sys.executable,
                str(HERE / "sample_cluster.py"),
                "--out",
                str(samples),
                "--targets",
                str(args.telemetry_targets),
                # This script starts the data sampler itself (--sample-data).
                "--no-data-samples",
            ],
            stdout=log,
            stderr=subprocess.STDOUT,
        )
    deadline = time.monotonic() + SAMPLER_START_TIMEOUT_S
    last_errors = None
    while time.monotonic() < deadline and process.poll() is None:
        for record in read_records(samples):
            if record.get("kind") == "sample":
                if not record.get("errors"):
                    return process, None
                last_errors = record["errors"]
        time.sleep(0.5)
    stop_sampler(process)
    if last_errors is not None:
        return (
            None,
            f"no sample without errors in {SAMPLER_START_TIMEOUT_S} s, the last: {last_errors}",
        )
    return None, "the sampler wrote no sample (see cluster_sampler.log)"


DATA_SAMPLER_START_TIMEOUT_S = 120


def start_data_sampler(args, run_dir: Path) -> tuple[subprocess.Popen | None, str | None]:
    """Start the PostgreSQL and Redis sampler and wait for a sample of each VM.

    An IAP SSH session takes several seconds to open, so the wait is
    longer than for the cluster sampler.
    """
    samples = run_dir / "data_samples.jsonl"
    with (run_dir / "data_sampler.log").open("w") as log:
        process = subprocess.Popen(
            [
                sys.executable,
                str(HERE / "sample_data.py"),
                "--out",
                str(samples),
                "--targets",
                str(args.telemetry_targets),
            ],
            stdout=log,
            stderr=subprocess.STDOUT,
        )
    deadline = time.monotonic() + DATA_SAMPLER_START_TIMEOUT_S
    while time.monotonic() < deadline and process.poll() is None:
        records = [r for r in read_records(samples) if r.get("kind") == "sample"]
        errors = [r for r in records if r.get("error")]
        if errors:
            stop_sampler(process)
            first = errors[0]
            return None, f"the first data sample failed: {first['source']}: {first['error']}"
        if {r["source"] for r in records} >= {"postgres", "redis"}:
            return process, None
        time.sleep(0.5)
    stop_sampler(process)
    return None, "the data sampler wrote no sample of each VM (see data_sampler.log)"


def data_sampler_outcome(process: subprocess.Popen, run_dir: Path) -> dict:
    """Stop the data sampler and summarize its run for the manifest."""
    stopped_early = process.poll() is not None
    exit_code = stop_sampler(process)
    records = read_records(run_dir / "data_samples.jsonl")
    samples = [r for r in records if r.get("kind") == "sample"]
    sessions = [r for r in records if r.get("kind") == "session"]
    outcome = {
        "exit_code": exit_code,
        "stopped_before_locust_ended": stopped_early,
        "samples": len(samples),
        "samples_with_errors": sum(1 for r in samples if r.get("error")),
        "dropped_sessions": len(sessions),
        "warning": None,
    }
    if stopped_early or exit_code != 0 or outcome["samples_with_errors"] or sessions:
        outcome["warning"] = (
            f"the data sampler had {outcome['samples_with_errors']} failed samples and "
            f"{len(sessions)} dropped sessions (exit code {exit_code}). The PostgreSQL and "
            "Redis series have gaps there. See data_samples.jsonl and data_sampler.log."
        )
    return outcome


def read_records(path: Path) -> list[dict]:
    """The complete JSON lines of a file that another process appends to."""
    if not path.exists():
        return []
    records = []
    for line in path.read_text().splitlines():
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            break
    return records


def stop_sampler(process: subprocess.Popen) -> int:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
    return process.returncode


def sampler_outcome(process: subprocess.Popen, run_dir: Path) -> dict:
    """Stop the sampler and summarize its run for the manifest.

    The summary says when the sampler stopped before Locust ended or exited
    with an error, and how many samples had a failed source.
    """
    stopped_early = process.poll() is not None
    exit_code = stop_sampler(process)
    samples = [
        r for r in read_records(run_dir / "cluster_samples.jsonl") if r.get("kind") == "sample"
    ]
    outcome = {
        "exit_code": exit_code,
        "stopped_before_locust_ended": stopped_early,
        "samples": len(samples),
        "samples_with_errors": sum(1 for r in samples if r.get("errors")),
        "last_sample_utc": samples[-1]["utc"] if samples else None,
        "warning": None,
    }
    if stopped_early or exit_code != 0:
        outcome["warning"] = (
            f"the cluster sampler stopped before Locust ended (exit code {exit_code}, last sample "
            f"{outcome['last_sample_utc']}). The cluster series have gaps after it. "
            "See cluster_sampler.log."
        )
    elif outcome["samples_with_errors"]:
        outcome["warning"] = (
            f"{outcome['samples_with_errors']} of {len(samples)} cluster samples had a failed "
            "source. See cluster_samples.jsonl."
        )
    return outcome


def scenario_record(args, profile) -> dict | None:
    """The scenario of the run for the manifest and the evaluator."""
    if not args.scenario:
        return None
    scenario = scenarios.get(args.scenario)
    return {
        "name": scenario.name,
        "capacity_users": args.capacity,
        "checks": list(scenario.checks),
        "step_limits": scenario.step_limits,
        "stock_units": scenario.stock_units,
        "cold_start": scenario.cold_start,
        "judge_latency": scenario.judge_latency,
        "segments": profile.to_json() if isinstance(profile, SegmentProfile) else None,
    }


def main(argv: list[str] | None = None) -> int:
    args, fixtures, users, rid, profile = parse_args(argv)
    calibration = args.mode == "calibration"
    run_dir = args.out_dir / rid
    preflight_record = None
    if args.mode in PREFLIGHT_MODES:
        # Before the run directory, so that a refused run keeps its run ID free.
        preflight_record, error = check_cluster(args)
        if error:
            print(f"Run {rid}: no load started, because {error}", file=sys.stderr)
            return 2
        observed = preflight_record["observed"]
        print(
            f"Run {rid}: preflight passed: HPA "
            f"{'present' if observed['hpa'] else 'absent'}, "
            f"{observed['api']['ready_replicas']} API replicas ready, {observed['nodes']} nodes",
            flush=True,
        )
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
    if args.processes > 1:
        command += ["--processes", str(args.processes)]
    if calibration:
        # Each user stops after its journeys and the last one ends the run.
        # The run time is only a limit for a journey that hangs.
        command += ["--users", str(users), "--spawn-rate", str(users), "--run-time", "10m"]
    elif isinstance(profile, SegmentProfile):
        env.update(
            {
                "LOAD_PROFILE": "segments",
                "LOAD_SEGMENTS": json.dumps(profile.to_json()),
                "LOAD_STEP_LIMITS": scenarios.get(args.scenario).step_limits,
            }
        )
    else:
        env.update(
            {
                "LOAD_PROFILE": "staged",
                "LOAD_SPAWN_RATE": str(profile.spawn_rate),
                "LOAD_WARMUP_S": str(profile.warmup_s),
                "LOAD_MEASURE_S": str(profile.measure_s),
                "LOAD_COOLDOWN_S": str(profile.cooldown_s),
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
        "spawn_rate": profile.spawn_rate if isinstance(profile, StagedProfile) else None,
        "phases_s": profile.phases() if profile else None,
        "scenario": scenario_record(args, profile),
        "iterations_per_user": args.iterations if calibration else None,
        "seed": args.seed,
        "mix": parse_mix(args.mix),
        "think_time_s": [args.wait_min, args.wait_max],
        "stop_timeout_s": args.stop_timeout,
        "async_triggers": args.async_triggers,
        "api_replicas": args.api_replicas,
        "cluster_preflight": preflight_record,
        "tls_verified": not args.insecure_tls,
        "locust": locust_version(),
        "python": platform.python_version(),
        "generator_platform": platform.platform(),
        "generator_cpus": os.cpu_count(),
        "generator_processes": args.processes,
        "generator_machine_type": generator_machine_type(),
        "csv_stats_interval_s": 1,
        "cluster_sampler": (
            {"targets": str(args.telemetry_targets)} if args.sample_cluster else None
        ),
        "data_sampler": {"targets": str(args.telemetry_targets)} if args.sample_data else None,
        "started_utc": datetime.now(UTC).isoformat(timespec="seconds"),
    }
    manifest_path = run_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Run {rid}: writing {run_dir}", flush=True)

    sampler = None
    if args.sample_cluster:
        sampler, error = start_sampler(args, run_dir)
        if sampler is None:
            manifest["cluster_sampler"]["error"] = error
            manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
            print(f"Run {rid}: no load started, because {error}.", file=sys.stderr)
            return 2
    data_sampler = None
    if args.sample_data:
        data_sampler, error = start_data_sampler(args, run_dir)
        if data_sampler is None:
            if sampler is not None:
                stop_sampler(sampler)
            manifest["data_sampler"]["error"] = error
            manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
            print(f"Run {rid}: no load started, because {error}.", file=sys.stderr)
            return 2
    try:
        status = subprocess.run(command, env=env).returncode
    finally:
        if data_sampler is not None:
            manifest["data_sampler"].update(data_sampler_outcome(data_sampler, run_dir))
            if manifest["data_sampler"]["warning"]:
                print(f"Run {rid}: {manifest['data_sampler']['warning']}", file=sys.stderr)
        if sampler is not None:
            manifest["cluster_sampler"].update(sampler_outcome(sampler, run_dir))
            if manifest["cluster_sampler"]["warning"]:
                print(f"Run {rid}: {manifest['cluster_sampler']['warning']}", file=sys.stderr)

    if args.processes > 1:
        wait_for_worker_parts(run_dir, args.processes, args.stop_timeout + 30)
        try:
            manifest["worker_merge"] = merge_worker_records(run_dir, args.processes, CPU_SAMPLE_S)
        except (OSError, ValueError, KeyError) as error:
            manifest["worker_merge"] = {"error": str(error)}
            print(f"Run {rid}: the worker records did not merge: {error}", file=sys.stderr)
            status = status or 3
    manifest["finished_utc"] = datetime.now(UTC).isoformat(timespec="seconds")
    manifest["locust_exit_code"] = status
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Run {rid}: Locust exited with {status}", flush=True)
    return status


if __name__ == "__main__":
    sys.exit(main())
