import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from b2b_load.telemetry import format_utc  # noqa: E402
from scale_up_timeline import main, report  # noqa: E402

START = 1_796_657_000
IP = "10.20.1.5"
POD = "api-7c5bd64f78-mnzd4"


def sample(offset, placement):
    return {"ts": START + offset, "summary": {"placement": placement}}


def api_pod(**facts):
    return {"deployment": "api", **facts}


def event(offset, reason, uid="current", field=None):
    return {
        "timestamp": format_utc(START + offset),
        "jsonPayload": {
            "reason": reason,
            "involvedObject": {
                "name": POD,
                "kind": "Pod",
                "namespace": "b2b",
                "uid": uid,
                "fieldPath": field,
            },
        },
    }


def request(offset, *, status=200, details="response_sent_by_backend"):
    return {
        "timestamp": format_utc(START + offset),
        "httpRequest": {"status": status, "serverIp": IP},
        "jsonPayload": {"statusDetails": details},
    }


class ScaleUpTimelineTest(unittest.TestCase):
    def test_joins_lifecycle_events_to_the_first_successful_gateway_request(self):
        lifecycle = {
            "uid": "current",
            "created": format_utc(START + 1),
            "scheduled": format_utc(START + 7),
        }
        samples = [
            sample(-1, {"old": api_pod(ip=IP)}),
            sample(2, {POD: api_pod(lifecycle=lifecycle)}),
            sample(10, {POD: api_pod(ip=IP, node="new-node", lifecycle=lifecycle)}),
            sample(
                25,
                {
                    POD: api_pod(
                        ip=IP,
                        node="new-node",
                        ready=True,
                        lifecycle={**lifecycle, "ready": format_utc(START + 21)},
                    ),
                },
            ),
        ]
        events = [
            event(18, "Started", field="spec.containers{api}"),
            event(9, "FailedMount"),
            event(5, "Pulling", uid="another-pod"),
            event(10, "Pulling", field="spec.containers{sidecar}"),
            event(20, "Pulled"),
            event(12, "Pulling"),
            event(17, "Pulled"),
        ]
        result = report(
            samples,
            events,
            [
                request(5),
                request(20, status=503),
                request(21, details="response_from_cache"),
                request(23),
                request(22),
                request(26),
            ],
            START,
            START + 30,
            "b2b",
        )
        self.assertEqual(len(result["pods"]), 1)
        row = result["pods"][0]
        self.assertEqual(row["pod"], POD)
        self.assertEqual(row["node"], "new-node")
        self.assertEqual(row["utc"]["mount_failure"], format_utc(START + 9))
        self.assertEqual(row["utc"]["first_request"], format_utc(START + 22))
        self.assertEqual(row["seconds"]["creation_to_scheduled"], 6)
        self.assertEqual(row["seconds"]["image_pull"], 5)
        self.assertEqual(row["seconds"]["container_start_to_ready"], 3)
        self.assertEqual(row["seconds"]["container_start_to_ready_observed"], 7)
        self.assertEqual(row["seconds"]["scheduled_to_first_request"], 15)

    def test_older_samples_leave_unobserved_timestamps_out(self):
        samples = [
            sample(-1, {"old": api_pod(ip=IP)}),
            sample(5, {POD: api_pod()}),
            sample(10, {POD: api_pod(ip=IP, ready=True)}),
            sample(14, {POD: api_pod(ip=IP, ready=True)}),
        ]
        result = report(samples, [event(9, "Scheduled")], [request(4)], START, START + 20, "b2b")
        row = result["pods"][0]
        self.assertEqual(row["seconds"]["first_seen_to_scheduled"], 4)
        self.assertNotIn("ready", row["utc"])
        self.assertEqual(row["utc"]["ready_observed"], format_utc(START + 10))
        self.assertNotIn("first_request", row["utc"])
        self.assertIsNone(result["summary"]["creation_to_scheduled"]["median_s"])

    def test_tolerates_null_log_fields(self):
        samples = [
            sample(-1, {}),
            sample(5, {POD: api_pod(ip=IP)}),
            sample(9, {POD: api_pod(ip=IP)}),
        ]
        events = [{"timestamp": format_utc(START + 6), "jsonPayload": None}]
        requests = [{"timestamp": format_utc(START + 6), "httpRequest": None}, request(7)]
        result = report(samples, events, requests, START, START + 10, "b2b")
        self.assertEqual(result["pods"][0]["utc"]["first_request"], format_utc(START + 7))

    def test_names_unmatched_pods_whose_address_outlasts_the_gateway_logs(self):
        # The quiet pod lost its address before the last entry: a real gap.
        quiet, late = "api-7c5bd64f78-quiet", "api-7c5bd64f78-late1"
        samples = [
            sample(-1, {}),
            sample(5, {POD: api_pod(ip=IP), quiet: api_pod(ip="10.20.1.7")}),
            sample(15, {POD: api_pod(ip=IP), quiet: api_pod(ip="10.20.1.7"), late: api_pod()}),
            sample(25, {POD: api_pod(ip=IP), late: api_pod(ip="10.20.1.6")}),
        ]
        result = report(samples, [], [request(8), request(20)], START, START + 30, "b2b")
        logs = result["gateway_logs"]
        self.assertEqual(logs["entries"], 2)
        self.assertEqual(logs["last_utc"], format_utc(START + 20))
        self.assertEqual(logs["unmatched_pods_after_last_entry"], [late])

    def test_reads_split_exports_and_samples_outside_the_run_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            run_dir = root / "run"
            run_dir.mkdir()
            (run_dir / "summary.json").write_text(
                json.dumps(
                    {
                        "test_start_utc": format_utc(START),
                        "test_stop_utc": format_utc(START + 60),
                    }
                )
            )
            targets = root / "targets.json"
            targets.write_text(json.dumps({"cluster": {"namespace": "b2b"}}))
            samples = root / "cluster_samples.jsonl"
            samples.write_text(
                "".join(
                    json.dumps({"kind": "sample", **record}) + "\n"
                    for record in (
                        sample(-1, {}),
                        sample(5, {POD: api_pod(ip=IP)}),
                        sample(50, {POD: api_pod(ip=IP)}),
                    )
                )
            )
            events = root / "pod-events.json"
            events.write_text(json.dumps([event(4, "Scheduled")]))
            first, rest = root / "gateway-1.json", root / "gateway-2.json"
            first.write_text(json.dumps([]))
            rest.write_text(json.dumps([request(30), request(12)]))
            with contextlib.redirect_stdout(io.StringIO()):
                code = main(
                    [
                        "--run-dir",
                        str(run_dir),
                        "--targets",
                        str(targets),
                        "--cluster-samples",
                        str(samples),
                        "--pod-events",
                        str(events),
                        "--gateway-logs",
                        str(first),
                        str(rest),
                    ]
                )
            self.assertEqual(code, 0)
            result = json.loads((run_dir / "scale-up-timeline.json").read_text())
        row = result["pods"][0]
        self.assertEqual(row["seconds"]["scheduled_to_first_request"], 8)
        self.assertEqual(result["gateway_logs"]["unmatched_pods_after_last_entry"], [])


if __name__ == "__main__":
    unittest.main()
