# Locust generator VM

The P5 load generator is an optional VM in the session root.
It exists only in evaluation sessions, when `enable_locust` is `true`.

- It is an `e2-standard-2` VM with a 10 GiB boot disk, in the cluster zone and subnet.
  Terraform deletes the disk with the VM.
- It has no external IP.
  It reaches the public entry point through the session Cloud NAT, which gives each VM 1024 ports for each destination, enough for 100 users.
- SSH works only through IAP TCP forwarding: the persistent firewall rule allows TCP 22 from `35.235.240.0/20` to the tag `b2b-ssh-iap`.
  OS Login is on and project SSH keys are blocked.
- The VM runs as its own service account, `b2b-locust`, with only `roles/container.viewer`.
  It can read the cluster for the scaling mode preflight and the cluster sampler of `run_load.py`, through the DNS endpoint.
  It cannot read secrets, buckets or Cloud Monitoring.
  Terraform creates the account and its role with the VM and deletes them with the VM.
- The startup script installs Git, `python3-venv`, `kubectl` and the GKE auth plugin.
  It sets the guest attribute `b2b/ready` to the Unix time when the packages are installed.

## Create the generator

Contact the session owner before you prepare an apply.
Save the plan outside the checkout and check that it creates only the generator:

```sh
PLAN_DIR="$(mktemp -d)"
terraform -chdir=infra/terraform/session plan \
  -var enable_locust=true -out="$PLAN_DIR/p5.plan"
terraform -chdir=infra/terraform/session show -json "$PLAN_DIR/p5.plan" |
  jq -e '[.resource_changes[]
    | select(.mode == "managed" and .change.actions != ["no-op"])
    | {address, actions: .change.actions}] | sort_by(.address)
    == [{address: "google_compute_instance.locust[0]", actions: ["create"]},
        {address: "google_project_iam_member.locust_cluster_viewer[0]", actions: ["create"]},
        {address: "google_service_account.locust[0]", actions: ["create"]}]'
```

If the check prints `false`, read the plan and inspect the drift with the session owner.
Apply the saved plan only after approval, then wait for the startup script:

```sh
terraform -chdir=infra/terraform/session apply "$PLAN_DIR/p5.plan"
gcloud compute instances get-guest-attributes b2b-locust --zone=us-central1-a \
  --project=b2b-starter-48a --query-path=b2b/ready --format='value(value)'
```

The value is `0` while the script runs and a Unix time when it is done.
If it stays `0` for 10 minutes, read the serial console with `gcloud compute instances get-serial-port-output b2b-locust --zone=us-central1-a`.

While the team uses the VM, start a session with `B2B_ENABLE_LOCUST=1 infra/scripts/session-recreate.sh`.
Without that variable, the recreate stops before the apply when its plan deletes the VM.
Add `-var enable_locust=true` to any other plan or apply of the session root.

## Access

An operator needs these roles:

- `roles/iap.tunnelResourceAccessor` on the project.
- `roles/compute.osLogin` on the project.
  The startup script installs the packages, so the operator does not need `roles/compute.osAdminLogin`.
- `roles/iam.serviceAccountUser` on the `b2b-locust` service account, because OS Login requires it on a VM that has a service account.

Open a session with the `locust_ssh` output of the session root:

```sh
gcloud compute ssh b2b-locust --tunnel-through-iap \
  --zone=us-central1-a --project=b2b-starter-48a
```

## Install and run

On the VM, check out the load-test commit so that the run manifest records its SHA:

```sh
git clone https://github.com/yegeb/b2b-starter.git
cd b2b-starter
git switch --detach <load-test commit>
python3 -m venv ~/locust-venv
~/locust-venv/bin/python -m pip install --require-hashes -r loadtest/requirements.txt
~/locust-venv/bin/locust --version
```

Use the [load-test runbook](../../../loadtest/README.md) for fixture seeding, smoke runs, deployed calibration and the fixed and HPA runs.
Run every command on the VM with `~/locust-venv/bin/python` and `--out-dir ~/load/runs`.
Keep the fixture files in `~/load`, outside the checkout and outside the run directories.
Record the deployed application revision and the load-test revision.

The `fixed` and `hpa` modes get the cluster credentials on the VM with the VM service account, and `--sample-cluster` samples the cluster on the VM.
No workstation sampler is necessary.

## Export the runs

Before the session ends, copy each run directory to the workstation over IAP:

```sh
mkdir -p ~/load/runs
gcloud compute scp --tunnel-through-iap --recurse --zone=us-central1-a \
  --project=b2b-starter-48a 'b2b-locust:~/load/runs/<run id>' ~/load/runs/
ls ~/load/runs/<run id>/generator_cpu.csv ~/load/runs/<run id>/locust_stats_history.csv \
  ~/load/runs/<run id>/requests.csv ~/load/runs/<run id>/manifest.json
```

Then run `loadtest/export_telemetry.py --run-dir ~/load/runs/<run id>` on the workstation, because the VM cannot read Cloud Monitoring.
Check the telemetry coverage report.

## Remove the generator and record its hours

`infra/scripts/session-teardown.sh` destroys the VM, its disk, its service account and its role with the rest of the session root.
It writes `locust_created`, `locust_deleted` and `locust_hours` to its `summary.txt` in `~/.local/state/b2b-starter-48a/sessions`.
Add the hours to the P4 ledger and count them against the 40-hour planning estimate in the tentative architecture.

To remove the VM before the end of the session, record its creation time first, then apply a plan that deletes only the generator:

```sh
gcloud compute instances describe b2b-locust --zone=us-central1-a \
  --project=b2b-starter-48a --format='value(creationTimestamp)'
PLAN_DIR="$(mktemp -d)"
terraform -chdir=infra/terraform/session plan \
  -var enable_locust=false -out="$PLAN_DIR/p5-remove.plan"
terraform -chdir=infra/terraform/session show -json "$PLAN_DIR/p5-remove.plan" |
  jq -e '[.resource_changes[]
    | select(.mode == "managed" and .change.actions != ["no-op"])
    | .change.actions] | . == [["delete"], ["delete"], ["delete"]]'
terraform -chdir=infra/terraform/session apply "$PLAN_DIR/p5-remove.plan"
```

Record the deletion time and the elapsed hours in the P4 ledger.

After the VM is removed, check that the VM and its boot disk are absent:

```sh
gcloud compute instances list --project=b2b-starter-48a --filter='name=b2b-locust'
gcloud compute disks list --project=b2b-starter-48a --filter='name=b2b-locust'
```

Both lists must be empty.
A permissions error does not prove that they are absent.
