"""Tests of the pass criteria (b2b_load/slo.py) and evaluate_run.py.

Each test writes a small run directory with the files of a real run:
manifest.json, summary.json, requests.csv, locust_failures.csv and the
outputs of the checks.
"""

import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import UTC, datetime
from io import StringIO
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import evaluate_run  # noqa: E402
from b2b_load.slo import (  # noqa: E402
    FAIL,
    INCOMPLETE,
    INFO,
    PASS,
    Sample,
    Thresholds,
    drift_criteria,  # noqa: E402
    evaluate,
    failure_kind,
    judge_window,
    request_class,
)

T0 = 1_796_479_000.0


def utc(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def staged_phases(start=T0):
    return [
        {"phase": "ramp", "start": utc(start), "end": utc(start + 10)},
        {"phase": "warmup", "start": utc(start + 10), "end": utc(start + 100)},
        {"phase": "measure", "start": utc(start + 100), "end": utc(start + 400)},
        {"phase": "cooldown", "start": utc(start + 400), "end": utc(start + 500)},
    ]


def requests(start, end, *, step=1.0, read_ms=300.0, write_ms=900.0, failed_every=0, journeys=True):
    """One read, one write and one journey sample a step from start to end."""
    rows = []
    t = start
    index = 0
    while t < end:
        ok = not (failed_every and index % failed_every == 0)
        rows.append(Sample(t, "GET", "/{country}/store", read_ms, ok))
        rows.append(Sample(t, "POST", "/store/carts", write_ms, True))
        if journeys:
            rows.append(Sample(t, "JOURNEY", "cart", write_ms * 5, True))
        t += step
        index += 1
    return rows


OK_OUTCOMES = {
    "result": "pass",
    "problems": [],
    "journal_orders": 10,
    "backend_orders": 10,
    "stock": None,
}


class RunDir:
    def __init__(self, test, *, scenario=None, phases=None, samples=None, journeys=None):
        self.tmp = tempfile.TemporaryDirectory()
        test.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "run"
        self.path.mkdir()
        self.manifest(scenario)
        self.summary(phases or staged_phases(), journeys)
        self.samples(samples if samples is not None else requests(T0, T0 + 500))
        self.write("outcomes.json", OK_OUTCOMES)

    def write(self, name, data):
        (self.path / name).write_text(json.dumps(data))

    def manifest(self, scenario):
        self.write("manifest.json", {"run_id": "r1", "scenario": scenario})

    def summary(self, phases, journeys=None, users=None, stop=None):
        self.write(
            "summary.json",
            {
                "test_start_utc": utc(T0),
                "test_stop_utc": utc(stop or T0 + 10_000),
                "users": users or {"planned": 25, "started": 25, "failed_to_start": 0},
                "journeys": journeys or {"cart": {"ok": 1000, "failed": 0, "interrupted": 0}},
                "phases_utc": phases,
            },
        )

    def samples(self, samples):
        lines = ["timestamp,type,name,response_time_ms,ok"]
        lines += [f"{s.ts:.3f},{s.kind},{s.name},{s.ms},{int(s.ok)}" for s in samples]
        (self.path / "requests.csv").write_text("\n".join(lines) + "\n")

    def failures(self, rows):
        lines = ["Method,Name,Error,Occurrences,First Seen,Last Seen"]
        lines += [f'{m},{n},"{e}",{c},,' for m, n, e, c in rows]
        (self.path / "locust_failures.csv").write_text("\n".join(lines) + "\n")

    def cluster(self, records):
        with (self.path / "cluster_samples.jsonl").open("w") as target:
            target.write(json.dumps({"kind": "start"}) + "\n")
            for ts, summary in records:
                target.write(json.dumps({"kind": "sample", "ts": ts, "summary": summary}) + "\n")


def by_name(report):
    return {c.name: c for c in report.criteria}


class RequestClassTest(unittest.TestCase):
    def test_gets_and_the_listing_search_read_and_other_posts_write(self):
        self.assertEqual(request_class("GET", "/{country}/cart"), "read")
        self.assertEqual(request_class("POST", "/store/search"), "read")
        self.assertEqual(request_class("POST", "/store/carts/{cart}/complete"), "write")
        self.assertIsNone(request_class("JOURNEY", "cart"))

    def test_failure_kinds(self):
        self.assertEqual(
            failure_kind("CatchResponseError('HTTP 504, expected 200: upstream')"), "http_5xx"
        )
        self.assertEqual(failure_kind("ConnectTimeoutError: timed out"), "timeout")
        self.assertEqual(
            failure_kind("incomplete or truncated compressed response (decompression error -5)"),
            "connection",
        )
        self.assertEqual(failure_kind("HTTP 400, expected 200: invalid"), "business")


class JudgeWindowTest(unittest.TestCase):
    def test_the_error_rate_limit_is_inclusive_at_one_in_a_thousand(self):
        ok = [Sample(0, "GET", "/a", 10, True)] * 999
        criteria = judge_window([*ok, Sample(0, "GET", "/a", 10, False)], Thresholds())
        self.assertEqual(criteria[0].status, PASS)
        criteria = judge_window([*ok[:998], *[Sample(0, "GET", "/a", 10, False)] * 2], Thresholds())
        self.assertEqual(criteria[0].status, FAIL)

    def test_the_p95_must_stay_below_the_limit(self):
        samples = [Sample(0, "GET", "/a", 1999.9, True)] * 20
        self.assertEqual(judge_window(samples, Thresholds())[2].status, PASS)
        samples = [Sample(0, "GET", "/a", 2000.0, True)] * 20
        self.assertEqual(judge_window(samples, Thresholds())[2].status, FAIL)


class CoreCriteriaTest(unittest.TestCase):
    def test_a_healthy_run_passes_every_criterion(self):
        run = RunDir(self)
        report = evaluate(run.path)
        self.assertEqual(report.result, PASS, [c.line() for c in report.criteria])
        names = [c.name for c in report.criteria]
        for name in (
            "users_started",
            "request_errors",
            "journey_failures",
            "p95_read_ms",
            "p95_write_ms",
            "orders_reconciled",
            "orders_not_duplicated",
        ):
            self.assertIn(name, names)

    def test_errors_count_over_the_whole_run_not_only_the_measurement(self):
        # Four reads in the ramp fail: 4 of 3000 requests is above 0.1 %.
        samples = requests(T0, T0 + 15, failed_every=4) + requests(T0 + 15, T0 + 1500)
        run = RunDir(self, samples=samples)
        errors = by_name(evaluate(run.path))["request_errors"]
        self.assertEqual(errors.status, FAIL)
        self.assertIn("4 of 3000", errors.detail)

    def test_the_failure_kinds_are_reported(self):
        run = RunDir(self)
        run.failures(
            [
                ("GET", "/store/quotes/{quote}/preview", "HTTP 504, expected 200", 2),
                ("JOURNEY", "cart", "JourneyFailure('x: HTTP 504')", 2),
            ]
        )
        self.assertIn("http_5xx 2", by_name(evaluate(run.path))["request_errors"].detail)

    def test_a_failed_journey_fails_the_journey_criterion(self):
        run = RunDir(self)
        run.summary(staged_phases(), {"cart": {"ok": 998, "failed": 2, "interrupted": 0}})
        self.assertEqual(by_name(evaluate(run.path))["journey_failures"].status, FAIL)

    def test_interrupted_journeys_at_the_stop_are_reported_not_failed(self):
        run = RunDir(self)
        run.summary(staged_phases(), {"cart": {"ok": 1000, "failed": 0, "interrupted": 3}})
        criterion = by_name(evaluate(run.path))["journey_failures"]
        self.assertEqual(criterion.status, PASS)
        self.assertIn("3 interrupted", criterion.detail)

    def test_latency_counts_only_the_measured_window(self):
        # Slow writes in the warm-up do not count; slow reads in the measurement do.
        samples = (
            requests(T0, T0 + 100, write_ms=30_000)
            + requests(T0 + 100, T0 + 400, read_ms=2500)
            + requests(T0 + 400, T0 + 500, read_ms=30_000)
        )
        report = by_name(evaluate(RunDir(self, samples=samples).path))
        self.assertEqual(report["p95_write_ms"].status, PASS)
        self.assertEqual(report["p95_read_ms"].status, FAIL)
        self.assertEqual(report["p95_read_ms"].value, 2500)

    def test_fewer_started_users_fail(self):
        run = RunDir(self)
        run.summary(staged_phases(), users={"planned": 25, "started": 24, "failed_to_start": 1})
        self.assertEqual(by_name(evaluate(run.path))["users_started"].status, FAIL)

    def test_a_run_without_the_outcome_check_fails(self):
        run = RunDir(self)
        (run.path / "outcomes.json").unlink()
        criterion = by_name(evaluate(run.path))["orders_reconciled"]
        self.assertEqual(criterion.status, FAIL)
        self.assertIn("check_outcomes.py", criterion.detail)

    def test_unreconciled_and_duplicated_orders_fail(self):
        run = RunDir(self)
        run.write(
            "outcomes.json",
            {
                **OK_OUTCOMES,
                "result": "fail",
                "problems": ["The journal records one order more than once."],
            },
        )
        report = by_name(evaluate(run.path))
        self.assertEqual(report["orders_reconciled"].status, FAIL)
        self.assertEqual(report["orders_not_duplicated"].status, FAIL)

    def test_failed_requests_alone_do_not_fail_the_reconciliation(self):
        # Locust exits with 1 after any failed request. The error criteria
        # judge those, so a run inside the error limit can still pass.
        run = RunDir(self)
        locust_failed = {**OK_OUTCOMES, "result": "fail", "problems": ["Locust exited with 1."]}
        run.write("outcomes.json", locust_failed)
        self.assertEqual(by_name(evaluate(run.path))["orders_reconciled"].status, PASS)
        for problems in (
            ["Locust exited with 2."],
            ["Locust exited with 1.", "Order o9 has no journal line."],
        ):
            with self.subTest(problems=problems):
                run.write("outcomes.json", {**OK_OUTCOMES, "result": "fail", "problems": problems})
                criterion = by_name(evaluate(run.path))["orders_reconciled"]
                self.assertEqual(criterion.status, FAIL)
                self.assertNotIn("Locust exited with 1.", criterion.detail)

    def test_a_run_stopped_before_its_measurement_ended_fails(self):
        run = RunDir(self)
        self.assertEqual(by_name(evaluate(run.path))["measurement_complete"].status, PASS)
        for stop, detail in (
            (T0 + 50, "the run stopped before the end of measure"),
            (T0 + 250, "the run stopped before the end of measure"),
        ):
            with self.subTest(stop=stop):
                run.summary(staged_phases(), stop=stop)
                report = evaluate(run.path)
                criterion = by_name(report)["measurement_complete"]
                self.assertEqual(criterion.status, FAIL)
                self.assertEqual(criterion.detail, detail)
                self.assertEqual(report.result, FAIL)

    def test_a_run_without_a_measured_phase_fails(self):
        run = RunDir(self, phases=[p for p in staged_phases() if p["phase"] != "measure"])
        criterion = by_name(evaluate(run.path))["measurement_complete"]
        self.assertEqual(criterion.status, FAIL)
        self.assertEqual(criterion.detail, "the run has no measured phase")

    def test_a_share_just_above_the_limit_fails_although_it_rounds_to_it(self):
        from b2b_load.slo import judge_window

        def errors(failed, total):
            samples = [Sample(T0 + i, "GET", "/x", 100, i >= failed) for i in range(total)]
            return {c.name: c for c in judge_window(samples, Thresholds())}["request_errors"]

        self.assertEqual(errors(3, 2999).value, 0.001)
        self.assertEqual(errors(3, 2999).status, FAIL)
        self.assertEqual(errors(3, 3000).status, PASS)

    def test_a_p95_just_below_the_limit_passes_although_it_rounds_to_it(self):
        samples = [Sample(T0 + i, "POST", "/store/carts", 4999.96, True) for i in range(100)]
        p95 = {c.name: c for c in judge_window(samples, Thresholds())}["p95_write_ms"]
        self.assertEqual((p95.value, p95.status), (5000.0, PASS))
        samples = [Sample(T0 + i, "POST", "/store/carts", 5000.0, True) for i in range(100)]
        p95 = {c.name: c for c in judge_window(samples, Thresholds())}["p95_write_ms"]
        self.assertEqual(p95.status, FAIL)

    def test_retried_attempts_do_not_dilute_the_error_share(self):
        # 1 error of 1000 outcomes passes; 2 errors fail although 1000
        # retried attempts would halve the share.
        ok = [Sample(T0 + i, "POST", "/store/carts", 100, True) for i in range(998)]
        bad = [Sample(T0, "POST", "/store/carts", 100, False)] * 2
        retried = [
            Sample(T0, "POST", "/store/carts/{cart}/complete [409 retry]", 15_000, True)
        ] * 1000
        errors = {c.name: c for c in judge_window(ok + bad + retried, Thresholds())}
        self.assertEqual(errors["request_errors"].status, FAIL)
        self.assertIn("2 of 1000", errors["request_errors"].detail)

    def test_the_soak_compares_exact_values_and_needs_memory_samples(self):
        window = ("measure", T0, T0 + 1800)
        head = [Sample(T0 + i, "GET", "/a", 1000, True) for i in range(100)]
        tail = [Sample(T0 + 1700 + i, "GET", "/a", 1504, True) for i in range(100)]

        def memory(ts, mib):
            usage = {"usage": {"api": {"memory_bytes": mib * 2**20, "pods": 1}}}
            return {"ts": ts, "summary": usage}

        records = [memory(T0 + 10, 1000), memory(T0 + 1790, 1250.4)]
        criteria = {c.name: c for c in drift_criteria(head + tail, window, records, Thresholds())}
        self.assertEqual(criteria["soak_p95_drift"].value, 1.5)
        self.assertEqual(criteria["soak_p95_drift"].status, FAIL)
        self.assertEqual(criteria["soak_api_memory_growth"].value, 0.25)
        self.assertEqual(criteria["soak_api_memory_growth"].status, FAIL)
        unsampled = {c.name: c for c in drift_criteria(head + tail, window, [], Thresholds())}
        self.assertEqual(unsampled["soak_api_memory_growth"].status, FAIL)
        self.assertIn("--sample-cluster", unsampled["soak_api_memory_growth"].detail)

    def test_retried_conflicts_are_reported_and_are_not_errors(self):
        retried = [
            Sample(T0 + 150 + i, "POST", "/store/carts/{cart}/complete [409 retry]", 15_000, True)
            for i in range(5)
        ]
        run = RunDir(self, samples=requests(T0, T0 + 500) + retried)
        criteria = by_name(evaluate(run.path))
        self.assertEqual(criteria["request_errors"].status, PASS)
        self.assertEqual(criteria["retried_requests"].status, INFO)
        self.assertEqual(criteria["retried_requests"].value, 5)
        self.assertIn("/store/carts/{cart}/complete", criteria["retried_requests"].detail)
        self.assertNotIn("retried_requests", by_name(evaluate(RunDir(self).path)))

    def test_a_contention_scenario_reports_its_latency_without_judging_it(self):
        slow = requests(T0, T0 + 500, write_ms=12_000)
        judged = by_name(evaluate(RunDir(self, samples=slow).path))
        self.assertEqual(judged["p95_write_ms"].status, FAIL)
        run = RunDir(self, scenario={"name": "stock", "judge_latency": False}, samples=slow)
        reported = by_name(evaluate(run.path))
        self.assertEqual(reported["p95_write_ms"].status, INFO)
        self.assertIn("contention scenario", reported["p95_write_ms"].detail)
        self.assertEqual(reported["request_errors"].status, PASS)

    def test_a_run_without_request_samples_fails(self):
        run = RunDir(self, samples=[])
        report = evaluate(run.path)
        self.assertEqual(report.result, FAIL)
        self.assertIn("requests.csv is missing", report.criteria[0].detail)


class ScenarioCriteriaTest(unittest.TestCase):
    def test_the_stock_scenario_needs_the_stock_check(self):
        run = RunDir(self, scenario={"name": "stock", "checks": ["stock"]})
        self.assertEqual(by_name(evaluate(run.path))["stock_no_oversell"].status, FAIL)
        stock = {"initial_stock": 50, "sold": 50, "refused": 900, "problems": []}
        run.write("outcomes.json", {**OK_OUTCOMES, "stock": stock})
        self.assertEqual(by_name(evaluate(run.path))["stock_no_oversell"].status, PASS)
        stock = {**stock, "sold": 51, "problems": ["Oversold: 51 units sold of a stock of 50."]}
        run.write("outcomes.json", {**OK_OUTCOMES, "result": "fail", "stock": stock})
        self.assertEqual(by_name(evaluate(run.path))["stock_no_oversell"].status, FAIL)

    def test_the_async_scenario_needs_its_reconciliation(self):
        run = RunDir(self, scenario={"name": "async-active", "checks": ["async"]})
        self.assertEqual(by_name(evaluate(run.path))["async_effects"].status, FAIL)
        totals = {
            "notification": {"expected": 9, "verified": 9, "lost": 0, "duplicates": 0},
            "pdf": {"expected": 2, "verified": 1, "lost": 1, "duplicates": 0},
        }
        run.write(
            "async_reconciliation.json",
            {"totals": totals, "problems": ["pdf k: no effect"], "result": "fail"},
        )
        criterion = by_name(evaluate(run.path))["async_effects"]
        self.assertEqual((criterion.status, criterion.value), (FAIL, 1))
        totals["pdf"].update(verified=2, lost=0)
        run.write("async_reconciliation.json", {"totals": totals, "problems": [], "result": "pass"})
        self.assertEqual(by_name(evaluate(run.path))["async_effects"].status, PASS)

    def test_soak_drift_compares_the_first_and_last_windows(self):
        phases = staged_phases()
        phases[2]["end"] = utc(T0 + 2500)
        phases[3] = {"phase": "cooldown", "start": utc(T0 + 2500), "end": utc(T0 + 2600)}
        run = RunDir(self, scenario={"name": "soak", "checks": ["drift"]}, phases=phases)
        run.samples(requests(T0 + 100, T0 + 1900) + requests(T0 + 1900, T0 + 2500, write_ms=1500))
        drift = by_name(evaluate(run.path))["soak_p95_drift"]
        self.assertEqual((drift.status, drift.value), (FAIL, round(1500 / 900, 2)))
        run.samples(requests(T0 + 100, T0 + 2500))
        self.assertEqual(by_name(evaluate(run.path))["soak_p95_drift"].status, PASS)

    def test_soak_memory_growth_per_api_pod(self):
        phases = staged_phases()
        run = RunDir(self, scenario={"name": "soak", "checks": ["drift"]}, phases=phases)

        def usage(memory, pods):
            return {"usage": {"api": {"memory_bytes": memory, "pods": pods}}}

        run.cluster([(T0 + 110, usage(400e6, 2)), (T0 + 390, usage(1200e6, 4))])
        growth = by_name(evaluate(run.path))["soak_api_memory_growth"]
        self.assertEqual((growth.status, growth.value), (FAIL, 0.5))
        run.cluster([(T0 + 110, usage(400e6, 2)), (T0 + 390, usage(900e6, 4))])
        self.assertEqual(by_name(evaluate(run.path))["soak_api_memory_growth"].status, PASS)


def segment_phases(parts):
    """Summary phases of a segmented run: (name, start, end, users, step, settle, measured)."""
    return [
        {
            "phase": name,
            "start": utc(T0 + start),
            "end": utc(T0 + end),
            "measured_start": utc(T0 + start + settle),
            "measured": measured,
            "step": step,
            "users": users,
        }
        for name, start, end, users, step, settle, measured in parts
    ]


class SteppedRunTest(unittest.TestCase):
    def capacity_run(self, step_200_read_ms=3000, recovery_failures_at=None):
        phases = segment_phases(
            [
                ("step-50", 0, 300, 50, True, 60, True),
                ("step-100", 300, 600, 100, True, 60, True),
                ("step-200", 600, 900, 200, True, 60, True),
                ("recovery", 900, 1260, 50, False, 0, True),
                ("cooldown", 1260, 1380, 0, False, 0, False),
            ]
        )
        samples = (
            requests(T0, T0 + 600)
            + requests(T0 + 600, T0 + 900, read_ms=step_200_read_ms, failed_every=10)
            + requests(T0 + 900, T0 + 1260)
        )
        if recovery_failures_at is not None:
            samples.append(Sample(T0 + 900 + recovery_failures_at, "GET", "/x", 30_000, False))
        run = RunDir(self, scenario={"name": "capacity", "checks": ["recovery"]}, phases=phases)
        run.samples(samples)
        return run

    def test_each_step_is_judged_and_the_capacity_is_the_last_passing_step(self):
        report = evaluate(self.capacity_run().path)
        self.assertEqual([row["result"] for row in report.steps], [PASS, PASS, FAIL])
        self.assertEqual(report.capacity_users, 100)
        criteria = by_name(report)
        self.assertEqual(criteria["steps"].status, PASS)
        # Past the capacity the whole-run figures are reported, not judged.
        self.assertEqual(criteria["request_errors"].status, INFO)
        self.assertEqual(criteria["overload_recovery_errors"].status, PASS)
        self.assertEqual(report.result, PASS)

    def test_errors_late_in_the_recovery_fail_it(self):
        report = by_name(evaluate(self.capacity_run(recovery_failures_at=150).path))
        self.assertEqual(report["overload_recovery_errors"].status, FAIL)
        report = by_name(evaluate(self.capacity_run(recovery_failures_at=100).path))
        self.assertEqual(report["overload_recovery_errors"].status, PASS)

    def test_a_recovery_without_requests_after_its_deadline_fails(self):
        # The API stops answering: the recovery has requests only before the
        # deadline at 120 s, so nothing shows that the service recovered.
        run = self.capacity_run()
        phases = segment_phases(
            [
                ("step-50", 0, 300, 50, True, 60, True),
                ("step-100", 300, 600, 100, True, 60, True),
                ("step-200", 600, 900, 200, True, 60, True),
                ("recovery", 900, 1260, 50, False, 0, True),
            ]
        )
        run.summary(phases)
        run.samples(
            requests(T0, T0 + 600)
            + requests(T0 + 600, T0 + 900, read_ms=3000, failed_every=10)
            + requests(T0 + 900, T0 + 1000)
        )
        criterion = by_name(evaluate(run.path))["overload_recovery_errors"]
        self.assertEqual(criterion.status, FAIL)
        self.assertIn("no request ended after it settled", criterion.detail)

    def test_a_step_cut_short_by_the_stop_does_not_count(self):
        # The run stopped 100 s into the measured window of step-200, while
        # its first samples were still fast.
        run = self.capacity_run(step_200_read_ms=300)
        phases = segment_phases(
            [
                ("step-50", 0, 300, 50, True, 60, True),
                ("step-100", 300, 600, 100, True, 60, True),
                ("step-200", 600, 900, 200, True, 60, True),
            ]
        )
        run.summary(phases, stop=T0 + 760)
        run.samples(requests(T0, T0 + 760))
        report = evaluate(run.path)
        self.assertEqual([row["result"] for row in report.steps], [PASS, PASS, INCOMPLETE])
        self.assertTrue(report.steps[2]["incomplete"])
        self.assertEqual(report.capacity_users, 100)
        self.assertIn("1 incomplete", by_name(report)["steps"].value)

    def test_a_first_step_that_fails_fails_the_run(self):
        phases = segment_phases(
            [("step-50", 0, 300, 50, True, 60, True), ("recovery", 300, 660, 25, False, 0, True)]
        )
        run = RunDir(self, scenario={"name": "capacity"}, phases=phases)
        run.samples(requests(T0, T0 + 300, read_ms=5000) + requests(T0 + 300, T0 + 660))
        report = evaluate(run.path)
        self.assertIsNone(report.capacity_users)
        self.assertEqual(by_name(report)["steps"].status, FAIL)


def cluster_state(pods, nodes, desired=None, minimum=1, unschedulable=0):
    return {
        "hpa": {"desired": desired or pods, "min": minimum},
        "deployments": {"api": {"ready": pods}},
        "nodes": {"count": nodes},
        "pending": {"unschedulable_by_deployment": {"api": unschedulable}},
    }


class AutoscalerTest(unittest.TestCase):
    def scale_down_run(self, records):
        phases = segment_phases(
            [
                ("load", 0, 420, 240, False, 120, True),
                ("taper-10", 420, 600, 24, False, 30, True),
                ("idle", 600, 2400, 0, False, 0, False),
            ]
        )
        run = RunDir(self, scenario={"name": "scale-down", "checks": ["scale_down"]}, phases=phases)
        run.cluster(records)
        return run

    def test_the_cluster_returns_to_its_baseline_after_the_load(self):
        run = self.scale_down_run(
            [
                (T0, cluster_state(1, 1)),
                (T0 + 300, cluster_state(16, 6)),
                (T0 + 1500, cluster_state(1, 2)),
                (T0 + 2000, cluster_state(1, 1)),
            ]
        )
        criterion = by_name(evaluate(run.path))["scale_down"]
        self.assertEqual(criterion.status, PASS)
        self.assertIn("baseline 1400 s after the load", criterion.detail)
        self.assertIn("peak 16 pods on 6 nodes", criterion.detail)

    def test_a_cluster_that_stays_scaled_up_fails(self):
        run = self.scale_down_run(
            [
                (T0, cluster_state(1, 1)),
                (T0 + 300, cluster_state(16, 6)),
                (T0 + 2300, cluster_state(3, 2)),
            ]
        )
        self.assertEqual(by_name(evaluate(run.path))["scale_down"].status, FAIL)

    def test_the_spike_reports_the_reaction_of_the_autoscalers(self):
        phases = segment_phases(
            [
                ("baseline", 0, 240, 60, False, 60, True),
                ("spike", 240, 720, 240, False, 120, True),
                ("recovery", 720, 1080, 60, False, 0, True),
            ]
        )
        run = RunDir(
            self, scenario={"name": "spike", "checks": ["autoscaler", "recovery"]}, phases=phases
        )
        run.samples(requests(T0, T0 + 1080))
        run.cluster(
            [
                (T0 + 230, cluster_state(1, 1)),
                (T0 + 270, cluster_state(1, 1, desired=2)),
                (T0 + 400, cluster_state(4, 1, desired=8, unschedulable=4)),
                (T0 + 600, cluster_state(8, 3, desired=8)),
            ]
        )
        criterion = by_name(evaluate(run.path))["autoscaler_reaction"]
        self.assertEqual(criterion.status, INFO)
        self.assertEqual(criterion.value, 30)
        self.assertIn("peak_ready_s 360", criterion.detail)
        self.assertIn("first_new_node_s 360", criterion.detail)
        self.assertIn("max_unschedulable_api_pods 4", criterion.detail)

    def test_a_spike_without_cluster_samples_or_spike_phase_fails(self):
        phases = segment_phases(
            [
                ("baseline", 0, 240, 60, False, 60, True),
                ("spike", 240, 720, 240, False, 120, True),
                ("recovery", 720, 1080, 60, False, 0, True),
            ]
        )
        scenario = {"name": "spike", "checks": ["autoscaler", "recovery"]}
        run = RunDir(self, scenario=scenario, phases=phases)
        run.samples(requests(T0, T0 + 1080))
        criterion = by_name(evaluate(run.path))["autoscaler_reaction"]
        self.assertEqual(criterion.status, FAIL)
        self.assertIn("--sample-cluster", criterion.detail)
        run = RunDir(self, scenario=scenario, phases=phases[:1])
        run.samples(requests(T0, T0 + 240))
        criterion = by_name(evaluate(run.path))["autoscaler_reaction"]
        self.assertEqual((criterion.status, criterion.detail), (FAIL, "the run has no spike phase"))


class EvaluateRunTest(unittest.TestCase):
    def test_prints_each_criterion_writes_slo_json_and_exits_with_the_result(self):
        run = RunDir(self)
        out = StringIO()
        with redirect_stdout(out):
            self.assertEqual(evaluate_run.main([str(run.path)]), 0)
        self.assertIn("PASS p95_read_ms 300.0 (limit 2000.0)", out.getvalue())
        self.assertEqual(json.loads((run.path / "slo.json").read_text())["result"], PASS)
        run.samples(requests(T0, T0 + 500, read_ms=2500))
        with redirect_stdout(StringIO()):
            self.assertEqual(evaluate_run.main([str(run.path)]), 1)


if __name__ == "__main__":
    unittest.main()
