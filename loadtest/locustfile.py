"""Locust entry point for the CMPE 48A B2B load tests (task P1).

Start runs with run_load.py, which sets the LOAD_* variables below and
records the run parameters. See loadtest/README.md.

Each virtual user claims one fixture slot and signs in its buyers, its
approver and one merchant. It then repeats journeys picked from the
journey mix with a seeded generator, and waits a think time between
journeys. Each journey also creates a Locust entry of type JOURNEY, so the
CSV files hold completed journeys next to the requests.

Variables:
    LOAD_FIXTURES    fixture file from seed_fixtures.py (required)
    LOAD_API_URL     Medusa base URL (default: the Locust host, for one
                     HTTPS hostname with path routing)
    LOAD_MODE        mix (default) or calibration
    LOAD_MIX         journey weights (default browse=50,cart=25,approval=15,quote=10)
    LOAD_SEED        seed of the journey and product choices (default 48)
    LOAD_WAIT_MIN, LOAD_WAIT_MAX
                     think time between journeys in seconds (default 1 and 3)
    LOAD_ITERATIONS  journeys per user in calibration mode (default 1)
    LOAD_OUT_DIR     directory of the journey journal and summary (required)
    LOAD_USERS       planned user count (required)
    LOAD_PROFILE     staged to use the ramp, warm-up, measure and cooldown
                     profile of LOAD_USERS, LOAD_SPAWN_RATE, LOAD_WARMUP_S,
                     LOAD_MEASURE_S and LOAD_COOLDOWN_S, or segments to use
                     the segmented profile of a scenario in LOAD_SEGMENTS
    LOAD_SEGMENTS    the segments of a segmented profile as JSON
    LOAD_STEP_LIMITS slo (default) or breaking: the limits that end the step
                     sequence of a segmented profile
    LOAD_INSECURE_TLS
                     1 to skip TLS certificate checks (default: check them)
    LOAD_PROCESSES   worker processes of a run with locust --processes N
                     (default 1: one local process). See b2b_load/workers.py.
"""

from __future__ import annotations

import functools
import heapq
import itertools
import json
import os
import statistics
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import gevent
import locust.runners
import psutil
from locust import FastHttpUser, LoadTestShape, argument_parser, between, events, task
from locust.exception import StopUser
from locust.runners import LocalRunner, MasterRunner, WorkerRunner

from b2b_load.http import Api, JourneyFailure
from b2b_load.journeys import Journeys, Outcome, Session
from b2b_load.plan import (
    DEFAULT_MIX,
    JourneyPicker,
    PlanError,
    SegmentProfile,
    StagedProfile,
    calibration_journey,
    data_random,
    parse_mix,
    slot_for,
)
from b2b_load.records import INTERRUPTED, JourneyTally, MeasureWindow, StepJudge
from b2b_load.slo import STEP_LIMITS
from b2b_load.workers import (
    MASTER_JUDGE_LAG_S,
    SAMPLES_MESSAGE,
    global_user_number,
    worker_path,
)


def _env(name: str, default: str | None = None) -> str:
    value = os.environ.get(name, default)
    if value is None or value == "":
        raise SystemExit(f"Set {name}. See loadtest/README.md.")
    return value


FIXTURES = json.loads(Path(_env("LOAD_FIXTURES")).read_text())
OUT_DIR = Path(_env("LOAD_OUT_DIR"))
MODE = _env("LOAD_MODE", "mix")
if MODE not in ("mix", "calibration"):
    raise SystemExit("LOAD_MODE must be mix or calibration.")
MIX = parse_mix(_env("LOAD_MIX", DEFAULT_MIX))
SEED = int(_env("LOAD_SEED", "48"))
WAIT_MIN = float(_env("LOAD_WAIT_MIN", "1"))
WAIT_MAX = float(_env("LOAD_WAIT_MAX", "3"))
ITERATIONS = int(_env("LOAD_ITERATIONS", "1"))
USERS = int(_env("LOAD_USERS"))
INSECURE_TLS = os.environ.get("LOAD_INSECURE_TLS") == "1"
PROCESSES = int(_env("LOAD_PROCESSES", "1"))
SIGN_IN_ATTEMPTS = 4

PROFILE = None
SEGMENTS = None
if os.environ.get("LOAD_PROFILE") == "staged":
    PROFILE = StagedProfile(
        users=USERS,
        spawn_rate=float(_env("LOAD_SPAWN_RATE", "2")),
        warmup_s=int(_env("LOAD_WARMUP_S", "120")),
        measure_s=int(_env("LOAD_MEASURE_S", "300")),
        cooldown_s=int(_env("LOAD_COOLDOWN_S", "120")),
    )
elif os.environ.get("LOAD_PROFILE") == "segments":
    SEGMENTS = SegmentProfile.from_json(json.loads(_env("LOAD_SEGMENTS")))
    STEP_LIMIT_NAME = _env("LOAD_STEP_LIMITS", "slo")
    if STEP_LIMIT_NAME not in STEP_LIMITS:
        raise SystemExit(f"LOAD_STEP_LIMITS must be one of {', '.join(STEP_LIMITS)}.")
    if SEGMENTS.users != USERS:
        raise SystemExit("LOAD_USERS must be the peak user count of LOAD_SEGMENTS.")

if PROCESSES > 1:
    # A Locust 2.47 worker handles each spawn message of the master with a
    # full argument parse for every option in the message
    # (WorkerRunner.handle_message calls argument_parser.default_args_dict()
    # in a comprehension). The master sends one such message a second while
    # the user count changes, so a worker spent about 0.6 s of CPU on each
    # and blocked its users meanwhile: 63 % of a core at 90 users in the
    # warm-up of fd807a0-fsceil-hpa-ceiling-u1200-r1, 75 % of it in this
    # parse. The defaults do not change during a run, so parse them once.
    argument_parser.default_args_dict = functools.cache(argument_parser.default_args_dict)
    # The master sets a worker missing after HEARTBEAT_LIVENESS seconds
    # without a heartbeat (3 by default) and stops the run when none is
    # left. A worker that spawns 20 users a second on the 2-vCPU generator
    # sends its heartbeats late: both workers went missing at 15:53:26Z in
    # the 1,800-user ramp of d7896c1-fsov-hpa-overload-u1800-r1 although
    # they still ran. A worker that really stops is still found in 30 s.
    locust.runners.HEARTBEAT_LIVENESS = 30

OUT_DIR.mkdir(parents=True, exist_ok=True)
# local: one process runs the users and the shape. master and worker: a run
# with locust --processes, where the master runs the shape and the step
# judge and each worker runs its share of the users (b2b_load/workers.py).
_role = "local"
_worker_index = 0
_user_numbers = itertools.count()
# The numbers of users that failed to start or stopped. Locust starts a
# new user in place of one that ended at its next spawn message, so a new
# number for each would pass the fixture slots: in the overload ramp of
# d7896c1-fsov-hpa-overload-u1800-r1 one worker reached user 1,815 of 1,805
# slots, and every user after it failed. The lowest free number is used first.
_free_numbers: list[int] = []
_active_users = 0
_users = {"planned": USERS, "started": 0, "failed_to_start": 0, "stopped": 0}
_tally = JourneyTally()
_started_at: datetime | None = None
_cpu_samples: list[float] = []
_samples_file = None
_window: MeasureWindow | None = None
_judge: StepJudge | None = None
# Request samples that a worker has not yet sent to the master.
_pending: list[tuple[float, str, str, float, bool]] = []
CPU_SAMPLE_S = 5
SEND_SAMPLES_S = 1.0


def _record(name: str) -> Path:
    """The path of a run record: a worker writes its own copy, merged after the run."""
    if _role == "worker":
        return worker_path(OUT_DIR, name, _worker_index)
    if _role == "master" and name == "generator_cpu.csv":
        # The merge writes generator_cpu.csv from the workers, which run the users.
        return OUT_DIR / "generator_cpu-master.csv"
    return OUT_DIR / name


def _utc(moment: datetime) -> str:
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


class B2BUser(FastHttpUser):
    wait_time = between(WAIT_MIN, WAIT_MAX)
    # Check the certificate of the deployed HTTPS entry point.
    insecure = INSECURE_TLS

    def on_start(self):
        self.started = False
        self.local_number = heapq.heappop(_free_numbers) if _free_numbers else next(_user_numbers)
        number = self.local_number
        if _role == "worker":
            number = global_user_number(number, _worker_index, PROCESSES)
        try:
            self.slot = slot_for(number, len(FIXTURES["slots"]))
        except PlanError:
            heapq.heappush(_free_numbers, self.local_number)
            raise
        self.done = 0
        api_url = os.environ.get("LOAD_API_URL") or self.host
        self.api = Api(self.client, self.host, api_url, FIXTURES["publishable_key"])
        self.picker = JourneyPicker(MIX, SEED, self.slot)
        fixture = FIXTURES["slots"][self.slot]
        merchant = FIXTURES["merchants"][self.slot % len(FIXTURES["merchants"])]
        try:
            session = Session(
                slot=self.slot,
                open_company_id=fixture["open"]["company_id"],
                open_buyer_email=fixture["open"]["buyer"]["email"],
                open_buyer_token=self._sign_in("customer", fixture["open"]["buyer"]),
                gated_company_id=fixture["gated"]["company_id"],
                gated_buyer_email=fixture["gated"]["buyer"]["email"],
                gated_buyer_token=self._sign_in("customer", fixture["gated"]["buyer"]),
                approver_token=self._sign_in("customer", fixture["gated"]["approver"]),
                merchant_token=self._sign_in("user", merchant),
            )
        except JourneyFailure:
            # Locust starts a new user in its place at the next spawn message
            # while the user count changes; a user that fails at a steady
            # count is not replaced. summary.json records each failure, and
            # the outcome check rejects the run.
            heapq.heappush(_free_numbers, self.local_number)
            _users["failed_to_start"] += 1
            _quit_finished_calibration(self.environment)
            raise StopUser() from None
        self.journeys = Journeys(self.api, FIXTURES, session, data_random(SEED, self.slot))
        self.started = True
        _users["started"] += 1
        global _active_users
        _active_users += 1

    def on_stop(self):
        global _active_users
        if not getattr(self, "started", False):
            return
        self.started = False
        heapq.heappush(_free_numbers, self.local_number)
        _active_users -= 1
        _users["stopped"] += 1
        _quit_finished_calibration(self.environment)

    def _sign_in(self, actor: str, account: dict) -> str:
        """Sign in with a bounded retry, for an API that is still scaling."""
        for attempt in range(SIGN_IN_ATTEMPTS):
            try:
                data = self.api.call(
                    "POST",
                    f"/auth/{actor}/emailpass",
                    body={"email": account["email"], "password": account["password"]},
                )
                return data["token"]
            except JourneyFailure:
                if attempt == SIGN_IN_ATTEMPTS - 1:
                    raise
                gevent.sleep(2**attempt)
        raise AssertionError("unreachable")

    @task
    def journey(self):
        if MODE == "calibration":
            if self.done >= ITERATIONS:
                raise StopUser()
            name = calibration_journey(self.slot)
        else:
            name = self.picker.pick()
        self.done += 1
        self._run(name)

    def _run(self, name: str):
        outcome = Outcome()
        started = time.perf_counter()
        start_utc = datetime.now(UTC)
        error: Exception | None = None
        interrupted = True
        try:
            getattr(self.journeys, name)(outcome)
            interrupted = False
        except JourneyFailure as failure:
            error = failure
            interrupted = False
        except Exception as unexpected:  # A defect in the journey code or an unexpected body.
            error = JourneyFailure("unexpected", f"{type(unexpected).__name__}: {unexpected}")
            interrupted = False
        finally:
            # Also runs when Locust kills the user after the stop timeout, so
            # the journal keeps the IDs of a journey that did not finish.
            elapsed_ms = (time.perf_counter() - started) * 1000
            _tally.add(name, outcome.ids, error, interrupted)
            _write_journal(
                {
                    "start_utc": _utc(start_utc),
                    "duration_ms": round(elapsed_ms, 1),
                    "slot": self.slot,
                    "journey": name,
                    "ok": error is None and not interrupted,
                    "error": INTERRUPTED if interrupted else (str(error) if error else None),
                    "ids": outcome.ids,
                }
            )
        self.environment.events.request.fire(
            request_type="JOURNEY",
            name=name,
            response_time=elapsed_ms,
            response_length=0,
            exception=error,
            context={},
        )


def _write_journal(entry: dict) -> None:
    with _record("journeys.jsonl").open("a") as journal:
        journal.write(json.dumps(entry) + "\n")


def _quit_finished_calibration(environment) -> None:
    """End a calibration run when every planned user has stopped."""
    finished = _users["stopped"] + _users["failed_to_start"]
    if MODE == "calibration" and _active_users == 0 and finished >= USERS:
        environment.runner.quit()


@events.init.add_listener
def _on_init(environment, **_kwargs):
    global _role
    runner = environment.runner
    if isinstance(runner, LocalRunner) and PROCESSES == 1:
        _role = "local"
    elif isinstance(runner, MasterRunner) and PROCESSES > 1 and MODE == "mix":
        _role = "master"
        runner.register_message(SAMPLES_MESSAGE, _on_samples)
    elif isinstance(runner, WorkerRunner) and PROCESSES > 1 and MODE == "mix":
        _role = "worker"
    else:
        # Slot numbers need the worker count, and the records are merged
        # after the run, so only run_load.py --processes starts workers.
        raise SystemExit(
            "Start Locust with run_load.py. Its --processes N runs N local workers; "
            "separate workers, other runners and calibration with workers are not supported."
        )


if PROFILE is not None:

    class StagedShape(LoadTestShape):
        """Ramp, warm up, measure and cool down (StagedProfile)."""

        def tick(self):
            return PROFILE.tick(self.get_run_time())

elif SEGMENTS is not None:

    class SegmentShape(LoadTestShape):
        """The segments of a scenario. A failed step ends the steps (StepJudge)."""

        def tick(self):
            if _judge is None:
                return SEGMENTS.tick(self.get_run_time())
            return _judge.tick(time.time())


@events.test_start.add_listener
def _on_test_start(environment, **_kwargs):
    global _started_at, _samples_file, _window, _judge, _worker_index
    _started_at = datetime.now(UTC)
    if _role == "worker":
        # The master sent the index before the first spawn message.
        _worker_index = environment.runner.worker_index
        if not 0 <= _worker_index < PROCESSES:
            raise SystemExit(f"Worker index {_worker_index} is outside 0 to {PROCESSES - 1}.")
        gevent.spawn(_send_samples, environment.runner)
    else:
        if PROFILE is not None:
            _window = MeasureWindow(PROFILE, _started_at.timestamp())
        if SEGMENTS is not None:
            lag = MASTER_JUDGE_LAG_S if _role == "master" else 0.0
            _judge = StepJudge(
                SEGMENTS, _started_at.timestamp(), STEP_LIMITS[STEP_LIMIT_NAME], lag_s=lag
            )
    if _role != "master":
        _samples_file = _record("requests.csv").open("w")
        _samples_file.write("timestamp,type,name,response_time_ms,ok\n")
    gevent.spawn(_sample_generator_cpu)


def _send_samples(runner):
    """Send the request samples of this worker to the master once a second."""
    global _pending
    while True:
        gevent.sleep(SEND_SAMPLES_S)
        if _pending:
            batch, _pending = _pending, []
            runner.send_message(SAMPLES_MESSAGE, batch)


def _on_samples(environment, msg, **_kwargs):
    """Feed the samples of a worker to the measure window and the step judge."""
    for now, request_type, name, response_time, ok in msg.data:
        if _window is not None:
            _window.add(now, request_type, name, response_time, ok)
        if _judge is not None:
            _judge.add(now, request_type, name, response_time, ok)


@events.request.add_listener
def _on_request(request_type, name, response_time, exception, **_kwargs):
    """Keep every request and journey sample.

    Locust's CSV history holds cumulative totals and percentiles over a
    sliding window of about ten seconds, so it cannot give the percentiles of
    one phase. requests.csv and the measure_stats of summary.json can.
    """
    if _samples_file is None or _started_at is None:
        return
    now = time.time()
    ok = exception is None
    _samples_file.write(f"{now:.3f},{request_type},{name},{response_time:.1f},{int(ok)}\n")
    if _role == "worker":
        _pending.append((now, request_type, name, response_time, ok))
        return
    if _window is not None:
        _window.add(now, request_type, name, response_time, ok)
    if _judge is not None:
        _judge.add(now, request_type, name, response_time, ok)


def _sample_generator_cpu():
    """Record the CPU use of this Locust process and of the generator host.

    A generator that runs near one full core can no longer keep the request
    rate, so the run then measures the generator instead of the system.
    """
    process = psutil.Process()
    process.cpu_percent()
    psutil.cpu_percent()
    with _record("generator_cpu.csv").open("w") as csv:
        csv.write("timestamp,process_cpu_percent,host_cpu_percent\n")
        while True:
            gevent.sleep(CPU_SAMPLE_S)
            sample = process.cpu_percent()
            _cpu_samples.append(sample)
            csv.write(f"{int(time.time())},{sample:.1f},{psutil.cpu_percent():.1f}\n")
            csv.flush()


def _generator_cpu() -> dict:
    return {
        "samples": len(_cpu_samples),
        "interval_s": CPU_SAMPLE_S,
        "mean": round(statistics.fmean(_cpu_samples), 1) if _cpu_samples else None,
        "max": max(_cpu_samples, default=None),
    }


@events.quitting.add_listener
def _on_quitting(environment, **_kwargs):
    if _samples_file is not None:
        _samples_file.close()
    if _role == "worker":
        # run_load.py adds these counts to the summary of the master.
        part = {
            "worker_index": _worker_index,
            "users": _users,
            "journeys": _tally.counts,
            "journey_failures": _tally.failures,
            "side_effects": _tally.side_effects,
            "generator_process_cpu_percent": _generator_cpu(),
        }
        _record("worker.json").write_text(json.dumps(part, indent=2) + "\n")
        return
    started = _started_at or datetime.now(UTC)
    summary = {
        "fixture_batch": FIXTURES["batch"],
        "mode": MODE,
        "seed": SEED,
        "mix_weights": MIX,
        "wait_s": [WAIT_MIN, WAIT_MAX],
        "test_start_utc": _utc(started),
        "test_stop_utc": _utc(datetime.now(UTC)),
        "users": _users,
        "journeys": _tally.counts,
        "journey_failures": _tally.failures,
        "actual_mix_percent": _tally.actual_mix(),
        "side_effects": _tally.side_effects,
        "generator_process_cpu_percent": _generator_cpu(),
    }
    if _window is not None:
        summary["measure_stats"] = _window.stats()
    if PROFILE is not None:
        summary["phases_utc"] = [
            {
                "phase": phase,
                "start": _utc(started + timedelta(seconds=start)),
                "end": _utc(started + timedelta(seconds=end)),
            }
            for phase, start, end in PROFILE.phases()
        ]
    if SEGMENTS is not None:
        stopped_at = _judge.stopped_at if _judge else None
        summary["phases_utc"] = [
            {
                "phase": part["name"],
                "start": _utc(started + timedelta(seconds=part["start"])),
                "end": _utc(started + timedelta(seconds=part["end"])),
                "measured_start": _utc(started + timedelta(seconds=part["measured_start"])),
                "measured": part["measured"],
                "step": part["step"],
                "users": part["users"],
            }
            for part in SEGMENTS.timeline(stopped_at)
        ]
        summary["steps"] = _judge.results if _judge else []
        summary["stopped_at_step"] = stopped_at
        # The steps after a failed step never run, so their users are not planned.
        summary["users"] = {**_users, "planned": SEGMENTS.peak_users(stopped_at)}
    (OUT_DIR / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
