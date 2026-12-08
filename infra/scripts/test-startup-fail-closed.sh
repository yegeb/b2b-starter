#!/usr/bin/env bash
# Check that both data VM startup scripts fail closed (G4, review finding S1).
#
# The rendered scripts run on this machine with stub commands. The gcloud stub
# either fails or returns an empty value for every secret. Each script must
# exit nonzero, report the secret it cannot read, keep the ready attribute at
# 0 and run no command that changes the disk, the packages or the service.
# Every such command is a stub that records its call.
set -euo pipefail

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

mkdir -p "$WORK/rendered"
for template in "$INFRA_DIR"/terraform/persistent/templates/*.sh.tftpl; do
  # The patterns are literal text, not shell expansions.
  # shellcheck disable=SC2016
  sed -e 's|\${pods_cidr}|10.20.0.0/20|g' -e 's|\${maxmemory_mb}|1024|g' -e 's|\${max_connections}|150|g' \
    -e 's|\${cache_maxmemory_mb}|256|g' -e 's|\${cache_port}|6380|g' \
    -e 's|\${shared_buffers}|1GB|g' -e 's|\${effective_cache_size}|2GB|g' -e 's|\$\${|${|g' \
    "$template" > "$WORK/rendered/$(basename "$template" .tftpl)"
done

make_stubs() {
  # make_stubs <dir> <gcloud mode: fail|empty>
  local dir="$1" mode="$2" cmd
  mkdir -p "$dir"
  for cmd in mkfs.ext4 blkid mount mountpoint apt-get dpkg systemctl runuser install \
    chown chmod mv psql redis-cli; do
    printf '#!/bin/sh\necho "%s $*" >> "%s/changes"\nexit 1\n' "$cmd" "$dir" > "$dir/$cmd"
  done
  # The metadata server: the project ID, and a record of each guest attribute.
  cat > "$dir/curl" <<EOF
#!/bin/sh
for arg in "\$@"; do
  case "\$arg" in
    */project/project-id) echo test-project; exit 0 ;;
    */guest-attributes/*) attr="\$arg" ;;
  esac
done
prev=""
for arg in "\$@"; do
  if [ "\$prev" = "--data" ]; then echo "\$attr=\$arg" >> "$dir/attributes"; fi
  prev="\$arg"
done
exit 0
EOF
  if [ "$mode" = fail ]; then
    printf '#!/bin/sh\necho "PERMISSION_DENIED" >&2\nexit 1\n' > "$dir/gcloud"
  else
    printf '#!/bin/sh\nexit 0\n' > "$dir/gcloud"
  fi
  chmod +x "$dir"/*
}

for script in "$WORK"/rendered/*.sh; do
  for mode in fail empty; do
    name="$(basename "$script" .sh) with gcloud $mode"
    stubs="$WORK/stubs-$(basename "$script" .sh)-$mode"
    make_stubs "$stubs" "$mode"
    set +e
    env -i PATH="$stubs:/usr/bin:/bin" HOME="$WORK" B2B_ATTEMPTS=2 B2B_RETRY_SLEEP=0 \
      bash "$script" > "$stubs/out" 2>&1
    code=$?
    set -e
    problems=()
    [ "$code" -ne 0 ] || problems+=("exit code 0")
    grep -q 'ERROR: cannot read secret' "$stubs/out" || problems+=("no secret error in the log")
    [ ! -s "$stubs/changes" ] || problems+=("ran: $(tr '\n' ';' < "$stubs/changes")")
    if grep -v '/b2b/ready=0$' "$stubs/attributes" 2>/dev/null | grep -q .; then
      problems+=("set the ready attribute: $(tr '\n' ';' < "$stubs/attributes")")
    fi
    if [ "${#problems[@]}" -eq 0 ]; then
      echo "PASS $name: exit $code, $(grep -m1 -o 'cannot read secret [a-z0-9-]*' "$stubs/out"), no change"
    else
      echo "FAIL $name: ${problems[*]}"
      sed 's/^/  /' "$stubs/out"
      failures=$((failures + 1))
    fi
  done
done

echo "failures=$failures"
exit "$failures"
