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
# Exit 98 marks a call without the pinned project, region or generation.
args=" $* "
[[ $args == *' --project=b2b-starter-48a '* ]] || exit 98
case "$*" in
  'eventarc triggers describe '*)
    [[ $args == *' --location=us-central1 '* ]] || exit 98
    if [[ ${TEST_CASE:-} == paused && $4 != b2b-image ]]; then
      echo "ERROR: (gcloud.eventarc.triggers.describe) NOT_FOUND: $4" >&2
      exit 1
    fi
    project=b2b-starter-48a
    [[ ${TEST_CASE:-} != foreign ]] || project=other-project
    printf 'projects/%s/subscriptions/eventarc-us-central1-%s-sub-123\n' "$project" "$4"
    ;;
  'functions describe '*)
    [[ $args == *' --gen2 '* && $args == *' --region=us-central1 '* ]] || exit 98
    printf '%s\n' "${TIMEOUT-60}"
    ;;
  'pubsub subscriptions describe '*)
    cat "$STATE/${4##*/}" 2>/dev/null || cat "$STATE/default"
    ;;
  'pubsub subscriptions update '*)
    printf '%s\n' "$*" >>"$UPDATES"
    deadline=
    for arg in "$@"; do
      [[ $arg != --ack-deadline=* ]] || deadline="${arg#--ack-deadline=}"
    done
    [[ -n $deadline ]] || exit 98
    if [[ ${TEST_CASE:-} != no-change ]]; then
      printf '%s\n' "$deadline" >"$STATE/${4##*/}"
    fi
    ;;
  *) exit 99 ;;
esac
STUB
chmod +x "$work/gcloud"
export PATH="$work:$PATH" STATE="$work/state" UPDATES="$work/updates"
mkdir "$STATE"

# Each subscription starts with the given deadline.
reset() { rm -f "$STATE"/*; printf '%s\n' "$1" >"$STATE/default"; }
deadline() {
  cat "$STATE/eventarc-us-central1-b2b-$1-sub-123" 2>/dev/null || cat "$STATE/default"
}

reset 10
"$root/function-ack-deadlines.sh" notification
[[ $(deadline notification) == 70 ]] || fail "Deadline is not timeout plus 10 seconds"
[[ $(wc -l <"$UPDATES") -eq 1 ]] || fail "Expected 1 update"
[[ $(cat "$UPDATES") == *b2b-notification-sub-123* ]] || fail "Wrong subscription was updated"

reset 90
"$root/function-ack-deadlines.sh" quote-document
[[ $(deadline quote-document) == 90 ]] || fail "Longer deadline was not kept"
[[ $(wc -l <"$UPDATES") -eq 1 ]] || fail "Expected 1 update"

reset 10
TIMEOUT=600 "$root/function-ack-deadlines.sh" image
[[ $(deadline image) == 600 ]] || fail "Deadline is not capped at 600 seconds"

if TEST_CASE=foreign "$root/function-ack-deadlines.sh" image; then
  echo "Foreign subscription was accepted" >&2
  exit 1
fi
[[ $(wc -l <"$UPDATES") -eq 2 ]] || fail "Expected 2 updates"

for timeout in '' 0; do
  reset 10
  if TIMEOUT="$timeout" "$root/function-ack-deadlines.sh" image; then
    echo "Function timeout '$timeout' was accepted" >&2
    exit 1
  fi
  [[ $(wc -l <"$UPDATES") -eq 2 ]] || fail "Function timeout '$timeout' gave an update"
done

reset 10
if TEST_CASE=no-change "$root/function-ack-deadlines.sh" image; then
  echo "Failed update passed verification" >&2
  exit 1
fi

if "$root/function-ack-deadlines.sh" notification unexpected; then
  echo "Unknown function was accepted" >&2
  exit 1
fi

# Without arguments the script updates the three functions.
: >"$UPDATES"
reset 10
"$root/function-ack-deadlines.sh"
[[ $(wc -l <"$UPDATES") -eq 3 ]] || fail "Expected 3 updates"
for target in image notification quote-document; do
  [[ $(deadline "$target") == 70 ]] || fail "Function b2b-$target was not updated"
done
# While the Pub/Sub triggers are paused, the error names the cause.
reset 10
if TEST_CASE=paused "$root/function-ack-deadlines.sh" 2>"$work/stderr"; then
  echo "Absent trigger was accepted" >&2
  exit 1
fi
grep -q 'Trigger b2b-notification is absent' "$work/stderr" ||
  fail "Absent trigger error does not name the trigger"
TEST_CASE=paused "$root/function-ack-deadlines.sh" image
echo "Function acknowledgement deadline tests passed"
