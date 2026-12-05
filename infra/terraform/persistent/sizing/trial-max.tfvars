# Trial-maximum sizing of the persistent root (#69). Use it only for a
# measurement session, and apply it while the data VMs are stopped:
# terraform -chdir=infra/terraform/persistent apply -var-file=sizing/trial-max.tfvars
# See "Sizing profiles" in infra/README.md.
#
# The machine type changes in place: Terraform stops the VM when it runs,
# changes the type and starts it. The boot disk and the data disk stay, and
# so does the data.
postgres_machine_type = "e2-standard-4"

# Twenty API pods, the surge pod of a rollout, the worker and its surge pod
# and the migration Job are 24 processes with a pool of at most ten
# connections each: 240. 300 leaves room for the reserved superuser
# connections and an operator. 16 GiB of memory holds 4 GiB of shared
# buffers and the connections.
postgres_max_connections      = 300
postgres_shared_buffers       = "4GB"
postgres_effective_cache_size = "12GB"
