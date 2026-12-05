"""Planned failures during a load run (P8): the guard, the plan and the actions.

``disrupt.py`` deletes an API pod, drains a node that runs an API pod or
restarts the API Deployment (a rolling release of the same image) while a
load test runs, and records the start and the end of each action. The
analysis then counts the request errors in each disruption window.

Every action changes the cluster, so the driver refuses to start unless
the kubectl context, the project and the cluster nodes all match the
intended cluster of ``telemetry_targets.json``. Every kubectl call names
that context, so a change of the current context during the run cannot
redirect an action.

The module runs kubectl through a ``runner`` function, so the unit tests
give it recorded answers and never reach a cluster.
"""

from __future__ import annotations

import json
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass, field

from .telemetry import deployment_of, format_utc

ACTIONS = ("delete-pod", "drain-node", "rollout")


class DisruptionError(RuntimeError):
    """The driver must not act, or an action failed."""


def expected_context(targets: dict) -> str:
    """The kubectl context that ``gcloud container clusters get-credentials`` writes."""
    cluster = targets["cluster"]
    return f"gke_{targets['project']}_{cluster['location']}_{cluster['name']}"


@dataclass(frozen=True)
class Step:
    action: str
    at_s: float


def parse_schedule(text: str) -> list[Step]:
    """Parse ``action@seconds`` pairs, for example ``delete-pod@300,rollout@900``.

    The seconds count from the start of the driver. The steps must be in
    time order, because the driver runs one action at a time.
    """
    steps = []
    for part in text.split(","):
        action, sep, at = part.strip().partition("@")
        if not sep or action not in ACTIONS:
            raise DisruptionError(
                f"Unknown schedule entry {part.strip()!r}. Use action@seconds with an action "
                f"of {', '.join(ACTIONS)}."
            )
        try:
            seconds = float(at)
        except ValueError:
            raise DisruptionError(f"{part.strip()!r}: {at!r} is not a number of seconds.") from None
        if seconds < 0:
            raise DisruptionError(f"{part.strip()!r}: the time cannot be negative.")
        steps.append(Step(action, seconds))
    if [s.at_s for s in steps] != sorted(s.at_s for s in steps):
        raise DisruptionError("List the schedule in time order.")
    return steps


Runner = Callable[[list[str], float], tuple[int, str, str]]


def run_command(command: list[str], timeout: float) -> tuple[int, str, str]:
    """Run a command and return the exit code, standard output and standard error."""
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return 124, "", f"timed out after {timeout} s"
    except OSError as error:
        return 127, "", str(error)
    return done.returncode, done.stdout, done.stderr


@dataclass
class Kubectl:
    """kubectl with a fixed context and namespace.

    ``read`` always runs. ``act`` runs only when ``dry_run`` is false; in a
    dry run it records the command and returns success.
    """

    context: str
    namespace: str
    dry_run: bool
    runner: Runner = run_command
    commands: list[dict] = field(default_factory=list)

    def _command(self, args: list[str]) -> list[str]:
        return ["kubectl", f"--context={self.context}", *args]

    def read(self, args: list[str], timeout: float = 60) -> str:
        code, out, err = self.runner(self._command(args), timeout)
        if code != 0:
            raise DisruptionError(f"kubectl {' '.join(args)} failed: {err.strip()[-300:]}")
        return out

    def read_json(self, args: list[str]) -> dict:
        out = self.read([*args, "-o", "json"])
        try:
            return json.loads(out)
        except json.JSONDecodeError:
            raise DisruptionError(f"kubectl {' '.join(args)} gave no JSON.") from None

    def act(self, args: list[str], timeout: float = 900) -> str:
        command = self._command(args)
        entry = {"utc": format_utc(time.time()), "command": command, "dry_run": self.dry_run}
        self.commands.append(entry)
        if self.dry_run:
            return ""
        code, out, err = self.runner(command, timeout)
        entry["exit_code"] = code
        if code != 0:
            raise DisruptionError(f"{' '.join(command)} failed: {err.strip()[-300:]}")
        return out


def check_guard(
    targets: dict,
    given_context: str,
    given_project: str,
    current_context: str | None,
    nodes: dict,
    deployments: dict,
) -> list[str]:
    """Each reason why the driver must not act on this cluster. Empty means go.

    The operator names the context and the project, and both must match
    the targets file. The current kubectl context must be the same, so the
    operator's own kubectl commands during the run go to the same cluster.
    Each node's provider ID must name the project and the zone of the
    targets, and the namespace must hold the API Deployment.
    """
    problems = []
    expected = expected_context(targets)
    if given_project != targets["project"]:
        problems.append(
            f"--project is {given_project!r}, but the targets name {targets['project']!r}."
        )
    if given_context != expected:
        problems.append(f"--context is {given_context!r}, but the targets give {expected!r}.")
    if current_context != given_context:
        problems.append(
            f"The current kubectl context is {current_context!r}, not {given_context!r}."
        )
    prefix = f"gce://{targets['project']}/{targets['cluster']['location']}/"
    items = nodes.get("items", [])
    if not items:
        problems.append("The cluster has no nodes.")
    for node in items:
        provider = node.get("spec", {}).get("providerID", "")
        if not provider.startswith(prefix):
            problems.append(
                f"Node {node['metadata']['name']} is {provider!r}, not in {prefix[:-1]}."
            )
    names = {d["metadata"]["name"] for d in deployments.get("items", [])}
    api = targets["deployments"]["api"]
    if api not in names:
        problems.append(
            f"The namespace {targets['cluster']['namespace']} has no Deployment {api!r}."
        )
    return problems


def _ready(pod: dict) -> bool:
    for condition in pod.get("status", {}).get("conditions") or []:
        if condition.get("type") == "Ready":
            return condition.get("status") == "True"
    return False


def api_pods(pods: dict, targets: dict) -> list[dict]:
    """The ready API pods that are not terminating, by name."""
    selected = [
        pod
        for pod in pods.get("items", [])
        if deployment_of(pod["metadata"]["name"], {"api": targets["deployments"]["api"]}) == "api"
        and not pod["metadata"].get("deletionTimestamp")
        and _ready(pod)
    ]
    return sorted(selected, key=lambda pod: pod["metadata"]["name"])


def choose_pod(pods: dict, targets: dict) -> str:
    """The API pod to delete: the first ready pod by name, so a plan is repeatable."""
    ready = api_pods(pods, targets)
    if not ready:
        raise DisruptionError("No ready API pod to delete.")
    return ready[0]["metadata"]["name"]


def choose_node(pods: dict, nodes: dict, targets: dict, allow_single_node: bool) -> str:
    """The node to drain: the node that runs the most ready API pods.

    A tie goes to the node name that sorts first. Draining the only ready
    node stops the whole shop until the autoscaler adds a node, so it
    needs ``allow_single_node``.
    """
    ready_nodes = [
        node["metadata"]["name"]
        for node in nodes.get("items", [])
        if not node.get("spec", {}).get("unschedulable")
        and any(
            c.get("type") == "Ready" and c.get("status") == "True"
            for c in node.get("status", {}).get("conditions") or []
        )
    ]
    if len(ready_nodes) < 2 and not allow_single_node:
        raise DisruptionError(
            "The cluster has fewer than two ready nodes, so a drain would stop every pod. "
            "Pass --allow-single-node to drain anyway."
        )
    counts: dict[str, int] = {}
    for pod in api_pods(pods, targets):
        node = pod.get("spec", {}).get("nodeName")
        if node in ready_nodes:
            counts[node] = counts.get(node, 0) + 1
    if not counts:
        raise DisruptionError("No ready node runs a ready API pod.")
    return sorted(counts, key=lambda name: (-counts[name], name))[0]


def deployment_ready(deployment: dict) -> bool:
    """The rollout of the Deployment is complete and every replica is ready."""
    spec = deployment.get("spec", {}).get("replicas", 0)
    status = deployment.get("status", {})
    return (
        status.get("observedGeneration", 0) >= deployment.get("metadata", {}).get("generation", 0)
        and status.get("updatedReplicas", 0) == spec
        and status.get("readyReplicas", 0) == spec
        and status.get("availableReplicas", 0) == spec
        and status.get("replicas", 0) == spec
    )


def wait_ready(
    kubectl: Kubectl,
    deployment: str,
    timeout_s: float,
    poll_s: float = 5,
    clock: Callable[[], float] = time.time,
    sleep: Callable[[float], None] = time.sleep,
) -> float:
    """Wait until the Deployment is ready again and return the time when it was.

    A dry run does not wait: nothing changed.
    """
    if kubectl.dry_run:
        return clock()
    deadline = clock() + timeout_s
    while True:
        state = kubectl.read_json(["-n", kubectl.namespace, "get", "deployment", deployment])
        if deployment_ready(state):
            return clock()
        if clock() >= deadline:
            raise DisruptionError(
                f"Deployment {deployment} was not ready {timeout_s} s after the action."
            )
        sleep(poll_s)
