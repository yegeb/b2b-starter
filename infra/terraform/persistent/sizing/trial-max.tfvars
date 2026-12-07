# Trial-maximum sizing of the persistent root (#69). Use it only for a
# measurement session, and apply it while the data VMs are stopped:
# terraform -chdir=infra/terraform/persistent apply -var-file=sizing/trial-max.tfvars
# See "Sizing profiles" in infra/README.md.
#
# The machine type changes in place: Terraform stops the VM when it runs,
# changes the type and starts it. The boot disk and the data disk stay, and
# so does the data.
#
# c2d-standard-4 (#309): the 4 vCPU and 16 GB of e2-standard-4, so the vCPU
# budget of the trial quota and the memory settings below stay. Its vCPUs
# are threads of AMD EPYC Milan cores at a fixed high clock, the core of the
# t2d-standard-4 nodes, where an e2 vCPU can be an older core of a shared
# pool. In the capacity run cf8cd38-balf2-hpa-capacity-u500-r1 the e2 VM
# reached 95.3 % CPU at 500 users and was the first limit. C2D has its own
# quota (100 vCPU in us-central1); the six t2d nodes use the 24 of T2D.
postgres_machine_type = "c2d-standard-4"

# The API pool of the profile (DATABASE_POOL_MAX=5 in
# infra/kubernetes/sizing/trial-max.env) keeps the connections at the peak
# at 128, so max_connections stays 150. 16 GB of memory holds 4 GB of
# shared buffers.
postgres_shared_buffers       = "4GB"
postgres_effective_cache_size = "12GB"

# Redis gets two dedicated vCPU (#309). With PostgreSQL on c2d-standard-4,
# the e2-small Redis VM was the busiest machine of the write-heavy check
# 60fd3ce-dbcd-hpa-mix-write-heavy-u301-r1: 73 % of the 0.5 vCPU that it
# reserves at 114 requests a second, so it would run on burst credits from
# about 155. e2-standard-2 counts the same 2 vCPU in the trial quota and has
# 2 vCPU and 8 GiB for itself.
redis_machine_type = "e2-standard-2"

# The whole e2-small VM, Redis included, used about 0.5 GiB of memory in
# the capacity run cf8cd38-balf2-hpa-capacity-u500-r1. 3 GiB leaves 5 GiB
# for the system and an append-only file rewrite.
redis_maxmemory_mb = 3072
