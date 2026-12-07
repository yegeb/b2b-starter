# Trial-maximum sizing of the session root (#69). Use it only for a
# measurement session: B2B_SIZING=trial-max infra/scripts/session-recreate.sh
# adds this file to the plan. See "Sizing profiles" in infra/README.md.
#
# Five t2d-standard-4 nodes are 20 vCPU at the peak (#309). With the
# PostgreSQL VM of the persistent profile, the Redis VM (2) and the Locust VM
# (2), the project uses at most the 32 vCPU of CPUS_ALL_REGIONS, the CPU
# quota of the trial. In the 500-user step of
# cf8cd38-balf2-hpa-capacity-u500-r1 six nodes ran at 59 to 67 % while the
# 4-vCPU PostgreSQL VM ran at 95 %, so the sixth node's 4 vCPU go to the
# database.
#
# t2d-standard-4 (#294): the vCPU and memory of e2-standard-4, but one
# physical AMD Milan core for each vCPU on every node. E2 places each VM on
# any CPU platform: in the balanced runs of 6 December the API needed 107 to
# 121 ms of CPU per request on an AMD Rome node and 124 to 150 ms on the
# Intel Broadwell nodes, so equal shares of the requests left the nodes
# between 77 % and 103 % busy. It uses the T2D quota of 24 vCPU.
node_machine_type = "t2d-standard-4"
max_node_count    = 5

# The Locust VM keeps two connections to the Gateway address for each user:
# 1,500 users need about 3,000 ports to that address. 4096 ports on each of
# the eight VMs at the peak use 32,768 of the 64,512 ports of the one NAT
# address. A 30 s TIME_WAIT frees the ports of closed connections sooner.
nat_min_ports_per_vm          = 4096
nat_tcp_time_wait_timeout_sec = 30
