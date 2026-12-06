"""Tests of the failure driver (disrupt.py, b2b_load/disruption.py) with a fake kubectl."""

from __future__ import annotations

import json
import signal
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import disrupt  # noqa: E402
from b2b_load import disruption  # noqa: E402

TARGETS = json.loads((HERE.parent / "telemetry_targets.json").read_text())
CONTEXT = "gke_b2b-starter-48a_us-central1-a_b2b-gke"
PROJECT = "b2b-starter-48a"
# The commands that change the cluster. A dry run must never send one.
MUTATING = ("delete", "drain", "uncordon", "cordon", "restart")


def node(name: str, ready: bool = True, project: str = PROJECT, unschedulable: bool = False):
    return {
        "metadata": {"name": name},
        "spec": {
            "providerID": f"gce://{project}/us-central1-a/{name}",
            **({"unschedulable": True} if unschedulable else {}),
        },
        "status": {"conditions": [{"type": "Ready", "status": "True" if ready else "False"}]},
    }


def pod(name: str, node_name: str, ready: bool = True, terminating: bool = False):
    metadata = {"name": name}
    if terminating:
        metadata["deletionTimestamp"] = "2026-12-05T16:00:00Z"
    return {
        "metadata": metadata,
        "spec": {"nodeName": node_name},
        "status": {"conditions": [{"type": "Ready", "status": "True" if ready else "False"}]},
    }


NODES = {"items": [node("gke-b2b-gke-pool-a"), node("gke-b2b-gke-pool-b")]}
PODS = {
    "items": [
        pod("api-65f657b9d-khm4w", "gke-b2b-gke-pool-a"),
        pod("api-65f657b9d-zx2bq", "gke-b2b-gke-pool-b"),
        pod("api-65f657b9d-bcdfg", "gke-b2b-gke-pool-b"),
        pod("api-65f657b9d-aaaaa", "gke-b2b-gke-pool-a", terminating=True),
        pod("api-migrate-xk2lp", "gke-b2b-gke-pool-a"),
        pod("storefront-7d9c8b6f5-qwrtz", "gke-b2b-gke-pool-a"),
    ]
}
DEPLOYMENTS = {"items": [{"metadata": {"name": "api"}}, {"metadata": {"name": "storefront"}}]}
READY = {
    "metadata": {"generation": 4},
    "spec": {"replicas": 3},
    "status": {
        "observedGeneration": 4,
        "replicas": 3,
        "updatedReplicas": 3,
        "readyReplicas": 3,
        "availableReplicas": 3,
    },
}


class FakeKubectl:
    """Answer the read requests of the driver and record every command."""

    def __init__(self, current=CONTEXT, nodes=NODES, fail=(), stop_on=None):
        self.current = current
        self.nodes = nodes
        self.fail = fail
        self.stop_on = stop_on
        self.calls: list[list[str]] = []

    def __call__(self, command: list[str], timeout: float):
        self.calls.append(command)
        if command[:3] == ["kubectl", "config", "current-context"]:
            return 0, f"{self.current}\n", ""
        args = [part for part in command[1:] if not part.startswith("--context=")]
        if self.stop_on in args:
            # SIGINT or SIGTERM while kubectl runs.
            self.stop_on = None
            raise disrupt.Stop()
        if any(word in args for word in self.fail):
            return 1, "", "error: cannot evict pod as it would violate the pod's disruption budget"
        if "get" in args:
            kind = args[args.index("get") + 1]
            answer = {
                "nodes": self.nodes,
                "pods": PODS,
                "deployments": DEPLOYMENTS,
                "deployment": READY,
            }[kind]
            return 0, json.dumps(answer), ""
        return 0, "", ""

    def mutating(self) -> list[list[str]]:
        return [c for c in self.calls if any(word in c for word in MUTATING)]


class ScheduleTest(unittest.TestCase):
    def test_parses_actions_in_time_order(self):
        steps = disruption.parse_schedule("delete-pod@420, drain-node@840,rollout@1260")
        self.assertEqual(
            [(s.action, s.at_s) for s in steps],
            [("delete-pod", 420), ("drain-node", 840), ("rollout", 1260)],
        )

    def test_rejects_unknown_actions_bad_times_and_disorder(self):
        for text in ("reboot@10", "delete-pod", "delete-pod@soon", "rollout@-1", "rollout@9,x@1"):
            with self.assertRaises(disruption.DisruptionError, msg=text):
                disruption.parse_schedule(text)
        with self.assertRaises(disruption.DisruptionError):
            disruption.parse_schedule("rollout@600,delete-pod@300")


class GuardTest(unittest.TestCase):
    def problems(self, **changes):
        given = {
            "given_context": CONTEXT,
            "given_project": PROJECT,
            "current_context": CONTEXT,
            "nodes": NODES,
            "deployments": DEPLOYMENTS,
            **changes,
        }
        return disruption.check_guard(TARGETS, **given)

    def test_the_intended_cluster_passes(self):
        self.assertEqual(disruption.expected_context(TARGETS), CONTEXT)
        self.assertEqual(self.problems(), [])

    def test_each_mismatch_refuses(self):
        self.assertIn("--project", self.problems(given_project="other-project")[0])
        self.assertIn("--context", self.problems(given_context="gke_x_y_z")[0])
        self.assertIn("current kubectl context", self.problems(current_context="kind-local")[0])
        self.assertIn("current kubectl context", self.problems(current_context=None)[0])
        foreign = {"items": [node("gke-b2b-gke-pool-a", project="someone-else")]}
        self.assertIn("not in gce://b2b-starter-48a", self.problems(nodes=foreign)[0])
        self.assertIn("no nodes", self.problems(nodes={"items": []})[0])
        self.assertIn("no Deployment 'api'", self.problems(deployments={"items": []})[0])


class TargetTest(unittest.TestCase):
    def test_the_pod_is_the_first_ready_api_pod_by_name(self):
        # The terminating pod and the Job pod api-migrate-... are not candidates.
        self.assertEqual(disruption.choose_pod(PODS, TARGETS), "api-65f657b9d-bcdfg")
        with self.assertRaises(disruption.DisruptionError):
            disruption.choose_pod({"items": []}, TARGETS)

    def test_the_node_runs_the_most_ready_api_pods(self):
        self.assertEqual(disruption.choose_node(PODS, NODES, TARGETS, False), "gke-b2b-gke-pool-b")

    def test_draining_the_only_ready_node_needs_permission(self):
        single = {"items": [node("gke-b2b-gke-pool-b"), node("gke-b2b-gke-pool-a", ready=False)]}
        with self.assertRaises(disruption.DisruptionError):
            disruption.choose_node(PODS, single, TARGETS, False)
        self.assertEqual(disruption.choose_node(PODS, single, TARGETS, True), "gke-b2b-gke-pool-b")
        cordoned = {"items": [node("gke-b2b-gke-pool-a"), node("x", unschedulable=True)]}
        with self.assertRaises(disruption.DisruptionError):
            disruption.choose_node(PODS, cordoned, TARGETS, False)

    def test_a_deployment_is_ready_when_its_rollout_is_complete(self):
        self.assertTrue(disruption.deployment_ready(READY))
        for status in (
            {"readyReplicas": 2},
            {"updatedReplicas": 2},
            {"observedGeneration": 3},
            {"replicas": 4},
        ):
            state = {**READY, "status": {**READY["status"], **status}}
            self.assertFalse(disruption.deployment_ready(state), status)

    def test_waiting_gives_up_after_the_timeout(self):
        clock = iter(range(0, 1000, 5))
        not_ready = {**READY, "status": {**READY["status"], "readyReplicas": 1}}
        kubectl = disruption.Kubectl(
            CONTEXT, "b2b", False, lambda command, timeout: (0, json.dumps(not_ready), "")
        )
        with self.assertRaises(disruption.DisruptionError):
            disruption.wait_ready(kubectl, "api", 30, clock=lambda: next(clock), sleep=lambda _: 0)


class DriverTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.record = Path(self.tmp.name) / "run" / "disruptions.jsonl"

    def tearDown(self):
        self.tmp.cleanup()

    def drive(self, fake, *extra, schedule="delete-pod@0,drain-node@0,rollout@0", **changes):
        argv = [
            "--context",
            changes.get("context", CONTEXT),
            "--project",
            changes.get("project", PROJECT),
            "--schedule",
            schedule,
            "--record",
            str(self.record),
            "--settle",
            "0",
            *extra,
        ]
        out, err = StringIO(), StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = disrupt.main(argv, runner=fake, sleep=lambda _: None)
        return code, out.getvalue(), err.getvalue()

    def records(self) -> list[dict]:
        return [json.loads(line) for line in self.record.read_text().splitlines()]

    def test_a_dry_run_reads_and_plans_but_changes_nothing(self):
        fake = FakeKubectl()
        code, out, _ = self.drive(fake, "--dry-run")
        self.assertEqual(code, 0, out)
        self.assertEqual(fake.mutating(), [])
        guard, *actions = self.records()
        self.assertTrue(guard["passed"])
        self.assertEqual(
            guard["schedule"],
            [
                {"action": "delete-pod", "at_s": 0},
                {"action": "drain-node", "at_s": 0},
                {"action": "rollout", "at_s": 0},
            ],
        )
        self.assertEqual([a["action"] for a in actions], ["delete-pod", "drain-node", "rollout"])
        self.assertEqual(
            [a["target"] for a in actions],
            ["api-65f657b9d-bcdfg", "gke-b2b-gke-pool-b", "deployment/api"],
        )
        for action in actions:
            self.assertTrue(action["dry_run"])
            self.assertEqual(action["result"], "ok")
            self.assertLessEqual(action["start_ts"], action["end_ts"])
            self.assertTrue(action["start_utc"].endswith("Z"))
            self.assertTrue(all(entry["dry_run"] for entry in action["commands"]))
        drain = actions[1]["commands"]
        self.assertIn("drain", drain[0]["command"])
        self.assertIn("uncordon", drain[-1]["command"])
        self.assertIn("would run: kubectl --context=" + CONTEXT, out)

    def test_every_kubectl_call_names_the_context(self):
        fake = FakeKubectl()
        self.drive(fake, "--dry-run")
        for command in fake.calls:
            if command[:3] != ["kubectl", "config", "current-context"]:
                self.assertEqual(command[1], f"--context={CONTEXT}", command)

    def test_the_driver_refuses_another_cluster_and_acts_on_nothing(self):
        for fake, changes in (
            (FakeKubectl(), {"project": "other-project"}),
            (FakeKubectl(), {"context": "gke_other_us-central1-a_b2b-gke"}),
            (FakeKubectl(current="kind-local"), {}),
            (FakeKubectl(nodes={"items": [node("n", project="someone-else")]}), {}),
        ):
            code, _, err = self.drive(fake, **changes)
            self.assertEqual(code, 2, changes)
            self.assertIn("Refused:", err)
            self.assertEqual(fake.mutating(), [])
            guard = self.records()[-1]
            self.assertFalse(guard["passed"])

    def test_a_run_sends_the_actions_and_waits_for_the_api(self):
        fake = FakeKubectl()
        code, out, _ = self.drive(fake)
        self.assertEqual(code, 0, out)
        sent = [" ".join(c[2:]) for c in fake.mutating()]
        self.assertEqual(
            sent,
            [
                "-n b2b delete pod api-65f657b9d-bcdfg --wait=false",
                "drain gke-b2b-gke-pool-b --ignore-daemonsets --delete-emptydir-data "
                "--timeout=900s",
                "uncordon gke-b2b-gke-pool-b",
                "-n b2b rollout restart deployment/api",
            ],
        )
        for action in self.records()[1:]:
            self.assertFalse(action["dry_run"])
            self.assertIsNotNone(action["api_ready_utc"])

    def test_a_failed_drain_still_uncordons_the_node_and_fails_the_run(self):
        fake = FakeKubectl(fail=("drain",))
        code, out, _ = self.drive(fake, schedule="drain-node@0")
        self.assertEqual(code, 1, out)
        action = self.records()[-1]
        self.assertEqual(action["result"], "error")
        self.assertIn("disruption budget", action["error"])
        self.assertIn(["uncordon", "gke-b2b-gke-pool-b"], [c[2:] for c in fake.mutating()])

    def test_a_drained_node_that_the_autoscaler_removed_needs_no_uncordon(self):
        class Runner(FakeKubectl):
            def __call__(self, command, timeout):
                if "uncordon" in command:
                    self.calls.append(command)
                    node = command[-1]
                    return 1, "", f'Error from server (NotFound): nodes "{node}" not found'
                return super().__call__(command, timeout)

        code, out, _ = self.drive(Runner(), schedule="drain-node@0")
        self.assertEqual(code, 0, out)
        drained = self.records()[-1]
        self.assertEqual(drained["result"], "ok")
        self.assertTrue(drained["node_removed"])
        self.assertEqual(drained["uncordoned"], "gke-b2b-gke-pool-b")
        self.assertNotIn("error", drained)

    def test_another_failed_uncordon_fails_the_action(self):
        class Runner(FakeKubectl):
            def __call__(self, command, timeout):
                if "uncordon" in command:
                    self.calls.append(command)
                    return 1, "", 'Error from server (NotFound): nodes "another-node" not found'
                return super().__call__(command, timeout)

        code, _, _ = self.drive(Runner(), schedule="drain-node@0")
        self.assertEqual(code, 1)
        drained = self.records()[-1]
        self.assertEqual(drained["result"], "error")
        self.assertIn("uncordon failed", drained["error"])
        self.assertNotIn("uncordoned", drained)

    def test_a_stop_during_a_drain_uncordons_and_keeps_the_action_record(self):
        fake = FakeKubectl(stop_on="drain")
        code, _, err = self.drive(fake, schedule="delete-pod@0,drain-node@0,rollout@0")
        self.assertEqual(code, 130)
        self.assertIn("Stopped.", err)
        guard, deleted, drained, stopped = self.records()
        self.assertEqual(deleted["result"], "ok")
        self.assertEqual(drained["result"], "stopped")
        self.assertEqual(drained["target"], "gke-b2b-gke-pool-b")
        self.assertIn("end_ts", drained)
        self.assertEqual(stopped["kind"], "stopped")
        self.assertEqual(fake.mutating()[-1][2:], ["uncordon", "gke-b2b-gke-pool-b"])
        # The rollout after the stop did not run.
        self.assertNotIn("restart", [word for c in fake.calls for word in c])

    def test_a_failed_uncordon_after_a_stop_is_tried_again(self):
        class Runner(FakeKubectl):
            uncordons = 0

            def __call__(self, command, timeout):
                if "uncordon" in command:
                    self.uncordons += 1
                    self.calls.append(command)
                    if self.uncordons == 1:
                        raise disrupt.Stop()  # the signal arrives during the uncordon
                    if self.uncordons == 2:
                        return 1, "", "error: connection refused"
                    return 0, "", ""
                return super().__call__(command, timeout)

        fake = Runner(stop_on="drain")
        fake.stop_on = None
        code, _, _ = self.drive(fake, schedule="drain-node@0")
        self.assertEqual(code, 130)
        self.assertEqual(fake.uncordons, 3)
        drained = self.records()[1]
        self.assertEqual(drained["result"], "stopped")
        self.assertEqual(drained["uncordoned"], "gke-b2b-gke-pool-b")

    def test_the_driver_restores_the_signal_handlers(self):
        before = signal.getsignal(signal.SIGTERM)
        self.drive(FakeKubectl(), "--dry-run")
        self.assertIs(signal.getsignal(signal.SIGTERM), before)


if __name__ == "__main__":
    unittest.main()
