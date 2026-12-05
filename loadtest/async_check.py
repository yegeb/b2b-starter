#!/usr/bin/env python3
"""Bounded async and retry check of the three functions (CMPE 48A task P3).

Commands:

* ``plan`` reads the project usage and prints the planned job counts
  against the project caps. It only reads.
* ``run`` creates the jobs through the public API and Pub/Sub, records the
  start, acceptance and completion time of each job and observes them until
  they end or the observation time runs out.
* ``reconcile`` reads the buckets, the function logs and Cloud Monitoring
  and compares the unique side effects with the accepted jobs. It only
  reads, so run it again after the Monitoring and Logging delays.
* ``reconcile-load`` derives the notifications and quote documents that a
  Locust run with active triggers must produce from its journal, and checks
  that each exists exactly once in the buckets. It writes
  async_reconciliation.json to the run directory for evaluate_run.py.

Example:
    python3 loadtest/async_check.py plan --images 20 --quotes 20 --orders 20 --approvals 10
    python3 loadtest/async_check.py run --host https://shop.example \\
        --fixtures ~/load/fixtures-p3a.json --revision 3a14382 --out-dir ~/load/runs
    python3 loadtest/async_check.py reconcile --run-dir ~/load/runs/<run id>
    python3 loadtest/async_check.py reconcile-load --run-dir ~/load/runs/<locust run id> \
        --fixtures ~/load/fixtures-b3.json

See loadtest/README.md, section "Async check (P3)".
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from b2b_load import async_jobs as aj  # noqa: E402
from b2b_load.gcp import Gcp, GcpError  # noqa: E402
from b2b_load.http import Api, JourneyFailure  # noqa: E402
from b2b_load.journeys import Journeys, Outcome, Session  # noqa: E402
from b2b_load.plain_http import PlainClient  # noqa: E402

TARGETS = HERE / "telemetry_targets.json"
MESSAGE_FIXTURES = HERE.parent / "apps" / "functions" / "fixtures" / "v1" / "messages.json"
POLL_S = 5
PUBLISH_CHUNK = 100
FUNCTION_KEYS = ("image", "quote_document", "notification")


class CheckError(RuntimeError):
    pass


def now() -> float:
    return time.time()


# Plan and usage -----------------------------------------------------------


def planned_counts(args) -> dict[str, int]:
    """Function deliveries that the run plans, before platform retries."""
    images = args.images + (2 if args.replacement else 0) + (1 if args.invalid else 0)
    images += 2 if args.pilot else 0
    pdfs = args.quotes + aj.DUPLICATE_PUBLISHES * args.duplicates
    notifications = args.orders + args.approvals + args.burst
    notifications += aj.DUPLICATE_PUBLISHES * args.duplicates
    return {"image": images, "pdf": pdfs, "notification": notifications}


def expected_jobs(counts: dict) -> dict[str, int]:
    """The jobs that a complete run records for each kind.

    A synthetic duplicate is one job, however many times it is published.
    """
    images = counts["images"] + (2 if counts["replacement"] else 0)
    images += (1 if counts["invalid"] else 0) + (2 if counts["pilot"] else 0)
    if not counts["images"]:
        # Without uploads the run skips the image stage and its special cases.
        images = 0
    pdfs = counts["quotes"] + counts["duplicates"]
    notifications = counts["orders"] + counts["approvals"] + counts["burst"]
    notifications += counts["duplicates"]
    return {"image": images, "pdf": pdfs, "notification": notifications}


def coverage_problems(manifest: dict, jobs: list[aj.Job]) -> list[str]:
    """Problems of a run that stopped early or skipped a stage."""
    problems = []
    # A run writes completed false before its first job and true after its
    # last observation. Runs before this flag have only the job counts.
    if manifest.get("completed") is False:
        problems.append("the run did not complete, so its jobs are not the planned experiment")
    recorded: dict[str, int] = {}
    for job in jobs:
        recorded[job.kind] = recorded.get(job.kind, 0) + 1
    for kind, expected in expected_jobs(manifest["counts"]).items():
        if recorded.get(kind, 0) != expected:
            problems.append(f"{recorded.get(kind, 0)} {kind} jobs recorded, {expected} planned")
    return problems


def metric_sum(
    gcp: Gcp, metric_filter: str, start: float, end: float, group_by: tuple[str, ...]
) -> dict[tuple, float]:
    """Sum a delta metric over [start, end] by the given labels.

    One alignment period covers the whole window, so no point from before
    ``start`` enters the sum.
    """
    period = max(60, -(-int(end - start) // 60) * 60)
    start = end - period
    params = {
        "filter": metric_filter,
        "interval.startTime": aj.iso(start),
        "interval.endTime": aj.iso(end),
        "aggregation.alignmentPeriod": f"{period}s",
        "aggregation.perSeriesAligner": "ALIGN_SUM",
        "aggregation.crossSeriesReducer": "REDUCE_SUM",
    }
    query = list(params.items()) + [("aggregation.groupByFields", f) for f in group_by]
    series = gcp.time_series(query)
    out: dict[tuple, float] = {}
    for ts in series:
        labels = {
            **ts.get("resource", {}).get("labels", {}),
            **ts.get("metric", {}).get("labels", {}),
        }
        key = tuple(labels.get(f.split(".")[-1], "") for f in group_by)
        for point in ts.get("points", []):
            value = point.get("value", {})
            number = value.get("doubleValue", value.get("int64Value", 0))
            out[key] = out.get(key, 0.0) + float(number)
    return out


def function_requests(gcp: Gcp, names: dict[str, str], start: float, end: float) -> dict:
    """Requests of each function service by response code."""
    sums = metric_sum(
        gcp,
        'metric.type="run.googleapis.com/request_count" resource.type="cloud_run_revision"',
        start,
        end,
        ("resource.label.service_name", "metric.label.response_code"),
    )
    by_name = {service: key for key, service in names.items()}
    out: dict[str, dict[str, int]] = {key: {} for key in names}
    for (service, code), value in sums.items():
        if service in by_name:
            out[by_name[service]][code] = int(value)
    return out


def push_responses(gcp: Gcp, subscriptions: dict[str, str], start: float, end: float) -> dict:
    """Push requests of each trigger subscription by response code."""
    sums = metric_sum(
        gcp,
        'metric.type="pubsub.googleapis.com/subscription/push_request_count"',
        start,
        end,
        ("resource.label.subscription_id", "metric.label.response_code"),
    )
    by_id = {sub.split("/")[-1]: key for key, sub in subscriptions.items()}
    out: dict[str, dict[str, int]] = {key: {} for key in subscriptions}
    for (sub, code), value in sums.items():
        if sub in by_id:
            out[by_id[sub]][code] = int(value)
    return out


def billable_seconds(gcp: Gcp, names: dict[str, str], start: float, end: float) -> dict:
    sums = metric_sum(
        gcp,
        'metric.type="run.googleapis.com/container/billable_instance_time" '
        'resource.type="cloud_run_revision"',
        start,
        end,
        ("resource.label.service_name",),
    )
    return {key: sums.get((service,), 0.0) for key, service in names.items()}


def successes(codes: dict[str, int]) -> int:
    return sum(n for code, n in codes.items() if code.startswith("2"))


def read_config(gcp: Gcp, targets: dict) -> dict:
    """The functions and triggers as deployed. Fails when one is missing."""
    region = targets["async"]["region"]
    functions = {}
    for key in FUNCTION_KEYS:
        name = targets["functions"][key]
        described = gcp.function(region, name)
        if not described:
            raise CheckError(f"The function {name} does not exist.")
        service = described.get("serviceConfig", {})
        functions[key] = {
            "name": name,
            "state": described.get("state"),
            "update_time": described.get("updateTime"),
            "create_time": described.get("createTime") or described.get("updateTime"),
            "revision": service.get("revision"),
            "cpu": service.get("availableCpu"),
            "memory": service.get("availableMemory"),
            "max_instances": service.get("maxInstanceCount"),
            "concurrency": service.get("maxInstanceRequestConcurrency"),
            "timeout_s": service.get("timeoutSeconds"),
        }
    triggers = {}
    listed = {t["name"].split("/")[-1]: t for t in gcp.triggers(region)}
    for key, name in targets["async"]["triggers"].items():
        trigger = listed.get(name)
        triggers[key] = (
            None
            if trigger is None
            else {
                "name": name,
                "subscription": trigger.get("transport", {}).get("pubsub", {}).get("subscription"),
                "create_time": trigger.get("createTime"),
            }
        )
    return {"functions": functions, "triggers": triggers}


def project_usage(gcp: Gcp, targets: dict, config: dict, end: float) -> dict:
    """Jobs and billable time of the three functions since they exist.

    Each kind takes the larger of two counts. The stored records are
    durable: the original generations, the PDF generations and the
    notification receipts. The successful deliveries from Cloud Monitoring
    also count duplicate deliveries, but show the last minutes late.
    ``cap_problems`` keeps headroom for work that neither count shows yet.
    """
    names = {key: f["name"] for key, f in config["functions"].items()}
    since = min(aj.parse_time(f["create_time"]) for f in config["functions"].values())
    requests = function_requests(gcp, names, since, end)
    originals = [
        item
        for item in gcp.list_objects(targets["async"]["buckets"]["originals"], "products/")
        if not item["name"].endswith("/")
    ]
    buckets = targets["async"]["buckets"]
    pdfs = [
        item
        for item in gcp.list_objects(buckets["quote_documents"], "quotes/")
        if item["name"].endswith(".pdf")
    ]
    prefix = targets["async"]["notification_prefix"]
    receipts = gcp.list_objects(buckets["notifications"], f"{prefix}/receipts/", versions=False)
    seconds = billable_seconds(gcp, names, since, end)
    resources = {
        key: {"cpu": f["cpu"] or "1", "memory": f["memory"] or "256Mi"}
        for key, f in config["functions"].items()
    }
    return {
        "since": aj.iso(since),
        "until": aj.iso(end),
        "jobs": {
            "image": max(len(originals), successes(requests["image"])),
            "pdf": max(len(pdfs), successes(requests["quote_document"])),
            "notification": max(len(receipts), successes(requests["notification"])),
        },
        "original_generations": len(originals),
        "pdf_generations": len(pdfs),
        "notification_receipts": len(receipts),
        "function_requests": requests,
        "billing": aj.billing(seconds, resources),
    }


def check_plan(gcp: Gcp, targets: dict, args) -> dict:
    config = read_config(gcp, targets)
    problems = []
    for function in config["functions"].values():
        if function["state"] != "ACTIVE":
            problems.append(f"the function {function['name']} is {function['state']}")
    for key, trigger in config["triggers"].items():
        if trigger is None:
            problems.append(f"the {key} trigger is absent (paused or not deployed)")
    usage = project_usage(gcp, targets, config, now())
    planned = planned_counts(args)
    problems += aj.cap_problems(usage["jobs"], planned)
    return {"config": config, "usage": usage, "planned": planned, "problems": problems}


# Run --------------------------------------------------------------------


class Actors:
    """Sign in the accounts of the fixture batch once and share the tokens."""

    def __init__(self, api_url: str, fixtures: dict):
        self.api_url = api_url.rstrip("/")
        self.fx = fixtures
        self._tokens: dict[str, str] = {}
        self._lock = threading.Lock()

    def _sign_in(self, actor: str, account: dict) -> str:
        key = f"{actor}:{account['email']}"
        with self._lock:
            if key in self._tokens:
                return self._tokens[key]
        client = PlainClient()
        with client.request(
            "POST",
            f"{self.api_url}/auth/{actor}/emailpass",
            json={"email": account["email"], "password": account["password"]},
            name="/auth/{actor}/emailpass",
        ) as response:
            if response.status_code != 200:
                raise CheckError(f"Sign-in of a {actor} failed with HTTP {response.status_code}.")
            token = json.loads(response.text)["token"]
        with self._lock:
            self._tokens[key] = token
        return token

    def merchant(self) -> str:
        return self._sign_in("user", self.fx["merchants"][0])

    def session(self, index: int) -> Session:
        slot = self.fx["slots"][index % len(self.fx["slots"])]
        return Session(
            slot=slot["index"],
            open_company_id=slot["open"]["company_id"],
            open_buyer_email=slot["open"]["buyer"]["email"],
            open_buyer_token=self._sign_in("customer", slot["open"]["buyer"]),
            gated_company_id=slot["gated"]["company_id"],
            gated_buyer_email=slot["gated"]["buyer"]["email"],
            gated_buyer_token=self._sign_in("customer", slot["gated"]["buyer"]),
            approver_token=self._sign_in("customer", slot["gated"]["approver"]),
            merchant_token=self.merchant(),
        )

    def slot(self, index: int) -> dict:
        return self.fx["slots"][index % len(self.fx["slots"])]


def raw_request(
    url: str, method: str, data: bytes | None, headers: dict, timeout: float = 120
) -> tuple[int, dict, float, float]:
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    started = now()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status, payload = response.status, response.read()
    except urllib.error.HTTPError as error:
        status, payload = error.code, error.read()
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as error:
        status, payload = 0, json.dumps({"message": str(error)}).encode()
    ended = now()
    try:
        body = json.loads(payload or b"{}")
    except ValueError:
        body = {"message": payload[:200].decode(errors="replace")}
    return status, body, started, ended


class Runner:
    def __init__(self, args, targets: dict, fixtures: dict, gcp: Gcp, out_dir: Path):
        self.args = args
        self.targets = targets
        self.fx = fixtures
        self.gcp = gcp
        self.out_dir = out_dir
        self.api_url = (args.api_url or args.host).rstrip("/")
        self.actors = Actors(self.api_url, fixtures)
        self.jobs: list[aj.Job] = []
        self._lock = threading.Lock()
        self.events: list[dict] = []
        self.batch = args.batch
        # Every name and synthetic ID of the run carries the repeat, so a second
        # run of the batch never reuses a handle, an event or a quote ID.
        self.scope = f"{args.batch}r{args.repeat}"

    # Records ------------------------------------------------------------

    def add(self, job: aj.Job) -> aj.Job:
        with self._lock:
            self.jobs.append(job)
        return job

    def note(self, event: str, **fields) -> None:
        entry = {"at": aj.iso(now()), "event": event, **fields}
        with self._lock:
            self.events.append(entry)
        print(f"{entry['at']} {event} {json.dumps(fields) if fields else ''}", flush=True)

    def pool(self, items: list, work: Callable) -> None:
        with ThreadPoolExecutor(max_workers=self.args.workers) as executor:
            list(executor.map(work, items))

    # Images -------------------------------------------------------------

    def create_product(self, token: str, label: str) -> str:
        status, body, _, _ = raw_request(
            f"{self.api_url}/admin/products",
            "POST",
            json.dumps(
                {
                    "title": f"P3 {self.scope} {label}",
                    "handle": f"p3-{self.scope}-{label}".lower(),
                    "status": "draft",
                    # Medusa requires at least one product option.
                    "options": [{"title": "Default", "values": ["Default"]}],
                }
            ).encode(),
            {
                "content-type": "application/json",
                "accept": "application/json",
                "authorization": f"Bearer {token}",
            },
        )
        if status != 200:
            raise CheckError(f"Creating a product failed with HTTP {status}: {body}")
        return body["product"]["id"]

    def upload(self, job: aj.Job, token: str, product_id: str, data: bytes) -> None:
        status, body, started, ended = raw_request(
            f"{self.api_url}/admin/products/{product_id}/image-uploads",
            "POST",
            data,
            {
                "content-type": "image/png",
                "content-length": str(len(data)),
                "accept": "application/json",
                "authorization": f"Bearer {token}",
            },
        )
        job.started_at = started
        job.ids.update({"product_id": product_id, "bytes": len(data)})
        if status != 201:
            job.error = f"HTTP {status}: {str(body.get('message'))[:200]}"
            return
        row = body["product_image_upload"]
        job.key = row["id"]
        job.accepted_at = ended
        job.server_accepted_at = aj.parse_time(row.get("stored_at"))
        job.state = aj.OUTSTANDING
        job.ids.update(
            {
                "upload_id": row["id"],
                "object_key": row.get("object_key"),
                "object_generation": row.get("object_generation"),
            }
        )

    def run_images(self) -> None:
        args = self.args
        token = self.actors.merchant()
        cases: list[tuple[str, str, bytes]] = [
            ("burst", aj.SUCCEEDED, aj.png(1280, 720, seed=i)) for i in range(args.images)
        ]
        if args.invalid:
            cases.append(("invalid", aj.FAILED, aj.broken_png()))
        if args.pilot:
            side = 4000  # 16,000,000 pixels: the decoded cap.
            cases.append(("pilot_at_cap", aj.SUCCEEDED, aj.png(side, side, seed=97)))
            cases.append(("pilot_over_cap", aj.FAILED, aj.png(side + 1, side, seed=98)))
        products = [self.create_product(token, f"img-{i}") for i in range(len(cases))]
        self.note("image products created", count=len(products))
        jobs = [
            self.add(aj.Job(kind="image", case=case, key=f"pending-{i}", expect=expect))
            for i, (case, expect, _) in enumerate(cases)
        ]
        self.note("image burst start", jobs=len(jobs))
        self.pool(
            list(range(len(cases))),
            lambda i: self.upload(jobs[i], token, products[i], cases[i][2]),
        )
        if args.replacement:
            # Two uploads of one product, one right after the other: the worker
            # must publish only the newer one, also when the older result comes
            # later.
            product = self.create_product(token, "replace")
            first = self.add(aj.Job(kind="image", case="replacement_old", key="pending-old"))
            first.expect = aj.SUPERSEDED
            second = self.add(aj.Job(kind="image", case="replacement_new", key="pending-new"))
            self.upload(first, token, product, aj.png(1024, 1024, seed=201))
            self.upload(second, token, product, aj.png(1024, 1024, seed=202))
        accepted = sum(j.accepted_at is not None for j in self.jobs)
        self.note("image uploads accepted", accepted=accepted)

    def observe_image(self, job: aj.Job, token: str) -> None:
        status, body, _, ended = raw_request(
            f"{self.api_url}/admin/products/{job.ids['product_id']}/image-uploads/{job.key}",
            "GET",
            None,
            {"accept": "application/json", "authorization": f"Bearer {token}"},
        )
        if status != 200:
            return
        row = body["product_image_upload"]
        state = {
            "published": aj.SUCCEEDED,
            "failed": aj.FAILED,
            "superseded": aj.SUPERSEDED,
        }.get(row.get("status"))
        if state:
            job.state = state
            job.completed_at = aj.parse_time(row.get("processed_at"))
            job.observed_at = ended
            job.code = row.get("processing_error_code")
            job.ids.update(
                {
                    "result_generation": row.get("result_generation"),
                    "image_url": row.get("image_url"),
                    "superseded_by": row.get("superseded_by"),
                }
            )

    # Quotes -------------------------------------------------------------

    def send_quote(self, index: int) -> None:
        job = self.add(aj.Job(kind="pdf", case="api", key=f"pending-{index}"))
        client = PlainClient()
        session = self.actors.session(index)
        api = Api(client, self.args.host, self.api_url, self.fx["publishable_key"])
        journeys = Journeys(api, self.fx, session, random.Random(f"p3-{self.scope}-{index}"))
        out = Outcome()
        journey_start = now()
        try:
            quote_id, _, _ = journeys.send_quote(out)
        except JourneyFailure as failure:
            job.error = f"{failure.step}: {failure.message}"[:300]
            job.ids.update(out.ids)
            return
        sent = client.last("POST", "/admin/quotes/{quote}/send")
        revision = sent.body["revision"]
        job.key = revision["event_id"]
        job.started_at = sent.started_at
        job.accepted_at = sent.ended_at
        job.server_accepted_at = aj.parse_time(revision.get("sent_at"))
        job.state = aj.OUTSTANDING
        job.ids.update(
            {
                "quote_id": quote_id,
                "revision": revision["revision"],
                "journey_started_at": aj.iso(journey_start),
                "buyer_token_slot": session.slot,
            }
        )
        job.ids["_buyer_token"] = session.open_buyer_token

    def run_quotes(self) -> None:
        self.note("quote burst start", jobs=self.args.quotes)
        self.pool(list(range(self.args.quotes)), self.send_quote)
        accepted = sum(1 for j in self.jobs if j.kind == "pdf" and j.accepted_at)
        self.note("quotes sent", accepted=accepted)

    def observe_quote(self, job: aj.Job) -> None:
        token = job.ids["_buyer_token"]
        status, body, _, ended = raw_request(
            f"{self.api_url}/store/quotes/{job.ids['quote_id']}/document",
            "GET",
            None,
            {
                "accept": "application/json",
                "authorization": f"Bearer {token}",
                "x-publishable-api-key": self.fx["publishable_key"],
            },
        )
        if status not in (200, 202):
            return
        document = body.get("quote_document") or {}
        if document.get("state") == "ready":
            job.state = aj.SUCCEEDED
            job.completed_at = aj.parse_time(document.get("updated_at"))
            job.observed_at = ended
            job.ids["status_sha256"] = document.get("sha256")
            request = urllib.request.Request(
                f"{self.api_url}/store/quotes/{job.ids['quote_id']}/document/file",
                headers={
                    "authorization": f"Bearer {token}",
                    "x-publishable-api-key": self.fx["publishable_key"],
                },
            )
            try:
                with urllib.request.urlopen(request, timeout=60) as response:
                    pdf = response.read()
                job.ids["download_sha256"] = hashlib.sha256(pdf).hexdigest()
                job.ids["download_is_pdf"] = pdf.startswith(b"%PDF-")
            except (urllib.error.URLError, TimeoutError, OSError) as error:
                job.ids["download_error"] = str(error)[:200]
        elif document.get("state") == "failed":
            job.state = aj.FAILED
            job.code = document.get("code")
            job.completed_at = aj.parse_time(document.get("updated_at"))
            job.observed_at = ended

    # Notifications ------------------------------------------------------

    def place_order(self, index: int) -> None:
        job = self.add(aj.Job(kind="notification", case="order", key=f"pending-o{index}"))
        client = PlainClient()
        session = self.actors.session(index)
        slot = self.actors.slot(index)
        api = Api(client, self.args.host, self.api_url, self.fx["publishable_key"])
        journeys = Journeys(api, self.fx, session, random.Random(f"p3-o-{self.scope}-{index}"))
        out = Outcome()
        try:
            cart_id, quantity = journeys._fill_cart(
                session.open_buyer_token, session.open_buyer_email, session.open_company_id, out
            )
            journeys._checkout(session.open_buyer_token, cart_id, quantity, out)
        except JourneyFailure as failure:
            job.error = f"{failure.step}: {failure.message}"[:300]
            job.ids.update(out.ids)
            return
        completed = client.last("POST", "/store/carts/{cart}/complete")
        order = completed.body["order"]
        recipient = slot["open"]["buyer"]["customer_id"]
        job.key = aj.send_key(aj.order_event(order["id"]), recipient)
        job.started_at = completed.started_at
        job.accepted_at = completed.ended_at
        job.server_accepted_at = aj.parse_time(order.get("created_at"))
        job.state = aj.OUTSTANDING
        job.ids.update(
            {
                "order_id": order["id"],
                "event_id": aj.recipient_event(aj.order_event(order["id"]), recipient),
            }
        )

    def request_approval(self, index: int) -> None:
        client = PlainClient()
        session = self.actors.session(index)
        slot = self.actors.slot(index)
        api = Api(client, self.args.host, self.api_url, self.fx["publishable_key"])
        journeys = Journeys(api, self.fx, session, random.Random(f"p3-a-{self.scope}-{index}"))
        out = Outcome()
        try:
            journeys.request_approval(out)
        except JourneyFailure as failure:
            self.add(
                aj.Job(
                    kind="notification",
                    case="approval",
                    key=f"pending-a{index}",
                    error=f"{failure.step}: {failure.message}"[:300],
                    ids=dict(out.ids),
                )
            )
            return
        requested = client.last("POST", "/store/carts/{cart}/approvals")
        recipient = slot["gated"]["approver"]["customer_id"]
        for approval in requested.body.get("approvals") or []:
            business = aj.approval_event(approval["id"])
            self.add(
                aj.Job(
                    kind="notification",
                    case="approval",
                    key=aj.send_key(business, recipient),
                    started_at=requested.started_at,
                    accepted_at=requested.ended_at,
                    server_accepted_at=aj.parse_time(approval.get("created_at")),
                    state=aj.OUTSTANDING,
                    ids={
                        "approval_id": approval["id"],
                        "event_id": aj.recipient_event(business, recipient),
                    },
                )
            )

    def run_notifications(self) -> None:
        self.note(
            "order and approval burst start",
            orders=self.args.orders,
            approvals=self.args.approvals,
        )
        work = [("o", i) for i in range(self.args.orders)] + [
            ("a", i) for i in range(self.args.approvals)
        ]
        self.pool(
            work,
            lambda item: self.place_order(item[1])
            if item[0] == "o"
            else self.request_approval(item[1]),
        )

    def observe_receipt(self, job: aj.Job) -> None:
        bucket = self.targets["async"]["buckets"]["notifications"]
        prefix = self.targets["async"]["notification_prefix"]
        receipt = self.gcp.read_json_object(bucket, f"{prefix}/receipts/{job.key}.json")
        if not receipt:
            return
        if receipt.get("state") == "accepted":
            job.state = aj.SUCCEEDED
            job.completed_at = aj.parse_time(receipt.get("accepted_at"))
        elif receipt.get("state") == "failed":
            job.state = aj.FAILED
            job.code = (receipt.get("failure") or {}).get("code")
            job.completed_at = aj.parse_time(receipt.get("failed_at"))
        else:
            return
        job.observed_at = now()
        job.ids["attempts"] = receipt.get("attempts")

    # Synthetic messages -------------------------------------------------

    def publish(self, topic: str, envelopes: list[dict], jobs: list[aj.Job]) -> None:
        """Publish envelopes in chunks. ``jobs[i]`` belongs to ``envelopes[i]``."""
        for start in range(0, len(envelopes), PUBLISH_CHUNK):
            chunk = envelopes[start : start + PUBLISH_CHUNK]
            began = now()
            ids = self.gcp.publish(topic, [aj.pubsub_message(e) for e in chunk])
            ended = now()
            for offset, message_id in enumerate(ids):
                job = jobs[start + offset]
                if job.started_at is None:
                    job.started_at = began
                    job.accepted_at = ended
                    job.state = aj.OUTSTANDING
                job.ids.setdefault("message_ids", []).append(message_id)

    def synthetic_order(self, label: str) -> tuple[dict, aj.Job]:
        recipient = f"cus_p3{self.scope}"
        order_id = f"order_p3{self.scope}{label}"
        envelope = aj.synthetic_order_envelope(
            order_id,
            f"cart_p3{self.scope}{label}",
            recipient,
            f"p3-{self.scope}@example.test",
            aj.iso(now()),
        )
        job = aj.Job(
            kind="notification",
            case="synthetic",
            key=aj.send_key(envelope["business_event_id"], recipient),
            ids={"event_id": envelope["event_id"]},
        )
        return envelope, job

    def run_burst(self) -> None:
        """A burst of synthetic notifications above the capacity of two instances.

        Each instance handles one request at a time, so most deliveries of
        the burst wait. A delivery that Cloud Run cannot place is refused,
        and Pub/Sub delivers it again with backoff: the transient failure and
        retry of the check. Every message must still end in one receipt.
        """
        if not self.args.burst:
            return
        pairs = [self.synthetic_order(f"b{i:04d}") for i in range(self.args.burst)]
        jobs = [self.add(job) for _, job in pairs]
        for job in jobs:
            job.case = "synthetic_burst"
        self.note("synthetic notification burst publish", messages=len(jobs))
        self.publish(self.targets["async"]["topics"]["notifications"], [e for e, _ in pairs], jobs)

    def run_duplicates(self) -> list[tuple[str, list[dict], list[aj.Job]]]:
        """Publish each duplicate message twice at once (a concurrent duplicate)."""
        if not self.args.duplicates:
            return []
        template = next(
            m["envelope"]
            for m in json.loads(MESSAGE_FIXTURES.read_text())["valid"]
            if m["name"] == "quote-document-requested"
        )
        notifications = [self.synthetic_order(f"d{i:03d}") for i in range(self.args.duplicates)]
        quotes = []
        for i in range(self.args.duplicates):
            envelope = aj.synthetic_quote_envelope(
                f"quo_p3{self.scope}d{i:03d}", aj.iso(now()), template
            )
            quotes.append(
                (
                    envelope,
                    aj.Job(
                        kind="pdf",
                        case="duplicate",
                        key=envelope["event_id"],
                        ids={"quote_id": envelope["quote_id"], "revision": 1, "synthetic": True},
                    ),
                )
            )
        batches = []
        for topic, pairs in (
            (self.targets["async"]["topics"]["notifications"], notifications),
            (self.targets["async"]["topics"]["quote_documents"], quotes),
        ):
            jobs = [self.add(job) for _, job in pairs]
            for job in jobs:
                job.case = "duplicate"
            envelopes = [e for e, _ in pairs]
            # Both copies in one request, so two instances can take them at once.
            self.publish(
                topic,
                [e for e in envelopes for _ in (0, 1)],
                [j for j in jobs for _ in (0, 1)],
            )
            batches.append((topic, envelopes, jobs))
        self.note(
            "duplicate messages published",
            notifications=len(notifications),
            quotes=len(quotes),
        )
        return batches

    def republish(self, batches) -> None:
        """Publish each duplicate once more after its first effect exists."""
        for topic, envelopes, jobs in batches:
            began = now()
            ids = self.gcp.publish(topic, [aj.pubsub_message(e) for e in envelopes])
            for job, message_id in zip(jobs, ids, strict=True):
                job.ids["late_duplicate_message_id"] = message_id
                job.ids["late_duplicate_at"] = aj.iso(began)
        self.note("late duplicates published", messages=sum(len(e) for _, e, _ in batches))

    def observe_synthetic_quote(self, job: aj.Job) -> None:
        bucket = self.targets["async"]["buckets"]["quote_documents"]
        status = self.gcp.read_json_object(bucket, f"quotes/{job.ids['quote_id']}/r1.status.json")
        if not status:
            return
        job.state = aj.SUCCEEDED if status.get("state") == "ready" else aj.FAILED
        job.code = status.get("code")
        job.completed_at = aj.parse_time(status.get("updated_at"))
        job.observed_at = now()

    # Observation --------------------------------------------------------

    def observe(self, deadline: float, kinds: set[str] | None = None) -> None:
        token = self.actors.merchant()
        while now() < deadline:
            open_jobs = [
                j
                for j in self.jobs
                if j.state == aj.OUTSTANDING and (kinds is None or j.kind in kinds)
            ]
            if not open_jobs:
                return

            def poll(job: aj.Job) -> None:
                try:
                    if job.kind == "image":
                        self.observe_image(job, token)
                    elif job.kind == "pdf" and job.ids.get("synthetic"):
                        self.observe_synthetic_quote(job)
                    elif job.kind == "pdf":
                        self.observe_quote(job)
                    else:
                        self.observe_receipt(job)
                except (GcpError, KeyError, ValueError) as error:
                    job.ids["last_poll_error"] = str(error)[:200]

            self.pool(open_jobs, poll)
            time.sleep(POLL_S)


def write_jobs(path: Path, jobs: list[aj.Job]) -> None:
    with path.open("w") as handle:
        for job in jobs:
            data = job.to_json()
            data["ids"] = {k: v for k, v in data["ids"].items() if not k.startswith("_")}
            handle.write(json.dumps(data, sort_keys=True) + "\n")


def read_jobs(path: Path) -> list[aj.Job]:
    return [aj.Job.from_json(json.loads(line)) for line in path.read_text().splitlines() if line]


def clock_offset(api_url: str) -> float | None:
    """Server Date minus local time, from one health request (1 s resolution)."""
    client = PlainClient()
    with client.request("GET", f"{api_url}/health", name="/health"):
        pass
    exchange = client.exchanges[-1]
    if exchange.server_date is None:
        return None
    return round(exchange.server_date - (exchange.started_at + exchange.ended_at) / 2, 3)


def cmd_run(args, targets: dict, gcp: Gcp) -> int:
    fixtures = json.loads(Path(args.fixtures).expanduser().read_text())
    args.batch = args.batch or fixtures["batch"]
    run_id = f"{args.revision[:7]}-{args.batch}-p3-r{args.repeat}"
    out_dir = Path(args.out_dir).expanduser() / run_id
    plan = check_plan(gcp, targets, args)
    for problem in plan["problems"]:
        print(f"Refused: {problem}", file=sys.stderr)
    if plan["problems"]:
        return 2
    out_dir.mkdir(parents=True, exist_ok=False)
    runner = Runner(args, targets, fixtures, gcp, out_dir)
    manifest = {
        "run_id": run_id,
        "task": "P3",
        "revision": args.revision,
        "batch": args.batch,
        "host": args.host,
        "api_url": runner.api_url,
        "counts": {
            "images": args.images,
            "replacement": args.replacement,
            "invalid": args.invalid,
            "pilot": args.pilot,
            "quotes": args.quotes,
            "orders": args.orders,
            "approvals": args.approvals,
            "burst": args.burst,
            "duplicates": args.duplicates,
        },
        "workers": args.workers,
        "observe_s": args.observe,
        "preflight": plan,
        "clock_offset_s": clock_offset(runner.api_url),
        "started_at": aj.iso(now()),
        "completed": False,
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    try:
        if args.images:
            runner.run_images()
        if args.quotes:
            runner.run_quotes()
        if args.orders or args.approvals:
            runner.run_notifications()
        runner.run_burst()
        batches = runner.run_duplicates()
        if batches:
            runner.observe(now() + min(args.observe, 300), {"pdf", "notification"})
            runner.republish(batches)
        runner.observe(now() + args.observe)
        settle_replacements(runner.jobs)
        manifest["completed"] = True
    finally:
        manifest["ended_at"] = aj.iso(now())
        manifest["events"] = runner.events
        manifest["summary"] = aj.summarize(runner.jobs)
        (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        write_jobs(out_dir / "jobs.jsonl", runner.jobs)
    print(json.dumps(manifest["summary"], indent=2))
    print(f"Run directory: {out_dir}")
    return 0


def settle_replacements(jobs: list[aj.Job]) -> None:
    by_case = {job.case: job for job in jobs if job.case.startswith("replacement_")}
    if "replacement_old" in by_case and "replacement_new" in by_case:
        aj.settle_replacement(by_case["replacement_old"], by_case["replacement_new"])


# Reconcile --------------------------------------------------------------


def generations(items: list[dict], name: str) -> list[dict]:
    return [
        {"generation": i["generation"], "time_created": i.get("timeCreated")}
        for i in items
        if i["name"] == name
    ]


def effects_of(gcp: Gcp, targets: dict, job: aj.Job) -> aj.Effects:
    buckets = targets["async"]["buckets"]
    if job.kind == "image":
        product = job.ids.get("product_id")
        generation = job.ids.get("object_generation")
        if not product or not generation:
            return aj.Effects()
        base = f"products/{product}/uploads/{job.key}"
        result_key = f"{base}/{generation}.json"
        results = generations(gcp.list_objects(buckets["image_results"], result_key), result_key)
        derivatives = [
            {"generation": i["generation"], "name": i["name"], "time_created": i.get("timeCreated")}
            for i in gcp.list_objects(buckets["catalog"], f"{base}/{generation}/")
        ]
        status = gcp.read_json_object(buckets["image_results"], result_key) if results else None
        return aj.Effects(primary=results, secondary=derivatives, status=status)
    if job.kind == "pdf":
        quote = job.ids.get("quote_id")
        revision = job.ids.get("revision")
        if not quote or not revision:
            return aj.Effects()
        pdf_key = f"quotes/{quote}/r{revision}.pdf"
        status_key = f"quotes/{quote}/r{revision}.status.json"
        listed = gcp.list_objects(buckets["quote_documents"], f"quotes/{quote}/r{revision}.")
        return aj.Effects(
            primary=generations(listed, pdf_key),
            secondary=generations(listed, status_key),
            status=gcp.read_json_object(buckets["quote_documents"], status_key),
        )
    prefix = targets["async"]["notification_prefix"]
    message_key = f"{prefix}/messages/{job.key}.json"
    receipt_key = f"{prefix}/receipts/{job.key}.json"
    return aj.Effects(
        primary=generations(gcp.list_objects(buckets["notifications"], message_key), message_key),
        secondary=generations(gcp.list_objects(buckets["notifications"], receipt_key), receipt_key),
        status=gcp.read_json_object(buckets["notifications"], receipt_key),
    )


def function_logs(gcp: Gcp, names: dict[str, str], start: float, end: float) -> dict:
    """Outcome counts of the function logs and the deliveries of each event ID."""
    services = " OR ".join(f'"{name}"' for name in names.values())
    entries = gcp.log_entries(
        f'resource.type="cloud_run_revision" resource.labels.service_name=({services}) '
        f'timestamp>="{aj.iso(start)}" timestamp<="{aj.iso(end)}" '
        "(jsonPayload.outcome:* OR httpRequest.status>=400 OR severity>=WARNING)"
    )
    outcomes: dict[str, dict[str, int]] = {}
    codes: dict[str, dict[str, int]] = {}
    per_event: dict[str, dict[str, int]] = {}
    http_errors: dict[str, dict[str, int]] = {}
    for entry in entries:
        service = entry.get("resource", {}).get("labels", {}).get("service_name", "")
        payload = entry.get("jsonPayload") or {}
        if "outcome" in payload:
            outcome = payload["outcome"]
            outcomes.setdefault(service, {}).setdefault(outcome, 0)
            outcomes[service][outcome] += 1
            if payload.get("code"):
                codes.setdefault(service, {}).setdefault(payload["code"], 0)
                codes[service][payload["code"]] += 1
            event = payload.get("event_id")
            if service == names.get("image") and payload.get("generation"):
                event = f"{payload.get('key')}#{payload['generation']}"
            if event:
                per_event.setdefault(event, {}).setdefault(outcome, 0)
                per_event[event][outcome] += 1
        status = (entry.get("httpRequest") or {}).get("status")
        if status and int(status) >= 400:
            http_errors.setdefault(service, {}).setdefault(str(status), 0)
            http_errors[service][str(status)] += 1
    return {
        "entries": len(entries),
        "outcomes": outcomes,
        "codes": codes,
        "http_errors": http_errors,
        "per_event": per_event,
    }


def cmd_reconcile(args, targets: dict, gcp: Gcp) -> int:
    run_dir = Path(args.run_dir).expanduser()
    manifest = json.loads((run_dir / "manifest.json").read_text())
    jobs = read_jobs(run_dir / "jobs.jsonl")
    settle_replacements(jobs)
    start = aj.parse_time(manifest["started_at"]) - 60
    end = aj.parse_time(manifest["ended_at"]) + 300
    config = manifest["preflight"]["config"]
    names = {key: f["name"] for key, f in config["functions"].items()}
    subscriptions = {
        key: t["subscription"] for key, t in config["triggers"].items() if t and t["subscription"]
    }
    checks: dict[str, dict] = {}
    for job in jobs:
        if job.state == aj.NOT_ACCEPTED:
            continue
        effects = effects_of(gcp, targets, job)
        check = aj.RECONCILERS[job.kind](job, effects)
        if job.kind == "image" and effects.primary:
            check["result_created_at"] = effects.primary[0]["time_created"]
        if job.kind == "pdf":
            check["status_generations"] = len(effects.secondary)
        if job.kind == "notification":
            check["receipt_generations"] = len(effects.secondary)
        checks[f"{job.kind}:{job.key}"] = check
    logs = function_logs(gcp, names, start, end)
    for job in jobs:
        event = job.ids.get("event_id") or (job.key if job.kind == "pdf" else None)
        if job.kind == "image" and job.ids.get("object_key"):
            event = f"{job.ids['object_key']}#{job.ids.get('object_generation')}"
        check = checks.get(f"{job.kind}:{job.key}")
        if event and check is not None:
            check["log_outcomes"] = logs["per_event"].get(event, {})
            check["problems"] += aj.duplicate_problems(job, check["log_outcomes"])
    resources = {
        key: {"cpu": f["cpu"] or "1", "memory": f["memory"] or "256Mi"}
        for key, f in config["functions"].items()
    }
    window_seconds = billable_seconds(gcp, names, start, end)
    report = {
        "run_id": manifest["run_id"],
        "window": {"start": aj.iso(start), "end": aj.iso(end)},
        "totals": aj.totals(jobs, checks),
        "summary": aj.summarize(jobs),
        "coverage_problems": coverage_problems(manifest, jobs),
        "problems": {k: v["problems"] for k, v in checks.items() if v.get("problems")},
        "unexpected_states": [
            {
                "kind": j.kind,
                "case": j.case,
                "key": j.key,
                "state": j.state,
                "expect": j.expect,
                "code": j.code,
                "error": j.error,
            }
            for j in jobs
            if j.state != j.expect
        ],
        "function_requests": function_requests(gcp, names, start, end),
        "push_responses": push_responses(gcp, subscriptions, start, end),
        "function_logs": {k: v for k, v in logs.items() if k != "per_event"},
        "billing_window": aj.billing(window_seconds, resources),
        "project_usage": project_usage(gcp, targets, read_config(gcp, targets), now()),
        "checks": checks,
    }
    (run_dir / "reconciliation.json").write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n"
    )
    shown = ("coverage_problems", "totals", "problems", "unexpected_states")
    print(json.dumps({k: report[k] for k in shown}, indent=2))
    print(f"Wrote {run_dir / 'reconciliation.json'}")
    bad = report["coverage_problems"] or report["problems"] or report["unexpected_states"]
    return 1 if bad else 0


def cmd_reconcile_load(args, targets: dict, gcp: Gcp) -> int:
    """Check the notifications and PDFs of a Locust run against its journal."""
    run_dir = Path(args.run_dir).expanduser()
    manifest = json.loads((run_dir / "manifest.json").read_text())
    if manifest.get("async_triggers") != "active":
        raise CheckError(
            f"{manifest.get('run_id')} ran with the triggers {manifest.get('async_triggers')}, "
            "so its effects are not expected yet."
        )
    fixtures = json.loads(Path(args.fixtures).expanduser().read_text())
    if fixtures["batch"] != manifest.get("fixture_batch"):
        raise CheckError("The fixture file is not the batch of the run.")
    entries = [
        json.loads(line)
        for line in (run_dir / "journeys.jsonl").read_text().splitlines()
        if line.strip()
    ]
    outcomes_path = run_dir / "outcomes.json"
    outcomes = json.loads(outcomes_path.read_text()) if outcomes_path.exists() else {}
    jobs, unnamed = aj.load_run_jobs(entries, fixtures, outcomes.get("unrecorded_orders"))
    checks: dict[str, dict] = {}
    for job in jobs:
        effects = effects_of(gcp, targets, job)
        aj.settle_from_effects(job, effects)
        checks[f"{job.kind}:{job.key}"] = aj.RECONCILERS[job.kind](job, effects)
    report = {
        "run_id": manifest["run_id"],
        **aj.load_run_report(jobs, checks, unnamed),
        "latency": aj.summarize(jobs),
        "checks": checks,
    }
    (run_dir / "async_reconciliation.json").write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n"
    )
    print(json.dumps({k: report[k] for k in ("totals", "unnamed", "result")}, indent=2))
    for problem in report["problems"][:50]:
        print(f"FAIL {problem}")
    print(f"Wrote {run_dir / 'async_reconciliation.json'}")
    return 0 if report["result"] == "pass" else 1


def cmd_plan(args, targets: dict, gcp: Gcp) -> int:
    plan = check_plan(gcp, targets, args)
    print(json.dumps(plan, indent=2))
    return 1 if plan["problems"] else 0


def job_count(value: str) -> int:
    """A job count. A negative count would lower the planned deliveries
    below the work that the other counts create."""
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError(f"{value} is negative")
    return number


def add_counts(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--images", type=job_count, default=20, help="concurrent catalog image uploads"
    )
    parser.add_argument("--quotes", type=job_count, default=20, help="quote sends through the API")
    parser.add_argument("--orders", type=job_count, default=20, help="orders through the API")
    parser.add_argument("--approvals", type=job_count, default=10, help="approval requests")
    parser.add_argument(
        "--burst", type=job_count, default=150, help="synthetic notifications at once"
    )
    parser.add_argument(
        "--duplicates", type=job_count, default=5, help="synthetic duplicates for each topic"
    )
    parser.add_argument("--no-replacement", dest="replacement", action="store_false")
    parser.add_argument("--no-invalid", dest="invalid", action="store_false")
    parser.add_argument("--no-pilot", dest="pilot", action="store_false")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--targets", default=str(TARGETS))
    sub = parser.add_subparsers(dest="command", required=True)
    plan = sub.add_parser("plan", help="read the usage and check the planned counts")
    add_counts(plan)
    run = sub.add_parser("run", help="create and observe the jobs")
    add_counts(run)
    run.add_argument("--host", required=True)
    run.add_argument("--api-url")
    run.add_argument("--fixtures", required=True)
    run.add_argument("--revision", required=True)
    run.add_argument("--batch", help="defaults to the fixture batch")
    run.add_argument("--repeat", type=int, default=1)
    run.add_argument("--out-dir", required=True)
    run.add_argument("--workers", type=int, default=8)
    run.add_argument("--observe", type=int, default=900, help="seconds to wait for completion")
    reconcile = sub.add_parser("reconcile", help="compare the side effects with the jobs")
    reconcile.add_argument("--run-dir", required=True)
    load = sub.add_parser(
        "reconcile-load", help="check the effects of a Locust run with active triggers"
    )
    load.add_argument("--run-dir", required=True)
    load.add_argument("--fixtures", required=True)
    return parser


def main(argv: list[str] | None = None, gcp: Gcp | None = None) -> int:
    args = build_parser().parse_args(argv)
    targets = json.loads(Path(args.targets).read_text())
    gcp = gcp or Gcp(targets["project"])
    try:
        commands = {
            "plan": cmd_plan,
            "run": cmd_run,
            "reconcile": cmd_reconcile,
            "reconcile-load": cmd_reconcile_load,
        }
        return commands[args.command](args, targets, gcp)
    except (CheckError, GcpError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
