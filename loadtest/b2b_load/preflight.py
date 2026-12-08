"""Check that the cluster runs the API scaling mode of a fixed or HPA run.

``run_load.py`` records the mode of a run, but the cluster decides it: a
release without ``B2B_API_SCALING=fixed`` applies the HPA again, and a
fixed release removes it. Before a ``fixed`` or ``hpa`` run, the preflight
reads the nodes, the HPA and the Deployments of the namespace and refuses
the run when the cluster is not at the start state of that mode:

- ``hpa``: the HPA exists, can compute a replica count, and the API runs
  its minimum replica count, all ready, on one node. This is the baseline
  that ``infra/scripts/k5-ramp.sh`` waits for. When the sizing profile keeps
  API headroom (``infra/kubernetes/api-headroom.yaml``), its placeholder
  pods are all ready on one more node. A node pool that keeps more nodes
  as its minimum (the trial-max profile keeps its cap, #341) rests on that
  many nodes instead.
- ``fixed``: no HPA exists, and the API runs the fixed replica count that
  the operator gives, all ready.
- ``hpa`` with a warm start: the HPA exists and can compute a replica count,
  and the API rollout is complete, at any replica and node count. The
  catalogue scenarios that do not measure the reaction from the baseline
  use it, so they need not wait for the cluster to scale down.

The helpers use only the standard library and take the parsed answer of
``kubectl get nodes,hpa,deployments -n <namespace> -o json`` and of the
cluster autoscaler status ConfigMap, so the unit tests run on recorded
answers.
"""

from __future__ import annotations

import re

PREFLIGHT_MODES = ("fixed", "hpa")

# The API replica counts of a fixed release: the K2 bounds (08-gke.md, K5)
# up to the 20 pods of the trial-maximum profile.
FIXED_REPLICAS = tuple(range(1, 21))

# The baseline of the HPA, its minimum of API pods (one by default, three
# in the trial-max sizing profile) with the storefront and the worker, fits
# on one node (infra/README.md, "Sizing profiles"). A second node at the
# start would give the HPA arm capacity that it must otherwise wait for.
HPA_BASELINE_NODES = 1

# The placeholder pods that keep room for new API pods (#69). The release
# keeps at most one node of them, so a baseline with headroom has one more
# node, which the run is meant to have.
HEADROOM_DEPLOYMENT = "api-headroom"

# GKE writes the state of the cluster autoscaler, with the minimum and the
# maximum of each node pool, into this ConfigMap.
AUTOSCALER_STATUS = ("kube-system", "cluster-autoscaler-status")
_MIN_SIZE = re.compile(r"^\s*minSize:\s*(\d+)\s*$", re.MULTILINE)


class PreflightError(ValueError):
    """The kubectl answer does not have the expected form."""


def _count(number: int, noun: str) -> str:
    return f"{number} {noun}" if number == 1 else f"{number} {noun}s"


def _condition(conditions: list | None, kind: str) -> str | None:
    for condition in conditions or []:
        if condition.get("type") == kind:
            return condition.get("status")
    return None


def pool_min_nodes(status: dict | None) -> int | None:
    """The nodes that the cluster autoscaler keeps: the sum of the pool minimums.

    ``status`` is the parsed ``cluster-autoscaler-status`` ConfigMap. Its
    ``data.status`` is YAML text with a ``minSize`` for each node pool.
    Return ``None`` when the answer is missing or names no minimum.
    """
    text = ((status or {}).get("data") or {}).get("status")
    if not isinstance(text, str):
        return None
    sizes = [int(size) for size in _MIN_SIZE.findall(text)]
    return sum(sizes) if sizes else None


def observe(
    objects: dict, deployment: str, hpa: str, autoscaler_status: dict | None = None
) -> dict:
    """Summarize the scaling state from the kubectl answers.

    Return the HPA (``None`` when it does not exist), the API Deployment
    (``None`` when it does not exist), the node counts and the node pool
    minimum (``None`` when the autoscaler status is not available).
    """
    if not isinstance(objects, dict) or not isinstance(objects.get("items"), list):
        raise PreflightError("the kubectl answer is not a list of objects")
    items = objects["items"]
    nodes = [item for item in items if item.get("kind") == "Node"]
    observed: dict = {
        "hpa": None,
        "api": None,
        "headroom": None,
        "nodes": len(nodes),
        "ready_nodes": sum(
            1 for n in nodes if _condition(n.get("status", {}).get("conditions"), "Ready") == "True"
        ),
        "pool_min_nodes": pool_min_nodes(autoscaler_status),
    }
    for item in items:
        name = item.get("metadata", {}).get("name")
        spec = item.get("spec", {})
        status = item.get("status", {})
        if item.get("kind") == "HorizontalPodAutoscaler" and name == hpa:
            target = spec.get("scaleTargetRef", {})
            observed["hpa"] = {
                "name": name,
                "target": f"{target.get('kind')}/{target.get('name')}",
                # The API server sets minReplicas to 1 when the manifest omits it.
                "min_replicas": spec.get("minReplicas", 1),
                "max_replicas": spec.get("maxReplicas"),
                "current_replicas": status.get("currentReplicas"),
                "desired_replicas": status.get("desiredReplicas"),
                "able_to_scale": _condition(status.get("conditions"), "AbleToScale"),
                "scaling_active": _condition(status.get("conditions"), "ScalingActive"),
            }
        elif item.get("kind") == "Deployment" and name == HEADROOM_DEPLOYMENT:
            observed["headroom"] = {
                "spec_replicas": spec.get("replicas", 1),
                "ready_replicas": status.get("readyReplicas", 0),
            }
        elif item.get("kind") == "Deployment" and name == deployment:
            # Kubernetes omits the zero counts from the status.
            observed["api"] = {
                "name": name,
                "spec_replicas": spec.get("replicas", 1),
                "replicas": status.get("replicas", 0),
                "updated_replicas": status.get("updatedReplicas", 0),
                "ready_replicas": status.get("readyReplicas", 0),
                "terminating_replicas": status.get("terminatingReplicas", 0),
                "generation": item.get("metadata", {}).get("generation"),
                "observed_generation": status.get("observedGeneration"),
            }
    return observed


def _headroom_nodes(observed: dict) -> int:
    headroom = observed.get("headroom")
    return 1 if headroom and headroom["spec_replicas"] > 0 else 0


def expected_state(
    mode: str, observed: dict, fixed_replicas: int | None, warm: bool = False
) -> dict:
    """The start state of the mode: the HPA, the API replica count and the nodes.

    In ``hpa`` mode the replica count is the HPA minimum, so it is ``None``
    when the HPA is missing. The node count of a fixed run is not part of
    its start state: its pods do not wait for a node during the run.
    """
    if mode == "hpa" and warm:
        return {"hpa": True, "api_replicas": None, "nodes": None}
    if mode == "hpa":
        replicas = observed["hpa"]["min_replicas"] if observed["hpa"] else None
        baseline = HPA_BASELINE_NODES + _headroom_nodes(observed)
        return {
            "hpa": True,
            "api_replicas": replicas,
            "nodes": max(baseline, observed.get("pool_min_nodes") or 0),
        }
    if mode == "fixed":
        return {"hpa": False, "api_replicas": fixed_replicas, "nodes": None}
    raise ValueError(f"no preflight for mode {mode}")


def differences(
    mode: str,
    observed: dict,
    fixed_replicas: int | None,
    namespace: str,
    deployment: str,
    hpa: str,
    warm: bool = False,
) -> list[str]:
    """Each way in which the cluster differs from the start state of the mode.

    An empty list means the run can start.
    """
    expected = expected_state(mode, observed, fixed_replicas, warm)
    found: list[str] = []
    state = observed["hpa"]
    if mode == "hpa":
        if state is None:
            found.append(
                f"the HPA {hpa} does not exist in namespace {namespace}, so the API has a fixed "
                "replica count. Run infra/scripts/deploy-release.sh without B2B_API_SCALING."
            )
        else:
            if state["target"] != f"Deployment/{deployment}":
                found.append(f"the HPA {hpa} scales {state['target']}, not Deployment/{deployment}")
            if state["scaling_active"] != "True":
                found.append(
                    f"the HPA {hpa} cannot compute a replica count from the CPU use "
                    f"(ScalingActive={state['scaling_active']}). Check the metrics server."
                )
    elif state is not None:
        found.append(
            f"the HPA {hpa} exists in namespace {namespace}, so it scales the API. Run "
            f"B2B_API_SCALING=fixed B2B_API_REPLICAS={fixed_replicas} "
            "infra/scripts/deploy-release.sh."
        )

    api = observed["api"]
    want = expected["api_replicas"]
    if api is None:
        found.append(f"the Deployment {deployment} does not exist in namespace {namespace}")
    elif want is None and warm:
        # A warm start needs a complete rollout at the current count.
        spec = api["spec_replicas"]
        if api["ready_replicas"] < spec or api["updated_replicas"] < spec:
            found.append(
                f"the API has {api['ready_replicas']} ready and {api['updated_replicas']} "
                f"updated of {_count(spec, 'pod')}. Wait for the rollout to end."
            )
        if api["terminating_replicas"]:
            found.append(f"the API has {_count(api['terminating_replicas'], 'terminating pod')}")
        if api["observed_generation"] != api["generation"]:
            found.append(
                f"the Deployment status is from generation {api['observed_generation']}, not "
                f"{api['generation']}. Wait for the rollout to end."
            )
    elif want is not None:
        if api["spec_replicas"] != want:
            found.append(f"the API runs {_count(api['spec_replicas'], 'replica')}, not {want}")
        counts = {
            "existing": api["replicas"],
            "updated": api["updated_replicas"],
            "ready": api["ready_replicas"],
        }
        not_ready = {key: value for key, value in counts.items() if value != want}
        if not_ready:
            listed = ", ".join(f"{value} {key}" for key, value in not_ready.items())
            found.append(
                f"the API has {listed} of {_count(want, 'pod')}. Wait for the rollout to end."
            )
        if api["terminating_replicas"]:
            found.append(f"the API has {_count(api['terminating_replicas'], 'terminating pod')}")
        if api["observed_generation"] != api["generation"]:
            found.append(
                f"the Deployment status is from generation {api['observed_generation']}, not "
                f"{api['generation']}. Wait for the rollout to end."
            )

    headroom = observed.get("headroom")
    if mode == "hpa" and not warm and _headroom_nodes(observed):
        if headroom["ready_replicas"] != headroom["spec_replicas"]:
            found.append(
                f"the API headroom {HEADROOM_DEPLOYMENT} has {headroom['ready_replicas']} of "
                f"{_count(headroom['spec_replicas'], 'placeholder pod')} ready. Wait for its node."
            )
    if expected["nodes"] is not None and observed["nodes"] != expected["nodes"]:
        if observed["nodes"] < (observed.get("pool_min_nodes") or 0):
            hint = (
                "The node pool keeps that many nodes, and infra/scripts/session-recreate.sh "
                "adds the missing ones."
            )
        else:
            hint = (
                "The cluster autoscaler removes an unused node about ten minutes after the "
                "load ends."
            )
        found.append(
            f"the cluster has {_count(observed['nodes'], 'node')}, not {expected['nodes']}. {hint}"
        )
    return found


# Differences that end on their own within the grace period of a pod: API
# pods that still terminate, and a Deployment whose pods are not all ready
# yet, as in a scale-in by the HPA.
TRANSIENT = ("terminating pod", "Wait for the rollout to end")


def only_transient(differences: list[str]) -> bool:
    """Whether every difference ends on its own (see TRANSIENT)."""
    return bool(differences) and all(
        any(mark in item for mark in TRANSIENT) for item in differences
    )


def preflight(
    objects: dict,
    mode: str,
    fixed_replicas: int | None,
    namespace: str,
    deployment: str,
    hpa: str,
    warm: bool = False,
    autoscaler_status: dict | None = None,
) -> dict:
    """Check the cluster for a run of the mode and return the record for the manifest.

    The record holds the expected and the observed state and the
    differences. ``passed`` is true only when there are none.
    """
    if warm and mode != "hpa":
        raise ValueError("only an hpa run has a warm start")
    observed = observe(objects, deployment, hpa, autoscaler_status)
    found = differences(mode, observed, fixed_replicas, namespace, deployment, hpa, warm)
    return {
        "mode": mode,
        "warm_start": warm,
        "namespace": namespace,
        "expected": expected_state(mode, observed, fixed_replicas, warm),
        "observed": observed,
        "differences": found,
        "passed": not found,
    }
