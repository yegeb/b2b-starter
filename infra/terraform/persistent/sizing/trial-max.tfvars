# Trial-maximum sizing of the persistent root (#69). Use it only for a
# measurement session, and apply it while the data VMs are stopped:
# terraform -chdir=infra/terraform/persistent apply -var-file=sizing/trial-max.tfvars
# See "Sizing profiles" in infra/README.md.
#
# The machine type changes in place: Terraform stops the VM when it runs,
# changes the type and starts it. The boot disk and the data disk stay, and
# so does the data.
postgres_machine_type = "e2-standard-4"

# The API pool of the profile (DATABASE_POOL_MAX=5 in
# infra/kubernetes/sizing/trial-max.env) keeps the connections at the peak
# at 128, so max_connections stays 150. 16 GB of memory holds 4 GB of
# shared buffers.
postgres_shared_buffers       = "4GB"
postgres_effective_cache_size = "12GB"
