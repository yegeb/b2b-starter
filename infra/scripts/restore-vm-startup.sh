#!/bin/bash
# Startup script of the temporary G5 restore VM. backup-restore-check.sh
# creates the VM with two disks made from snapshots of the PostgreSQL and
# Redis data disks and deletes it after the check. It is not a Terraform
# template and runs on no other VM.
#
# The script starts each restored store without any network listener:
# PostgreSQL with listen_addresses='' and Redis with port 0, each on a local
# Unix socket only. It reads the synthetic IDs from the instance metadata key
# g5-check and writes what it finds to the guest attributes g5/*. The VM has
# no service account, so it cannot read Secret Manager. The restored
# PostgreSQL disk holds the password verifiers of every role: access to the
# snapshots or to this disk equals access to them. The script never prints
# them. The server TLS key stays on the boot disk of the live VM, and the
# script counts the key files on the restored disk.
#
# The tag b2b-g5-restore denies all egress to private addresses, and the
# script records whether a TCP connection to the address in the metadata key
# g5-probe (a GKE node and the kubelet port) opens.
set -uo pipefail

MD=http://metadata.google.internal/computeMetadata/v1
PG_MNT=/mnt/g5-postgres
REDIS_MNT=/mnt/g5-redis
PG_SOCK=/run/g5-postgres
REDIS_SOCK=/run/g5-redis/redis.sock

log() { echo "g5-restore: $*" >&2; }
attr() {
  curl -fsS -X PUT --data "$2" -H 'Metadata-Flavor: Google' \
    "$MD/instance/guest-attributes/g5/$1" >/dev/null || true
}
fail() {
  log "ERROR: $1"
  tail -n 20 /var/log/postgresql/g5-restore.log /var/log/redis/g5-restore.log >&2 2>/dev/null || true
  attr error "$1"
  attr state failed
  exit 1
}
retry() {
  local n
  for n in $(seq 1 30); do
    if "$@"; then return 0; fi
    log "retry $n: $1"
    sleep 5
  done
  return 1
}

attr state running
attr t_boot "$(date +%s)"
CHECK=$(curl -fsS -H 'Metadata-Flavor: Google' "$MD/instance/attributes/g5-check") ||
  fail "no g5-check metadata"
read -r COMPANY_BEFORE COMPANY_AFTER JOB_BEFORE JOB_AFTER QUEUE <<<"$CHECK"
for id in "$COMPANY_BEFORE" "$COMPANY_AFTER" "$JOB_BEFORE" "$JOB_AFTER" "$QUEUE"; do
  [[ "$id" =~ ^[A-Za-z0-9_-]+$ ]] || fail "invalid synthetic ID"
done

for pair in "postgres:$PG_MNT" "redis:$REDIS_MNT"; do
  mkdir -p "${pair#*:}"
  mountpoint -q "${pair#*:}" || mount "/dev/disk/by-id/google-g5-${pair%%:*}" "${pair#*:}" ||
    fail "cannot mount the restored ${pair%%:*} disk"
done
attr t_mounted "$(date +%s)"

PGV=$(find "$PG_MNT/postgresql-etc" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort -V | tail -1)
[[ "$PGV" =~ ^[0-9]+$ ]] || fail "no PostgreSQL cluster on the restored disk"

# Install the binaries only. policy-rc.d stops the packages from starting
# their default services.
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d
chmod 0755 /usr/sbin/policy-rc.d
export DEBIAN_FRONTEND=noninteractive
retry apt-get update -q || fail "apt-get update failed"
retry apt-get install -y -q --no-install-recommends "postgresql-$PGV" redis-server ||
  fail "package install failed"
attr t_installed "$(date +%s)"

# PostgreSQL. The snapshot of the running disk holds the postmaster.pid of the
# live server: no server runs from this copy, so the file is stale. Command
# line settings override the restored configuration.
DATA="$PG_MNT/postgresql-lib/$PGV/main"
ETC="$PG_MNT/postgresql-etc/$PGV/main"
chown -R postgres:postgres "$PG_MNT/postgresql-lib" "$PG_MNT/postgresql-etc"
rm -f "$DATA/postmaster.pid"
install -d -m 0700 -o postgres -g postgres "$PG_SOCK"
runuser -u postgres -- "/usr/lib/postgresql/$PGV/bin/pg_ctl" -D "$DATA" -w -t 600 \
  -l /var/log/postgresql/g5-restore.log -o "-c config_file=$ETC/postgresql.conf -c data_directory=$DATA \
  -c hba_file=$ETC/pg_hba.conf -c ident_file=$ETC/pg_ident.conf -c listen_addresses='' -c ssl=off \
  -c shared_buffers=128MB -c effective_cache_size=512MB -c external_pid_file='' \
  -c unix_socket_directories=$PG_SOCK" start >/dev/null || fail "PostgreSQL did not start"
attr t_postgres "$(date +%s)"

psql_q() { runuser -u postgres -- psql -h "$PG_SOCK" -d medusa -qtAX -v ON_ERROR_STOP=1 -c "$1"; }
# row <id>: the restored company row, or "absent".
row() {
  local r
  r=$(psql_q "select id || '|' || name || '|' || email || '|' || created_at::text from company where id = '$1'") || return 1
  echo "${r:-absent}"
}
attr pg_version "$PGV"
# The number of key files on the restored disk. The live VM keeps its server
# TLS key on the boot disk, so the expected value is 0.
attr pg_key_files "$(find "$PG_MNT" -xdev -type f -name '*.key' | wc -l | tr -d ' ')"
# A copy of a running disk needs crash recovery: PostgreSQL replays its log.
attr pg_recovery "$(grep -oE 'redo done at [0-9A-F/]+|database system was not properly shut down; automatic recovery in progress' \
  /var/log/postgresql/g5-restore.log | tr '\n' ';')"
attr pg_before "$(row "$COMPANY_BEFORE" || echo error)"
attr pg_after "$(row "$COMPANY_AFTER" || echo error)"
attr pg_companies "$(psql_q 'select count(*) from company' || echo error)"
# Read every table once: a damaged page anywhere fails the dump.
if runuser -u postgres -- pg_dumpall -h "$PG_SOCK" >/dev/null 2>&1; then attr pg_dumpall ok; else attr pg_dumpall failed; fi
# Check every table and every B-tree index against its table. pg_amcheck
# installs the amcheck extension in the restored copy only.
if runuser -u postgres -- "/usr/lib/postgresql/$PGV/bin/pg_amcheck" -h "$PG_SOCK" --all --install-missing \
  --heapallindexed >/dev/null 2>/var/log/postgresql/g5-amcheck.log; then
  attr pg_amcheck ok
else
  attr pg_amcheck failed
fi
attr pg_quotes "$(psql_q 'select count(*) from quote' || echo error)"
attr pg_orders "$(psql_q 'select count(*) from "order"' || echo error)"

# Redis loads the append-only file of the restored directory.
chown -R redis:redis "$REDIS_MNT/redis"
install -d -m 0700 -o redis -g redis "$(dirname "$REDIS_SOCK")"
runuser -u redis -- redis-server --port 0 --unixsocket "$REDIS_SOCK" --unixsocketperm 700 \
  --dir "$REDIS_MNT/redis" --appendonly yes --appenddirname appendonlydir \
  --maxmemory-policy noeviction --daemonize yes --logfile /var/log/redis/g5-restore.log ||
  fail "Redis did not start"
# The inner shell expands the command substitution.
# shellcheck disable=SC2016
retry bash -c '[ "$(redis-cli -s "$1" ping 2>/dev/null)" = PONG ]' _ "$REDIS_SOCK" ||
  fail "Redis did not load its data"
attr t_redis "$(date +%s)"

# Without a terminal redis-cli prints raw values: an empty line for none.
rc() { redis-cli -s "$REDIS_SOCK" "$@"; }
job() {
  local name pos
  name=$(rc HGET "bull:$QUEUE:$1" name)
  pos=$(rc LPOS "bull:$QUEUE:wait" "$1")
  echo "$1|$name|wait-position=$pos"
}
attr redis_before "$(job "$JOB_BEFORE")"
attr redis_after "$(job "$JOB_AFTER")"
attr redis_keys "$(rc DBSIZE)"
# The command line enables the append-only file, so read the load from the log.
attr redis_aof_loaded "$(grep -c 'DB loaded from append only file' /var/log/redis/g5-restore.log || true)"

# Every TCP listener of the VM. Neither store may appear here.
attr tcp_listeners "$(ss -Hltn | awk '{print $4}' | sort -u | tr '\n' ' ')"

# "timeout" is the expected result of the egress deny rule. "refused" means
# that a packet reached the host.
PROBE=$(curl -fsS -H 'Metadata-Flavor: Google' "$MD/instance/attributes/g5-probe" 2>/dev/null || true)
if [[ "$PROBE" =~ ^[0-9.]+:[0-9]+$ ]]; then
  err=$(timeout 8 bash -c "exec 3<>/dev/tcp/${PROBE%:*}/${PROBE#*:}" 2>&1)
  case "$?:$err" in
    0:*) attr private_probe open ;;
    124:*) attr private_probe timeout ;;
    *refused*) attr private_probe refused ;;
    *) attr private_probe "error" ;;
  esac
else
  attr private_probe skipped
fi
attr t_done "$(date +%s)"
attr state finished
log "restore check finished"
