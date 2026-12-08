#!/usr/bin/env bash
# Static checks of the infrastructure code. It needs no cloud access.
# - terraform fmt -check on every root
# - terraform validate on every root, without the remote backend
# - shellcheck on the scripts, on the rendered VM startup scripts and on the
#   Locust VM startup script
# - the fail-closed tests of the VM startup scripts and of seed-secrets.sh
# - the project guard test of bootstrap.sh
# - the Gateway inventory and backup age tests of session-teardown.sh
# - the Locust VM plan guard and hours test of the session scripts
# - the interrupted teardown test of session-teardown.sh and session-recreate.sh
# - the TLS outcome test of verify-public.sh
# - the render and entrypoint test of the Kubernetes manifests and the
#   capacity test of each sizing profile
# - the Terraform variable validations of each sizing profile
# - the plan scope test of function-triggers.sh and the function archive test
# - the acknowledgement deadline test of function-ack-deadlines.sh
# - that every log read with a label selector sets --tail (#241)
# - the decision tests of the API headroom re-pack Job (#301)
set -euo pipefail

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

terraform -chdir="$INFRA_DIR/terraform" fmt -check -recursive -diff

for root in bootstrap persistent session functions edge; do
  # Validate a copy, so a local .terraform directory with a remote backend
  # stays as it is.
  mkdir -p "$WORK/$root"
  cp -R "$INFRA_DIR/terraform/$root/." "$WORK/$root/"
  rm -rf "$WORK/$root/.terraform"
  terraform -chdir="$WORK/$root" init -backend=false -input=false >/dev/null
  terraform -chdir="$WORK/$root" validate
done

# Render the startup templates with sample values: Terraform turns $${ into ${.
mkdir -p "$WORK/rendered"
for template in "$INFRA_DIR"/terraform/persistent/templates/*.sh.tftpl; do
  # The patterns are literal text, not shell expansions.
  # shellcheck disable=SC2016
  sed -e 's|\${pods_cidr}|10.20.0.0/20|g' -e 's|\${maxmemory_mb}|1024|g' -e 's|\${max_connections}|150|g' \
    -e 's|\${cache_maxmemory_mb}|256|g' -e 's|\${cache_port}|6380|g' \
    -e 's|\${shared_buffers}|1GB|g' -e 's|\${effective_cache_size}|2GB|g' -e 's|\$\${|${|g' \
    "$template" > "$WORK/rendered/$(basename "$template" .tftpl)"
done
# The templates use lowercase names only for Terraform variables.
if grep -nE '\$\{[a-z_]+\}' "$WORK"/rendered/*.sh; then
  echo "A template variable is not rendered by this check. Add it to the sed command." >&2
  exit 1
fi

shellcheck -x "$INFRA_DIR"/scripts/*.sh "$WORK"/rendered/*.sh "$INFRA_DIR"/terraform/session/templates/*.sh
for script in "$WORK"/rendered/*.sh; do
  bash -n "$script"
done
# kubectl logs with a label selector prints only the last 10 lines of each pod
# unless --tail says otherwise (#241). The check reads one line at a time, so
# keep the selector and --tail on the line of the logs command.
if grep -nE '(^|[[:space:]])logs[[:space:]].*(-l[[:space:]=]|--selector)' "$INFRA_DIR"/scripts/*.sh |
  grep -v -- '--tail' | grep -v '/check-static.sh:'; then
  echo "A log read with a label selector must set --tail, for example --tail=-1." >&2
  exit 1
fi
"$INFRA_DIR/scripts/test-startup-fail-closed.sh"
"$INFRA_DIR/scripts/test-seed-secrets-fail-closed.sh"
"$INFRA_DIR/scripts/test-bootstrap-project-guard.sh"
"$INFRA_DIR/scripts/test-gateway-leftovers.sh"
"$INFRA_DIR/scripts/test-session-resume.sh"
"$INFRA_DIR/scripts/test-backup-age.sh"
"$INFRA_DIR/scripts/test-locust-plan.sh"
"$INFRA_DIR/scripts/test-tls-outcome.sh"
"$INFRA_DIR/scripts/test-manifests.sh"
"$INFRA_DIR/scripts/test-sizing-validation.sh"
"$INFRA_DIR/scripts/test-function-triggers.sh"
"$INFRA_DIR/scripts/test-function-ack-deadlines.sh"
"$INFRA_DIR/scripts/test-verify-release.sh"
python3 "$INFRA_DIR/scripts/test-package-functions.py"
node --test "$INFRA_DIR/scripts/test-api-headroom-repack.mjs"
echo "infrastructure static checks passed"
