#!/usr/bin/env bash
# Prepare a plan that changes only the two Pub/Sub consumers.
set -euo pipefail

if [[ $# != 3 || ( $1 != pause && $1 != resume ) ]]; then
  echo "Usage: function-triggers.sh pause|resume SOURCE.zip PLAN" >&2
  exit 2
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../terraform/functions" && pwd)"
archive="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
plan="$(cd "$(dirname "$3")" && pwd)/$(basename "$3")"
if [[ -e "$plan" ]]; then
  echo "Use a new path for the plan." >&2
  exit 2
fi

project="b2b-starter-48a"
region="us-central1"
enabled=false
action=delete
if [[ $1 == resume ]]; then
  enabled=true
  action=create
  # A new subscription must not replay messages published while paused.
  for trigger in notification quote-document; do
    if [[ $trigger == notification ]]; then
      topic=notifications
    else
      topic=quote-documents
    fi
    retention="$(gcloud pubsub topics describe "$topic" --project="$project" \
      --format='value(messageRetentionDuration)')"
    if [[ -n "$retention" ]]; then
      echo "Topic retention is enabled on $topic. Resolve it before resuming." >&2
      exit 1
    fi
  done
fi

scratch="$(mktemp -d "$(dirname "$plan")/.function-plan.XXXXXX")"
trap 'rm -f "$scratch/plan"; rmdir "$scratch"' EXIT

terraform -chdir="$root" plan -out="$scratch/plan" \
  -var "source_archive=$archive" -var "pubsub_triggers_enabled=$enabled"

if ! terraform -chdir="$root" show -json "$scratch/plan" | jq -e --arg action "$action" '
  [.resource_changes[]
    | select(.mode == "managed" and .change.actions != ["no-op"])
    | {address, actions: .change.actions}]
  | sort_by(.address)
  | . == [
      {address: "google_eventarc_trigger.pubsub[\"notification\"]", actions: [$action]},
      {address: "google_eventarc_trigger.pubsub[\"quote-document\"]", actions: [$action]}
    ]
' >/dev/null; then
  echo "Plan does not change exactly the two Pub/Sub triggers." >&2
  exit 1
fi

ln "$scratch/plan" "$plan"

echo "Reviewed scope: $action only the two Pub/Sub triggers in $project/$region."
echo "Apply the saved plan only after the session coordinator approves."
