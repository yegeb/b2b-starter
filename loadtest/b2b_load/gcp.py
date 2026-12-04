"""Small Google Cloud REST client of the async check (P3).

It reads Cloud Storage objects, Cloud Logging entries, Cloud Monitoring
time series, the Cloud Functions and Eventarc configuration, and publishes
synthetic messages to Pub/Sub. It uses the application default credentials
of gcloud and keeps the access token in memory; it never writes or prints
the token.

``fetch`` is injectable, so the unit tests answer the requests from a table.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable

from .monitoring import access_token

STORAGE = "https://storage.googleapis.com/storage/v1"
LOGGING = "https://logging.googleapis.com/v2"
MONITORING = "https://monitoring.googleapis.com/v3"
PUBSUB = "https://pubsub.googleapis.com/v1"
FUNCTIONS = "https://cloudfunctions.googleapis.com/v2"
EVENTARC = "https://eventarc.googleapis.com/v1"

RETRY_STATUS = {429, 500, 502, 503, 504}
RETRY_DELAYS_S = (1, 2, 4, 8)

# (method, url, headers, body) -> (status, body)
Fetch = Callable[[str, str, dict, bytes | None], tuple[int, bytes]]


class GcpError(RuntimeError):
    pass


def _https(method: str, url: str, headers: dict, body: bytes | None) -> tuple[int, bytes]:
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


class Gcp:
    def __init__(
        self,
        project: str,
        fetch: Fetch | None = None,
        token: Callable[[], str] | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self.project = project
        self._fetch = fetch or _https
        self._token_source = token or access_token
        self._token: str | None = None
        self._sleep = sleep
        self.calls = 0

    def _headers(self) -> dict:
        if self._token is None:
            self._token = self._token_source()
        return {
            "Authorization": f"Bearer {self._token}",
            # User credentials need a quota project for these APIs.
            "x-goog-user-project": self.project,
            "accept": "application/json",
        }

    def request(
        self,
        method: str,
        url: str,
        body: dict | None = None,
        *,
        allow: tuple[int, ...] = (),
        retry: bool = True,
    ) -> tuple[int, bytes]:
        """Send one request. Retry a rate limit, a server error or a network error.

        A status in ``allow`` returns without an error, for example 404 for
        an object that does not exist yet. ``retry=False`` sends once, for a
        request that must not repeat.
        """
        headers = self._headers()
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        attempts = len(RETRY_DELAYS_S) + 1 if retry else 1
        failure = ""
        for attempt in range(attempts):
            self.calls += 1
            try:
                status, payload = self._fetch(method, url, headers, data)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
                failure = f"cannot reach {url.split('?')[0]}: {error}"
            else:
                if 200 <= status < 300 or status in allow:
                    return status, payload
                failure = (
                    f"{method} {url.split('?')[0]} returned HTTP {status}: "
                    f"{payload[:300].decode(errors='replace')}"
                )
                if status not in RETRY_STATUS:
                    raise GcpError(failure)
            if attempt < attempts - 1:
                self._sleep(RETRY_DELAYS_S[attempt])
        raise GcpError(failure)

    def get_json(self, url: str, *, allow: tuple[int, ...] = ()) -> dict | None:
        status, payload = self.request("GET", url, allow=allow)
        if status in allow and not 200 <= status < 300:
            return None
        return json.loads(payload or b"{}")

    # Cloud Storage -----------------------------------------------------

    def list_objects(self, bucket: str, prefix: str, *, versions: bool = True) -> list[dict]:
        """Every object generation under ``prefix``, also noncurrent ones.

        A bucket without versioning keeps only the live generation, so the
        listing alone cannot show an overwrite. ``async_jobs`` therefore
        also compares the creation time with the job's completion.
        """
        items: list[dict] = []
        token = None
        while True:
            params = {"prefix": prefix, "versions": str(versions).lower(), "maxResults": "1000"}
            if token:
                params["pageToken"] = token
            page = self.get_json(
                f"{STORAGE}/b/{urllib.parse.quote(bucket, safe='')}/o?"
                + urllib.parse.urlencode(params)
            )
            items.extend(page.get("items", []))
            token = page.get("nextPageToken")
            if not token:
                return items

    def read_object(self, bucket: str, key: str) -> bytes | None:
        """The bytes of the live generation, or None when there is none."""
        status, payload = self.request(
            "GET",
            f"{STORAGE}/b/{urllib.parse.quote(bucket, safe='')}/o/"
            f"{urllib.parse.quote(key, safe='')}?alt=media",
            allow=(404,),
        )
        return None if status == 404 else payload

    def read_json_object(self, bucket: str, key: str) -> dict | None:
        payload = self.read_object(bucket, key)
        return None if payload is None else json.loads(payload)

    # Pub/Sub -----------------------------------------------------------

    def publish(self, topic: str, messages: list[dict]) -> list[str]:
        """Publish messages in one request and return their message IDs.

        The request is sent once: a repeat after a lost response would add
        a delivery that the check did not plan.
        """
        _, payload = self.request(
            "POST",
            f"{PUBSUB}/projects/{self.project}/topics/{topic}:publish",
            {"messages": messages},
            retry=False,
        )
        return json.loads(payload)["messageIds"]

    # Cloud Logging -----------------------------------------------------

    def log_entries(self, log_filter: str, limit: int = 20_000) -> list[dict]:
        entries: list[dict] = []
        token = None
        while len(entries) < limit:
            body = {
                "resourceNames": [f"projects/{self.project}"],
                "filter": log_filter,
                "orderBy": "timestamp asc",
                "pageSize": 1000,
            }
            if token:
                body["pageToken"] = token
            _, payload = self.request("POST", f"{LOGGING}/entries:list", body)
            page = json.loads(payload or b"{}")
            entries.extend(page.get("entries", []))
            token = page.get("nextPageToken")
            if not token:
                break
        return entries

    # Cloud Monitoring --------------------------------------------------

    def time_series(self, params: list[tuple[str, str]]) -> list[dict]:
        """Every time series of a ``timeSeries.list`` query.

        ``params`` is a list of pairs, so a name such as
        ``aggregation.groupByFields`` can repeat.
        """
        series: list[dict] = []
        token = None
        while True:
            query = list(params)
            if token:
                query.append(("pageToken", token))
            page = self.get_json(
                f"{MONITORING}/projects/{self.project}/timeSeries?" + urllib.parse.urlencode(query)
            )
            series.extend(page.get("timeSeries", []))
            token = page.get("nextPageToken")
            if not token:
                return series

    # Configuration -----------------------------------------------------

    def function(self, region: str, name: str) -> dict | None:
        return self.get_json(
            f"{FUNCTIONS}/projects/{self.project}/locations/{region}/functions/{name}",
            allow=(404,),
        )

    def triggers(self, region: str) -> list[dict]:
        page = self.get_json(f"{EVENTARC}/projects/{self.project}/locations/{region}/triggers")
        return page.get("triggers", [])

    def subscription(self, path: str) -> dict | None:
        return self.get_json(f"{PUBSUB}/{path}", allow=(404,))
