#!/usr/bin/env bash
# Check that bootstrap.sh works only on project b2b-starter-48a and deletes
# the default network only after confirmation (G2, review finding R1).
#
# bootstrap.sh runs on this machine with stub gcloud and terraform commands.
# The stub project has the default network with one firewall rule. Every
# gcloud call and every delete are recorded.
set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bootstrap.sh"
EXPECTED=b2b-starter-48a
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

make_stubs() {
  # make_stubs <dir> <active gcloud project>
  local dir="$1" configured="$2"
  mkdir -p "$dir/bin"
  : > "$dir/calls"
  : > "$dir/deletes"
  : > "$dir/terraform"
  cat > "$dir/bin/gcloud" <<STUB
#!/bin/sh
case "\$*" in
  "config get-value project") echo "$configured"; exit 0 ;;
esac
echo "\$*" >> "$dir/calls"
case "\$*" in
  "storage buckets describe "*) exit 0 ;;
  "compute networks describe default "*) exit 0 ;;
  "compute firewall-rules list "*) echo default-allow-ssh ;;
  *" delete "*) echo "\$*" >> "$dir/deletes" ;;
  *) exit 1 ;;
esac
STUB
  cat > "$dir/bin/terraform" <<STUB
#!/bin/sh
echo "project=\$TF_VAR_project_id \$*" >> "$dir/terraform"
STUB
  chmod +x "$dir"/bin/*
}

# check <name> <expected exit: zero|nonzero> <expected deletes: none|both>
# <active project> [VAR=value ...]
check() {
  local name="$1" want_exit="$2" want_deletes="$3" configured="$4" dir code problems=()
  shift 4
  dir="$WORK/case$((++n))"
  make_stubs "$dir" "$configured"
  set +e
  env -i PATH="$dir/bin:/usr/bin:/bin" HOME="$WORK" "$@" bash "$SCRIPT" < /dev/null > "$dir/out" 2>&1
  code=$?
  set -e
  if [ "$want_exit" = zero ]; then
    [ "$code" -eq 0 ] || problems+=("exit code $code")
    grep -q "^project=$EXPECTED -chdir=[^ ]* apply" "$dir/terraform" || problems+=("no terraform apply for $EXPECTED")
  else
    [ "$code" -ne 0 ] || problems+=("exit code 0")
    [ ! -s "$dir/terraform" ] || problems+=("ran terraform")
    [ ! -s "$dir/calls" ] || problems+=("ran gcloud: $(tr '\n' ';' < "$dir/calls")")
  fi
  if grep -v -- "--project=$EXPECTED" "$dir/calls" | grep -q .; then
    problems+=("gcloud without --project=$EXPECTED: $(grep -v -- "--project=$EXPECTED" "$dir/calls" | tr '\n' ';')")
  fi
  if [ "$want_deletes" = none ]; then
    [ ! -s "$dir/deletes" ] || problems+=("deleted: $(tr '\n' ';' < "$dir/deletes")")
  else
    grep -q "^compute firewall-rules delete default-allow-ssh --project=$EXPECTED" "$dir/deletes" \
      || problems+=("did not delete the firewall rule")
    grep -q "^compute networks delete default --project=$EXPECTED" "$dir/deletes" \
      || problems+=("did not delete the network")
  fi
  if [ "${#problems[@]}" -eq 0 ]; then
    echo "PASS $name: exit $code"
  else
    echo "FAIL $name: ${problems[*]}"
    sed 's/^/  /' "$dir/out"
    failures=$((failures + 1))
  fi
}

n=0
check "B2B_PROJECT_ID names another project" nonzero none "$EXPECTED" B2B_PROJECT_ID=other-project \
  B2B_CONFIRM_DEFAULT_NETWORK_REMOVAL=other-project
check "the active gcloud project is another project" nonzero none other-project \
  B2B_CONFIRM_DEFAULT_NETWORK_REMOVAL="$EXPECTED"
check "no active gcloud project" nonzero none ""
check "no confirmation and no terminal" zero none "$EXPECTED"
check "a wrong confirmation" zero none "$EXPECTED" B2B_CONFIRM_DEFAULT_NETWORK_REMOVAL=yes
check "confirmed with the project ID" zero both "$EXPECTED" B2B_CONFIRM_DEFAULT_NETWORK_REMOVAL="$EXPECTED"

echo "failures=$failures"
exit "$failures"
