"""Job records, caps, billing and reconciliation of the async check (P3).

This module holds no I/O. ``async_check.py`` sends the requests, reads the
buckets, the logs and Cloud Monitoring, and passes the answers here.

Each job has a stable ID and three times:

* ``started_at``: the client sent the request that creates the job;
* ``accepted_at``: the client received the response that accepts it (the
  upload 201, the quote send 200, the cart completion or approval request
  200, or the Pub/Sub publish response of a synthetic message);
* ``completed_at``: the server time of the effect that ends the job (the
  worker's ``processed_at`` of a published upload, the ``updated_at`` of the
  quote document status, the ``accepted_at`` of the notification receipt).

See loadtest/README.md, section "Async check (P3)".
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import re
import struct
import zlib
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime

# The project caps of the evaluation brief (P3), across the whole project.
JOB_CAPS = {"image": 1_000, "pdf": 1_000, "notification": 10_000}
# The function usage envelope of PDF section 3.2, across all three functions.
BILLING_CAPS = {"vcpu_seconds": 120_000.0, "gib_seconds": 60_000.0}

KIND_OF_FUNCTION = {"image": "image", "quote_document": "pdf", "notification": "notification"}

# Terminal and open states of a job.
SUCCEEDED = "succeeded"
FAILED = "failed"
SUPERSEDED = "superseded"
OUTSTANDING = "outstanding"
NOT_ACCEPTED = "not_accepted"

SEND_KEY_PREFIX = "ntf1-"
# The image function's decoded cap (apps/functions/src/image/convert.ts).
IMAGE_MAX_PIXELS = 16_000_000

# Keep this share of each job cap free. Monitoring shows the last deliveries
# late, and a message can wait in a subscription, so the measured usage can
# be lower than the accepted work.
CAP_HEADROOM = 0.05

# The failure code that each negative image case must end with. A failure
# for another reason, such as RESULT_MISSING after a lost result, does not
# show that the function enforces the limit.
EXPECTED_IMAGE_CODES = {"invalid": "INVALID_IMAGE", "pilot_over_cap": "DECODED_TOO_LARGE"}

# Each synthetic duplicate is published twice at once and once more later.
DUPLICATE_PUBLISHES = 3

# The application buckets keep no noncurrent generations, so a rewrite
# replaces the object. The live object of a completed job must therefore
# have been created before the job completed. The tolerance covers the
# clock difference between Cloud Storage and the function.
REWRITE_TOLERANCE_S = 2.0


def rewritten_after_completion(job: Job, objects: list[dict]) -> bool:
    """Whether the live object was created after the job completed."""
    if job.completed_at is None:
        return False
    created = [parse_time(o.get("time_created")) for o in objects]
    return any(t is not None and t > job.completed_at + REWRITE_TOLERANCE_S for t in created)


def iso(seconds: float | None) -> str | None:
    if seconds is None:
        return None
    return (
        datetime.fromtimestamp(seconds, UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def parse_time(value: str | None) -> float | None:
    """Seconds since the epoch of an RFC 3339 time, or None."""
    if not value:
        return None
    text = value.strip().replace("Z", "+00:00")
    # Python before 3.11 cannot read more than six fraction digits.
    text = re.sub(r"(\.\d{6})\d+", r"\1", text)
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.timestamp()


# Jobs -------------------------------------------------------------------


@dataclass
class Job:
    """One async job and its timeline.

    ``kind`` is ``image``, ``pdf`` or ``notification``. ``case`` names the
    check that created it, for example ``burst``, ``replacement``,
    ``invalid``, ``pilot_at_cap``, ``pilot_over_cap``, ``api``,
    ``synthetic_burst`` or ``duplicate``. ``expect`` is the terminal state
    the check expects. ``key`` is the stable ID: the upload ID, the quote
    document event ID or the notification send key.
    """

    kind: str
    case: str
    key: str
    expect: str = SUCCEEDED
    started_at: float | None = None
    accepted_at: float | None = None
    server_accepted_at: float | None = None
    completed_at: float | None = None
    observed_at: float | None = None
    state: str = NOT_ACCEPTED
    code: str | None = None
    error: str | None = None
    ids: dict = field(default_factory=dict)

    def to_json(self) -> dict:
        data = asdict(self)
        for name in (
            "started_at",
            "accepted_at",
            "server_accepted_at",
            "completed_at",
            "observed_at",
        ):
            data[name + "_utc"] = iso(data[name])
        return data

    @classmethod
    def from_json(cls, data: dict) -> Job:
        names = {f for f in cls.__dataclass_fields__}
        return cls(**{k: v for k, v in data.items() if k in names})


def latencies(job: Job) -> dict[str, float | None]:
    """Acceptance, completion and end-to-end latency in seconds.

    The completion latency runs from the client's acceptance to the server
    time of the effect. Client and server clocks differ by the clock skew
    of the generator, which the manifest records.
    """

    def span(a: float | None, b: float | None) -> float | None:
        return None if a is None or b is None else round(b - a, 3)

    return {
        "acceptance_s": span(job.started_at, job.accepted_at),
        "completion_s": span(job.accepted_at, job.completed_at),
        "end_to_end_s": span(job.started_at, job.completed_at),
    }


def percentile(values: list[float], q: float) -> float | None:
    """The q-th percentile (0-100) with linear interpolation."""
    if not values:
        return None
    ordered = sorted(values)
    rank = (len(ordered) - 1) * q / 100
    low = math.floor(rank)
    high = math.ceil(rank)
    if low == high:
        return round(ordered[low], 3)
    return round(ordered[low] + (ordered[high] - ordered[low]) * (rank - low), 3)


def summarize(jobs: list[Job]) -> dict:
    """Counts and latency statistics for each kind and case."""
    groups: dict[str, list[Job]] = {}
    for job in jobs:
        groups.setdefault(f"{job.kind}/{job.case}", []).append(job)
    summary = {}
    for name in sorted(groups):
        members = groups[name]
        states: dict[str, int] = {}
        for job in members:
            states[job.state] = states.get(job.state, 0) + 1
        stats = {}
        for metric in ("acceptance_s", "completion_s", "end_to_end_s"):
            values = [v for v in (latencies(j)[metric] for j in members) if v is not None]
            stats[metric] = {
                "count": len(values),
                "median": percentile(values, 50),
                "p95": percentile(values, 95),
                "max": round(max(values), 3) if values else None,
            }
        summary[name] = {
            "jobs": len(members),
            "states": states,
            "as_expected": sum(1 for j in members if j.state == j.expect),
            "latency": stats,
        }
    return summary


# Stable IDs -------------------------------------------------------------


def send_key(business_event_id: str, recipient_id: str) -> str:
    """The notification send key, as apps/functions/src/notification/send-key.ts.

    The function hashes ``JSON.stringify(["notification-send", 1, b, r])``.
    """
    text = json.dumps(
        ["notification-send", 1, business_event_id, recipient_id],
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return SEND_KEY_PREFIX + hashlib.sha256(text.encode()).hexdigest()


def order_event(order_id: str) -> str:
    return f"order-{order_id}-placed"


def approval_event(approval_id: str) -> str:
    return f"approval-{approval_id}-requested"


def quote_event(quote_id: str, revision: int) -> str:
    return f"quote-{quote_id}-sent-r{revision}"


def recipient_event(business_event_id: str, recipient_id: str) -> str:
    return f"{business_event_id}-to-{recipient_id}"


# Synthetic messages -----------------------------------------------------
#
# The retry checks publish synthetic messages straight to the topics. Their
# IDs carry the batch, so they never meet a real order or quote. The shapes
# follow the version 1 fixtures in apps/functions/fixtures/v1/messages.json,
# and the unit tests rebuild those fixtures with these functions.


def synthetic_order_envelope(
    order_id: str,
    cart_id: str,
    recipient_id: str,
    email: str,
    occurred_at: str,
    *,
    display_id: int = 1001,
    item_count: int = 2,
    total: str = "118",
    currency: str = "eur",
) -> dict:
    business = order_event(order_id)
    return {
        "version": 1,
        "event_id": recipient_event(business, recipient_id),
        "kind": "order.placed",
        "business_event_id": business,
        "order_id": order_id,
        "cart_id": cart_id,
        "recipient": {"id": recipient_id, "role": "buyer", "email": email},
        "template": {"type": "order_confirmation", "version": 1},
        "content": {
            "order_display_id": display_id,
            "item_count": item_count,
            "total": total,
            "currency_code": currency,
        },
        "occurred_at": occurred_at,
    }


def synthetic_quote_envelope(quote_id: str, occurred_at: str, template: dict) -> dict:
    """A quote document request for revision 1 of ``quote_id``.

    ``template`` is a valid envelope whose snapshot the request reuses, for
    example the ``quote-document-requested`` fixture.
    """
    return {
        "version": 1,
        "event_id": quote_event(quote_id, 1),
        "kind": "quote.document.requested",
        "quote_id": quote_id,
        "revision": 1,
        "snapshot": template["snapshot"],
        "occurred_at": occurred_at,
    }


def pubsub_message(envelope: dict) -> dict:
    """The Pub/Sub publish entry of an envelope, as the worker publishes it."""
    data = json.dumps(envelope, separators=(",", ":")).encode()
    return {
        "data": base64.b64encode(data).decode(),
        "attributes": {
            "event_id": envelope["event_id"],
            "kind": envelope["kind"],
            "version": str(envelope["version"]),
        },
    }


# Synthetic images -------------------------------------------------------


def png(width: int, height: int, seed: int = 0) -> bytes:
    """An RGB PNG with a diagonal gradient. ``seed`` changes the colors.

    The rows repeat with a shift, so even a 16-megapixel image compresses
    to well below the 5 MiB upload cap.
    """
    if width < 1 or height < 1:
        raise ValueError("width and height must be positive")

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    base = bytes(
        component
        for x in range(width)
        for component in ((x + seed * 37) % 256, (x // 2 + seed * 11) % 256, (seed * 53) % 256)
    )
    compressor = zlib.compressobj(9)
    parts = []
    for y in range(height):
        shift = (y % 64) * 3
        parts.append(compressor.compress(b"\x00" + base[shift:] + base[:shift]))
    parts.append(compressor.flush())
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", b"".join(parts))
        + chunk(b"IEND", b"")
    )


def broken_png() -> bytes:
    """Bytes with the PNG signature and a corrupt body.

    The API accepts them, because it checks the signature only, and the
    function must give the upload a terminal ``failed`` result.
    """
    return b"\x89PNG\r\n\x1a\n" + b"P3 invalid media, not an image. " * 32


# Caps and billing -------------------------------------------------------


def memory_gib(value: str) -> float:
    """GiB of a Cloud Run memory limit such as ``512Mi``, ``1Gi`` or ``2G``."""
    match = re.fullmatch(r"(\d+(?:\.\d+)?)(Ki|Mi|Gi|K|M|G)?", value.strip())
    if not match:
        raise ValueError(f"unknown memory value {value!r}")
    number = float(match.group(1))
    unit = match.group(2) or ""
    factor = {
        "": 1 / 2**30,
        "Ki": 1 / 2**20,
        "Mi": 1 / 2**10,
        "Gi": 1.0,
        "K": 1e3 / 2**30,
        "M": 1e6 / 2**30,
        "G": 1e9 / 2**30,
    }[unit]
    return number * factor


def billing(instance_seconds: dict[str, float], resources: dict[str, dict]) -> dict:
    """vCPU-seconds and GiB-seconds of each function and in total.

    ``instance_seconds`` is the billable instance time of each function.
    ``resources`` holds the ``cpu`` (vCPU) and ``memory`` (a Cloud Run
    memory value) of each function.
    """
    functions = {}
    total_vcpu = 0.0
    total_gib = 0.0
    for name, seconds in sorted(instance_seconds.items()):
        spec = resources[name]
        vcpu = seconds * float(spec["cpu"])
        gib = seconds * memory_gib(spec["memory"])
        functions[name] = {
            "billable_instance_seconds": round(seconds, 3),
            "cpu": float(spec["cpu"]),
            "memory_gib": round(memory_gib(spec["memory"]), 4),
            "vcpu_seconds": round(vcpu, 3),
            "gib_seconds": round(gib, 3),
        }
        total_vcpu += vcpu
        total_gib += gib
    return {
        "functions": functions,
        "vcpu_seconds": round(total_vcpu, 3),
        "gib_seconds": round(total_gib, 3),
        "vcpu_seconds_cap": BILLING_CAPS["vcpu_seconds"],
        "gib_seconds_cap": BILLING_CAPS["gib_seconds"],
        "vcpu_share_of_cap": round(total_vcpu / BILLING_CAPS["vcpu_seconds"], 6),
        "gib_share_of_cap": round(total_gib / BILLING_CAPS["gib_seconds"], 6),
    }


def cap_problems(
    used: dict[str, int], planned: dict[str, int], headroom: float = CAP_HEADROOM
) -> list[str]:
    """The kinds whose used plus planned jobs would pass the project cap.

    The limit is the cap less ``headroom``, for accepted work that the
    usage does not show yet.
    """
    problems = []
    for kind, cap in JOB_CAPS.items():
        limit = int(cap * (1 - headroom))
        total = used.get(kind, 0) + planned.get(kind, 0)
        if total > limit:
            problems.append(
                f"{kind}: {used.get(kind, 0)} used + {planned.get(kind, 0)} planned"
                f" = {total} is above {limit}, the cap of {cap} less {headroom:.0%} headroom"
            )
    return problems


def settle_replacement(old: Job, new: Job) -> None:
    """Set the expected state of the older upload of a replacement pair.

    The worker publishes only pending uploads. When it published the older
    upload before the server stored the newer one, the older upload stays
    ``published``, and that is correct. Only an older upload that the worker
    publishes after the newer one exists is a stale overwrite.
    """
    if (
        old.state == SUCCEEDED
        and old.completed_at is not None
        and new.server_accepted_at is not None
        and old.completed_at < new.server_accepted_at
    ):
        old.expect = SUCCEEDED
        old.ids["published_before_replacement"] = True


def duplicate_problems(job: Job, log_outcomes: dict[str, int]) -> list[str]:
    """Problems of a synthetic duplicate whose deliveries the logs do not show.

    The function must log every publish of the message, also the late one,
    before the single effect proves that the duplicates left no second one.
    """
    if job.case != "duplicate":
        return []
    delivered = sum(log_outcomes.values())
    if delivered < DUPLICATE_PUBLISHES:
        return [
            f"the logs show {delivered} of {DUPLICATE_PUBLISHES} deliveries,"
            " so the duplicate check is incomplete"
        ]
    return []


# Reconciliation ---------------------------------------------------------


@dataclass
class Effects:
    """The stored objects of one job, from the bucket listings.

    Each list holds one entry for each object generation, so a second
    generation of one key is a duplicate effect.
    """

    primary: list[dict] = field(default_factory=list)
    secondary: list[dict] = field(default_factory=list)
    status: dict | None = None


def reconcile_image(job: Job, effects: Effects) -> dict:
    """Check the result and the derivatives of one image job.

    ``primary`` holds the result object generations of the job's original
    generation and ``secondary`` the derivative generations. ``status`` is
    the content of the result. A succeeded job needs exactly one result with
    status ``succeeded`` and exactly two derivatives that the result names.
    A failed job needs one ``failed`` result and no derivative. A superseded
    upload may have either result: the worker ignores it.
    """
    problems = []
    results = effects.primary
    derivatives = effects.secondary
    result = effects.status or {}
    if len(results) > 1:
        problems.append(f"{len(results)} result generations")
    if job.state == SUCCEEDED:
        if result.get("status") != "succeeded":
            problems.append(f"result status is {result.get('status')!r}")
        named = {str(d.get("generation")) for d in result.get("derivatives") or []}
        stored = {str(d.get("generation")) for d in derivatives}
        if len(derivatives) != 2:
            problems.append(f"{len(derivatives)} derivative generations, expected 2")
        elif named != stored:
            problems.append("the derivatives differ from the generations in the result")
    elif job.state == FAILED:
        if derivatives:
            problems.append(f"{len(derivatives)} derivatives of a failed job")
        expected_code = EXPECTED_IMAGE_CODES.get(job.case)
        if expected_code:
            if job.code != expected_code:
                problems.append(f"failure code {job.code!r}, expected {expected_code!r}")
            if result.get("status") != "failed":
                problems.append("no failed result")
            elif (result.get("failure") or {}).get("code") != expected_code:
                problems.append("the failed result names another code")
        elif job.code not in (None, "RESULT_MISSING") and not results:
            problems.append("no failed result")
    return {
        "results": len(results),
        "derivatives": len(derivatives),
        "duplicates": max(0, len(results) - 1) + max(0, len(derivatives) - 2),
        "problems": problems,
    }


def reconcile_pdf(job: Job, effects: Effects) -> dict:
    """Check the PDF and the status object of one quote revision.

    A ready revision needs exactly one PDF generation, and the status must
    name that generation. A failed revision needs no PDF.
    """
    problems = []
    pdfs = effects.primary
    status = effects.status or {}
    if len(pdfs) > 1:
        problems.append(f"{len(pdfs)} PDF generations")
    if job.state == SUCCEEDED:
        if status.get("state") != "ready":
            problems.append(f"status is {status.get('state')!r}")
        if len(pdfs) != 1:
            problems.append(f"{len(pdfs)} PDF objects, expected 1")
        elif str(pdfs[0].get("generation")) != str(status.get("generation")):
            problems.append("the status names another PDF generation")
        if rewritten_after_completion(job, pdfs):
            problems.append("the PDF was written again after the job completed")
        downloaded = job.ids.get("download_sha256")
        # A load run checks the stored PDF only: its buyers' tokens are gone.
        exempt = job.ids.get("synthetic") or job.ids.get("from_load_run")
        if not exempt and not downloaded:
            # The buyer of a real quote must be able to download the PDF.
            problems.append(
                f"the buyer download failed: {job.ids.get('download_error') or 'not attempted'}"
            )
        elif downloaded and downloaded != status.get("pdf_sha256"):
            problems.append("the downloaded PDF differs from the status digest")
    elif job.state == FAILED and pdfs:
        problems.append("a failed revision has a PDF")
    return {
        "pdfs": len(pdfs),
        "duplicates": max(0, len(pdfs) - 1),
        "problems": problems,
    }


def reconcile_notification(job: Job, effects: Effects) -> dict:
    """Check the receipt and the captured message of one send key.

    An accepted send needs one receipt in state ``accepted`` with one
    attempt, and one message generation that the receipt names.
    """
    problems = []
    messages = effects.primary
    receipt = effects.status or {}
    if len(messages) > 1:
        problems.append(f"{len(messages)} message generations")
    if job.state == SUCCEEDED:
        if receipt.get("state") != "accepted":
            problems.append(f"receipt state is {receipt.get('state')!r}")
        if len(messages) != 1:
            problems.append(f"{len(messages)} captured messages, expected 1")
        else:
            named = str(receipt.get("transport_message_id") or "")
            if not named.endswith(f"#{messages[0].get('generation')}"):
                problems.append("the receipt names another message generation")
        if rewritten_after_completion(job, messages):
            problems.append("the message was written again after the job completed")
    elif job.state == FAILED and messages:
        problems.append("a failed send has a captured message")
    return {
        "messages": len(messages),
        "attempts": receipt.get("attempts"),
        "duplicates": max(0, len(messages) - 1),
        "problems": problems,
    }


RECONCILERS = {
    "image": reconcile_image,
    "pdf": reconcile_pdf,
    "notification": reconcile_notification,
}


def totals(jobs: list[Job], checks: dict[str, dict]) -> dict:
    """End-of-observation counts for each kind.

    ``checks`` maps a job key to its reconciliation. A unique success is a
    succeeded job without a problem. A duplicate is an extra effect of one
    key. A job that is not terminal at the end is outstanding.
    """
    out: dict[str, dict] = {}
    for job in jobs:
        row = out.setdefault(
            job.kind,
            {
                "jobs": 0,
                "accepted": 0,
                "unique_successes": 0,
                "terminal_failures": 0,
                "superseded": 0,
                "outstanding": 0,
                "not_accepted": 0,
                "duplicates": 0,
                "unexpected": 0,
                "problems": 0,
            },
        )
        row["jobs"] += 1
        check = checks.get(f"{job.kind}:{job.key}", {})
        if job.state != NOT_ACCEPTED:
            row["accepted"] += 1
        if job.state == SUCCEEDED and not check.get("problems"):
            row["unique_successes"] += 1
        elif job.state == FAILED:
            row["terminal_failures"] += 1
        elif job.state == SUPERSEDED:
            row["superseded"] += 1
        elif job.state == OUTSTANDING:
            row["outstanding"] += 1
        elif job.state == NOT_ACCEPTED:
            row["not_accepted"] += 1
        row["duplicates"] += check.get("duplicates", 0)
        row["problems"] += len(check.get("problems", []))
        if job.state != job.expect:
            row["unexpected"] += 1
    return out


# Load runs --------------------------------------------------------------
#
# A Locust run with active triggers (the async-active scenario) creates
# orders, approval requests and quote sends through the journeys. Its
# journal holds their IDs, so the expected side effects follow from it.


def approval_job(approval_id: str, approver: str | None) -> Job:
    """The notification of one approval request to the company admin."""
    business = approval_event(approval_id)
    return Job(
        kind="notification",
        case="load_approval",
        key=send_key(business, approver),
        state=OUTSTANDING,
        ids={"approval_id": approval_id, "event_id": recipient_event(business, approver)},
    )


def load_run_jobs(
    entries: list[dict], fixtures: dict, outcomes: dict | None = None
) -> tuple[list[Job], dict]:
    """The notification and PDF jobs that the journal of a Locust run implies.

    * An order placed from a cart (cart, approval and stock journeys) sends
      one ``order.placed`` notification to its buyer. A quote's order has
      no cart, so it sends none.
    * Each approval request sends one notification to each company admin.
      The gated company of a slot has one admin, the slot's approver.
    * Each quote send produces one PDF for its revision.

    A journey that ended before its order or quote send response has no
    order ID, approval IDs or revision in the journal. check_outcomes.py
    reads those from the backend and records them in ``outcomes``
    (outcomes.json) as ``unrecorded_orders``, ``unrecorded_approval_requests``
    and ``unrecorded_quote_sends``. They become jobs like any other.

    Return the jobs and the counts of effects that remain unnamed: without
    the outcome check, the orders of unfinished checkouts and the unfinished
    approval requests and quote sends, and in any case quote sends without a
    revision number.
    """
    jobs: list[Job] = []
    unnamed = {"orders": 0, "approval_requests": 0, "quote_sends": 0}
    checked = outcomes is not None
    outcomes = outcomes or {}
    found = {o["cart"]: o for o in outcomes.get("unrecorded_orders") or [] if o.get("cart")}
    for request in outcomes.get("unrecorded_approval_requests") or []:
        approver = fixtures["slots"][request["slot"]]["gated"]["approver"].get("customer_id")
        jobs.append(approval_job(request["approval"], approver))
    for send in outcomes.get("unrecorded_quote_sends") or []:
        jobs.append(
            Job(
                kind="pdf",
                case="load_quote",
                key=quote_event(send["quote"], send["revision_number"]),
                state=OUTSTANDING,
                ids={
                    "quote_id": send["quote"],
                    "revision": send["revision_number"],
                    "from_load_run": True,
                },
            )
        )
    for entry in entries:
        ids = entry.get("ids") or {}
        slot = fixtures["slots"][entry["slot"]]
        journey = entry["journey"]
        if journey in ("cart", "approval", "stock"):
            if "order" in ids:
                buyer = slot["gated" if journey == "approval" else "open"]["buyer"]["customer_id"]
                business = order_event(ids["order"])
                jobs.append(
                    Job(
                        kind="notification",
                        case="load_order",
                        key=send_key(business, buyer),
                        state=OUTSTANDING,
                        ids={
                            "order_id": ids["order"],
                            "event_id": recipient_event(business, buyer),
                        },
                    )
                )
            elif ids.get("completing_cart") in found:
                order = found[ids["completing_cart"]]
                business = order_event(order["order"])
                jobs.append(
                    Job(
                        kind="notification",
                        case="load_order",
                        key=send_key(business, order["customer_id"]),
                        state=OUTSTANDING,
                        ids={
                            "order_id": order["order"],
                            "event_id": recipient_event(business, order["customer_id"]),
                        },
                    )
                )
            elif "completing_cart" in ids and not checked:
                # Without the outcome check the order may exist, unchecked.
                # With it, a cart that it does not list placed no order.
                unnamed["orders"] += 1
        approver = slot["gated"]["approver"].get("customer_id")
        for approval_id in filter(None, (ids.get("approval_requests") or "").split(",")):
            jobs.append(approval_job(approval_id, approver))
        if "requesting_approval" in ids and "approval_requests" not in ids and not checked:
            # Without the outcome check the request may have committed, unchecked.
            unnamed["approval_requests"] += 1
        if "sending_quote" in ids and "quote_revision" not in ids and not checked:
            # Without the outcome check the send may have committed, unchecked.
            unnamed["quote_sends"] += 1
        if "quote_revision" in ids:
            number = ids.get("quote_revision_number")
            if number is None:
                unnamed["quote_sends"] += 1
                continue
            jobs.append(
                Job(
                    kind="pdf",
                    case="load_quote",
                    key=quote_event(ids["quote"], number),
                    state=OUTSTANDING,
                    ids={"quote_id": ids["quote"], "revision": number, "from_load_run": True},
                )
            )
    return jobs, unnamed


def settle_from_effects(job: Job, effects: Effects) -> None:
    """Set the state of a load run job from its stored status object."""
    status = effects.status or {}
    if job.kind == "notification":
        state = status.get("state")
        if state == "accepted":
            job.state, job.completed_at = SUCCEEDED, parse_time(status.get("accepted_at"))
        elif state == "failed":
            job.state, job.code = FAILED, (status.get("failure") or {}).get("code")
    elif job.kind == "pdf":
        state = status.get("state")
        if state == "ready":
            job.state, job.completed_at = SUCCEEDED, parse_time(status.get("updated_at"))
        elif state == "failed":
            job.state, job.code = FAILED, status.get("code")


def load_run_report(jobs: list[Job], checks: dict[str, dict], unnamed: dict) -> dict:
    """Totals and the result of the reconciliation of a load run.

    Every job must have succeeded with exactly one effect: an outstanding
    job lost its effect, and a second generation is a duplicate.
    """
    totals: dict[str, dict] = {}
    problems: list[str] = []
    for job in jobs:
        check = checks[f"{job.kind}:{job.key}"]
        entry = totals.setdefault(
            job.kind, {"expected": 0, "verified": 0, "lost": 0, "failed": 0, "duplicates": 0}
        )
        entry["expected"] += 1
        entry["duplicates"] += check["duplicates"]
        if job.state == OUTSTANDING:
            entry["lost"] += 1
            problems.append(f"{job.kind} {job.key} ({job.case}): no effect")
        elif job.state == FAILED:
            entry["failed"] += 1
            problems.append(f"{job.kind} {job.key} ({job.case}): failed with {job.code}")
        elif check["problems"]:
            problems.append(f"{job.kind} {job.key} ({job.case}): {'; '.join(check['problems'])}")
        else:
            entry["verified"] += 1
    if not jobs:
        problems.append("The journal names no order, approval request or quote send.")
    # An effect that no job names is unchecked, so it cannot pass.
    if unnamed.get("orders"):
        problems.append(
            f"{unnamed['orders']} unfinished checkouts may have placed orders whose "
            "notifications are unchecked. Run check_outcomes.py first, so that "
            "outcomes.json names those orders."
        )
    if unnamed.get("approval_requests"):
        problems.append(
            f"{unnamed['approval_requests']} approval requests have no known approvals, so "
            "their notifications are unchecked. Run check_outcomes.py first."
        )
    if unnamed.get("quote_sends"):
        problems.append(
            f"{unnamed['quote_sends']} quote sends have no known revision number, so their "
            "PDFs are unchecked. Without outcomes.json, run check_outcomes.py first."
        )
    return {
        "totals": totals,
        "unnamed": unnamed,
        "problems": problems,
        "result": "fail" if problems else "pass",
    }
