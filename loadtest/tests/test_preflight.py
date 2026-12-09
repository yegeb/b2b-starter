"""Tests of the scaling mode preflight of fixed and HPA runs.

fixtures/preflight/objects-hpa-two-nodes.json is the answer of
``kubectl get nodes,hpa,deployments -n b2b -o json`` from the deployed
cluster on 3 December 2026, after the K5 ramps, reduced to the fields that
the preflight reads. The HPA ran the API at its minimum of one pod, and the
second node was still up. The other cluster states are changes of that
answer. AUTOSCALER_STATUS is the ``status`` text of the
``kube-system/cluster-autoscaler-status`` ConfigMap of 8 December 2026,
reduced to one node pool. No test needs a cluster.
"""

import copy
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import run_load  # noqa: E402
from b2b_load.preflight import PreflightError, observe, pool_min_nodes, preflight  # noqa: E402

RECORDED = json.loads((HERE / "fixtures" / "preflight" / "objects-hpa-two-nodes.json").read_text())


def item(objects, kind, name=None):
    return next(
        i
        for i in objects["items"]
        if i["kind"] == kind and (name is None or i["metadata"]["name"] == name)
    )


def hpa_baseline():
    """The recorded answer after the cluster autoscaler removed the second node."""
    objects = copy.deepcopy(RECORDED)
    objects["items"].remove(item(objects, "Node"))
    return objects


def fixed(replicas, nodes=2):
    """A fixed release: no HPA, and the API at ``replicas`` ready pods."""
    objects = copy.deepcopy(RECORDED)
    objects["items"].remove(item(objects, "HorizontalPodAutoscaler"))
    if nodes == 1:
        objects["items"].remove(item(objects, "Node"))
    api = item(objects, "Deployment", "api")
    api["spec"]["replicas"] = replicas
    for key in ("replicas", "updatedReplicas", "readyReplicas", "availableReplicas"):
        api["status"][key] = replicas
    return objects


def with_headroom(objects, replicas, ready):
    """Add the API headroom Deployment with ``replicas`` placeholders, ``ready`` of them ready."""
    status = {"replicas": replicas, "readyReplicas": ready} if ready else {"replicas": replicas}
    objects["items"].append(
        {
            "kind": "Deployment",
            "metadata": {"name": "api-headroom", "generation": 1},
            "spec": {"replicas": replicas},
            "status": status,
        }
    )
    return objects


AUTOSCALER_STATUS = """autoscalerStatus: Running
clusterWide:
  health:
    status: Healthy
nodeGroups:
- health:
    cloudProviderTarget: 3
    maxSize: 6
    minSize: {min_size}
    status: Healthy
  name: https://www.googleapis.com/compute/v1/projects/b2b-starter-48a/zones/us-central1-a/instanceGroups/gke-b2b-gke-b2b-pool-3fefaf71-grp
time: 2026-12-08 16:58:38.629258561 +0000 UTC
"""


def autoscaler(min_size):
    """The ConfigMap answer for a node pool with the minimum ``min_size``."""
    return {"kind": "ConfigMap", "data": {"status": AUTOSCALER_STATUS.format(min_size=min_size)}}


def with_nodes(objects, count):
    """The answer with ``count`` copies of its first node."""
    node = item(objects, "Node")
    objects["items"] = [i for i in objects["items"] if i["kind"] != "Node"]
    for index in range(count):
        copied = copy.deepcopy(node)
        copied["metadata"]["name"] = f"node-{index}"
        objects["items"].append(copied)
    return objects


def check(objects, mode, fixed_replicas=None, autoscaler_status=None):
    return preflight(
        objects, mode, fixed_replicas, "b2b", "api", "api", autoscaler_status=autoscaler_status
    )


class ObserveTest(unittest.TestCase):
    def test_summarizes_the_recorded_answer(self):
        observed = observe(RECORDED, "api", "api")
        self.assertEqual((observed["nodes"], observed["ready_nodes"]), (2, 2))
        self.assertEqual(
            {key: observed["hpa"][key] for key in ("target", "min_replicas", "max_replicas")},
            {"target": "Deployment/api", "min_replicas": 1, "max_replicas": 4},
        )
        self.assertEqual(observed["hpa"]["scaling_active"], "True")
        self.assertEqual(observed["api"]["spec_replicas"], 1)
        self.assertEqual(observed["api"]["ready_replicas"], 1)
        self.assertEqual(observed["api"]["generation"], observed["api"]["observed_generation"])

    def test_a_missing_hpa_and_missing_status_counts(self):
        objects = fixed(4)
        status = item(objects, "Deployment", "api")["status"]
        del status["readyReplicas"], status["terminatingReplicas"]
        observed = observe(objects, "api", "api")
        self.assertIsNone(observed["hpa"])
        self.assertEqual(observed["api"]["ready_replicas"], 0)
        self.assertEqual(observed["api"]["terminating_replicas"], 0)

    def test_rejects_an_answer_that_is_not_a_list(self):
        with self.assertRaises(PreflightError):
            observe({"kind": "Status"}, "api", "api")

    def test_reads_the_node_pool_minimum(self):
        self.assertEqual(pool_min_nodes(autoscaler(6)), 6)
        self.assertEqual(observe(RECORDED, "api", "api", autoscaler(1))["pool_min_nodes"], 1)

    def test_adds_the_minimums_of_two_node_pools(self):
        status = autoscaler(5)
        status["data"]["status"] += "- health:\n    maxSize: 1\n    minSize: 1\n"
        self.assertEqual(pool_min_nodes(status), 6)

    def test_no_autoscaler_status_has_no_minimum(self):
        for answer in (None, {}, {"data": {}}, {"data": {"status": "autoscalerStatus: Running"}}):
            with self.subTest(answer=answer):
                self.assertIsNone(pool_min_nodes(answer))
        self.assertIsNone(observe(RECORDED, "api", "api")["pool_min_nodes"])


class HpaPreflightTest(unittest.TestCase):
    def test_passes_at_the_minimum_on_one_node(self):
        record = check(hpa_baseline(), "hpa")
        self.assertEqual(record["differences"], [])
        self.assertTrue(record["passed"])
        self.assertEqual(record["expected"], {"hpa": True, "api_replicas": 1, "nodes": 1})

    def test_refuses_the_recorded_second_node(self):
        record = check(RECORDED, "hpa")
        self.assertFalse(record["passed"])
        self.assertEqual(len(record["differences"]), 1)
        self.assertIn("2 nodes, not 1", record["differences"][0])

    def test_refuses_a_fixed_release(self):
        record = check(fixed(4), "hpa")
        self.assertIn("the HPA api does not exist in namespace b2b", record["differences"][0])
        self.assertIn("without B2B_API_SCALING", record["differences"][0])
        # Without the HPA there is no minimum to compare the replicas with.
        self.assertIsNone(record["expected"]["api_replicas"])

    def test_refuses_an_api_above_the_minimum(self):
        objects = hpa_baseline()
        api = item(objects, "Deployment", "api")
        api["spec"]["replicas"] = 3
        api["status"].update(replicas=3, updatedReplicas=3, readyReplicas=2)
        found = check(objects, "hpa")["differences"]
        self.assertIn("the API runs 3 replicas, not 1", found)
        self.assertIn("the API has 3 existing, 3 updated, 2 ready of 1 pod", found[1])

    def test_refuses_an_hpa_without_metrics(self):
        objects = hpa_baseline()
        for condition in item(objects, "HorizontalPodAutoscaler")["status"]["conditions"]:
            if condition["type"] == "ScalingActive":
                condition["status"] = "False"
        found = check(objects, "hpa")["differences"]
        self.assertEqual(len(found), 1)
        self.assertIn("ScalingActive=False", found[0])

    def test_a_baseline_with_headroom_has_its_node(self):
        # Two nodes: the baseline node and the node of the four placeholders.
        objects = with_headroom(copy.deepcopy(RECORDED), 4, 4)
        record = check(objects, "hpa")
        self.assertEqual(record["differences"], [])
        self.assertEqual(record["expected"]["nodes"], 2)

    def test_refuses_headroom_without_its_node(self):
        record = check(with_headroom(hpa_baseline(), 4, 4), "hpa")
        self.assertEqual(len(record["differences"]), 1)
        self.assertIn("1 node, not 2", record["differences"][0])

    def test_refuses_headroom_that_waits_for_its_node(self):
        found = check(with_headroom(copy.deepcopy(RECORDED), 4, 0), "hpa")["differences"]
        self.assertEqual(
            found,
            ["the API headroom api-headroom has 0 of 4 placeholder pods ready. Wait for its node."],
        )

    def test_no_headroom_pods_keep_the_one_node_baseline(self):
        record = check(with_headroom(hpa_baseline(), 0, 0), "hpa")
        self.assertEqual(record["differences"], [])
        self.assertEqual(record["expected"]["nodes"], 1)

    def test_a_pool_that_keeps_its_cap_rests_on_all_its_nodes(self):
        # trial-max (#341): six nodes at the minimum of six, three placeholders.
        objects = with_headroom(with_nodes(hpa_baseline(), 6), 3, 3)
        record = check(objects, "hpa", autoscaler_status=autoscaler(6))
        self.assertEqual(record["differences"], [])
        self.assertEqual(record["expected"]["nodes"], 6)
        self.assertEqual(record["observed"]["pool_min_nodes"], 6)

    def test_refuses_a_pool_below_its_minimum(self):
        objects = with_headroom(with_nodes(hpa_baseline(), 3), 3, 3)
        found = check(objects, "hpa", autoscaler_status=autoscaler(6))["differences"]
        self.assertEqual(len(found), 1)
        self.assertIn("3 nodes, not 6", found[0])
        self.assertIn("session-recreate.sh adds the missing ones", found[0])

    def test_a_minimum_below_the_baseline_keeps_the_baseline(self):
        objects = with_headroom(copy.deepcopy(RECORDED), 4, 4)
        record = check(objects, "hpa", autoscaler_status=autoscaler(1))
        self.assertEqual(record["differences"], [])
        self.assertEqual(record["expected"]["nodes"], 2)

    def test_a_warm_start_ignores_the_headroom(self):
        objects = with_headroom(hpa_baseline(), 4, 0)
        record = preflight(objects, "hpa", None, "b2b", "api", "api", warm=True)
        self.assertEqual(record["differences"], [])

    def test_refuses_an_hpa_of_another_target(self):
        objects = hpa_baseline()
        item(objects, "HorizontalPodAutoscaler")["spec"]["scaleTargetRef"]["name"] = "worker"
        self.assertIn(
            "the HPA api scales Deployment/worker, not Deployment/api",
            check(objects, "hpa")["differences"],
        )


class FixedPreflightTest(unittest.TestCase):
    def test_passes_with_the_expected_count(self):
        record = check(fixed(4), "fixed", 4)
        self.assertTrue(record["passed"])
        self.assertEqual(record["expected"], {"hpa": False, "api_replicas": 4, "nodes": None})
        self.assertEqual(record["observed"]["nodes"], 2)

    def test_the_node_count_is_only_recorded(self):
        self.assertTrue(check(fixed(1, nodes=2), "fixed", 1)["passed"])
        self.assertTrue(check(fixed(1, nodes=1), "fixed", 1)["passed"])

    def test_refuses_the_hpa(self):
        found = check(hpa_baseline(), "fixed", 1)["differences"]
        self.assertEqual(len(found), 1)
        self.assertIn("the HPA api exists in namespace b2b", found[0])
        self.assertIn("B2B_API_SCALING=fixed B2B_API_REPLICAS=1", found[0])

    def test_refuses_another_count(self):
        found = check(fixed(1), "fixed", 4)["differences"]
        self.assertIn("the API runs 1 replica, not 4", found)
        self.assertIn("1 existing, 1 updated, 1 ready of 4 pods", found[1])

    def test_refuses_an_unfinished_rollout(self):
        objects = fixed(4)
        api = item(objects, "Deployment", "api")
        api["metadata"]["generation"] = 38
        api["status"].update(replicas=5, updatedReplicas=2, readyReplicas=4, terminatingReplicas=1)
        found = check(objects, "fixed", 4)["differences"]
        self.assertEqual(
            found,
            [
                "the API has 5 existing, 2 updated of 4 pods. Wait for the rollout to end.",
                "the API has 1 terminating pod",
                "the Deployment status is from generation 37, not 38. Wait for the rollout to end.",
            ],
        )

    def test_refuses_a_missing_deployment(self):
        objects = fixed(4)
        objects["items"].remove(item(objects, "Deployment", "api"))
        self.assertEqual(
            check(objects, "fixed", 4)["differences"],
            ["the Deployment api does not exist in namespace b2b"],
        )


class RunLoadPreflightTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.fixtures = self.dir / "fixtures.json"
        self.fixtures.write_text(json.dumps({"batch": "b1", "slots": [{}] * 10}))

    def tearDown(self):
        self.tmp.cleanup()

    def argv(self, mode, *extra):
        return [
            mode,
            "--host",
            "https://shop.example",
            "--fixtures",
            str(self.fixtures),
            "--revision",
            "3a14382",
            "--out-dir",
            str(self.dir / "runs"),
            "--async-triggers",
            "paused" if mode in ("fixed", "hpa") else "absent",
            *extra,
        ]

    def rejects(self, *argv):
        with redirect_stderr(StringIO()) as err, self.assertRaises(SystemExit):
            run_load.parse_args(self.argv(*argv))
        return err.getvalue()

    def test_a_fixed_run_needs_its_replica_count(self):
        self.assertIn("needs --api-replicas", self.rejects("fixed"))
        self.assertIn("invalid choice", self.rejects("fixed", "--api-replicas", "21"))
        args = run_load.parse_args(self.argv("fixed", "--api-replicas", "4"))[0]
        self.assertEqual(args.api_replicas, 4)

    def test_other_modes_refuse_the_preflight_arguments(self):
        self.assertIn("only for fixed runs", self.rejects("hpa", "--api-replicas", "4"))
        self.assertIn("only for fixed runs", self.rejects("smoke", "--api-replicas", "1"))
        self.assertIn("only for fixed and hpa", self.rejects("smoke", "--skip-credentials"))

    def run_main(self, argv, objects):
        """Run main with a stand-in for gcloud, kubectl and Locust."""
        calls = []

        def kubectl_json(args, timeout):
            calls.append(("kubectl", args))
            return objects, None

        def credentials(cluster, project):
            calls.append(("gcloud", cluster["name"], cluster["location"], project))

        real_run = run_load.subprocess.run

        def run(command, *args, **kwargs):
            # Only the Locust command is replaced: git and platform still run.
            if command[1:3] == ["-m", "locust"]:
                return locust(command, *args, **kwargs)
            return real_run(command, *args, **kwargs)

        locust = mock.Mock(return_value=mock.Mock(returncode=0))
        with (
            mock.patch.object(run_load, "kubectl_json", kubectl_json),
            mock.patch.object(run_load, "cluster_credentials", credentials),
            mock.patch.object(run_load, "current_context", lambda: "gke_test"),
            mock.patch.object(run_load.subprocess, "run", run),
            # A stand-in sampler: a scenario with cluster checks needs one.
            mock.patch.object(run_load, "start_sampler", lambda a, d: (mock.Mock(), None)),
            mock.patch.object(run_load, "sampler_outcome", lambda s, d: {"warning": None}),
            redirect_stdout(StringIO()) as out,
            redirect_stderr(StringIO()) as err,
        ):
            status = run_load.main(self.argv(*argv))
        return status, calls, locust, out.getvalue(), err.getvalue()

    def test_a_refused_run_starts_no_load_and_keeps_its_run_id_free(self):
        status, calls, locust, _out, err = self.run_main(["fixed", "--api-replicas", "4"], RECORDED)
        self.assertEqual(status, 2)
        locust.assert_not_called()
        self.assertFalse((self.dir / "runs").exists())
        self.assertIn("not at the start state of the fixed mode", err)
        self.assertIn("the HPA api exists", err)
        self.assertIn("the API runs 1 replica, not 4", err)
        self.assertEqual(calls[0], ("gcloud", "b2b-gke", "us-central1-a", "b2b-starter-48a"))
        # The autoscaler status once, then the namespace objects.
        status_request = ["get", "configmap", "cluster-autoscaler-status", "-n", "kube-system"]
        self.assertEqual(calls[1], ("kubectl", [*status_request, "-o", "json"]))
        self.assertEqual(
            calls[2], ("kubectl", ["get", "nodes,hpa,deployments", "-n", "b2b", "-o", "json"])
        )

    def test_the_preflight_waits_for_a_scale_in_to_end(self):
        terminating = fixed(4)
        item(terminating, "Deployment", "api")["status"]["terminatingReplicas"] = 2
        # A scale-in in progress: one of the remaining pods is not ready yet.
        scaling_in = fixed(4)
        item(scaling_in, "Deployment", "api")["status"].update(
            readyReplicas=3, terminatingReplicas=1
        )
        answers = [terminating, scaling_in, fixed(4)]
        with (
            mock.patch.object(run_load, "kubectl_json", lambda _a, _t: (answers.pop(0), None)),
            mock.patch.object(run_load, "cluster_credentials", lambda _c, _p: None),
            mock.patch.object(run_load, "current_context", lambda: "gke_test"),
            mock.patch.object(run_load.time, "sleep", lambda _s: None),
        ):
            args, *_ = run_load.parse_args(
                self.argv("fixed", "--api-replicas", "4", "--users", "4")
            )
            record, error = run_load.check_cluster(args)
        self.assertIsNone(error)
        self.assertTrue(record["passed"])
        self.assertEqual(answers, [])

    def test_a_passed_preflight_goes_into_the_manifest(self):
        status, _calls, locust, out, _err = self.run_main(
            ["fixed", "--api-replicas", "4", "--users", "4"], fixed(4)
        )
        self.assertEqual(status, 0)
        locust.assert_called_once()
        self.assertIn("preflight passed: HPA absent, 4 API replicas ready, 2 nodes", out)
        manifest = json.loads(
            (self.dir / "runs" / "3a14382-b1-fixed-u4-r1" / "manifest.json").read_text()
        )
        self.assertEqual(manifest["api_replicas"], 4)
        record = manifest["cluster_preflight"]
        self.assertTrue(record["passed"])
        self.assertIsNone(record["observed"]["hpa"])
        self.assertEqual(record["observed"]["api"]["ready_replicas"], 4)
        self.assertEqual(record["observed"]["nodes"], 2)
        self.assertEqual(record["context"], "gke_test")
        self.assertEqual(record["credentials"], "gcloud dns endpoint")

    def test_skip_credentials_uses_the_current_context(self):
        status, calls, _locust, _out, _err = self.run_main(
            ["hpa", "--users", "4", "--skip-credentials"], hpa_baseline()
        )
        self.assertEqual(status, 0)
        self.assertEqual([call[0] for call in calls], ["kubectl", "kubectl"])
        manifest = json.loads(
            (self.dir / "runs" / "3a14382-b1-hpa-u4-r1" / "manifest.json").read_text()
        )
        self.assertEqual(manifest["cluster_preflight"]["credentials"], "current context")
        self.assertIsNone(manifest["api_replicas"])

    def test_an_unreadable_cluster_starts_no_load(self):
        with (
            mock.patch.object(run_load, "cluster_credentials", lambda *_: None),
            mock.patch.object(run_load, "kubectl_json", lambda *_: (None, "Forbidden")),
            redirect_stderr(StringIO()) as err,
        ):
            status = run_load.main(self.argv("hpa", "--users", "4"))
        self.assertEqual(status, 2)
        self.assertIn("kubectl cannot read the cluster (Forbidden)", err.getvalue())
        self.assertFalse((self.dir / "runs").exists())

    def test_smoke_and_calibration_do_not_read_the_cluster(self):
        for mode in ("smoke", "calibration"):
            with self.subTest(mode=mode):
                status, calls, locust, _out, _err = self.run_main([mode, "--users", "4"], None)
                self.assertEqual(status, 0)
                self.assertEqual(calls, [])
                locust.assert_called_once()
                run_dir = self.dir / "runs" / f"3a14382-b1-{mode}-u4-r1"
                manifest = json.loads((run_dir / "manifest.json").read_text())
                self.assertIsNone(manifest["cluster_preflight"])


if __name__ == "__main__":
    unittest.main()
