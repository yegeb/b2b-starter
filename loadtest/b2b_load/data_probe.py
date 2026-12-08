"""Read-only probes of the PostgreSQL and Redis VMs during a run (P8).

Compute Engine and the Ops Agent give the CPU and memory of the two data
VMs, but not the connections, locks and slow queries of PostgreSQL or the
memory, clients and latency of Redis. ``sample_data.py`` runs one probe
loop on each VM through an IAP SSH session, as root, and reads one line
for each sample:

    <Unix time with fractions> TAB <JSON object>

The PostgreSQL probe runs one read-only query as the ``postgres`` user
over the local socket. The Redis probe reads the password from the server
configuration on the VM, sends ``PING``, ``INFO`` and ``SLOWLOG LEN`` to
the local TLS port and prints only the selected fields. It also sends
``INFO`` to the cache Redis server of the Caching Module on the same VM
(#305) and prints its fields with the prefix ``cache_``, and reads the
depth of the event bus queue of BullMQ in the shared Redis. No password or
query text leaves the VM.

The module uses only the standard library, so the unit tests run without
Google Cloud.
"""

from __future__ import annotations

import base64
import json
import math
import time

from .telemetry import Series, instant_observation

# A query is slow when it has run for longer than this.
SLOW_QUERY_S = 1

POSTGRES_SQL = f"""
select json_build_object(
  'connections', count(*) filter (where backend_type = 'client backend'),
  'active', count(*) filter (where backend_type = 'client backend' and state = 'active'),
  'idle_in_transaction', count(*) filter (
    where backend_type = 'client backend' and state like 'idle in transaction%'),
  'lock_waits', count(*) filter (where wait_event_type = 'Lock'),
  'slow_queries', count(*) filter (
    where backend_type = 'client backend' and state = 'active'
      and now() - query_start > interval '{SLOW_QUERY_S} second'),
  'longest_query_s', coalesce(extract(epoch from max(now() - query_start) filter (
    where backend_type = 'client backend' and state = 'active')), 0),
  'max_connections', current_setting('max_connections')::int,
  'locks_not_granted', (select count(*) from pg_locks where not granted),
  'deadlocks_total', (select sum(deadlocks) from pg_stat_database),
  'rollbacks_total', (select sum(xact_rollback) from pg_stat_database),
  'commits_total', (select sum(xact_commit) from pg_stat_database),
  'clients', (select coalesce(json_agg(c order by c.addr), '[]') from (
    select coalesce(host(client_addr), 'local') as addr,
      count(*) as connections,
      count(*) filter (where state = 'active') as active,
      count(*) filter (where state like 'idle in transaction%') as idle_in_transaction
    from pg_stat_activity
    where backend_type = 'client backend' and pid <> pg_backend_pid()
    group by client_addr) c)
) from pg_stat_activity where pid <> pg_backend_pid()
""".strip()

REDIS_FIELDS = (
    "used_memory",
    "maxmemory",
    "connected_clients",
    "blocked_clients",
    "instantaneous_ops_per_sec",
    "rejected_connections",
    "used_cpu_sys",
    "used_cpu_user",
    "total_commands_processed",
    "evicted_keys",
)

# The cache Redis server of the Caching Module on the Redis VM (#305).
CACHE_PORT = 6380

# Fields of the cache server. ``errorstat_OOM`` counts the writes that the
# server refused because its memory was full (``noeviction``).
CACHE_FIELDS = (
    "used_memory",
    "maxmemory",
    "connected_clients",
    "instantaneous_ops_per_sec",
    "used_cpu_sys",
    "used_cpu_user",
    "keyspace_hits",
    "keyspace_misses",
    "evicted_keys",
    "errorstat_OOM",
)

# The BullMQ queue of Medusa's Redis event bus (BullMQ 5): its job lists and
# sets, and its job counter. Completed jobs are removed, so the lists hold
# the backlog of the worker. Until #338 the Caching Module subscribed to
# every event, so with the cache every event became a job (#305). It now
# clears the cache in the emitting process, and only events with a
# subscriber become jobs.
EVENT_QUEUE_PREFIX = "RedisEventBusService:events-queue:"
EVENT_QUEUE_FIELDS = (
    ("events_waiting", "LLEN", "wait"),
    ("events_active", "LLEN", "active"),
    ("events_delayed", "ZCARD", "delayed"),
    ("events_prioritized", "ZCARD", "prioritized"),
    ("events_failed", "ZCARD", "failed"),
)
# The names of the values that the script returns, in order.
_EVENT_QUEUE_NAMES = [name for name, _, _ in EVENT_QUEUE_FIELDS] + ["events_total"]
_EVENT_QUEUE_LUA = (
    f'local p="{EVENT_QUEUE_PREFIX}" return {{'
    + ",".join(f'redis.call("{cmd}",p.."{key}")' for _, cmd, key in EVENT_QUEUE_FIELDS)
    + ',tonumber(redis.call("GET",p.."id") or "0")}'
)

# The probe runs as root. A session without a terminal gets no hangup
# signal when the caller goes away, so the loop waits on its standard
# input, the SSH channel, instead of sleeping: the caller never writes to
# it, and its end of file means that the caller has gone. The deadline
# ends a loop that outlives its caller in any other way. The commands of
# the body read /dev/null, so they cannot consume the channel.
_LOOP = """
deadline=$(( $(date +%s) + {max_s} ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  start=$(date +%s.%N)
{body}
  wait_s=$(awk -v s="$start" -v n="$(date +%s.%N)" -v i={interval} \\
    'BEGIN {{ d = i - (n - s); if (d < 0.05) d = 0.05; printf "%.3f", d }}')
  if read -r -t "$wait_s" _; then :; elif [ $? -le 128 ]; then exit 0; fi
done
"""

_POSTGRES_BODY = """
  out=$(cd / && runuser -u postgres -- psql -XAtq -d postgres -c "$SQL" </dev/null 2>&1 \\
    | tr -d '\\n')
  printf '%s\\t%s\\n' "$start" "$out" || exit 0
"""

_REDIS_BODY = """
  t0=$(date +%s%N)
  pong=$(rc PING 2>&1)
  t1=$(date +%s%N)
  info=$(rc INFO 2>&1 | tr -d '\\r' | awk -F: -v want="$FIELDS" '
    BEGIN { n = split(want, k, " "); for (i = 1; i <= n; i++) w[k[i]] = 1 }
    ($1 in w) { printf "%s\\"%s\\":%s", sep, $1, $2; sep = "," }')
  slowlog=$(rc SLOWLOG LEN 2>&1 | tr -d '\\r')
  # A server without the cache answers nothing here, and the line has no
  # cache_ fields. An error stat reads count=<n>,...: keep the count.
  cache=$(rcc INFO 2>/dev/null | tr -d '\\r' | awk -F: -v want="$CACHE_FIELDS" '
    BEGIN { n = split(want, k, " "); for (i = 1; i <= n; i++) w[k[i]] = 1 }
    ($1 in w) { v = $2; sub(/^count=/, "", v); sub(/,.*/, "", v)
      printf "%s\\"cache_%s\\":%s", sep, $1, v; sep = "," }')
  queue=$(rc EVAL "$QUEUE_LUA" 0 2>/dev/null | tr -d '\\r' | awk -v names="$QUEUE_NAMES" '
    BEGIN { split(names, k, " ") }
    /^[0-9]+$/ { printf "%s\\"%s\\":%s", sep, k[NR], $1; sep = "," }')
  if [ "$pong" = PONG ]; then
    ms=$(awk -v a="$t0" -v b="$t1" 'BEGIN { printf "%.1f", (b - a) / 1e6 }')
    printf '%s\\t{"ping_ms":%s,"slowlog_len":%s,%s%s%s}\\n' "$start" "$ms" "$slowlog" "$info" \\
      "${cache:+,$cache}" "${queue:+,$queue}" || exit 0
  else
    printf '%s\\t%s\\n' "$start" "$pong" || exit 0
  fi
"""


# SSH passes the locale of the caller, which the VM may not have. The psql
# wrapper then prints a locale warning into the output, so use the C locale.
_PREAMBLE = "set -u\nexport LC_ALL=C LANG=C\nunset LANGUAGE\n"


# A probe loop ends after this many seconds even when its caller is still there.
DEFAULT_MAX_S = 12 * 3600


def postgres_script(interval: float, max_s: int = DEFAULT_MAX_S) -> str:
    """The probe loop of the PostgreSQL VM."""
    sql = POSTGRES_SQL.replace("'", "'\\''")
    loop = _LOOP.format(body=_POSTGRES_BODY.strip("\n"), interval=interval, max_s=max_s)
    return f"{_PREAMBLE}SQL='{sql}'\n{loop.lstrip()}"


def redis_script(interval: float, max_s: int = DEFAULT_MAX_S) -> str:
    """The probe loop of the Redis VM.

    The password stays in an environment variable of the root shell on
    the VM: ``redis-cli`` reads it from ``REDISCLI_AUTH``.
    """
    loop = _LOOP.format(body=_REDIS_BODY.strip("\n"), interval=interval, max_s=max_s)
    return (
        _PREAMBLE + "REDISCLI_AUTH=$(sed -n 's/^requirepass //p' /etc/redis/b2b-secret.conf)\n"
        "export REDISCLI_AUTH\n"
        f'FIELDS="{" ".join(REDIS_FIELDS)}"\n'
        f'CACHE_FIELDS="{" ".join(CACHE_FIELDS)}"\n'
        f"QUEUE_LUA='{_EVENT_QUEUE_LUA}'\n"
        f'QUEUE_NAMES="{" ".join(_EVENT_QUEUE_NAMES)}"\n'
        "rc() { redis-cli --no-auth-warning --tls --cacert /etc/redis/tls/ca.crt "
        '-h 127.0.0.1 -p 6379 "$@" </dev/null; }\n'
        "rcc() { redis-cli --no-auth-warning --tls --cacert /etc/redis/tls/ca.crt "
        f'-h 127.0.0.1 -p {CACHE_PORT} "$@" </dev/null; }}\n'
        f"{loop.lstrip()}"
    )


SCRIPTS = {"postgres": postgres_script, "redis": redis_script}


def ssh_command(vm: str, zone: str, project: str, script: str) -> list[str]:
    """The IAP SSH command that runs a probe script as root.

    The script travels in the command as base64, so the SSH channel stays
    free for the end-of-file signal of the loop.
    """
    encoded = base64.b64encode(script.encode()).decode()
    return [
        "gcloud",
        "compute",
        "ssh",
        vm,
        f"--zone={zone}",
        f"--project={project}",
        "--tunnel-through-iap",
        "--quiet",
        f'--command=sudo bash -c "$(echo {encoded} | base64 -d)"',
    ]


def parse_line(source: str, line: str, received: float | None = None) -> dict:
    """Turn one probe line into a sample record.

    A line that is not ``<time> TAB <JSON object>`` becomes a record with
    an error and no values, so the export marks a gap. A line without a
    valid time gets the time when the sampler received it (``received``,
    or now).
    """
    stamp, sep, payload = line.rstrip("\n").partition("\t")
    record: dict = {"kind": "sample", "source": source}
    try:
        record["ts"] = round(float(stamp), 3)
    except ValueError:
        record["ts"] = None
    if record["ts"] is None or not math.isfinite(record["ts"]):
        record["ts"] = round(time.time() if received is None else received, 3)
        return {**record, "values": {}, "error": f"no timestamp: {line[:200]!r}"}
    if not sep:
        return {**record, "values": {}, "error": "no payload"}
    try:
        values = json.loads(payload)
    except json.JSONDecodeError:
        return {**record, "values": {}, "error": payload[:300]}
    if not isinstance(values, dict):
        return {**record, "values": {}, "error": f"not an object: {payload[:200]}"}
    record["values"] = _numbers(values)
    clients = values.get("clients")
    if isinstance(clients, list):
        record["clients"] = [
            {"addr": item["addr"], **_numbers(item)}
            for item in clients
            if isinstance(item, dict) and isinstance(item.get("addr"), str)
        ]
    return record


def _numbers(values: dict) -> dict[str, float]:
    """The finite numeric values of a probe object. Other values are dropped."""
    result = {}
    for key, value in values.items():
        if not isinstance(value, int | float) or isinstance(value, bool):
            continue
        try:
            number = float(value)
        except OverflowError:
            continue
        if math.isfinite(number):
            result[key] = number
    return result


def derived_values(source: str, values: dict, previous: dict | None) -> dict:
    """Ratios and rates of one sample.

    PostgreSQL: the connections as a percentage of ``max_connections``.
    Redis: the memory as a percentage of ``maxmemory`` (when it is set) and
    the CPU of the server process from the CPU seconds since the previous
    sample. The same for the cache server, and the share of its reads since
    the previous sample that found an entry.
    """
    result = {}
    if source == "postgres" and values.get("max_connections"):
        result["connections_percent"] = 100 * values["connections"] / values["max_connections"]
    if source == "redis":
        for prefix in ("", "cache_"):
            maxmemory = values.get(f"{prefix}maxmemory")
            if maxmemory and f"{prefix}used_memory" in values:
                result[f"{prefix}memory_percent"] = 100 * values[f"{prefix}used_memory"] / maxmemory
            if previous is None:
                continue
            seconds = values.get("ts", 0) - previous.get("ts", 0)
            used = (f"{prefix}used_cpu_sys", f"{prefix}used_cpu_user")
            if seconds > 0 and all(k in values and k in previous for k in used):
                cpu = sum(values[k] - previous[k] for k in used)
                if cpu >= 0:
                    result[f"{prefix}cpu_percent"] = 100 * cpu / seconds
        seconds = values.get("ts", 0) - (previous or {}).get("ts", 0)
        if previous is not None and seconds > 0 and "events_total" in values:
            added = values["events_total"] - previous.get("events_total", values["events_total"])
            if added >= 0:
                result["events_per_s"] = added / seconds
        reads = ("cache_keyspace_hits", "cache_keyspace_misses")
        if previous is not None and all(k in values and k in previous for k in reads):
            hits = values[reads[0]] - previous[reads[0]]
            total = hits + values[reads[1]] - previous[reads[1]]
            if hits >= 0 and total > 0:
                result["cache_hit_percent"] = 100 * hits / total
    return result


# The series of the export: (series, unit, source, value key).
DATA_SERIES = (
    ("postgres_connections", "count", "postgres", "connections"),
    ("postgres_connections_percent", "percent", "postgres", "connections_percent"),
    ("postgres_active", "count", "postgres", "active"),
    ("postgres_idle_in_transaction", "count", "postgres", "idle_in_transaction"),
    ("postgres_lock_waits", "count", "postgres", "lock_waits"),
    ("postgres_locks_not_granted", "count", "postgres", "locks_not_granted"),
    ("postgres_slow_queries", "count", "postgres", "slow_queries"),
    ("postgres_longest_query_s", "s", "postgres", "longest_query_s"),
    ("postgres_deadlocks_total", "count", "postgres", "deadlocks_total"),
    ("postgres_rollbacks_total", "count", "postgres", "rollbacks_total"),
    ("postgres_commits_total", "count", "postgres", "commits_total"),
    ("redis_memory_bytes", "bytes", "redis", "used_memory"),
    ("redis_memory_percent", "percent", "redis", "memory_percent"),
    ("redis_clients", "count", "redis", "connected_clients"),
    ("redis_blocked_clients", "count", "redis", "blocked_clients"),
    ("redis_ops_per_s", "1/s", "redis", "instantaneous_ops_per_sec"),
    ("redis_cpu_percent", "percent", "redis", "cpu_percent"),
    ("redis_ping_ms", "ms", "redis", "ping_ms"),
    ("redis_slowlog_len", "count", "redis", "slowlog_len"),
    ("redis_rejected_connections_total", "count", "redis", "rejected_connections"),
    ("redis_evicted_keys_total", "count", "redis", "evicted_keys"),
    ("redis_cache_memory_bytes", "bytes", "redis", "cache_used_memory"),
    ("redis_cache_memory_percent", "percent", "redis", "cache_memory_percent"),
    ("redis_cache_cpu_percent", "percent", "redis", "cache_cpu_percent"),
    ("redis_cache_ops_per_s", "1/s", "redis", "cache_instantaneous_ops_per_sec"),
    ("redis_cache_clients", "count", "redis", "cache_connected_clients"),
    ("redis_cache_hits_total", "count", "redis", "cache_keyspace_hits"),
    ("redis_cache_misses_total", "count", "redis", "cache_keyspace_misses"),
    ("redis_cache_hit_percent", "percent", "redis", "cache_hit_percent"),
    ("redis_cache_evicted_keys_total", "count", "redis", "cache_evicted_keys"),
    ("redis_cache_oom_rejections_total", "count", "redis", "cache_errorstat_OOM"),
    ("redis_events_waiting", "count", "redis", "events_waiting"),
    ("redis_events_active", "count", "redis", "events_active"),
    ("redis_events_delayed", "count", "redis", "events_delayed"),
    ("redis_events_prioritized", "count", "redis", "events_prioritized"),
    ("redis_events_failed", "count", "redis", "events_failed"),
    ("redis_events_per_s", "1/s", "redis", "events_per_s"),
)


def data_series(samples: list[dict], max_age: float) -> list[Series]:
    """Series from the records of ``data_samples.jsonl``.

    A value stays valid for ``max_age`` seconds after its sample. A failed
    sample adds no value, so the series has a gap once the last value is
    older than that.
    """
    previous: dict[str, dict] = {}
    enriched: list[tuple[str, float, dict]] = []
    for record in sorted((r for r in samples if r.get("kind") == "sample"), key=lambda r: r["ts"]):
        source = record["source"]
        values = dict(record.get("values") or {})
        if not values:
            continue
        values["ts"] = record["ts"]
        values.update(derived_values(source, values, previous.get(source)))
        previous[source] = values
        enriched.append((source, record["ts"], values))
    result = []
    for name, unit, source, key in DATA_SERIES:
        series = Series(name, unit, "data_samples.jsonl", resolution_s=max_age)
        series.observations = [
            instant_observation(ts, max_age, values[key])
            for sample_source, ts, values in enriched
            if sample_source == source and key in values
        ]
        result.append(series)
    return result


# The per-client series of the export: (series, unit, value key). A client
# is one address that holds PostgreSQL connections: the pod of one API or
# worker process, since each pod runs one process with its own pool.
CLIENT_SERIES = (
    ("postgres_client_connections", "count", "connections"),
    ("postgres_client_active", "count", "active"),
    ("postgres_client_idle_in_transaction", "count", "idle_in_transaction"),
    # Connections that the process holds for a query or a transaction. It is
    # a lower bound of the connections taken from the pool: a connection
    # taken between two queries outside a transaction looks idle.
    ("postgres_client_busy", "count", "busy"),
)


def client_series(samples: list[dict], max_age: float, resolve) -> list[Series]:
    """Per-client series from the ``clients`` of the PostgreSQL samples.

    ``resolve(addr, ts)`` names the client of an address at a time and
    gives its attributes, for example ``("api-6777d9f79-cnbql", {"node":
    ...})``. A sample in which a client has no connection gives that
    client no value, so its series has a gap there.
    """
    by_entity: dict[str, Series] = {}
    for record in sorted(
        (r for r in samples if r.get("source") == "postgres" and "clients" in r),
        key=lambda r: r["ts"],
    ):
        for client in record["clients"]:
            entity, attributes = resolve(client["addr"], record["ts"])
            values = dict(client)
            values["busy"] = values.get("active", 0.0) + values.get("idle_in_transaction", 0.0)
            for name, unit, key in CLIENT_SERIES:
                if key not in values:
                    continue
                series = by_entity.setdefault(
                    f"{name}\0{entity}",
                    Series(
                        name,
                        unit,
                        "data_samples.jsonl",
                        resolution_s=max_age,
                        entity=entity,
                        attributes={"addr": client["addr"], **attributes},
                    ),
                )
                series.observations.append(instant_observation(record["ts"], max_age, values[key]))
    return [by_entity[key] for key in sorted(by_entity)]
