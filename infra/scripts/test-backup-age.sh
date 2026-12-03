#!/usr/bin/env bash
# Check the data disk backup age of session-teardown.sh (G5). backup_age and
# backup_max_age_seconds from lib.sh run with a stub gcloud or terraform
# command. A failed list request or a disk without a snapshot must never count
# as a current backup, and the maximum age must follow the persistent root.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
# An RFC 3339 time one hour ago, in the format of Compute Engine.
HOUR_AGO="$(python3 -c 'import datetime; print((datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-8))) - datetime.timedelta(hours=1)).isoformat(timespec="milliseconds"))')"

# check <name> <expected status> <output pattern> <stub body> [command] [function]
# The stub replaces the command (default gcloud). The function (default
# backup_age b2b-postgres-data) runs after lib.sh is sourced.
check() {
  local name="$1" want_code="$2" want_out="$3" dir="$WORK/case$((++n))" out code
  local command="${5:-gcloud}" function="${6:-backup_age b2b-postgres-data}"
  mkdir -p "$dir/bin"
  printf '#!/bin/sh\n%s\n' "$4" > "$dir/bin/$command"
  chmod +x "$dir/bin/$command"
  set +e
  # The inner shell expands $1 and $2.
  # shellcheck disable=SC2016
  out="$(env -i PATH="$dir/bin:/usr/bin:/bin:$(dirname "$(command -v python3)")" HOME="$WORK" \
    B2B_SESSION_LOG_DIR="$WORK/log" bash -c 'source "$1/lib.sh" && $2' _ "$SCRIPTS" "$function" 2>/dev/null)"
  code=$?
  set -e
  if [ "$code" = "$want_code" ] && [[ "$out" =~ ^${want_out}$ ]]; then
    echo "PASS $name: status $code, output '${out}'"
  else
    echo "FAIL $name: status $code (want $want_code), output '${out}' (want /${want_out}/)"
    failures=$((failures + 1))
  fi
}

n=0
# One hour, with a few seconds for the test to run.
check "snapshot one hour old" 0 '36[0-9][0-9]' "echo b2b-postgres-data b2b-data-snapshots $HOUR_AGO"
check "only a manual snapshot" 1 '' "echo b2b-postgres-data '' $HOUR_AGO"
check "no snapshot" 1 '' 'exit 0'
check "a failed list request" 1 '' 'echo "UNAVAILABLE" >&2; exit 1'
check "only a snapshot of another disk" 1 '' "echo b2b-postgres-data-old b2b-data-snapshots $HOUR_AGO"
check "the newest READY snapshot of the disk counts" 0 '36[0-9][0-9]' \
  "case \"\$*\" in *'--filter=status=READY'*'--sort-by=~creationTimestamp'*) printf '%s\\n' 'b2b-redis-data b2b-data-snapshots 2099-01-01T00:00:00+00:00' 'b2b-postgres-data b2b-data-snapshots $HOUR_AGO' 'b2b-postgres-data b2b-data-snapshots 2000-01-01T00:00:00+00:00' ;; esac"

# The maximum age is the backup_interval_hours output plus one hour.
MAX_AGE=backup_max_age_seconds
check "interval output 4 hours" 0 18000 \
  "case \"\$*\" in *'output -raw backup_interval_hours') echo 4 ;; *) exit 1 ;; esac" terraform "$MAX_AGE"
check "interval output 6 hours" 0 25200 \
  "case \"\$*\" in *'output -raw backup_interval_hours') echo 6 ;; *) exit 1 ;; esac" terraform "$MAX_AGE"
check "a failed output read" 1 '' 'echo "No outputs found" >&2; exit 1' terraform "$MAX_AGE"
check "an interval that is not a whole number" 1 '' 'echo 4.5' terraform "$MAX_AGE"
check "an empty interval" 1 '' 'exit 0' terraform "$MAX_AGE"

echo "failures=$failures"
exit "$failures"
