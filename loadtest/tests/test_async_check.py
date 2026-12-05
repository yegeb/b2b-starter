"""Unit tests of the async check (P3).

The tests run without Google Cloud and without a backend: a fake Google
Cloud client answers from tables, and the journey steps use the fake
Locust client of test_journeys.
"""

import base64
import io
import json
import random
import struct
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
import zlib
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import test_journeys as tj  # noqa: E402

import async_check  # noqa: E402
from b2b_load import async_jobs as aj  # noqa: E402
from b2b_load.gcp import Gcp, GcpError  # noqa: E402
from b2b_load.journeys import Outcome  # noqa: E402
from b2b_load.plain_http import PlainClient  # noqa: E402

MESSAGES = json.loads(
    (HERE.parents[1] / "apps" / "functions" / "fixtures" / "v1" / "messages.json").read_text()
)
TARGETS = json.loads((HERE.parent / "telemetry_targets.json").read_text())


def fixture(name):
    return next(m for m in MESSAGES["valid"] if m["name"] == name)


def png_size(data):
    """Width, height and decoded byte count of an RGB PNG."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    width, height = struct.unpack(">II", data[16:24])
    offset = 8
    idat = b""
    while offset < len(data):
        (length,) = struct.unpack(">I", data[offset : offset + 4])
        kind = data[offset + 4 : offset + 8]
        body = data[offset + 8 : offset + 8 + length]
        crc = struct.unpack(">I", data[offset + 8 + length : offset + 12 + length])[0]
        assert zlib.crc32(kind + body) == crc
        if kind == b"IDAT":
            idat += body
        offset += 12 + length
    return width, height, len(zlib.decompress(idat))


class StableIdTest(unittest.TestCase):
    def test_send_keys_match_the_receipts_of_the_deployed_function(self):
        # Receipt names that the deployed notification function wrote for
        # the partner's synthetic events on 4 December 2026.
        self.assertEqual(
            aj.send_key("order-order_p341639d2ce058-placed", "cus_n1fixture03"),
            "ntf1-141219adb3c191953eb51914ba81b251d5675b88919b72f8dd278853e3ee85ad",
        )
        self.assertEqual(
            aj.send_key("approval-appr_p341639d2ce058-requested", "cus_n1fixture01"),
            "ntf1-3268800c2fab83e6e84d47d96e283963142c5681288ce33df0d6b8943c27a02e",
        )

    def test_event_ids_follow_the_publication_envelopes(self):
        self.assertEqual(aj.quote_event("quo_1", 2), "quote-quo_1-sent-r2")
        self.assertEqual(
            aj.recipient_event(aj.approval_event("appr_1"), "cus_1"),
            "approval-appr_1-requested-to-cus_1",
        )


class SyntheticMessageTest(unittest.TestCase):
    def test_order_envelope_rebuilds_the_version_1_fixture(self):
        expected = fixture("order-placed")["envelope"]
        built = aj.synthetic_order_envelope(
            expected["order_id"],
            expected["cart_id"],
            expected["recipient"]["id"],
            expected["recipient"]["email"],
            expected["occurred_at"],
            display_id=expected["content"]["order_display_id"],
            item_count=expected["content"]["item_count"],
            total=expected["content"]["total"],
            currency=expected["content"]["currency_code"],
        )
        self.assertEqual(built, expected)

    def test_quote_envelope_rebuilds_the_version_1_fixture(self):
        expected = fixture("quote-document-requested")["envelope"]
        built = aj.synthetic_quote_envelope(expected["quote_id"], expected["occurred_at"], expected)
        self.assertEqual(built, expected)

    def test_pubsub_message_carries_the_envelope_and_the_fixture_attributes(self):
        message = fixture("order-placed")
        entry = aj.pubsub_message(message["envelope"])
        self.assertEqual(json.loads(base64.b64decode(entry["data"])), message["envelope"])
        self.assertEqual(entry["attributes"], message["attributes"])


class ImageTest(unittest.TestCase):
    def test_png_is_valid_and_has_the_requested_size(self):
        width, height, decoded = png_size(aj.png(320, 200, seed=3))
        self.assertEqual((width, height), (320, 200))
        self.assertEqual(decoded, 200 * (1 + 320 * 3))

    def test_seeds_give_different_bytes(self):
        self.assertNotEqual(aj.png(64, 64, seed=1), aj.png(64, 64, seed=2))

    def test_pilot_images_fit_the_upload_cap_around_the_decoded_cap(self):
        at_cap = aj.png(4000, 4000, seed=97)
        over_cap = aj.png(4001, 4000, seed=98)
        self.assertLess(len(at_cap), 5 * 1024 * 1024)
        self.assertLess(len(over_cap), 5 * 1024 * 1024)
        self.assertEqual(png_size(at_cap)[0] * png_size(at_cap)[1], aj.IMAGE_MAX_PIXELS)
        self.assertGreater(png_size(over_cap)[0] * png_size(over_cap)[1], aj.IMAGE_MAX_PIXELS)

    def test_broken_png_has_the_signature_but_no_image(self):
        data = aj.broken_png()
        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertNotIn(b"IHDR", data)


class CapsAndBillingTest(unittest.TestCase):
    def test_memory_values(self):
        self.assertEqual(aj.memory_gib("1Gi"), 1.0)
        self.assertEqual(aj.memory_gib("512Mi"), 0.5)
        self.assertAlmostEqual(aj.memory_gib("1G"), 0.9313, places=4)
        with self.assertRaises(ValueError):
            aj.memory_gib("lots")

    def test_billing_multiplies_instance_time_by_cpu_and_memory(self):
        result = aj.billing(
            {"image": 100.0, "notification": 40.0},
            {
                "image": {"cpu": "1", "memory": "1Gi"},
                "notification": {"cpu": "1", "memory": "512Mi"},
            },
        )
        self.assertEqual(result["vcpu_seconds"], 140.0)
        self.assertEqual(result["gib_seconds"], 120.0)
        self.assertEqual(result["functions"]["notification"]["gib_seconds"], 20.0)
        self.assertEqual(result["gib_share_of_cap"], 0.002)

    def test_cap_problems_keep_headroom_below_each_cap(self):
        self.assertEqual(aj.cap_problems({"pdf": 940}, {"pdf": 10, "image": 5}), [])
        problems = aj.cap_problems(
            {"pdf": 940, "notification": 9_490}, {"pdf": 11, "notification": 5}
        )
        self.assertEqual(len(problems), 1)
        self.assertIn("pdf: 940 used + 11 planned = 951 is above 950", problems[0])
        # Without headroom only the cap itself limits the run.
        self.assertEqual(aj.cap_problems({"pdf": 990}, {"pdf": 10}, headroom=0), [])
        self.assertEqual(len(aj.cap_problems({"pdf": 990}, {"pdf": 11}, headroom=0)), 1)


class SummaryTest(unittest.TestCase):
    def job(self, case, started, accepted, completed, state=aj.SUCCEEDED):
        return aj.Job(
            kind="pdf",
            case=case,
            key=f"k{started}",
            started_at=started,
            accepted_at=accepted,
            completed_at=completed,
            state=state,
        )

    def test_latencies_separate_acceptance_and_completion(self):
        self.assertEqual(
            aj.latencies(self.job("api", 10.0, 10.5, 14.0)),
            {"acceptance_s": 0.5, "completion_s": 3.5, "end_to_end_s": 4.0},
        )
        self.assertEqual(
            aj.latencies(self.job("api", 10.0, 10.5, None, aj.OUTSTANDING))["completion_s"], None
        )

    def test_summary_counts_states_and_percentiles(self):
        jobs = [self.job("api", t, t + 1, t + 1 + t) for t in range(1, 11)]
        jobs.append(self.job("api", 100, 101, None, aj.OUTSTANDING))
        row = aj.summarize(jobs)["pdf/api"]
        self.assertEqual(row["jobs"], 11)
        self.assertEqual(row["states"], {aj.SUCCEEDED: 10, aj.OUTSTANDING: 1})
        self.assertEqual(row["as_expected"], 10)
        self.assertEqual(row["latency"]["completion_s"]["count"], 10)
        self.assertEqual(row["latency"]["completion_s"]["median"], 5.5)
        self.assertEqual(row["latency"]["completion_s"]["p95"], 9.55)

    def test_job_json_round_trip(self):
        job = self.job("api", 1.0, 2.0, 3.0)
        data = job.to_json()
        self.assertEqual(data["completed_at_utc"], "1970-01-01T00:00:03.000Z")
        self.assertEqual(aj.Job.from_json(data), job)

    def test_parse_time_reads_nanoseconds(self):
        self.assertAlmostEqual(
            aj.parse_time("2026-12-04T07:01:48.607666123Z"), 1796367708.607666, places=5
        )


class ReconcileTest(unittest.TestCase):
    def test_image_success_needs_one_result_and_the_two_named_derivatives(self):
        job = aj.Job(kind="image", case="burst", key="imgup_1", state=aj.SUCCEEDED)
        result = {
            "status": "succeeded",
            "derivatives": [{"generation": "11"}, {"generation": "12"}],
        }
        good = aj.Effects(
            primary=[{"generation": "5"}],
            secondary=[{"generation": "11"}, {"generation": "12"}],
            status=result,
        )
        self.assertEqual(aj.reconcile_image(job, good)["problems"], [])
        extra = aj.Effects(
            primary=[{"generation": "5"}, {"generation": "6"}],
            secondary=[{"generation": "11"}, {"generation": "12"}, {"generation": "13"}],
            status=result,
        )
        check = aj.reconcile_image(job, extra)
        self.assertEqual(check["duplicates"], 2)
        self.assertIn("2 result generations", check["problems"])

    def test_failed_image_must_have_no_derivative(self):
        job = aj.Job(kind="image", case="burst", key="imgup_2", state=aj.FAILED, code="X")
        check = aj.reconcile_image(
            job, aj.Effects(primary=[{"generation": "5"}], secondary=[{"generation": "9"}])
        )
        self.assertEqual(check["problems"], ["1 derivatives of a failed job"])

    def test_negative_image_cases_need_their_own_failure_code_and_result(self):
        failed = {"status": "failed", "failure": {"code": "DECODED_TOO_LARGE"}}
        effects = aj.Effects(primary=[{"generation": "5"}], status=failed)
        job = aj.Job(
            kind="image", case="pilot_over_cap", key="i", state=aj.FAILED, code="DECODED_TOO_LARGE"
        )
        self.assertEqual(aj.reconcile_image(job, effects)["problems"], [])
        # A lost result is also a failure, but it does not show the decoded cap.
        lost = aj.Job(
            kind="image", case="pilot_over_cap", key="i", state=aj.FAILED, code="RESULT_MISSING"
        )
        self.assertEqual(
            aj.reconcile_image(lost, aj.Effects())["problems"],
            ["failure code 'RESULT_MISSING', expected 'DECODED_TOO_LARGE'", "no failed result"],
        )
        other = aj.Job(kind="image", case="invalid", key="i", state=aj.FAILED, code="INVALID_IMAGE")
        self.assertEqual(
            aj.reconcile_image(other, effects)["problems"],
            ["the failed result names another code"],
        )

    def test_an_older_upload_published_before_the_replacement_is_expected(self):
        def pair(old_completed):
            old = aj.Job(
                kind="image",
                case="replacement_old",
                key="a",
                expect=aj.SUPERSEDED,
                state=aj.SUCCEEDED,
                completed_at=old_completed,
            )
            new = aj.Job(kind="image", case="replacement_new", key="b", server_accepted_at=100.0)
            aj.settle_replacement(old, new)
            return old

        early = pair(99.0)
        self.assertEqual(early.expect, aj.SUCCEEDED)
        self.assertTrue(early.ids["published_before_replacement"])
        # Published after the newer upload was stored: a stale overwrite.
        self.assertEqual(pair(101.0).expect, aj.SUPERSEDED)

    def test_a_duplicate_needs_every_delivery_in_the_logs(self):
        job = aj.Job(kind="pdf", case="duplicate", key="q")
        self.assertEqual(aj.duplicate_problems(job, {"processed": 3}), [])
        self.assertEqual(
            aj.duplicate_problems(job, {"processed": 2}),
            ["the logs show 2 of 3 deliveries, so the duplicate check is incomplete"],
        )
        self.assertEqual(aj.duplicate_problems(aj.Job(kind="pdf", case="api", key="q"), {}), [])

    def test_pdf_status_must_name_the_one_pdf_generation_and_the_download(self):
        job = aj.Job(
            kind="pdf",
            case="api",
            key="quote-q-sent-r1",
            state=aj.SUCCEEDED,
            ids={"download_sha256": "abc"},
        )
        status = {"state": "ready", "generation": "7", "pdf_sha256": "abc"}
        good = aj.Effects(primary=[{"generation": "7"}], status=status)
        self.assertEqual(aj.reconcile_pdf(job, good)["problems"], [])
        other = aj.Effects(primary=[{"generation": "8"}], status={**status, "pdf_sha256": "d"})
        self.assertEqual(
            aj.reconcile_pdf(job, other)["problems"],
            [
                "the status names another PDF generation",
                "the downloaded PDF differs from the status digest",
            ],
        )

    def test_an_effect_written_again_after_completion_is_a_problem(self):
        status = {"state": "ready", "generation": "7", "pdf_sha256": "abc"}
        job = aj.Job(
            kind="pdf",
            case="duplicate",
            key="q",
            state=aj.SUCCEEDED,
            completed_at=aj.parse_time("2026-12-05T10:00:02Z"),
            ids={"synthetic": True},
        )
        first = aj.Effects(
            primary=[{"generation": "7", "time_created": "2026-12-05T10:00:01Z"}], status=status
        )
        self.assertEqual(aj.reconcile_pdf(job, first)["problems"], [])
        # Without noncurrent generations, a late rewrite leaves one newer object.
        late = aj.Effects(
            primary=[{"generation": "7", "time_created": "2026-12-05T10:01:00Z"}], status=status
        )
        self.assertEqual(
            aj.reconcile_pdf(job, late)["problems"],
            ["the PDF was written again after the job completed"],
        )
        receipt = {"state": "accepted", "attempts": 1, "transport_message_id": "m#42"}
        notification = aj.Job(
            kind="notification",
            case="duplicate",
            key="n",
            state=aj.SUCCEEDED,
            completed_at=aj.parse_time("2026-12-05T10:00:02Z"),
        )
        rewritten = aj.Effects(
            primary=[{"generation": "42", "time_created": "2026-12-05T10:01:00Z"}], status=receipt
        )
        self.assertEqual(
            aj.reconcile_notification(notification, rewritten)["problems"],
            ["the message was written again after the job completed"],
        )

    def test_a_real_quote_needs_a_buyer_download(self):
        status = {"state": "ready", "generation": "7", "pdf_sha256": "abc"}
        effects = aj.Effects(primary=[{"generation": "7"}], status=status)
        failed = aj.Job(
            kind="pdf", case="api", key="q", state=aj.SUCCEEDED, ids={"download_error": "HTTP 500"}
        )
        self.assertEqual(
            aj.reconcile_pdf(failed, effects)["problems"], ["the buyer download failed: HTTP 500"]
        )
        # A synthetic request has no buyer, so it has no download.
        synthetic = aj.Job(
            kind="pdf", case="duplicate", key="q", state=aj.SUCCEEDED, ids={"synthetic": True}
        )
        self.assertEqual(aj.reconcile_pdf(synthetic, effects)["problems"], [])

    def test_notification_receipt_must_name_the_one_message(self):
        job = aj.Job(kind="notification", case="order", key="ntf1-x", state=aj.SUCCEEDED)
        receipt = {"state": "accepted", "attempts": 1, "transport_message_id": "m.json#42"}
        good = aj.Effects(primary=[{"generation": "42"}], status=receipt)
        self.assertEqual(aj.reconcile_notification(job, good)["problems"], [])
        twice = aj.Effects(primary=[{"generation": "42"}, {"generation": "43"}], status=receipt)
        check = aj.reconcile_notification(job, twice)
        self.assertEqual(check["duplicates"], 1)
        self.assertEqual(
            check["problems"], ["2 message generations", "2 captured messages, expected 1"]
        )

    def test_totals_count_unique_successes_failures_and_outstanding_jobs(self):
        jobs = [
            aj.Job(kind="pdf", case="api", key="a", state=aj.SUCCEEDED),
            aj.Job(kind="pdf", case="api", key="b", state=aj.SUCCEEDED),
            aj.Job(kind="pdf", case="api", key="c", state=aj.OUTSTANDING),
            aj.Job(kind="pdf", case="api", key="d", state=aj.FAILED),
            aj.Job(kind="pdf", case="api", key="e"),
        ]
        checks = {"pdf:a": {"problems": [], "duplicates": 0}, "pdf:b": {"problems": ["x"]}}
        row = aj.totals(jobs, checks)["pdf"]
        self.assertEqual(row["jobs"], 5)
        self.assertEqual(row["accepted"], 4)
        self.assertEqual(row["unique_successes"], 1)
        self.assertEqual(row["terminal_failures"], 1)
        self.assertEqual(row["outstanding"], 1)
        self.assertEqual(row["not_accepted"], 1)
        self.assertEqual(row["unexpected"], 3)
        self.assertEqual(row["problems"], 1)


class FakeFetch:
    def __init__(self, answers):
        self.answers = list(answers)
        self.sent = []

    def __call__(self, method, url, headers, body):
        self.sent.append((method, url, headers, body))
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        status, payload = answer
        return status, payload if isinstance(payload, bytes) else json.dumps(payload).encode()


def client(answers):
    fetch = FakeFetch(answers)
    return Gcp("proj", fetch=fetch, token=lambda: "tok", sleep=lambda _s: None), fetch


class GcpTest(unittest.TestCase):
    def test_retries_a_rate_limit_and_a_network_error(self):
        gcp, fetch = client(
            [(429, b"slow down"), urllib.error.URLError("reset"), (200, {"items": []})]
        )
        self.assertEqual(gcp.list_objects("bucket", "a/"), [])
        self.assertEqual(len(fetch.sent), 3)
        self.assertEqual(fetch.sent[0][2]["Authorization"], "Bearer tok")
        self.assertEqual(fetch.sent[0][2]["x-goog-user-project"], "proj")

    def test_a_client_error_is_not_retried(self):
        gcp, fetch = client([(403, b"denied")])
        with self.assertRaisesRegex(GcpError, "HTTP 403"):
            gcp.list_objects("bucket", "a/")
        self.assertEqual(len(fetch.sent), 1)

    def test_publish_is_sent_once(self):
        gcp, fetch = client([(503, b"unavailable")])
        with self.assertRaisesRegex(GcpError, "HTTP 503"):
            gcp.publish("topic", [{"data": ""}])
        self.assertEqual(len(fetch.sent), 1)
        gcp, fetch = client([(200, {"messageIds": ["1", "2"]})])
        self.assertEqual(gcp.publish("topic", [{"data": ""}, {"data": ""}]), ["1", "2"])
        self.assertTrue(fetch.sent[0][1].endswith("/projects/proj/topics/topic:publish"))

    def test_a_missing_object_reads_as_none(self):
        gcp, fetch = client([(404, b"no such object")])
        self.assertIsNone(gcp.read_json_object("bucket", "quotes/q/r1.status.json"))
        self.assertIn("/o/quotes%2Fq%2Fr1.status.json?alt=media", fetch.sent[0][1])

    def test_listing_follows_pages_and_reads_every_generation(self):
        gcp, fetch = client(
            [
                (200, {"items": [{"name": "a"}], "nextPageToken": "t2"}),
                (200, {"items": [{"name": "a"}]}),
            ]
        )
        self.assertEqual(len(gcp.list_objects("bucket", "a")), 2)
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(fetch.sent[1][1]).query)
        self.assertEqual(query["versions"], ["true"])
        self.assertEqual(query["pageToken"], ["t2"])

    def test_time_series_repeats_the_group_by_fields(self):
        gcp, fetch = client([(200, {"timeSeries": [{"points": []}]})])
        gcp.time_series([("filter", "f"), ("g", "a"), ("g", "b")])
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(fetch.sent[0][1]).query)
        self.assertEqual(query["g"], ["a", "b"])


class FakeGcp:
    """Answers the calls of async_check from tables."""

    def __init__(self, objects=None, series=None, entries=None, functions=None, triggers=None):
        self.objects = objects or {}
        self.series = series or {}
        self.entries = entries or []
        self.functions = functions
        self.trigger_list = triggers
        self.queries = []

    def list_objects(self, bucket, prefix, versions=True):
        return [
            {"name": name, "generation": g, "timeCreated": "2026-12-05T10:00:05Z"}
            for (b, name), gens in self.objects.items()
            if b == bucket and name.startswith(prefix)
            for g in gens["generations"]
        ]

    def read_json_object(self, bucket, key):
        entry = self.objects.get((bucket, key))
        return None if entry is None else entry.get("content")

    def log_entries(self, log_filter, limit=20_000):
        return self.entries

    def time_series(self, params):
        self.queries.append(params)
        metric = dict(params)["filter"].split('"')[1]
        return self.series.get(metric, [])

    def function(self, region, name):
        return (self.functions or {}).get(name)

    def triggers(self, region):
        return self.trigger_list or []


def deployed():
    functions = {}
    for key, memory in (("image", "1Gi"), ("notification", "512Mi"), ("quote_document", "512Mi")):
        name = TARGETS["functions"][key]
        functions[name] = {
            "state": "ACTIVE",
            "createTime": "2026-12-04T06:42:00Z",
            "updateTime": "2026-12-04T06:46:00Z",
            "serviceConfig": {
                "availableCpu": "1",
                "availableMemory": memory,
                "maxInstanceCount": 2,
                "maxInstanceRequestConcurrency": 1,
            },
        }
    triggers = [
        {
            "name": f"projects/p/locations/r/triggers/{name}",
            "transport": {"pubsub": {"subscription": f"projects/p/subscriptions/{name}-sub"}},
        }
        for name in TARGETS["async"]["triggers"].values()
    ]
    return functions, triggers


def series(labels, value, kind="int64Value"):
    resource = {k: v for k, v in labels.items() if k == "service_name" or k == "subscription_id"}
    metric = {k: v for k, v in labels.items() if k not in resource}
    return {
        "resource": {"labels": resource},
        "metric": {"labels": metric},
        "points": [{"value": {kind: value}}],
    }


def plan_args(**counts):
    args = async_check.build_parser().parse_args(["plan"])
    for name, value in counts.items():
        setattr(args, name, value)
    return args


class PlanTest(unittest.TestCase):
    def test_negative_counts_are_refused(self):
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            async_check.build_parser().parse_args(["plan", "--quotes", "-1000"])
        self.assertEqual(plan_args().duplicates, 5)

    def test_planned_counts_include_the_special_cases_and_duplicates(self):
        planned = async_check.planned_counts(plan_args())
        self.assertEqual(planned, {"image": 25, "pdf": 35, "notification": 195})
        planned = async_check.planned_counts(
            plan_args(replacement=False, invalid=False, pilot=False, duplicates=0, burst=0)
        )
        self.assertEqual(planned, {"image": 20, "pdf": 20, "notification": 30})

    def test_plan_refuses_counts_above_a_cap_and_a_paused_trigger(self):
        functions, triggers = deployed()
        gcp = FakeGcp(
            functions=functions,
            triggers=triggers[:2],
            series={
                "run.googleapis.com/request_count": [
                    series({"service_name": "b2b-quote-document", "response_code": "204"}, "990"),
                    series({"service_name": "b2b-quote-document", "response_code": "429"}, "50"),
                ],
                "run.googleapis.com/container/billable_instance_time": [
                    series({"service_name": "b2b-image"}, 100.0, "doubleValue"),
                ],
            },
        )
        plan = async_check.check_plan(gcp, TARGETS, plan_args())
        self.assertEqual(plan["usage"]["jobs"]["pdf"], 990)
        self.assertEqual(plan["usage"]["billing"]["vcpu_seconds"], 100.0)
        self.assertTrue(any("pdf: 990 used + 35 planned" in p for p in plan["problems"]))
        self.assertTrue(any("quote_document trigger is absent" in p for p in plan["problems"]))

    def test_usage_counts_the_stored_records_when_monitoring_is_behind(self):
        functions, triggers = deployed()
        buckets = TARGETS["async"]["buckets"]
        objects = {
            (buckets["quote_documents"], "quotes/quo_1/r1.pdf"): {"generations": ["7"]},
            (buckets["quote_documents"], "quotes/quo_1/r1.status.json"): {"generations": ["8"]},
            (buckets["quote_documents"], "quotes/quo_2/r1.pdf"): {"generations": ["9"]},
            (buckets["notifications"], "notifications/receipts/ntf1-a.json"): {
                "generations": ["1"]
            },
            (buckets["notifications"], "notifications/messages/ntf1-a.json"): {
                "generations": ["2"]
            },
        }
        gcp = FakeGcp(objects=objects, functions=functions, triggers=triggers)
        plan = async_check.check_plan(gcp, TARGETS, plan_args())
        self.assertEqual(plan["usage"]["jobs"], {"image": 0, "pdf": 2, "notification": 1})

    def test_one_alignment_period_covers_the_window(self):
        gcp = FakeGcp()
        async_check.metric_sum(gcp, 'metric.type="m"', 1000.0, 1000.0 + 125, ("a.b.c",))
        params = gcp.queries[0]
        self.assertIn(("aggregation.alignmentPeriod", "180s"), params)
        self.assertIn(("interval.startTime", aj.iso(1000.0 + 125 - 180)), params)
        self.assertIn(("aggregation.groupByFields", "a.b.c"), params)


COUNTS_OF_ONE_QUOTE_AND_ONE_ORDER = {
    "images": 0,
    "replacement": True,
    "invalid": True,
    "pilot": True,
    "quotes": 1,
    "orders": 1,
    "approvals": 0,
    "burst": 0,
    "duplicates": 0,
}


class ReconcileCommandTest(unittest.TestCase):
    def run_dir(self, tmp, jobs, **manifest_fields):
        functions, triggers = deployed()
        manifest = {
            "run_id": "abc1234-p3a-p3-r1",
            "started_at": "2026-12-05T10:00:00Z",
            "ended_at": "2026-12-05T10:10:00Z",
            "completed": True,
            "counts": COUNTS_OF_ONE_QUOTE_AND_ONE_ORDER,
            "preflight": {
                "config": async_check.read_config(
                    FakeGcp(functions=functions, triggers=triggers), TARGETS
                )
            },
        }
        manifest.update(manifest_fields)
        path = Path(tmp)
        (path / "manifest.json").write_text(json.dumps(manifest))
        async_check.write_jobs(path / "jobs.jsonl", jobs)
        return path, functions, triggers

    def test_reconciles_unique_effects_and_reports_a_duplicate(self):
        buckets = TARGETS["async"]["buckets"]
        key = aj.send_key("order-order_1-placed", "cus_1")
        jobs = [
            aj.Job(
                kind="pdf",
                case="api",
                key="quote-quo_1-sent-r1",
                state=aj.SUCCEEDED,
                ids={"quote_id": "quo_1", "revision": 1, "download_sha256": "abc"},
            ),
            aj.Job(
                kind="notification",
                case="order",
                key=key,
                state=aj.SUCCEEDED,
                ids={"event_id": "order-order_1-placed-to-cus_1", "_buyer_token": "secret"},
            ),
        ]
        objects = {
            (buckets["quote_documents"], "quotes/quo_1/r1.pdf"): {"generations": ["7"]},
            (buckets["quote_documents"], "quotes/quo_1/r1.status.json"): {
                "generations": ["8"],
                "content": {"state": "ready", "generation": "7", "pdf_sha256": "abc"},
            },
            (buckets["notifications"], f"notifications/messages/{key}.json"): {
                "generations": ["42", "43"]
            },
            (buckets["notifications"], f"notifications/receipts/{key}.json"): {
                "generations": ["44"],
                "content": {"state": "accepted", "transport_message_id": "x#42", "attempts": 1},
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            path, functions, triggers = self.run_dir(tmp, jobs)
            self.assertNotIn("secret", (path / "jobs.jsonl").read_text())
            gcp = FakeGcp(
                objects=objects,
                functions=functions,
                triggers=triggers,
                entries=[
                    {
                        "resource": {"labels": {"service_name": "b2b-quote-document"}},
                        "jsonPayload": {"outcome": "processed", "event_id": "quote-quo_1-sent-r1"},
                    },
                    {
                        "resource": {"labels": {"service_name": "b2b-notification"}},
                        "httpRequest": {"status": 429},
                    },
                ],
            )
            out = io.StringIO()
            with redirect_stdout(out):
                code = async_check.main(["reconcile", "--run-dir", tmp], gcp=gcp)
            report = json.loads((path / "reconciliation.json").read_text())
        self.assertEqual(code, 1)
        self.assertEqual(report["totals"]["pdf"]["unique_successes"], 1)
        self.assertEqual(report["totals"]["notification"]["duplicates"], 1)
        self.assertEqual(report["totals"]["notification"]["unique_successes"], 0)
        self.assertEqual(
            report["checks"]["pdf:quote-quo_1-sent-r1"]["log_outcomes"], {"processed": 1}
        )
        self.assertEqual(report["function_logs"]["http_errors"], {"b2b-notification": {"429": 1}})
        self.assertEqual(report["coverage_problems"], [])

    def test_an_aborted_run_does_not_pass(self):
        # The product creation failed, so the run recorded no job.
        functions, triggers = deployed()
        with tempfile.TemporaryDirectory() as tmp:
            self.run_dir(tmp, [], completed=False, counts={**COUNTS_OF_ONE_QUOTE_AND_ONE_ORDER})
            gcp = FakeGcp(functions=functions, triggers=triggers)
            with redirect_stdout(io.StringIO()):
                code = async_check.main(["reconcile", "--run-dir", tmp], gcp=gcp)
            report = json.loads((Path(tmp) / "reconciliation.json").read_text())
        self.assertEqual(code, 1)
        self.assertEqual(
            report["coverage_problems"],
            [
                "the run did not complete, so its jobs are not the planned experiment",
                "0 pdf jobs recorded, 1 planned",
                "0 notification jobs recorded, 1 planned",
            ],
        )

    def test_expected_jobs_follow_the_stages_that_run(self):
        counts = {
            "images": 20,
            "replacement": True,
            "invalid": True,
            "pilot": True,
            "quotes": 20,
            "orders": 20,
            "approvals": 10,
            "burst": 150,
            "duplicates": 5,
        }
        self.assertEqual(
            async_check.expected_jobs(counts), {"image": 25, "pdf": 25, "notification": 185}
        )
        self.assertEqual(async_check.expected_jobs({**counts, "images": 0})["image"], 0)


class PlainClientTest(unittest.TestCase):
    def test_records_each_exchange_with_the_server_date(self):
        def send(request, timeout):
            self.assertEqual(request.headers["Content-type"], "application/json")
            return 200, b'{"ok": true}', {"Date": "Sat, 05 Dec 2026 10:00:00 GMT"}

        times = iter([1.0, 1.5])
        client = PlainClient(send=send, clock=lambda: next(times))
        with client.request("POST", "https://x/a", json={"a": 1}, name="/a") as response:
            self.assertEqual(response.status_code, 200)
        exchange = client.last("POST", "/a")
        self.assertEqual((exchange.started_at, exchange.ended_at), (1.0, 1.5))
        self.assertEqual(exchange.body, {"ok": True})
        self.assertEqual(exchange.server_date, aj.parse_time("2026-12-05T10:00:00Z"))

    def test_a_network_error_is_status_zero(self):
        def send(request, timeout):
            raise urllib.error.URLError("refused")

        response = PlainClient(send=send).request("GET", "https://x/a", name="/a")
        self.assertEqual(response.status_code, 0)

    def test_a_retried_conflict_through_the_plain_client_is_retried(self):
        # async_check.py places its orders through PlainClient, which must
        # take the rename of a retried attempt like a Locust response.
        from b2b_load.http import Api, Retry
        from b2b_load.journeys import lock_conflict

        def send(request, timeout):
            return 409, json.dumps(tj.CONFLICT).encode(), {}

        client = PlainClient(send=send)
        api = Api(client, "https://x", "https://x", "pk_test")
        with self.assertRaises(Retry):
            api.call(
                "POST",
                "/store/carts/{cart}/complete",
                path={"cart": "c1"},
                body={},
                retry=lock_conflict,
            )
        self.assertEqual(client.last("POST", "/store/carts/{cart}/complete").status, 409)


class JourneyStepTest(unittest.TestCase):
    def test_send_quote_stops_after_the_send(self):
        case = tj.QuoteJourneyTest("test_a_buyer_price_other_than_the_merchant_price_fails")
        routes, _ = case.routes(47.2)
        client = tj.FakeClient(routes)
        quote_id, draft, offered = tj.journeys(client).send_quote(Outcome())
        self.assertEqual((quote_id, draft, offered), ("quo_1", "order_draft", 47.2))
        names = [sent[2]["name"] for sent in client.sent]
        self.assertEqual(names[-1], "/admin/quotes/{quote}/send")
        self.assertNotIn("/store/quotes/{quote}/accept", names)

    def test_request_approval_stops_after_the_request(self):
        routes = tj.checkout_routes(random.Random(1).randint(1, 3), {})
        routes[("POST", "/store/carts/{cart}/approvals")] = (200, {"approvals": [{"id": "a"}]})
        client = tj.FakeClient(routes)
        cart_id, _ = tj.journeys(client).request_approval(Outcome())
        self.assertEqual(cart_id, "cart_1")
        self.assertEqual(client.sent[-1][2]["name"], "/store/carts/{cart}/approvals")
        self.assertEqual(client.sent[-1][2]["headers"]["authorization"], "Bearer gated-token")


if __name__ == "__main__":
    with redirect_stderr(io.StringIO()):
        unittest.main()


def runner_for(repeat):
    args = async_check.build_parser().parse_args(
        ["run", "--host", "https://shop.example", "--fixtures", "f.json"]
        + ["--revision", "abc1234", "--batch", "p3a", "--out-dir", "out"]
        + ["--repeat", str(repeat)]
    )
    return async_check.Runner(args, TARGETS, {"slots": []}, FakeGcp(), Path("out"))


class RunnerNameTest(unittest.TestCase):
    def test_the_draft_product_has_the_option_that_medusa_requires(self):
        # Medusa answers HTTP 400 "Product options are not provided" without one.
        sent = []

        def answer(url, method, data, headers, timeout=120):
            sent.append((url, method, json.loads(data)))
            return 200, {"product": {"id": "prod_1"}}, 0.0, 0.1

        runner = runner_for(1)
        original = async_check.raw_request
        async_check.raw_request = answer
        try:
            product_id = runner.create_product("token", "img-0")
        finally:
            async_check.raw_request = original
        self.assertEqual(product_id, "prod_1")
        url, method, body = sent[0]
        self.assertEqual((url, method), ("https://shop.example/admin/products", "POST"))
        self.assertEqual(body["status"], "draft")
        self.assertEqual(body["handle"], "p3-p3ar1-img-0")
        self.assertEqual(body["options"], [{"title": "Default", "values": ["Default"]}])

    def test_a_second_run_of_the_batch_uses_new_synthetic_ids(self):
        # A reused send key with new content is a terminal RECEIPT_CONFLICT,
        # and a reused quote revision with a new snapshot is DOCUMENT_MISMATCH.
        first, first_job = runner_for(0).synthetic_order("d000")
        second, second_job = runner_for(1).synthetic_order("d000")
        self.assertNotEqual(first["order_id"], second["order_id"])
        self.assertNotEqual(first["event_id"], second["event_id"])
        self.assertNotEqual(first_job.key, second_job.key)


class LoadRunJobsTest(unittest.TestCase):
    """The expected effects of a Locust run with active triggers (reconcile-load)."""

    FIXTURES = {
        "slots": [
            {
                "open": {"buyer": {"customer_id": "cus_open"}},
                "gated": {
                    "buyer": {"customer_id": "cus_gated"},
                    "approver": {"customer_id": "cus_admin"},
                },
            }
        ]
    }

    def entries(self):
        def line(journey, **ids):
            return {"slot": 0, "journey": journey, "ok": True, "ids": ids}

        return [
            line("browse", product="p"),
            line("cart", order="order_1", completing_cart="c1"),
            line("approval", order="order_2", approval_requests="appr_1"),
            line(
                "quote",
                quote="quo_1",
                quote_revision="rev_1",
                quote_revision_number=1,
                order="order_draft",
            ),
            # Locust stopped these journeys before the order response.
            line("cart", completing_cart="c9"),
            line("cart", completing_cart="c10"),
        ]

    # check_outcomes.py found the order of cart c9. Cart c10 placed none.
    OUTCOMES = {
        "unrecorded_orders": [{"order": "order_9", "cart": "c9", "customer_id": "cus_open"}],
        "unrecorded_quote_sends": [],
    }

    def test_orders_from_carts_approvals_and_quote_sends_make_jobs(self):
        jobs, unnamed = aj.load_run_jobs(self.entries(), self.FIXTURES)
        keys = {(job.kind, job.case, job.key) for job in jobs}
        self.assertEqual(
            keys,
            {
                ("notification", "load_order", aj.send_key(aj.order_event("order_1"), "cus_open")),
                ("notification", "load_order", aj.send_key(aj.order_event("order_2"), "cus_gated")),
                (
                    "notification",
                    "load_approval",
                    aj.send_key(aj.approval_event("appr_1"), "cus_admin"),
                ),
                ("pdf", "load_quote", aj.quote_event("quo_1", 1)),
            },
        )
        # A quote's order has no cart, so it sends no order notification.
        # Without the outcome check, the unfinished checkouts are unnamed.
        self.assertEqual(unnamed, {"orders": 2, "approval_requests": 0, "quote_sends": 0})

    def test_the_outcome_check_names_the_orders_of_unfinished_checkouts(self):
        jobs, unnamed = aj.load_run_jobs(self.entries(), self.FIXTURES, self.OUTCOMES)
        self.assertIn(aj.send_key(aj.order_event("order_9"), "cus_open"), {job.key for job in jobs})
        self.assertEqual(unnamed, {"orders": 0, "approval_requests": 0, "quote_sends": 0})

    def test_a_quote_send_with_a_lost_response_is_checked_or_fails(self):
        entries = [
            *self.entries(),
            {
                "slot": 0,
                "journey": "quote",
                "ok": False,
                "ids": {"quote": "quo_7", "sending_quote": "quo_7"},
            },
        ]
        outcomes = {
            **self.OUTCOMES,
            "unrecorded_quote_sends": [
                {"quote": "quo_7", "revision": "qrev_7", "revision_number": 1}
            ],
        }
        jobs, unnamed = aj.load_run_jobs(entries, self.FIXTURES, outcomes)
        self.assertIn(aj.quote_event("quo_7", 1), {job.key for job in jobs})
        self.assertEqual(unnamed["quote_sends"], 0)
        # Without the outcome check, the send may have committed unchecked.
        _, unnamed = aj.load_run_jobs(entries, self.FIXTURES, None)
        self.assertEqual(unnamed["quote_sends"], 1)
        problems = aj.load_run_report([], {}, unnamed)["problems"]
        self.assertTrue(any("1 quote sends have no known revision" in p for p in problems))

    def test_an_approval_request_with_a_lost_response_is_checked_or_fails(self):
        lost = {"slot": 0, "journey": "approval", "ok": False, "ids": {"requesting_approval": "c7"}}
        entries = [*self.entries(), lost]
        outcomes = {
            **self.OUTCOMES,
            "unrecorded_approval_requests": [{"approval": "appr_7", "cart": "c7", "slot": 0}],
        }
        jobs, unnamed = aj.load_run_jobs(entries, self.FIXTURES, outcomes)
        self.assertIn(aj.send_key(aj.approval_event("appr_7"), "cus_admin"), {j.key for j in jobs})
        self.assertEqual(unnamed["approval_requests"], 0)
        _, unnamed = aj.load_run_jobs(entries, self.FIXTURES, None)
        self.assertEqual(unnamed["approval_requests"], 1)
        problems = aj.load_run_report([], {}, unnamed)["problems"]
        self.assertTrue(any("1 approval requests have no known approvals" in p for p in problems))

    def test_unnamed_effects_fail_the_reconciliation(self):
        report = self.settle(outcomes=None)
        self.assertEqual(report["result"], "fail")
        self.assertIn("2 unfinished checkouts may have placed orders", report["problems"][0])
        entries = [
            *self.entries(),
            {
                "slot": 0,
                "journey": "quote",
                "ok": True,
                "ids": {"quote": "quo_2", "quote_revision": "rev_2"},
            },
        ]
        jobs, unnamed = aj.load_run_jobs(entries, self.FIXTURES, self.OUTCOMES)
        self.assertEqual(unnamed["quote_sends"], 1)
        report = aj.load_run_report([], {}, unnamed)
        self.assertIn("1 quote sends have no known revision number", " ".join(report["problems"]))

    def settle(self, receipt_state="accepted", pdf_state="ready", duplicate=False, outcomes=()):
        if outcomes == ():
            outcomes = self.OUTCOMES
        jobs, unnamed = aj.load_run_jobs(self.entries(), self.FIXTURES, outcomes)
        checks = {}
        for job in jobs:
            if job.kind == "notification":
                receipt = (
                    {
                        "state": receipt_state,
                        "transport_message_id": "m#1",
                        "accepted_at": "2026-12-06T10:00:00Z",
                    }
                    if receipt_state
                    else None
                )
                messages = [{"generation": "1", "time_created": "2026-12-06T09:59:59Z"}]
                if duplicate:
                    messages.append({"generation": "2", "time_created": "2026-12-06T10:00:01Z"})
                effects = aj.Effects(primary=messages if receipt else [], status=receipt)
            else:
                status = {
                    "state": pdf_state,
                    "generation": "7",
                    "updated_at": "2026-12-06T10:00:00Z",
                }
                effects = aj.Effects(
                    primary=[{"generation": "7", "time_created": "2026-12-06T09:59:59Z"}],
                    status=status,
                )
            aj.settle_from_effects(job, effects)
            checks[f"{job.kind}:{job.key}"] = aj.RECONCILERS[job.kind](job, effects)
        return aj.load_run_report(jobs, checks, unnamed)

    def test_one_effect_for_each_job_passes(self):
        report = self.settle()
        self.assertEqual(report["result"], "pass", report["problems"])
        self.assertEqual(report["totals"]["notification"]["verified"], 4)
        self.assertEqual(report["totals"]["pdf"]["verified"], 1)

    def test_a_lost_notification_fails(self):
        report = self.settle(receipt_state=None)
        self.assertEqual(report["result"], "fail")
        self.assertEqual(report["totals"]["notification"]["lost"], 4)

    def test_a_duplicate_message_fails(self):
        report = self.settle(duplicate=True)
        self.assertEqual(report["result"], "fail")
        self.assertEqual(report["totals"]["notification"]["duplicates"], 4)

    def test_a_failed_pdf_fails(self):
        report = self.settle(pdf_state="failed")
        self.assertEqual(report["totals"]["pdf"]["failed"], 1)
        self.assertEqual(report["result"], "fail")
