#!/usr/bin/env bash
# Configure the Eventarc-managed subscriptions after a functions apply.
set -euo pipefail

project=b2b-starter-48a
region=us-central1

if [[ $# == 0 ]]; then
  set -- image notification quote-document
fi

for target in "$@"; do
  case "$target" in
    image|notification|quote-document) ;;
    *) echo "Unknown function: $target" >&2; exit 2 ;;
  esac
done

for target in "$@"; do
  function="b2b-$target"
  if ! subscription="$(gcloud eventarc triggers describe "$function" --project="$project" \
    --location="$region" --format='value(transport.pubsub.subscription)')"; then
    echo "Trigger $function is absent or unreadable. While the Pub/Sub triggers" \
      "are paused for P2, pass only image." >&2
    exit 1
  fi
  prefix="projects/$project/subscriptions/eventarc-$region-$function-sub-"
  if [[ $subscription != "$prefix"* || ! ${subscription#"$prefix"} =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "Unexpected subscription for $function: $subscription" >&2
    exit 1
  fi

  timeout="$(gcloud functions describe "$function" --gen2 --project="$project" \
    --region="$region" --format='value(serviceConfig.timeoutSeconds)')"
  if [[ ! $timeout =~ ^[1-9][0-9]{0,2}$ ]] || (( timeout > 600 )); then
    echo "Unsupported function timeout for $function: $timeout" >&2
    exit 1
  fi
  deadline=$((timeout + 10))
  if (( deadline > 600 )); then
    deadline=600
  fi

  current="$(gcloud pubsub subscriptions describe "$subscription" --project="$project" \
    --format='value(ackDeadlineSeconds)')"
  if [[ ! $current =~ ^[1-9][0-9]{0,2}$ ]] || (( current < 10 || current > 600 )); then
    echo "Invalid acknowledgement deadline for $subscription: $current" >&2
    exit 1
  fi
  if (( current < deadline )); then
    gcloud pubsub subscriptions update "$subscription" --project="$project" \
      --ack-deadline="$deadline" --quiet >/dev/null
    current="$(gcloud pubsub subscriptions describe "$subscription" --project="$project" \
      --format='value(ackDeadlineSeconds)')"
    if [[ ! $current =~ ^[1-9][0-9]{0,2}$ ]] || (( current < deadline || current > 600 )); then
      echo "Acknowledgement deadline did not update for $subscription" >&2
      exit 1
    fi
  fi
  printf '%s ack deadline %ss, function timeout %ss\n' "$function" "$current" "$timeout"
done
