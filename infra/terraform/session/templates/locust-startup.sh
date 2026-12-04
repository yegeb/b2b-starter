#!/bin/bash
# Locust generator startup script (P5). It runs on every boot and is
# idempotent. It installs the system packages that the load test needs, so
# operators need OS Login without sudo. The Locust virtual environment is a
# user step, from the chosen load-test commit (locust.md).
#
# The guest attribute b2b/ready is 0 while the script runs, then the Unix
# time when the packages are installed. A failed install leaves it at 0.
set -euo pipefail

MD=http://metadata.google.internal/computeMetadata/v1
PACKAGES=(git python3-venv kubectl google-cloud-cli-gke-gcloud-auth-plugin)

log() { echo "b2b-startup: $*" >&2; }

attr() {
  curl -fsS -X PUT --data "$2" -H 'Metadata-Flavor: Google' \
    "$MD/instance/guest-attributes/b2b/$1" >/dev/null || true
}

# Package downloads go through Cloud NAT, which can start after the VM.
ATTEMPTS="${B2B_ATTEMPTS:-30}"
RETRY_SLEEP="${B2B_RETRY_SLEEP:-10}"

retry() {
  local n
  for n in $(seq 1 "$ATTEMPTS"); do
    if "$@"; then return 0; fi
    log "retry $n: $1"
    sleep "$RETRY_SLEEP"
  done
  return 1
}

attr ready 0
export DEBIAN_FRONTEND=noninteractive

# kubectl and the GKE auth plugin come from the Google Cloud CLI repository.
# Add it when the image does not list it.
if ! grep -rqs 'packages.cloud.google.com/apt cloud-sdk' /etc/apt/sources.list /etc/apt/sources.list.d; then
  retry curl -fsSL -o /usr/share/keyrings/cloud.google.asc https://packages.cloud.google.com/apt/doc/apt-key.gpg
  echo 'deb [signed-by=/usr/share/keyrings/cloud.google.asc] https://packages.cloud.google.com/apt cloud-sdk main' \
    > /etc/apt/sources.list.d/b2b-google-cloud-sdk.list
fi

retry apt-get update -q
retry apt-get install -y -q "${PACKAGES[@]}"
log "installed: $(dpkg-query -W -f='${Package} ${Version}; ' "${PACKAGES[@]}")"
attr ready "$(date +%s)"
