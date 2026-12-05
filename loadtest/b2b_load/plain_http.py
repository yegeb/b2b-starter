"""A plain HTTP client with the interface of the Locust client that ``Api`` uses.

The async check (P3) runs the journey steps without Locust. ``PlainClient``
sends each request with urllib and records its start and end time, its
status and its JSON body, so the check can take the acceptance time of the
request that creates a job.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from typing import Any


@dataclass
class Exchange:
    method: str
    name: str
    started_at: float
    ended_at: float
    status: int
    body: Any
    server_date: float | None


class PlainResponse:
    def __init__(self, status_code: int, text: str):
        self.status_code = status_code
        self.text = text
        self.result: str | None = None
        # Api.call renames a retried attempt here, as in a Locust response.
        self.request_meta: dict[str, Any] = {}

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def success(self) -> None:
        self.result = "success"

    def failure(self, message: str) -> None:
        self.result = f"failure: {message}"


Send = Callable[[urllib.request.Request, float], tuple[int, bytes, dict]]


def _send(request: urllib.request.Request, timeout: float) -> tuple[int, bytes, dict]:
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, error.read(), dict(error.headers or {})


class PlainClient:
    """Send requests and keep an ``Exchange`` for each one.

    A network error becomes status 0, so the journey fails at that step
    with the reason instead of raising past the journey.
    """

    def __init__(
        self,
        timeout: float = 60,
        send: Send | None = None,
        clock: Callable[[], float] = time.time,
    ):
        self.timeout = timeout
        self._send = send or _send
        self._clock = clock
        self._lock = threading.Lock()
        self.exchanges: list[Exchange] = []

    def request(self, method: str, url: str, **kwargs) -> PlainResponse:
        headers = dict(kwargs.get("headers") or {})
        data = kwargs.get("data")
        if "json" in kwargs:
            headers["content-type"] = "application/json"
            data = json.dumps(kwargs["json"]).encode()
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        started = self._clock()
        try:
            status, payload, response_headers = self._send(request, self.timeout)
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as error:
            status, payload, response_headers = 0, str(error).encode(), {}
        ended = self._clock()
        text = payload.decode(errors="replace")
        try:
            body = json.loads(text) if text else {}
        except ValueError:
            body = None
        date = {k.lower(): v for k, v in response_headers.items()}.get("date")
        server_date = None
        if date:
            try:
                server_date = parsedate_to_datetime(date).timestamp()
            except (TypeError, ValueError):
                server_date = None
        with self._lock:
            self.exchanges.append(
                Exchange(
                    method=method,
                    name=kwargs.get("name") or url,
                    started_at=started,
                    ended_at=ended,
                    status=status,
                    body=body,
                    server_date=server_date,
                )
            )
        return PlainResponse(status, text)

    def last(self, method: str, name: str) -> Exchange | None:
        """The last exchange of a route template."""
        with self._lock:
            for exchange in reversed(self.exchanges):
                if exchange.method == method and exchange.name == name:
                    return exchange
        return None
