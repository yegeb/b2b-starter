"""Tests of the PostgreSQL and Redis probes (b2b_load/data_probe.py, sample_data.py)."""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import sample_data  # noqa: E402
from b2b_load import data_probe  # noqa: E402
from b2b_load.telemetry import sample  # noqa: E402

TARGETS = json.loads((HERE.parent / "telemetry_targets.json").read_text())


def bash_major() -> int:
    bash = shutil.which("bash")
    if bash is None:
        return 0
    done = subprocess.run(
        [bash, "-c", "echo ${BASH_VERSINFO[0]}"], capture_output=True, text=True, check=False
    )
    return int(done.stdout.strip() or 0)


# The probe loop needs what the Debian data VMs have: bash 4 or later for a
# fractional read timeout, and GNU date for nanoseconds.
GNU_SHELL = (
    bash_major() >= 4
    and subprocess.run(["date", "+%N"], capture_output=True, text=True, check=False)
    .stdout.strip()
    .isdigit()
)


class ScriptTest(unittest.TestCase):
    def test_the_scripts_use_the_c_locale_and_end_on_end_of_file_or_deadline(self):
        for build in (data_probe.postgres_script, data_probe.redis_script):
            script = build(5, 120)
            self.assertIn("export LC_ALL=C LANG=C", script)
            self.assertIn("deadline=$(( $(date +%s) + 120 ))", script)
            self.assertIn('read -r -t "$wait_s" _', script)
            self.assertIn("-v i=5", script)

    def test_the_postgres_probe_reads_only_and_runs_as_postgres(self):
        script = data_probe.postgres_script(5)
        self.assertIn("runuser -u postgres -- psql -XAtq -d postgres", script)
        self.assertIn("</dev/null", script)
        sql = data_probe.POSTGRES_SQL.lower()
        for word in ("insert", "update", "delete", "drop", "alter", "truncate", "create"):
            self.assertNotIn(word + " ", sql)
        self.assertTrue(sql.startswith("select json_build_object("))

    def test_the_redis_probe_keeps_the_password_on_the_vm(self):
        script = data_probe.redis_script(5)
        self.assertIn(
            "REDISCLI_AUTH=$(sed -n 's/^requirepass //p' /etc/redis/b2b-secret.conf)", script
        )
        self.assertIn("--no-auth-warning --tls --cacert /etc/redis/tls/ca.crt", script)
        self.assertNotIn("-a ", script)
        for field in data_probe.REDIS_FIELDS:
            self.assertIn(field, script)

    def test_the_ssh_command_carries_the_script_and_runs_it_as_root(self):
        script = data_probe.postgres_script(5)
        command = data_probe.ssh_command("b2b-postgres", "us-central1-a", "b2b-starter-48a", script)
        self.assertEqual(command[:4], ["gcloud", "compute", "ssh", "b2b-postgres"])
        self.assertIn("--tunnel-through-iap", command)
        self.assertIn("--project=b2b-starter-48a", command)
        remote = command[-1].removeprefix("--command=")
        self.assertTrue(remote.startswith('sudo bash -c "$(echo '))
        encoded = remote.split("echo ", 1)[1].split(" |", 1)[0]
        self.assertEqual(base64.b64decode(encoded).decode(), script)

    def test_the_dry_run_prints_the_scripts_and_connects_to_nothing(self):
        out = StringIO()
        with redirect_stdout(out):
            code = sample_data.main(["--dry-run", "--duration", "60"])
        self.assertEqual(code, 0)
        printed = out.getvalue()
        self.assertIn("# postgres: gcloud compute ssh b2b-postgres", printed)
        self.assertIn("# redis: gcloud compute ssh b2b-redis", printed)
        self.assertIn("--command=<script>", printed)
        # A bounded run ends the loops a minute after its duration.
        self.assertIn("deadline=$(( $(date +%s) + 120 ))", printed)


@unittest.skipUnless(GNU_SHELL, "needs bash 4 or later and GNU date, as on the data VMs")
class LoopTest(unittest.TestCase):
    """Run the probe scripts with stand-ins for psql and redis-cli."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.bin = Path(self.tmp.name)
        self.env = {**os.environ, "PATH": f"{self.bin}:{os.environ['PATH']}"}

    def tearDown(self):
        self.tmp.cleanup()

    def stub(self, name: str, body: str) -> None:
        path = self.bin / name
        path.write_text(f"#!/bin/sh\n{body}\n")
        path.chmod(0o755)

    def run_script(self, script: str, seconds: float) -> tuple[list[str], float]:
        """Run the script, close its input after ``seconds``, and return its lines."""
        process = subprocess.Popen(
            ["bash", "-c", script],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=self.env,
        )
        time.sleep(seconds)
        closed = time.monotonic()
        process.stdin.close()
        self.assertEqual(process.wait(timeout=10), 0)
        exit_after = time.monotonic() - closed
        out, err = process.stdout.read(), process.stderr.read()
        process.stdout.close()
        process.stderr.close()
        self.assertEqual(err, "")
        return [line for line in out.splitlines() if line], exit_after

    def test_the_postgres_loop_samples_until_its_input_closes(self):
        self.stub("runuser", 'echo \'{"connections" : 3, "max_connections" : 150}\'')
        lines, exit_after = self.run_script(data_probe.postgres_script(0.2, 60), 1.0)
        self.assertGreaterEqual(len(lines), 3)
        record = data_probe.parse_line("postgres", lines[0])
        self.assertEqual(record["values"], {"connections": 3.0, "max_connections": 150.0})
        self.assertLess(exit_after, 1.0)

    def test_the_redis_loop_prints_the_selected_fields_only(self):
        self.stub("sed", "echo secret")
        self.stub(
            "redis-cli",
            'case "$*" in\n'
            "  *PING*) echo PONG ;;\n"
            "  *SLOWLOG*) echo 2 ;;\n"
            '  *INFO*) printf "used_memory:100\\r\\nmaxmemory:400\\r\\nrole:master\\r\\n'
            'used_cpu_sys:1.5\\r\\n" ;;\n'
            "esac",
        )
        lines, _ = self.run_script(data_probe.redis_script(0.2, 60), 0.6)
        record = data_probe.parse_line("redis", lines[0])
        self.assertNotIn("error", record)
        self.assertEqual(record["values"]["used_memory"], 100.0)
        self.assertEqual(record["values"]["slowlog_len"], 2.0)
        self.assertIn("ping_ms", record["values"])
        self.assertNotIn("role", record["values"])
        self.assertNotIn("secret", lines[0])

    def test_the_redis_loop_adds_the_cache_server_fields(self):
        self.stub("sed", "echo secret")
        self.stub(
            "redis-cli",
            'case "$*" in\n'
            "  *PING*) echo PONG ;;\n"
            "  *SLOWLOG*) echo 0 ;;\n"
            '  *6380*INFO*) printf "used_memory:30\\r\\nmaxmemory:300\\r\\nkeyspace_hits:9\\r\\n'
            'errorstat_OOM:count=4,rejected_calls=0\\r\\nrole:master\\r\\n" ;;\n'
            '  *INFO*) printf "used_memory:100\\r\\nmaxmemory:400\\r\\n" ;;\n'
            "esac",
        )
        lines, _ = self.run_script(data_probe.redis_script(0.2, 60), 0.6)
        record = data_probe.parse_line("redis", lines[0])
        self.assertNotIn("error", record)
        self.assertEqual(record["values"]["used_memory"], 100.0)
        self.assertEqual(record["values"]["cache_used_memory"], 30.0)
        self.assertEqual(record["values"]["cache_keyspace_hits"], 9.0)
        self.assertEqual(record["values"]["cache_errorstat_OOM"], 4.0)
        self.assertNotIn("cache_role", record["values"])

    def test_the_redis_loop_adds_the_event_queue_depth(self):
        self.stub("sed", "echo secret")
        self.stub(
            "redis-cli",
            'case "$*" in\n'
            "  *PING*) echo PONG ;;\n"
            "  *SLOWLOG*) echo 0 ;;\n"
            "  *EVAL*) printf '3\\r\\n1\\r\\n0\\r\\n0\\r\\n2\\r\\n812\\r\\n' ;;\n"
            '  *INFO*) printf "used_memory:100\\r\\n" ;;\n'
            "esac",
        )
        lines, _ = self.run_script(data_probe.redis_script(0.2, 60), 0.6)
        values = data_probe.parse_line("redis", lines[0])["values"]
        self.assertEqual(values["events_waiting"], 3.0)
        self.assertEqual(values["events_active"], 1.0)
        self.assertEqual(values["events_failed"], 2.0)
        self.assertEqual(values["events_total"], 812.0)

    def test_the_redis_loop_works_without_a_cache_server(self):
        self.stub("sed", "echo secret")
        self.stub(
            "redis-cli",
            'case "$*" in\n'
            "  *PING*) echo PONG ;;\n"
            "  *SLOWLOG*) echo 0 ;;\n"
            '  *6380*) echo "Could not connect to Redis at 127.0.0.1:6380" >&2; exit 1 ;;\n'
            '  *INFO*) printf "used_memory:100\\r\\n" ;;\n'
            "esac",
        )
        lines, _ = self.run_script(data_probe.redis_script(0.2, 60), 0.6)
        record = data_probe.parse_line("redis", lines[0])
        self.assertNotIn("error", record)
        self.assertEqual(record["values"]["used_memory"], 100.0)
        self.assertFalse([key for key in record["values"] if key.startswith("cache_")])

    def test_the_loop_ends_at_its_deadline_with_its_input_open(self):
        self.stub("runuser", "echo '{}'")
        process = subprocess.Popen(
            ["bash", "-c", data_probe.postgres_script(0.2, 1)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            env=self.env,
        )
        try:
            self.assertEqual(process.wait(timeout=5), 0)
        finally:
            process.stdin.close()
            process.stdout.close()


class ProbeSessionTest(unittest.TestCase):
    """run_probe with a local command in place of the SSH session."""

    def test_a_line_without_a_time_is_recorded_and_sampling_goes_on(self):
        out = StringIO()
        writer = sample_data.Writer(out)
        stop = threading.Event()
        lines = 'printf "1796487598.1\\t{\\"connections\\":1}\\nbanner text\\n1796487599.1\\t{}\\n"'
        thread = threading.Thread(
            target=sample_data.run_probe, args=("postgres", ["sh", "-c", lines], writer, stop)
        )
        thread.start()
        deadline = time.monotonic() + 5
        while '"kind": "session"' not in out.getvalue() and time.monotonic() < deadline:
            time.sleep(0.05)
        stop.set()
        thread.join(timeout=15)
        self.assertFalse(thread.is_alive())
        records = [json.loads(line) for line in out.getvalue().splitlines()]
        samples = [r for r in records if r["kind"] == "sample"]
        self.assertEqual(len(samples), 3)
        self.assertIn("no timestamp", samples[1]["error"])
        self.assertEqual(writer.samples["postgres"], 3)
        self.assertEqual(writer.errors["postgres"], 1)
        # The session ended by itself, so the sampler records it as dropped.
        self.assertEqual(records[-1]["kind"], "session")

    def test_ssh_setup_lines_before_the_first_sample_are_notes(self):
        out = StringIO()
        writer = sample_data.Writer(out)
        stop = threading.Event()
        lines = (
            'printf "Generating public/private rsa key pair.\\nYour identification has been '
            'saved\\n1796487598.1\\t{\\"connections\\":1}\\n"'
        )
        thread = threading.Thread(
            target=sample_data.run_probe, args=("postgres", ["sh", "-c", lines], writer, stop)
        )
        thread.start()
        deadline = time.monotonic() + 5
        while '"error"' not in out.getvalue() and time.monotonic() < deadline:
            time.sleep(0.05)
        stop.set()
        thread.join(timeout=15)
        self.assertFalse(thread.is_alive())
        records = [json.loads(line) for line in out.getvalue().splitlines()]
        notes = [r for r in records if r["kind"] == "note"]
        self.assertEqual(len(notes), 2)
        self.assertIn("Generating public/private rsa key pair.", notes[0]["note"])
        samples = [r for r in records if r["kind"] == "sample"]
        self.assertEqual(len(samples), 1)
        self.assertNotIn("error", samples[0])
        self.assertEqual(writer.errors["postgres"], 0)
        # The notes are not dropped sessions.
        self.assertFalse(any(r["kind"] == "session" for r in records[: records.index(samples[0])]))


class ParseTest(unittest.TestCase):
    def test_a_line_gives_its_time_and_numeric_values(self):
        record = data_probe.parse_line(
            "redis", '1796487598.124\t{"ping_ms":17.5,"used_memory":5,"x":"text","y":true}\n'
        )
        self.assertEqual(record["ts"], 1796487598.124)
        self.assertEqual(record["values"], {"ping_ms": 17.5, "used_memory": 5.0})
        self.assertNotIn("error", record)

    def test_a_failed_probe_gives_an_error_and_no_values(self):
        record = data_probe.parse_line("postgres", "1796487598.1\tpsql: error: connection refused")
        self.assertEqual(record["values"], {})
        self.assertIn("connection refused", record["error"])
        self.assertIn("error", data_probe.parse_line("postgres", "1796487598.1"))
        # A line without a valid time gets the time when it arrived.
        for line in ("garbage", "nan\t{}", "Warning: no time\t{}"):
            record = data_probe.parse_line("postgres", line, received=1796487600.0)
            self.assertEqual((record["ts"], record["values"]), (1796487600.0, {}), line)
            self.assertIn("no timestamp", record["error"])
        self.assertIsInstance(data_probe.parse_line("redis", "garbage")["ts"], float)

    def test_a_value_too_large_for_a_float_is_dropped(self):
        huge = "9" * 400
        record = data_probe.parse_line("postgres", f'1796487598.1\t{{"a": {huge}, "b": 2}}')
        self.assertEqual(record["values"], {"b": 2.0})
        self.assertIn("error", data_probe.parse_line("postgres", "1796487598.1\t[1, 2]"))


class ClientTest(unittest.TestCase):
    def test_the_postgres_probe_counts_the_connections_of_each_client_address(self):
        sql = data_probe.POSTGRES_SQL
        self.assertIn("'clients'", sql)
        self.assertIn("group by client_addr", sql)
        # The probe's own connection is not a client.
        self.assertEqual(sql.count("pid <> pg_backend_pid()"), 2)

    def test_a_line_keeps_the_clients_with_their_numeric_values(self):
        line = (
            '1796487598.1\t{"connections": 7, "clients": [{"addr": "10.20.4.20", '
            '"connections": 5, "active": 2, "idle_in_transaction": 1, "x": "text"}, '
            '{"connections": 1}, "garbage", {"addr": "local", "connections": 2, '
            '"active": 0, "idle_in_transaction": 0}]}'
        )
        record = data_probe.parse_line("postgres", line)
        self.assertEqual(record["values"], {"connections": 7.0})
        self.assertEqual(
            record["clients"],
            [
                {
                    "addr": "10.20.4.20",
                    "connections": 5.0,
                    "active": 2.0,
                    "idle_in_transaction": 1.0,
                },
                {"addr": "local", "connections": 2.0, "active": 0.0, "idle_in_transaction": 0.0},
            ],
        )
        self.assertNotIn("clients", data_probe.parse_line("redis", '1.0\t{"ping_ms": 1}'))

    def test_each_client_becomes_series_named_by_its_pod(self):
        def record(ts, active, busy_pod=True):
            clients = [
                {
                    "addr": "10.20.4.20",
                    "connections": 5.0,
                    "active": active,
                    "idle_in_transaction": 1.0,
                }
            ]
            if busy_pod:
                clients.append(
                    {
                        "addr": "10.20.9.9",
                        "connections": 5.0,
                        "active": 0.0,
                        "idle_in_transaction": 0.0,
                    }
                )
            return {
                "kind": "sample",
                "source": "postgres",
                "ts": ts,
                "values": {},
                "clients": clients,
            }

        def resolve(addr, ts):
            if addr == "10.20.4.20":
                return "api-7d9f8c6b5-k2m8p", {"deployment": "api", "node": "n1"}
            return addr, {}

        samples = [record(100.0, 2.0), record(105.0, 4.0, busy_pod=False)]
        series = data_probe.client_series(samples, max_age=10, resolve=resolve)
        by_key = {(s.name, s.entity): s for s in series}
        busy = by_key[("postgres_client_busy", "api-7d9f8c6b5-k2m8p")]
        # Busy connections: the active ones and the ones idle in a transaction.
        self.assertEqual([o.value for o in busy.observations], [3.0, 5.0])
        self.assertEqual(busy.attributes, {"addr": "10.20.4.20", "deployment": "api", "node": "n1"})
        # An unknown address names itself, and a sample without it gives no value.
        unknown = by_key[("postgres_client_connections", "10.20.9.9")]
        self.assertEqual(len(unknown.observations), 1)
        self.assertEqual(
            {s.name for s in series}, {name for name, _, _ in data_probe.CLIENT_SERIES}
        )


class SeriesTest(unittest.TestCase):
    def test_ratios_and_the_redis_cpu_rate(self):
        postgres = data_probe.derived_values(
            "postgres", {"connections": 30, "max_connections": 150}, None
        )
        self.assertEqual(postgres, {"connections_percent": 20.0})
        first = {"ts": 100.0, "used_cpu_sys": 1.0, "used_cpu_user": 2.0, "used_memory": 10}
        second = {
            "ts": 105.0,
            "used_cpu_sys": 2.0,
            "used_cpu_user": 3.0,
            "used_memory": 50,
            "maxmemory": 100,
        }
        values = data_probe.derived_values("redis", second, first)
        self.assertEqual(values, {"memory_percent": 50.0, "cpu_percent": 40.0})
        # maxmemory 0 means no limit, so there is no percentage.
        self.assertNotIn(
            "memory_percent",
            data_probe.derived_values("redis", {**second, "maxmemory": 0}, first),
        )

    def test_the_cache_server_ratios_and_hit_rate(self):
        first = {
            "ts": 100.0,
            "cache_used_cpu_sys": 1.0,
            "cache_used_cpu_user": 1.0,
            "cache_keyspace_hits": 10,
            "cache_keyspace_misses": 10,
        }
        second = {
            "ts": 110.0,
            "cache_used_cpu_sys": 1.5,
            "cache_used_cpu_user": 1.5,
            "cache_used_memory": 25,
            "cache_maxmemory": 100,
            "cache_keyspace_hits": 40,
            "cache_keyspace_misses": 20,
        }
        self.assertEqual(
            data_probe.derived_values("redis", second, first),
            {"cache_memory_percent": 25.0, "cache_cpu_percent": 10.0, "cache_hit_percent": 75.0},
        )
        self.assertEqual(
            data_probe.derived_values(
                "redis", {"ts": 110.0, "events_total": 300}, {"ts": 100.0, "events_total": 100}
            ),
            {"events_per_s": 20.0},
        )
        # No read since the previous sample: no hit rate.
        self.assertNotIn(
            "cache_hit_percent", data_probe.derived_values("redis", {**first, "ts": 101.0}, first)
        )

    def test_samples_become_series_that_expire_and_skip_failed_samples(self):
        samples = [
            {"kind": "sample", "source": "postgres", "ts": 100.0, "values": {"connections": 3}},
            {"kind": "sample", "source": "postgres", "ts": 105.0, "values": {}, "error": "x"},
            {"kind": "sample", "source": "redis", "ts": 101.0, "values": {"ping_ms": 2.0}},
            {"kind": "session", "source": "redis", "ts": 102.0, "error": "dropped"},
        ]
        series = {s.name: s for s in data_probe.data_series(samples, max_age=10)}
        self.assertEqual(
            {name for name, _, _, _ in data_probe.DATA_SERIES}, set(series), "every series"
        )
        connections = sample(series["postgres_connections"], [100, 105, 110, 111])
        self.assertEqual([v for _, v, _ in connections], [3.0, 3.0, 3.0, None])
        self.assertEqual([v for _, v, _ in sample(series["redis_ping_ms"], [101])], [2.0])
        self.assertEqual(series["postgres_slow_queries"].observations, [])


if __name__ == "__main__":
    unittest.main()
