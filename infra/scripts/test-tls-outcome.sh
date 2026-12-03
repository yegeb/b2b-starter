#!/usr/bin/env bash
# Check that the TLS check of verify-public.sh counts only the protocol_version
# alert of the server as a refusal (#190). A local openssl that cannot offer
# TLS 1.0 or 1.1 fails without that alert, and that is not a refusal.
# tls_outcome from lib.sh reads sample outputs of `openssl s_client -brief`.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export B2B_SESSION_LOG_DIR="$WORK/log"
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$SCRIPTS/lib.sh"
failures=0

# check <name> <expected outcome> <s_client output>
check() {
  local got
  got="$(printf '%s\n' "$3" | tls_outcome)"
  if [ "$got" = "$2" ]; then
    echo "PASS $1: $got"
  else
    echo "FAIL $1: $got (want $2)"
    failures=$((failures + 1))
  fi
}

check "TLS 1.2 connects" TLSv1.2 'CONNECTION ESTABLISHED
Protocol version: TLSv1.2
Ciphersuite: ECDHE-RSA-CHACHA20-POLY1305
Peer certificate: CN=b2b-starter-48a.site'
check "TLS 1.3 connects" TLSv1.3 'CONNECTION ESTABLISHED
Protocol version: TLSv1.3
Ciphersuite: TLS_AES_256_GCM_SHA384'
check "OpenSSL 3 or later: the server refuses TLS 1.0" refused \
  '8021F8FA01000000:error:0A00042E:SSL routines:ssl3_read_bytes:tlsv1 alert protocol version:ssl/record/rec_layer_s3.c:910:SSL alert number 70'
check "LibreSSL: the server refuses TLS 1.0" refused \
  '8505532800:error:1404B42E:SSL routines:ST_CONNECT:tlsv1 alert protocol version:ssl/tls13_lib.c:129:SSL alert number 70
CONNECTED(00000005)'
check "the local openssl cannot offer the version" unknown \
  '8021F8FA01000000:error:0A0000BF:SSL routines:tls_setup_handshake:no protocols available:ssl/statem/statem_lib.c:156:'
check "the local openssl does not know the option" unknown "s_client: Unknown option: -tls1_1"
check "another server alert" unknown \
  '80A2F1F701000000:error:0A000410:SSL routines:ssl3_read_bytes:sslv3 alert handshake failure:ssl/record/rec_layer_s3.c:910:SSL alert number 40'
check "the connection fails" unknown 'connect:errno=61'
check "no output" unknown ''

echo "failures=$failures"
exit "$failures"
