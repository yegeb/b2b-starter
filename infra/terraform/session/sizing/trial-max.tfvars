# Trial-maximum sizing of the session root (#69). Use it only for a
# measurement session: B2B_SIZING=trial-max infra/scripts/session-recreate.sh
# adds this file to the plan. See "Sizing profiles" in infra/README.md.
#
# Six t2d-standard-4 nodes are 24 vCPU at the peak. With the PostgreSQL VM of
# the persistent profile (4), the Redis VM (2) and the Locust VM (2), the
# project uses 32 vCPU, the CPUS_ALL_REGIONS quota of the trial.
#
# t2d-standard-4 (#294): the vCPU and memory of e2-standard-4, but one
# physical AMD Milan core for each vCPU on every node. E2 places each VM on
# any CPU platform: in the balanced runs of 6 December the API needed 107 to
# 121 ms of CPU per request on an AMD Rome node and 124 to 150 ms on the
# Intel Broadwell nodes, so equal shares of the requests left the nodes
# between 77 % and 103 % busy. It uses the T2D quota of 24 vCPU.
node_machine_type = "t2d-standard-4"
max_node_count    = 6

# Measurement layout: the six nodes stay up (#341). At the cap the project
# has no vCPU left, and the cluster autoscaler does not count a node that it
# drains: in the overload runs of 8 December it removed nodes after a run,
# asked for new ones when the next load started, and the new VM failed with
# "GCE quota exceeded" while the old VMs still ran. The node pool then waited
# in a backoff of 20 and 30 minutes, and 5 and 9 API pods stayed pending. A
# node that is never removed never holds quota for a new one.
#
# Six resting nodes cost about USD 20 a day more than the two-node rest.
# After the measurements, return to the resting layout (minimum one node,
# the autoscaler removes the unused nodes) with one command:
#   B2B_SIZING=trial-max B2B_FIXED_NODE_POOL=0 B2B_ENABLE_LOCUST=1 B2B_SKIP_RELEASE=1 infra/scripts/session-recreate.sh
# Run no load test in the resting layout: a scale-up during a drain can
# exceed the quota again.
fixed_node_pool = true

# The Locust VM keeps two connections to the Gateway address for each user:
# 1,500 users need about 3,000 ports to that address. 4096 ports on each of
# the nine VMs at the peak use 36,864 of the 64,512 ports of the one NAT
# address. A 30 s TIME_WAIT frees the ports of closed connections sooner.
nat_min_ports_per_vm          = 4096
nat_tcp_time_wait_timeout_sec = 30
