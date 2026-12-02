#!/usr/bin/env bash
# Check that seed-secrets.sh fails closed when a password read
# or a version lookup fails (G4, review finding R2 and the Codex review of #181).
#
# seed-secrets.sh runs on this machine with stub gcloud, terraform and openssl
# commands. Every secret already has a version. When the gcloud stub fails or
# returns an empty value for a secret read, the script must exit nonzero and
# add no secret version, so a connection string with an empty password never
# becomes the latest version. When the version lookup fails, the script must
# also stop, and must not generate a password that replaces one in use. When the read works, the script must add the
# three connection strings, each with its password.
set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/seed-secrets.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

make_stubs() {
  # make_stubs <dir> <read mode: fail|empty|ok|listfail>
  local dir="$1" mode="$2"
  mkdir -p "$dir/bin" "$dir/ca" "$dir/added"
  : > "$dir/ca/ca.key"
  : > "$dir/ca/ca.crt"
  cat > "$dir/bin/terraform" <<'STUB'
#!/bin/sh
case "$*" in
  *postgres_host*) printf '10.10.0.10' ;;
  *redis_host*) printf '10.10.0.11' ;;
  *) exit 1 ;;
esac
STUB
  printf '#!/bin/sh\necho "openssl $*" >> "%s/changes"\nexit 1\n' "$dir" > "$dir/bin/openssl"
  cat > "$dir/bin/gcloud" <<STUB
#!/bin/sh
case "\$*" in
  "secrets versions list "*)
    if [ "$mode" = listfail ]; then echo "UNAVAILABLE" >&2; exit 1; fi
    echo 1 ;;
  "secrets versions access "*)
    case "$mode" in
      fail) echo "PERMISSION_DENIED" >&2; exit 1 ;;
      empty) exit 0 ;;
      *) secret="\${5#--secret=}"; printf 'pw-%s' "\$secret" ;;
    esac ;;
  "secrets versions add "*)
    echo "add \$4" >> "$dir/changes"
    cat > "$dir/added/\$4" ;;
  *) echo "gcloud \$*" >> "$dir/changes"; exit 1 ;;
esac
STUB
  chmod +x "$dir"/bin/*
}

run_case() {
  # run_case <read mode>
  local mode="$1" dir="$WORK/$1" code problems=()
  make_stubs "$dir" "$mode"
  set +e
  env -i PATH="$dir/bin:/usr/bin:/bin" HOME="$WORK" B2B_CA_DIR="$dir/ca" \
    bash "$SCRIPT" > "$dir/out" 2>&1
  code=$?
  set -e
  if [ "$mode" = ok ]; then
    [ "$code" -eq 0 ] || problems+=("exit code $code")
    grep -qx 'postgres://b2b_app:pw-b2b-postgres-app-password@10.10.0.10:5432/medusa' \
      "$dir/added/b2b-database-url" 2>/dev/null || problems+=("wrong b2b-database-url")
    grep -qx 'postgres://b2b_owner:pw-b2b-postgres-owner-password@10.10.0.10:5432/medusa' \
      "$dir/added/b2b-database-migration-url" 2>/dev/null || problems+=("wrong b2b-database-migration-url")
    grep -qx 'rediss://default:pw-b2b-redis-password@10.10.0.11:6379' \
      "$dir/added/b2b-redis-url" 2>/dev/null || problems+=("wrong b2b-redis-url")
  else
    [ "$code" -ne 0 ] || problems+=("exit code 0")
    if [ "$mode" = listfail ]; then
      grep -q 'ERROR: cannot list the versions of b2b-postgres-owner-password' "$dir/out" \
        || problems+=("no lookup error in the log")
    else
      grep -q 'ERROR: .*b2b-postgres-app-password' "$dir/out" || problems+=("no password error in the log")
    fi
    [ ! -s "$dir/changes" ] || problems+=("ran: $(tr '\n' ';' < "$dir/changes")")
  fi
  if [ "${#problems[@]}" -eq 0 ]; then
    echo "PASS seed-secrets with gcloud read $mode: exit $code"
  else
    echo "FAIL seed-secrets with gcloud read $mode: ${problems[*]}"
    sed 's/^/  /' "$dir/out"
    failures=$((failures + 1))
  fi
}

for mode in fail empty listfail ok; do
  run_case "$mode"
done

echo "failures=$failures"
exit "$failures"
