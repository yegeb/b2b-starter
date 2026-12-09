"""Named HTTP calls with business assertions on top of a Locust client.

Every request is named by its route template, such as
``/store/carts/{cart}/line-items``, so the Locust statistics group dynamic
paths. A call that returns an unexpected status, an error page or a body
that fails an assertion marks the request as failed and raises
``JourneyFailure``, which ends the journey.
"""

from __future__ import annotations

import html
import json
from collections.abc import Callable
from typing import Any

# A business assertion on a response body: return why the body is wrong, or
# None when it is right.
Check = Callable[[dict], "str | None"]

# An expected refusal: return why the status and body are a correct refusal,
# such as a sold-out variant, or None when they are not.
Refusal = Callable[[int, dict], "str | None"]

# The suffix of the Locust name of an attempt that the backend asked to
# retry, so the attempt counts apart from the errors and the final request.
RETRY_SUFFIX = " [409 retry]"

# Text that Next.js renders when a server component throws. The page can
# still return HTTP 200 when streaming has started, so the status alone does
# not show the failure.
ERROR_PAGE_MARKERS = (
    "Application error: a server-side exception has occurred",
    "Application error: a client-side exception has occurred",
)


class JourneyFailure(Exception):
    """A step of a journey did not reach its expected outcome."""

    def __init__(self, step: str, message: str):
        super().__init__(f"{step}: {message}")
        self.step = step
        self.message = message


class Retry(Exception):
    """The backend asked to retry a step, for example a busy inventory lock.

    The attempt counts as a success under its own name with RETRY_SUFFIX.
    """

    def __init__(self, step: str, reason: str):
        super().__init__(f"{step}: {reason}")
        self.step = step
        self.reason = reason


class Refused(Exception):
    """The backend correctly refused a step, for example a sold-out variant.

    The request counts as a success: the refusal is the expected outcome.
    """

    def __init__(self, step: str, reason: str):
        super().__init__(f"{step}: {reason}")
        self.step = step
        self.reason = reason


def page_problem(body: str, expected_texts: tuple[str, ...]) -> str | None:
    """Return why a rendered page is not the expected page, or None."""
    for marker in ERROR_PAGE_MARKERS:
        if marker in body:
            return "the page rendered the error boundary"
    for text in expected_texts:
        if text not in body and html.escape(text) not in body:
            return f"the page does not contain {text!r}"
    return None


def response_detail(response) -> str:
    """The start of the body, or the client error of a request without a response.

    FastHttpUser reports a request that got no response, such as a refused,
    reset or timed-out connection, as status 0 with an empty body and keeps
    the exception in ``response.error``. Its type tells a load generator
    problem from a server one.
    """
    error = getattr(response, "error", None)
    if not response.status_code and error is not None:
        return f"{type(error).__name__}: {error}"[:300]
    return (response.text or "")[:300]


class Api:
    """Send Store, Admin, auth and storefront requests for one virtual user.

    ``site_url`` is the storefront base URL. ``api_url`` is the Medusa base
    URL. With one hostname and path routing both are the same URL.
    """

    def __init__(self, client, site_url: str, api_url: str, publishable_key: str):
        self.client = client
        self.site_url = site_url.rstrip("/")
        self.api_url = api_url.rstrip("/")
        self.publishable_key = publishable_key

    def call(
        self,
        method: str,
        template: str,
        *,
        path: dict[str, str] | None = None,
        query: str = "",
        body: Any = None,
        token: str | None = None,
        expect: int = 200,
        record: Callable[[dict], None] | None = None,
        check: Check | None = None,
        refusal: Refusal | None = None,
        retry: Refusal | None = None,
    ) -> dict:
        """Send one API request and return its JSON body.

        ``record`` keeps record IDs from the body before ``check`` runs, so a
        failed assertion does not lose them. ``check`` runs inside the response
        context, so a failed business assertion also fails the request in the
        Locust statistics, not only the journey. When ``refusal`` names a
        reason for the status and body, the request counts as a success and
        the call raises ``Refused``. When ``retry`` names a reason, the
        attempt counts as a success under the name with RETRY_SUFFIX and the
        call raises ``Retry``.
        """
        url = self.api_url + template.format(**(path or {}))
        if query:
            url += "?" + query
        headers = {"accept": "application/json"}
        if template.startswith("/store"):
            headers["x-publishable-api-key"] = self.publishable_key
        if token:
            headers["authorization"] = f"Bearer {token}"
        kwargs: dict[str, Any] = {"headers": headers, "name": template, "catch_response": True}
        if body is not None:
            kwargs["json"] = body
        with self.client.request(method, url, **kwargs) as response:
            if retry:
                try:
                    reason = retry(response.status_code, json.loads(response.text or "{}"))
                except ValueError:
                    reason = None
                if reason:
                    response.request_meta["name"] = template + RETRY_SUFFIX
                    response.success()
                    raise Retry(f"{method} {template}", reason)
            if refusal:
                try:
                    reason = refusal(response.status_code, json.loads(response.text or "{}"))
                except ValueError:
                    reason = None
                if reason:
                    response.success()
                    raise Refused(f"{method} {template}", reason)
            if response.status_code != expect:
                detail = response_detail(response)
                response.failure(f"HTTP {response.status_code}, expected {expect}: {detail}")
                raise JourneyFailure(
                    f"{method} {template}", f"HTTP {response.status_code}: {detail}"
                )
            try:
                data = json.loads(response.text or "{}")
            except ValueError:
                response.failure("The response is not JSON.")
                raise JourneyFailure(f"{method} {template}", "the response is not JSON") from None
            problem = None
            try:
                if record:
                    record(data)
                if check:
                    problem = check(data)
            except (KeyError, IndexError, TypeError, ValueError) as error:
                problem = f"unexpected body: {type(error).__name__}: {error}"
            if problem:
                response.failure(problem)
                raise JourneyFailure(f"{method} {template}", problem)
            response.success()
            return data

    def page(
        self,
        template: str,
        *,
        path: dict[str, str] | None = None,
        cookies: dict[str, str] | None = None,
        expect_texts: tuple[str, ...] = (),
    ) -> None:
        """Load one storefront page as a browser does on navigation."""
        url = self.site_url + template.format(**(path or {}))
        headers = {"accept": "text/html"}
        if cookies:
            headers["cookie"] = "; ".join(f"{key}={value}" for key, value in cookies.items())
        with self.client.request(
            "GET", url, headers=headers, name=template, catch_response=True
        ) as response:
            if response.status_code != 200:
                reason = f"HTTP {response.status_code}"
                if not response.status_code:
                    reason += f": {response_detail(response)}"
                response.failure(reason)
                raise JourneyFailure(f"GET {template}", reason)
            problem = page_problem(response.text or "", expect_texts)
            if problem:
                response.failure(problem)
                raise JourneyFailure(f"GET {template}", problem)
            response.success()
