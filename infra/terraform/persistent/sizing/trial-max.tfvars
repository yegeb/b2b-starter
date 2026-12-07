# Trial-maximum sizing of the persistent root (#69). Use it only for a
# measurement session, and apply it while the data VMs are stopped:
# terraform -chdir=infra/terraform/persistent apply -var-file=sizing/trial-max.tfvars
# See "Sizing profiles" in infra/README.md.
#
# The machine type changes in place: Terraform stops the VM when it runs,
# changes the type and starts it. The boot disk and the data disk stay, and
# so does the data.
postgres_machine_type = "e2-standard-4"

# The API pool of the profile (DATABASE_POOL_MAX=8 in
# infra/kubernetes/sizing/trial-max.env) keeps the connections at the peak
# at 181 (#309): nineteen API pods and two worker pods at 8, the migration
# Job at 10 and 3 reserved. 200 leaves more than ten for an operator. Each
# idle connection holds a few MB, well inside the memory of the VM.
postgres_max_connections = 200

# 16 GB of memory holds 4 GB of shared buffers.
postgres_shared_buffers       = "4GB"
postgres_effective_cache_size = "12GB"

# Redis gets two dedicated vCPU (#309). In the 500-user step of
# cf8cd38-balf2-hpa-capacity-u500-r1 the e2-small VM used 65.6 % of the
# 0.5 vCPU that it reserves, so at twice the load it would run on burst
# credits. e2-standard-2 counts the same 2 vCPU in the trial quota and has
# 2 vCPU and 8 GiB for itself.
redis_machine_type = "e2-standard-2"

# The whole e2-small VM, Redis included, used about 0.5 GiB of memory in
# that run. 3 GiB leaves 5 GiB for the system and an append-only file
# rewrite.
redis_maxmemory_mb = 3072
