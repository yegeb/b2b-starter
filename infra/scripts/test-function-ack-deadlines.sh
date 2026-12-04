#!/usr/bin/env bash
# Test subscription lookup, deadline selection and verification without GCP.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# Bash 3.2 does not stop on a failed [[ ]] under set -e, so every check exits.
fail() { echo "$*" >&2; exit 1; }

cat >"$work/gcloud" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  'eventarc triggers describe '*)
    project=b2b-starter-48a
    [[ ${TEST_CASE:-} != foreign ]] || project=other-project
    printf 'projects/%s/subscriptions/eventarc-us-central1-%s-sub-123\n' "$project" "$4"
    ;;
  'functions describe '*)
    printf '%s\n' "${TIMEOUT:-60}"
    ;;
  'pubsub subscriptions describe '*)
    cat "$STATE"
    ;;
  'pubsub subscriptions update '*)
    printf '%s\n' "$*" >>"$UPDATES"
    if [[ ${TEST_CASE:-} != no-change ]]; then
      printf '%s\n' "${6#--ack-deadline=}" >"$STATE"
    fi
    ;;
  *) exit 99 ;;
esac
STUB
chmod +x "$work/gcloud"
export PATH="$work:$PATH" STATE="$work/state" UPDATES="$work/updates"

printf '%s\n' 10 >"$STATE"
"$root/function-ack-deadlines.sh" notification
[[ $(cat "$STATE") == 70 ]] || fail "Deadline is not timeout plus 10 seconds"
[[ $(wc -l <"$UPDATES") -eq 1 ]] || fail "Expected 1 update"
[[ $(cat "$UPDATES") == *b2b-notification-sub-123* ]] || fail "Wrong subscription was updated"

printf '%s\n' 90 >"$STATE"
"$root/function-ack-deadlines.sh" quote-document
[[ $(cat "$STATE") == 90 ]] || fail "Longer deadline was not kept"
[[ $(wc -l <"$UPDATES") -eq 1 ]] || fail "Expected 1 update"

printf '%s\n' 10 >"$STATE"
TIMEOUT=600 "$root/function-ack-deadlines.sh" image
[[ $(cat "$STATE") == 600 ]] || fail "Deadline is not capped at 600 seconds"

if TEST_CASE=foreign "$root/function-ack-deadlines.sh" image; then
  echo "Foreign subscription was accepted" >&2
  exit 1
fi
[[ $(wc -l <"$UPDATES") -eq 2 ]] || fail "Expected 2 updates"

printf '%s\n' 10 >"$STATE"
if TEST_CASE=no-change "$root/function-ack-deadlines.sh" image; then
  echo "Failed update passed verification" >&2
  exit 1
fi

if "$root/function-ack-deadlines.sh" notification unexpected; then
  echo "Unknown function was accepted" >&2
  exit 1
fi
echo "Function acknowledgement deadline tests passed"
