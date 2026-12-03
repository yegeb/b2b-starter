# Locust generator VM

The P5 generator is an optional VM in the session root. It uses the
cluster zone and subnet, the session NAT, and the persistent IAP SSH
firewall rule. It has no external IP and no VM service account. Run the
cluster sampler and the Cloud Monitoring export from an authorized
workstation.

## Create the generator

Contact the session owner before preparing an apply. Save the plan.

```sh
terraform -chdir=infra/terraform/session plan \
  -var enable_locust=true -out=/tmp/b2b-p5.plan
terraform -chdir=infra/terraform/session show -json /tmp/b2b-p5.plan |
  jq -e '[.resource_changes[]
    | select(.mode == "managed" and .change.actions != ["no-op"])
    | {address, actions: .change.actions}]
    == [{address: "google_compute_instance.locust[0]", actions: ["create"]}]'
```

Inspect any reported drift with the session owner. Apply the saved plan
only after approval. Keep `enable_locust=true` on any further session
apply while the team uses the VM.

## Install and run

Use an operator account with IAP tunnel and OS Login access. The
operator needs OS Admin Login for the package install.

```sh
gcloud compute ssh b2b-locust --tunnel-through-iap \
  --project=b2b-starter-48a --zone=us-central1-a
```

On the VM, install Git and Python's virtual-environment package.
Check out the chosen load-test commit so the manifest records its SHA.

```sh
sudo apt-get update
sudo apt-get install -y git python3-venv
git clone https://github.com/yegeb/b2b-starter.git
cd b2b-starter
git switch --detach <load-test-commit>
python3 -m venv ~/locust-venv
~/locust-venv/bin/python -m pip install --require-hashes -r loadtest/requirements.txt
~/locust-venv/bin/locust --version
```

Use the [load-test runbook](../../../loadtest/README.md) for fixture
seeding, smoke runs, and deployed calibration. Keep fixture credentials
in a private file outside the checkout. Record the deployed application
revision and the load-test revision.

## Export and teardown

Copy the completed run directories, including generator CPU and Locust
CSV files, over IAP before the session ends. Keep the fixture file
outside the copied run directories. Check cluster samples and the
telemetry coverage report on the workstation.

Record the VM creation time and the time the session owner deletes it.
Count the elapsed VM hours against the 40-hour project allowance. After
the owner runs the session teardown, verify the VM and its boot disk
are absent. A permissions error does not establish absence.
