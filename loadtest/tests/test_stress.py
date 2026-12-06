"""Tests of the P8 stress additions: component rules, the analysis, the
stress scenarios, the component telemetry and the data sampler of run_load.py."""

from __future__ import annotations

import csv
import json
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import analyze_stress  # noqa: E402
import export_telemetry  # noqa: E402
import run_load  # noqa: E402
from b2b_load import monitoring, scenarios, slo, stress  # noqa: E402
from b2b_load.slo import Sample  # noqa: E402
from b2b_load.telemetry import cluster_series, format_utc, summarize_cluster  # noqa: E402

TARGETS = json.loads((HERE.parent / "telemetry_targets.json").read_text())
T0 = 1796400000


def rows(**series):
    """Telemetry rows: each series is a list of values, one per second from T0."""
    return {name: [(T0 + i, v) for i, v in enumerate(values)] for name, values in series.items()}


class RuleTest(unittest.TestCase):
    def test_a_threshold_must_hold_for_its_sustain_time_and_a_gap_breaks_it(self):
        rule = stress.Rule("postgres", "cpu", "ge", 90, 3, "saturation", "VM CPU")
        telemetry = rows(cpu=[95, 95, None, 95, 96, 99, 97, 10])
        found = stress.onset(rule, telemetry)
        self.assertEqual(found["onset_ts"], T0 + 3)
        self.assertEqual((found["value"], found["peak"], found["held_s"]), (95, 99, 6))
        self.assertIsNone(stress.onset(rule, rows(cpu=[95, 95, 10, 95, 95])))

    def test_a_counter_fails_when_it_rises_above_its_first_value(self):
        rule = stress.Rule("api", "api_restarts", "increase", 0, 1, "failure", "restarts")
        self.assertIsNone(stress.onset(rule, rows(api_restarts=[2, 2, 2])))
        self.assertEqual(stress.onset(rule, rows(api_restarts=[2, 2, 3]))["onset_ts"], T0 + 2)

    def test_a_restart_after_pods_are_replaced_still_counts(self):
        rule = stress.Rule("api", "api_restarts", "increase", 0, 1, "failure", "restarts")
        # A rollout removes the pod with 2 restarts; a new container restarts.
        found = stress.onset(rule, rows(api_restarts=[2, 0, None, 1, 1]))
        self.assertEqual((found["onset_ts"], found["value"]), (T0 + 3, 1))
        self.assertIsNone(stress.onset(rule, rows(api_restarts=[2, 0, 0, None, 0])))

    def test_a_ratio_needs_its_denominator(self):
        rule = stress.Rule(
            "nat", "used", "ratio_ge", 0.9, 1, "saturation", "ports", denominator="allocated"
        )
        telemetry = rows(used=[50, 95, 95], allocated=[100, None, 100])
        self.assertEqual(stress.onset(rule, telemetry)["onset_ts"], T0 + 2)

    def test_the_rules_cover_every_component_of_the_issue(self):
        rules = stress.build_rules(TARGETS["deployments"], TARGETS["functions"])
        components = {rule.component for rule in rules}
        for component in (
            "api",
            "storefront",
            "postgres",
            "redis",
            "load_balancer",
            "pubsub",
            "functions",
            "nat",
            "generator",
            "nodes",
        ):
            self.assertIn(component, components)
        hows = {rule.how for rule in rules}
        for how in ("API timeouts (504)", "API 5xx", "container restarts", "deadlocks"):
            self.assertIn(how, hows)

    def test_every_rule_reads_a_series_that_the_export_writes(self):
        written = {query.series for query in monitoring.build_queries(TARGETS)}
        written |= {s.name for s in cluster_series([], TARGETS["deployments"], 10)}
        written |= {name for name, *_ in stress_data_series()}
        written |= {"generator_process_cpu_percent", "generator_host_cpu_percent"}
        for rule in stress.build_rules(TARGETS["deployments"], TARGETS["functions"]):
            self.assertIn(rule.series, written, rule)
            if rule.denominator:
                self.assertIn(rule.denominator, written, rule)

    def test_a_coarse_grid_holds_each_value_for_its_step(self):
        rule = stress.Rule("nodes", "cpu", "ge", 90, 60, "saturation", "node CPU")
        telemetry = {"cpu": [(T0, 95.0), (T0 + 60, 10.0)]}
        self.assertIsNone(stress.onset(rule, telemetry))
        found = stress.onset(rule, telemetry, interval=60)
        self.assertEqual((found["onset_ts"], found["held_s"]), (T0, 60))
        self.assertEqual(stress.grid_interval(telemetry), 60.0)
        self.assertEqual(stress.grid_interval(telemetry, 10), 10.0)
        self.assertEqual(stress.grid_interval({}), 1.0)

    def test_the_first_component_and_the_generator_warning(self):
        found, unobserved = stress.onsets(
            stress.build_rules(TARGETS["deployments"], TARGETS["functions"]),
            rows(
                node_cpu_allocatable_percent_max=[50] + [100] * 70,
                lb_api_504_per_s=[0] * 65 + [0.5] * 6,
                generator_process_cpu_percent=[10] * 71,
            ),
        )
        first = stress.first_component(found)
        self.assertEqual(first["first"]["component"], "nodes")
        self.assertEqual(first["first_saturation"]["onset_ts"], T0 + 1)
        self.assertEqual(first["first_failure"]["how"], "API timeouts (504)")
        self.assertFalse(first["generator_saturated_first"])
        self.assertIn("postgres: postgres_lock_waits", unobserved)

        found, _ = stress.onsets(
            stress.build_rules(TARGETS["deployments"], TARGETS["functions"]),
            rows(generator_process_cpu_percent=[95] * 20, lb_api_5xx_per_s=[0] * 18 + [1, 1]),
        )
        first = stress.first_component(found)
        self.assertTrue(first["generator_saturated_first"])
        self.assertEqual(first["first"]["component"], "load_balancer")


def stress_data_series():
    from b2b_load.data_probe import DATA_SERIES

    return DATA_SERIES


def samples(*items):
    return [Sample(ts, kind, "/x", 10.0, ok) for ts, kind, ok in items]


class DisruptionWindowTest(unittest.TestCase):
    ACTIONS = [
        {"action": "delete-pod", "target": "api-1", "start_ts": 100, "end_ts": 110, "result": "ok"},
        {"action": "rollout", "target": "deployment/api", "start_ts": 400, "end_ts": 500},
    ]

    def test_errors_count_from_the_action_start_to_the_grace_after_its_end(self):
        requests = samples(
            (99, "GET", False),
            (100, "GET", False),
            (150, "GET", True),
            (169, "POST", False),
            (170, "GET", False),
            (150, "JOURNEY", False),
        )
        window = stress.disruption_windows(requests, self.ACTIONS[:1], grace_s=60)[0]
        self.assertEqual((window["requests"], window["failures"]), (3, 2))
        self.assertEqual(window["window_s"], 70)

    def test_recovery_needs_no_failure_after_the_deadline_until_the_next_action(self):
        requests = samples((150, "GET", False), (250, "GET", True), (390, "GET", True))
        first = stress.disruption_recovery(requests, self.ACTIONS, 0, 1000, 120)[0]
        self.assertTrue(first["passed"])
        self.assertEqual(first["last_failure_after_s"], 40)
        late = samples((150, "GET", True), (300, "GET", False))
        self.assertFalse(stress.disruption_recovery(late, self.ACTIONS, 0, 1000, 120)[0]["passed"])
        # The rollout record has no result: it did not finish.
        self.assertFalse(stress.disruption_recovery(late, self.ACTIONS, 0, 1000, 120)[1]["passed"])
        # Too little time before the end of the run to see the recovery.
        short = stress.disruption_recovery(requests, self.ACTIONS[:1], 0, 200, 120)[0]
        self.assertFalse(short["passed"])
        self.assertIn("cannot be checked", short["reason"])

    def test_an_action_that_hit_no_load_fails(self):
        requests = samples((250, "GET", True), (390, "GET", True))
        # The driver acted before the load test started.
        early = stress.disruption_recovery(requests, self.ACTIONS[:1], 200, 1000, 120)[0]
        self.assertFalse(early["passed"])
        self.assertIn("outside the load test", early["reason"])
        # No request ran from the action start to 60 s after its end.
        idle = stress.disruption_recovery(requests, self.ACTIONS[:1], 0, 1000, 120)[0]
        self.assertFalse(idle["passed"])
        self.assertIn("hit no load", idle["reason"])


class ScenarioTest(unittest.TestCase):
    def test_the_stress_scenarios_of_issue_240(self):
        for name in ("breakpoint", "stress-database", "stress-storefront", "failures-under-load"):
            self.assertEqual(scenarios.get(name).issue, "#240")

    def test_the_breakpoint_steps_past_the_capacity_with_breaking_limits(self):
        scenario = scenarios.get("breakpoint")
        profile = scenario.build(240)
        steps = [s.users for s in profile.segments if s.step]
        self.assertEqual(steps, [120, 180, 240, 300, 360, 480, 600])
        self.assertEqual([s.name for s in profile.segments[-2:]], ["recovery", "cooldown"])
        self.assertEqual(profile.segments[-2].users, 120)
        self.assertEqual(scenario.step_limits, "breaking")
        self.assertIn("recovery", scenario.checks)
        breaking, slo_limits = slo.STEP_LIMITS["breaking"], slo.STEP_LIMITS["slo"]
        self.assertGreater(breaking.max_error_rate, slo_limits.max_error_rate)
        self.assertGreater(breaking.read_p95_ms, slo_limits.read_p95_ms)
        self.assertGreater(breaking.write_p95_ms, slo_limits.write_p95_ms)
        # A failed step ends the steps and goes to the recovery.
        timeline = profile.timeline("step-240")
        self.assertEqual([p["name"] for p in timeline][-3:], ["step-240", "recovery", "cooldown"])

    def test_the_component_mixes_load_their_component(self):
        database = scenarios.get("stress-database")
        self.assertEqual(slo_mix(database.mix)["browse"], 0)
        storefront = scenarios.get("stress-storefront")
        self.assertEqual(
            slo_mix(storefront.mix), {"browse": 100, "cart": 0, "approval": 0, "quote": 0}
        )

    def test_the_disruption_schedule_fits_the_failures_under_load_run(self):
        profile = scenarios.get("failures-under-load").build(240)
        phases = dict((name, (start, end)) for name, start, end in profile.phases())
        steps = run_disruption_schedule()
        # Every action falls in the measured phase, and the last one leaves time
        # for a rollout of a few minutes plus the 2 minute recovery deadline.
        for step in steps:
            self.assertGreaterEqual(step.at_s, phases["measure"][0])
        self.assertGreater(phases["measure"][1] - steps[-1].at_s, 300)
        gaps = [b.at_s - a.at_s for a, b in zip(steps, steps[1:], strict=False)]
        self.assertTrue(all(gap >= 360 for gap in gaps))


def slo_mix(text):
    from b2b_load.plan import parse_mix

    return parse_mix(text)


def run_disruption_schedule():
    from b2b_load.disruption import parse_schedule

    return parse_schedule(scenarios.DISRUPTION_SCHEDULE)


class ComponentTelemetryTest(unittest.TestCase):
    PODS = {
        "items": [
            {
                "metadata": {"name": "api-65f657b9d-khm4w"},
                "spec": {
                    "containers": [
                        {"resources": {"requests": {"cpu": "450m"}, "limits": {"memory": "1536Mi"}}}
                    ]
                },
                "status": {
                    "phase": "Running",
                    "conditions": [{"type": "Ready", "status": "False"}],
                    "containerStatuses": [
                        {
                            "started": True,
                            "restartCount": 2,
                            "lastState": {"terminated": {"reason": "OOMKilled"}},
                            "state": {"waiting": {"reason": "CrashLoopBackOff"}},
                        }
                    ],
                },
            },
            # Still in its startup probe: not a readiness failure.
            {
                "metadata": {"name": "api-65f657b9d-zx2bq"},
                "spec": {"containers": [{"resources": {"limits": {"memory": "1536Mi"}}}]},
                "status": {
                    "phase": "Running",
                    "conditions": [{"type": "Ready", "status": "False"}],
                    "containerStatuses": [{"started": False, "restartCount": 0}],
                },
            },
            # Unschedulable: the pending series counts it.
            {
                "metadata": {"name": "api-65f657b9d-bcdfg"},
                "spec": {"containers": [{}]},
                "status": {"phase": "Pending"},
            },
            # Terminating: its restarts count, its limits do not.
            {
                "metadata": {"name": "api-65f657b9d-wxzbq", "deletionTimestamp": "x"},
                "spec": {"containers": [{"resources": {"limits": {"memory": "1536Mi"}}}]},
                "status": {"phase": "Running", "containerStatuses": [{"restartCount": 1}]},
            },
            {"metadata": {"name": "api-migrate-xk2lp"}, "status": {"phase": "Succeeded"}},
        ]
    }

    def test_the_pod_health_of_each_deployment(self):
        summary = summarize_cluster(
            None, None, None, TARGETS["deployments"], "api", "b2b", {}, self.PODS
        )
        api = summary["pods"]["api"]
        self.assertEqual(sorted(api.pop("by_pod").values()), [[0, 0], [0, 0], [1, 0], [2, 1]])
        self.assertEqual(
            api,
            {
                "pods": 3,
                "not_ready": 1,
                "crashloop": 1,
                "restarts": 3,
                "oomkilled": 1,
                "memory_limit_bytes": 2 * 1536 * 2**20,
                "cpu_request_cores": 0.45,
            },
        )
        self.assertEqual(summary["pods"]["storefront"]["pods"], 0)

    def test_an_unexpected_pod_answer_costs_only_its_fields(self):
        errors = {}
        summary = summarize_cluster(
            None, None, None, TARGETS["deployments"], "api", "b2b", errors, {"items": [{}]}
        )
        self.assertNotIn("pods", summary)
        self.assertIn("pods", errors)

    def test_the_pod_fields_become_series(self):
        record = {
            "ts": T0,
            "summary": summarize_cluster(
                None, None, None, TARGETS["deployments"], "api", "b2b", {}, self.PODS
            ),
        }
        series = {s.name: s for s in cluster_series([record], TARGETS["deployments"], 10)}
        # The restarts before the first sample are the base.
        self.assertEqual(series["api_restarts"].observations[0].value, 0)
        self.assertEqual(series["api_pods_crashloop"].observations[0].value, 1)
        self.assertIn("api_hpa_max_replicas", series)

    def test_a_restart_counts_when_another_pod_with_restarts_goes_away(self):
        def record(ts, pods):
            entry = {"restarts": sum(r for r, _ in pods.values()), "by_pod": pods}
            return {"ts": ts, "summary": {"pods": {"api": {**entry, "oomkilled": 0}}}}

        records = [
            record(T0, {"a": [1, 0], "b": [0, 0]}),
            # Pod a goes away and pod b restarts: the sum stays 1.
            record(T0 + 5, {"b": [1, 0]}),
            # A new pod c with one restart, and an out-of-memory kill of b.
            record(T0 + 10, {"b": [1, 1], "c": [1, 0]}),
        ]
        series = {s.name: s for s in cluster_series(records, TARGETS["deployments"], 10)}
        self.assertEqual([o.value for o in series["api_restarts"].observations], [0, 1, 2])
        self.assertEqual([o.value for o in series["api_oomkilled"].observations], [0, 0, 1])
        # An older sampler without by_pod: the rises of the sum.
        old = [
            {"ts": T0 + i, "summary": {"pods": {"api": {"restarts": r, "oomkilled": 0}}}}
            for i, r in enumerate([2, 0, 1])
        ]
        series = {s.name: s for s in cluster_series(old, TARGETS["deployments"], 10)}
        self.assertEqual([o.value for o in series["api_restarts"].observations], [0, 0, 1])

    def test_the_stress_queries_read_the_load_balancer_pubsub_functions_and_nat(self):
        queries = {q.series: q for q in monitoring.build_queries(TARGETS)}
        timeouts = queries["lb_api_504_per_s"]
        self.assertIn('resource.type="https_lb_rule"', timeouts.filter)
        self.assertIn('monitoring.regex.full_match("gkegw1-.*-b2b-api-9000-.*")', timeouts.filter)
        self.assertIn('metric.labels.response_code="504"', timeouts.filter)
        self.assertEqual(timeouts.zero_with, "lb_api_requests_per_s")
        companions = {q.series: q.zero_with for q in queries.values() if q.zero_with}
        self.assertEqual(companions["image_push_errors_per_s"], "image_backlog_messages")
        self.assertEqual(
            companions["image_function_errors_per_s"], "image_function_billable_instance_s_per_s"
        )
        self.assertEqual(
            companions["nat_dropped_out_of_resources_per_s"], "nat_allocated_ports_max"
        )
        for companion in companions.values():
            self.assertIn(companion, queries)
        self.assertIn("response_code_class=500", queries["lb_storefront_5xx_per_s"].filter)
        self.assertEqual(queries["lb_api_latency_p95_ms"].reducer, "REDUCE_PERCENTILE_95")
        backlog = queries["notification_backlog_messages"]
        self.assertIn(
            'monitoring.regex.full_match("eventarc-us-central1-b2b-notification-sub-.*")',
            backlog.filter,
        )
        self.assertIn('response_class!="ack"', queries["image_push_errors_per_s"].filter)
        self.assertIn(
            'response_code_class!="2xx"', queries["quote_document_function_errors_per_s"].filter
        )
        self.assertIn(
            'resource.labels.gateway_name="b2b-nat"', queries["nat_port_usage_max"].filter
        )
        self.assertIn(
            'reason="OUT_OF_RESOURCES"', queries["nat_dropped_out_of_resources_per_s"].filter
        )

    def test_an_event_count_is_zero_only_when_its_companion_has_points(self):
        queries = monitoring.build_queries(TARGETS)
        by_name = {q.series: q for q in queries}
        point = {
            "timeSeries": [
                {
                    "points": [
                        {
                            "interval": {"endTime": "2026-12-05T13:56:00Z"},
                            "value": {"doubleValue": 2.0},
                        }
                    ]
                }
            ]
        }
        # A right name: the request rate has a point, so no 5xx point means zero.
        rate = monitoring.response_series(by_name["lb_api_requests_per_s"], [point], 60)
        errors = monitoring.response_series(by_name["lb_api_5xx_per_s"], [{}], 60)
        self.assertEqual(monitoring.apply_companions(queries, [rate, errors]), [])
        self.assertEqual(errors.absent_value, 0.0)
        # A wrong name: neither has a point, so the error series stays a gap.
        rate = monitoring.response_series(by_name["lb_api_requests_per_s"], [{}], 60)
        errors = monitoring.response_series(by_name["lb_api_5xx_per_s"], [{}], 60)
        warnings = monitoring.apply_companions(queries, [rate, errors])
        self.assertIsNone(errors.absent_value)
        self.assertIsNone(rate.absent_value)
        self.assertIn("lb_api_5xx_per_s", warnings[0])
        # The analysis then lists the 5xx rule as a signal without data.
        found, unobserved = stress.onsets(
            stress.build_rules(TARGETS["deployments"], TARGETS["functions"]),
            {"lb_api_5xx_per_s": [(T0, None)]},
        )
        self.assertIn("load_balancer: lb_api_5xx_per_s", unobserved)


class ExportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_the_export_adds_the_data_samples_of_the_run(self):
        run = self.dir / "run"
        shutil.copytree(HERE / "fixtures" / "telemetry" / "run", run)
        summary = json.loads((run / "summary.json").read_text())
        start = slo.parse_utc(summary["test_start_utc"])
        records = [
            {"kind": "start", "ts": start - 5, "interval_s": 5},
            {"kind": "sample", "source": "postgres", "ts": start + 1, "values": {"connections": 7}},
            {"kind": "sample", "source": "redis", "ts": start + 2, "values": {}, "error": "x"},
        ]
        (run / "data_samples.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records))
        out = StringIO()
        with redirect_stdout(out):
            code = export_telemetry.main(["--run-dir", str(run), "--no-monitoring"])
        self.assertEqual(code, 0, out.getvalue())
        report = json.loads((run / "telemetry" / "telemetry_report.json").read_text())
        self.assertEqual(report["sources"]["data_samples"]["samples"], 2)
        self.assertEqual(report["sources"]["data_samples"]["errors"], {"redis sample": 1})
        with (run / "telemetry" / "telemetry.csv").open() as handle:
            connections = [
                r["value"] for r in csv.DictReader(handle) if r["series"] == "postgres_connections"
            ]
        self.assertIn("7", connections)

    def test_an_async_check_run_exports_its_window_without_a_locust_history(self):
        run = self.dir / "burst"
        run.mkdir()
        (run / "manifest.json").write_text(
            json.dumps(
                {
                    "run_id": "burst",
                    "started_at": "2026-12-05T13:55:00Z",
                    "ended_at": "2026-12-05T13:56:00Z",
                }
            )
        )
        out = StringIO()
        with redirect_stdout(out):
            code = export_telemetry.main(["--run-dir", str(run), "--no-monitoring"])
        self.assertEqual(code, 0, out.getvalue())
        report = json.loads((run / "telemetry" / "telemetry_report.json").read_text())
        self.assertEqual(report["window_utc"][0], "2026-12-05T13:55:00.000Z")
        self.assertTrue(report["alignment"]["passed"])
        self.assertIn("skipped", report["alignment"])


class AnalysisTest(unittest.TestCase):
    """analyze_stress.py on a small breakpoint run directory."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.run = Path(self.tmp.name)
        utc = format_utc
        phases = [
            ("step-10", T0, T0 + 100, 10, True),
            ("step-20", T0 + 100, T0 + 200, 20, True),
            ("recovery", T0 + 200, T0 + 400, 5, False),
        ]
        (self.run / "manifest.json").write_text(
            json.dumps(
                {
                    "run_id": "r",
                    "scenario": {
                        "name": "breakpoint",
                        "checks": ["recovery"],
                        "step_limits": "breaking",
                    },
                }
            )
        )
        (self.run / "summary.json").write_text(
            json.dumps(
                {
                    "users": {"planned": 20, "started": 20, "failed_to_start": 0},
                    "test_start_utc": utc(T0),
                    "test_stop_utc": utc(T0 + 400),
                    "phases_utc": [
                        {
                            "phase": name,
                            "start": utc(start),
                            "end": utc(end),
                            "measured_start": utc(start + 10),
                            "measured": True,
                            "step": step,
                            "users": users,
                        }
                        for name, start, end, users, step in phases
                    ],
                }
            )
        )
        lines = ["timestamp,type,name,response_time_ms,ok"]
        for second in range(0, 400, 2):
            # The second step breaks with errors; they end 60 s into the recovery.
            ok = not (150 <= second < 260)
            lines.append(f"{T0 + second}.5,GET,/store/products,{300 if ok else 30000},{int(ok)}")
            if second % 10 == 0:
                lines.append(f"{T0 + second}.6,JOURNEY,browse,{900 if ok else 31000},{int(ok)}")
        (self.run / "requests.csv").write_text("\n".join(lines) + "\n")
        (self.run / "outcomes.json").write_text(
            json.dumps({"result": "pass", "problems": [], "journal_orders": 3, "backend_orders": 3})
        )
        sample = {
            "kind": "sample",
            "utc": utc(T0 + 399),
            "summary": {"pods": {"api": {"crashloop": 0, "restarts": 1}}},
        }
        (self.run / "cluster_samples.jsonl").write_text(json.dumps(sample) + "\n")
        telemetry = self.run / "telemetry"
        telemetry.mkdir()
        with (telemetry / "telemetry.csv").open("w", newline="") as handle:
            writer = csv.writer(handle)
            writer.writerow(
                ["timestamp", "utc", "phase", "series", "unit", "value", "status", "source_utc"]
            )
            for second in range(400):
                cpu = 100 if 120 <= second < 260 else 40
                timeouts = 0.5 if 150 <= second < 255 else 0
                for name, value in (
                    ("node_cpu_allocatable_percent_max", cpu),
                    ("lb_api_504_per_s", timeouts),
                    ("image_backlog_messages", 0),
                    ("api_restarts", 0),
                ):
                    writer.writerow([T0 + second, "", "", name, "", value, "ok", ""])
        self.export = {
            "interval_s": 1,
            "alignment": {"passed": True},
            "sources": {"cloud_monitoring": {"queries": 52}},
            "warnings": [],
        }
        self.write_export()

    def write_export(self, **changes):
        (self.run / "telemetry" / "telemetry_report.json").write_text(
            json.dumps({**self.export, **changes})
        )

    def tearDown(self):
        self.tmp.cleanup()

    def analyze(self, *extra):
        out = StringIO()
        with redirect_stdout(out):
            code = analyze_stress.main(["--run-dir", str(self.run), *extra])
        return code, out.getvalue(), json.loads((self.run / "stress_analysis.json").read_text())

    def test_names_the_first_component_and_checks_the_recovery(self):
        code, printed, report = self.analyze()
        self.assertEqual(code, 0, printed)
        self.assertEqual(report["first"]["component"], "nodes")
        self.assertEqual(report["first"]["onset_utc"], format_utc(T0 + 120))
        self.assertEqual(report["first_failure"]["how"], "API timeouts (504)")
        self.assertEqual(report["capacity_users"], 10)
        self.assertEqual([s["result"] for s in report["steps"]], ["PASS", "FAIL"])
        criteria = report["criteria"]
        self.assertEqual(criteria["overload_recovery_errors"]["status"], "PASS")
        self.assertTrue(criteria["orders_reconciled"]["passed"])
        self.assertTrue(criteria["no_crash_loop"]["passed"])
        self.assertTrue(criteria["backlog_drained"]["passed"])
        self.assertTrue(report["passed"])
        self.assertIn("First component: nodes", printed)

    def test_late_errors_a_crash_loop_or_a_disruption_fail_the_recovery(self):
        sample = {
            "kind": "sample",
            "utc": format_utc(T0 + 399),
            "summary": {"pods": {"api": {"crashloop": 1, "restarts": 9}}},
        }
        (self.run / "cluster_samples.jsonl").write_text(json.dumps(sample) + "\n")
        action = {
            "kind": "action",
            "action": "rollout",
            "target": "deployment/api",
            "start_ts": T0 + 150,
            "end_ts": T0 + 160,
            "result": "ok",
        }
        (self.run / "disruptions.jsonl").write_text(json.dumps(action) + "\n")
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        self.assertFalse(report["criteria"]["no_crash_loop"]["passed"])
        self.assertEqual(report["criteria"]["no_crash_loop"]["crashloop_pods"], {"api": 1})
        # The last error comes 99 s after the rollout ended: within a 120 s deadline,
        # but not within 60 s.
        self.assertTrue(report["criteria"]["disruption_recovery_rollout"]["passed"])
        self.assertEqual(report["disruptions"][0]["action"], "rollout")
        code, _, report = self.analyze("--recovery-deadline", "60")
        self.assertFalse(report["criteria"]["disruption_recovery_rollout"]["passed"])

    def test_a_repeated_action_keeps_the_verdict_of_each_occurrence(self):
        actions = [
            {"kind": "action", "action": "rollout", "start_ts": T0 + 150, "end_ts": T0 + 160},
            {"kind": "action", "action": "rollout", "start_ts": T0 + 300, "end_ts": T0 + 310},
        ]
        for action in actions:
            action.update(target="deployment/api", result="ok")
        (self.run / "disruptions.jsonl").write_text(
            "".join(json.dumps(action) + "\n" for action in actions)
        )
        # The errors go on until 98 s after the first rollout: too late for a
        # 60 s deadline. The second rollout recovers in time.
        code, _, report = self.analyze("--recovery-deadline", "60")
        self.assertEqual(code, 1)
        self.assertFalse(report["criteria"]["disruption_recovery_rollout"]["passed"])
        self.assertTrue(report["criteria"]["disruption_recovery_rollout_2"]["passed"])
        self.assertFalse(report["passed"])

    def guard(self, actions, **changes):
        return {
            "kind": "guard",
            "passed": True,
            "problems": [],
            "dry_run": False,
            "schedule": [{"action": a, "at_s": 60 * i} for i, a in enumerate(actions)],
            **changes,
        }

    def write_records(self, *records):
        (self.run / "disruptions.jsonl").write_text(
            "".join(json.dumps(record) + "\n" for record in records)
        )

    def test_a_failures_run_must_show_that_the_driver_ran_its_schedule(self):
        manifest = json.loads((self.run / "manifest.json").read_text())
        manifest["scenario"]["name"] = "failures-under-load"
        (self.run / "manifest.json").write_text(json.dumps(manifest))
        # No record file: no failure was injected.
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        self.assertIn("no driver record", report["criteria"]["disruption_schedule"]["reason"])
        action = {
            "kind": "action",
            "action": "delete-pod",
            "target": "api-1",
            "start_ts": T0 + 300,
            "end_ts": T0 + 301,
            "result": "ok",
        }
        dry = self.guard(["delete-pod"], dry_run=True)
        for records, problem in (
            ((self.guard(["delete-pod"], passed=False, problems=["wrong context"]),), "refused"),
            ((dry, {**action, "dry_run": True}), "dry run"),
            ((self.guard(["delete-pod", "rollout"]), action), "1 of 2 scheduled"),
            ((self.guard(["delete-pod", "rollout"]), action, {"kind": "stopped"}), "stopped"),
        ):
            self.write_records(*records)
            _, _, report = self.analyze()
            coverage = report["criteria"]["disruption_schedule"]
            self.assertFalse(coverage["passed"], problem)
            self.assertIn(problem, " ".join(coverage["problems"]))
        # A dry run first, then the real run in the same file: the real run counts.
        self.write_records(dry, {**action, "dry_run": True}, self.guard(["delete-pod"]), action)
        code, printed, report = self.analyze("--recovery-deadline", "60")
        self.assertTrue(report["criteria"]["disruption_schedule"]["passed"], printed)
        self.assertEqual(len(report["disruptions"]), 1)
        self.assertEqual(code, 0, printed)

    def test_a_run_stopped_before_its_planned_end_fails(self):
        summary = json.loads((self.run / "summary.json").read_text())
        summary["test_stop_utc"] = format_utc(T0 + 340)
        (self.run / "summary.json").write_text(json.dumps(summary))
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        self.assertEqual(report["criteria"]["measurement_complete"]["status"], "FAIL")

    def test_the_analysis_uses_the_grid_step_of_the_export(self):
        self.write_export(interval_s=5)
        _, _, report = self.analyze()
        self.assertEqual(report["grid_interval_s"], 5.0)
        self.assertEqual(report["first"]["held_s"], 5 * 140)

    def test_an_empty_or_misaligned_export_fails(self):
        csv_path = self.run / "telemetry" / "telemetry.csv"
        header = csv_path.read_text().splitlines()[0]
        full = csv_path.read_text()
        csv_path.write_text(header + "\n")
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        present = report["criteria"]["telemetry_present"]
        self.assertFalse(present["passed"])
        self.assertEqual(present["rows"], 0)
        self.assertIsNone(report["first"])
        csv_path.write_text(full)
        self.write_export(alignment={"passed": False})
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        self.assertFalse(report["criteria"]["telemetry_aligned"]["passed"])
        (self.run / "telemetry" / "telemetry_report.json").unlink()
        err = StringIO()
        with mock.patch.object(sys, "stderr", err):
            self.assertEqual(analyze_stress.main(["--run-dir", str(self.run)]), 2)
        self.assertIn("telemetry_report.json", err.getvalue())

    def test_each_needed_source_must_have_data(self):
        manifest = json.loads((self.run / "manifest.json").read_text())
        manifest["scenario"]["name"] = "stress-database"
        (self.run / "manifest.json").write_text(json.dumps(manifest))
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        self.assertEqual(report["criteria"]["telemetry_present"]["missing"], ["data_samples"])
        manifest["scenario"]["name"] = "breakpoint"
        (self.run / "manifest.json").write_text(json.dumps(manifest))
        # Without the load balancer series, a Locust run misses them.
        csv_path = self.run / "telemetry" / "telemetry.csv"
        rows = [r for r in csv_path.read_text().splitlines() if ",lb_api_504_per_s," not in r]
        csv_path.write_text("\n".join(rows) + "\n")
        _, _, report = self.analyze()
        self.assertEqual(report["criteria"]["telemetry_present"]["missing"], ["load_balancer"])
        # An export that skipped Cloud Monitoring on purpose needs only the samples.
        self.write_export(sources={"cloud_monitoring": "skipped"})
        _, _, report = self.analyze()
        present = report["criteria"]["telemetry_present"]
        self.assertEqual((present["needed"], present["passed"]), (["cluster_samples"], True))

    def test_a_driver_that_acted_before_the_load_fails(self):
        manifest = json.loads((self.run / "manifest.json").read_text())
        manifest["scenario"]["name"] = "failures-under-load"
        (self.run / "manifest.json").write_text(json.dumps(manifest))
        action = {
            "kind": "action",
            "action": "delete-pod",
            "target": "api-1",
            "start_ts": T0 - 900,
            "end_ts": T0 - 899,
            "result": "ok",
        }
        self.write_records(self.guard(["delete-pod"]), action)
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        self.assertTrue(report["criteria"]["disruption_schedule"]["passed"])
        recovery = report["criteria"]["disruption_recovery_delete-pod"]
        self.assertFalse(recovery["passed"])
        self.assertIn("outside the load test", recovery["reason"])

    def test_a_truncated_record_file_loses_its_last_action(self):
        manifest = json.loads((self.run / "manifest.json").read_text())
        manifest["scenario"]["name"] = "failures-under-load"
        (self.run / "manifest.json").write_text(json.dumps(manifest))
        guard = json.dumps(self.guard(["delete-pod"]))
        (self.run / "disruptions.jsonl").write_text(guard + '\n{"kind": "action", "act')
        code, _, report = self.analyze()
        self.assertEqual(code, 1)
        self.assertIn(
            "0 of 1 scheduled", " ".join(report["criteria"]["disruption_schedule"]["problems"])
        )

    def test_without_the_telemetry_export_it_stops(self):
        shutil.rmtree(self.run / "telemetry")
        err = StringIO()
        with mock.patch.object(sys, "stderr", err):
            self.assertEqual(analyze_stress.main(["--run-dir", str(self.run)]), 2)
        self.assertIn("export_telemetry.py", err.getvalue())

    def test_an_async_check_run_reports_its_lost_and_duplicated_jobs(self):
        for name in ("summary.json", "requests.csv", "outcomes.json", "cluster_samples.jsonl"):
            (self.run / name).unlink()
        (self.run / "reconciliation.json").write_text(
            json.dumps(
                {
                    "problems": {},
                    "coverage_problems": [],
                    "unexpected_states": [],
                    "totals": {"notification": {"duplicates": 0, "outstanding": 0}},
                }
            )
        )
        code, _, report = self.analyze()
        self.assertEqual(code, 0)
        self.assertEqual(
            set(report["criteria"]),
            {"messages_reconciled", "backlog_drained", "telemetry_aligned", "telemetry_present"},
        )
        # A burst needs no cluster samples or load balancer series.
        self.assertEqual(report["criteria"]["telemetry_present"]["needed"], ["nodes", "pubsub"])
        self.assertEqual(report["grid_interval_s"], 1.0)
        # Without the reconciliation, lost or duplicated messages are unchecked.
        (self.run / "reconciliation.json").unlink()
        err = StringIO()
        with mock.patch.object(sys, "stderr", err):
            self.assertEqual(analyze_stress.main(["--run-dir", str(self.run)]), 2)
        self.assertIn("reconciliation.json", err.getvalue())
        (self.run / "reconciliation.json").write_text(
            json.dumps({"problems": {"pdf": ["lost"]}, "totals": {}})
        )
        code, _, report = self.analyze()
        self.assertEqual(code, 1)


class DataSamplerRunTest(unittest.TestCase):
    """run_load.py --sample-data starts the data sampler and waits for both VMs."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.args = mock.Mock(telemetry_targets=HERE.parent / "telemetry_targets.json")

    def tearDown(self):
        self.tmp.cleanup()

    def start(self, records):
        (self.dir / "data_samples.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records))
        process = mock.Mock()
        process.poll.return_value = None
        with mock.patch.object(run_load.subprocess, "Popen", return_value=process) as popen:
            result = run_load.start_data_sampler(self.args, self.dir)
        self.assertIn("sample_data.py", " ".join(popen.call_args.args[0]))
        return result, process

    def test_waits_for_a_sample_of_each_vm(self):
        (sampler, error), _ = self.start(
            [
                {"kind": "sample", "source": "postgres", "ts": 1, "values": {"connections": 1}},
                {"kind": "sample", "source": "redis", "ts": 1, "values": {"ping_ms": 1}},
            ]
        )
        self.assertIsNotNone(sampler)
        self.assertIsNone(error)

    def test_a_failed_first_sample_starts_no_load(self):
        (sampler, error), process = self.start(
            [{"kind": "sample", "source": "redis", "ts": 1, "values": {}, "error": "NOAUTH"}]
        )
        self.assertIsNone(sampler)
        self.assertIn("redis: NOAUTH", error)
        process.terminate.assert_called_once()

    def test_the_outcome_warns_about_failed_samples_and_dropped_sessions(self):
        records = [
            {"kind": "sample", "source": "postgres", "ts": 1, "values": {"connections": 1}},
            {"kind": "sample", "source": "redis", "ts": 2, "values": {}, "error": "x"},
            {"kind": "session", "source": "redis", "ts": 3, "error": "ended"},
        ]
        (self.dir / "data_samples.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records))
        process = mock.Mock()
        process.poll.return_value = None
        process.returncode = 0
        outcome = run_load.data_sampler_outcome(process, self.dir)
        self.assertEqual((outcome["samples"], outcome["samples_with_errors"]), (2, 1))
        self.assertEqual(outcome["dropped_sessions"], 1)
        self.assertIn("1 failed samples and 1 dropped sessions", outcome["warning"])

    def test_the_outcome_does_not_count_ssh_setup_notes_as_dropped_sessions(self):
        records = [
            {"kind": "note", "source": "postgres", "ts": 1, "note": "before the probe: x"},
            {"kind": "note", "source": "redis", "ts": 1, "note": "before the probe: x"},
            {"kind": "sample", "source": "postgres", "ts": 2, "values": {"connections": 1}},
            {"kind": "sample", "source": "redis", "ts": 2, "values": {}},
        ]
        (self.dir / "data_samples.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records))
        process = mock.Mock()
        process.poll.return_value = None
        process.returncode = 0
        outcome = run_load.data_sampler_outcome(process, self.dir)
        self.assertEqual(outcome["samples"], 2)
        self.assertEqual(outcome["dropped_sessions"], 0)
        self.assertIsNone(outcome["warning"])


if __name__ == "__main__":
    unittest.main()
