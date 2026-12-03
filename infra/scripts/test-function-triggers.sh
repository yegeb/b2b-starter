#!/usr/bin/env bash
# Check the plan scope gate of function-triggers.sh with stub terraform and
# gcloud commands. The script keeps a plan only when it deletes (pause) or
# creates (resume) one or both Pub/Sub triggers and changes nothing else.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

notification='google_eventarc_trigger.pubsub[\"notification\"]'
quote='google_eventarc_trigger.pubsub[\"quote-document\"]'

# change <address> <action>
change() {
  printf '{"address":"%s","mode":"managed","change":{"actions":["%s"]}}' "$1" "$2"
}

# check <name> <mode> <expected status> <topic retention> <resource changes>
check() {
  local name="$1" mode="$2" want_code="$3" dir="$WORK/case$((++n))" code
  mkdir -p "$dir/bin" "$dir/out"
  printf '{"resource_changes":[%s]}\n' "$5" > "$dir/plan.json"
  cat > "$dir/bin/terraform" <<EOF
#!/bin/sh
case "\$2" in
  plan) touch "\${3#-out=}" ;;
  show) cat "$dir/plan.json" ;;
esac
EOF
  printf '#!/bin/sh\necho "%s"\n' "$4" > "$dir/bin/gcloud"
  chmod +x "$dir/bin/terraform" "$dir/bin/gcloud"
  set +e
  PATH="$dir/bin:$PATH" "$SCRIPTS/function-triggers.sh" "$mode" "$dir/source.zip" "$dir/out/plan" \
    >/dev/null 2>&1
  code=$?
  set -e
  # A kept plan exists only on success, and no scratch directory remains.
  local kept=no want_kept=no
  [ -e "$dir/out/plan" ] && kept=yes
  [ "$want_code" = 0 ] && want_kept=yes
  if [ "$code" = "$want_code" ] && [ "$kept" = "$want_kept" ] \
    && [ -z "$(find "$dir/out" -name '.function-plan.*')" ]; then
    echo "PASS $name: exit $code"
  else
    echo "FAIL $name: exit $code (want $want_code), plan kept: $kept"
    failures=$((failures + 1))
  fi
}

n=0
check "pause deletes both triggers" pause 0 "" "$(change "$notification" delete),$(change "$quote" delete)"
check "pause completes after a partial apply" pause 0 "" "$(change "$quote" delete)"
check "resume creates both triggers" resume 0 "" "$(change "$notification" create),$(change "$quote" create)"
check "resume completes after a partial apply" resume 0 "" "$(change "$notification" create)"
check "pause with no change" pause 1 "" ""
check "pause that creates a trigger" pause 1 "" "$(change "$notification" create)"
check "pause that also updates a function" pause 1 "" \
  "$(change "$notification" delete),$(change 'google_cloudfunctions2_function.function[\"image\"]' update)"
check "pause that replaces a trigger" pause 1 "" \
  "$(printf '{"address":"%s","mode":"managed","change":{"actions":["delete","create"]}}' "$notification")"
check "resume with topic retention" resume 1 "604800s" "$(change "$notification" create),$(change "$quote" create)"

echo "failures=$failures"
exit "$failures"
