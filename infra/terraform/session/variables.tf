variable "node_machine_type" {
  description = "Machine type of the GKE nodes (PDF section 3.1). The trial-max sizing profile sets e2-standard-4 (#69)."
  type        = string
  default     = "e2-standard-2"

  # The vCPU budget of max_node_count and the capacity test of
  # test-manifests.sh know only these types. t2d-standard-4 has the vCPU and
  # memory of e2-standard-4, one physical core for each vCPU, and its own T2D
  # quota of 24 vCPU in us-central1 (#294).
  validation {
    condition     = contains(["e2-standard-2", "e2-standard-4", "t2d-standard-4"], var.node_machine_type)
    error_message = "The nodes are e2-standard-2, or e2-standard-4 or t2d-standard-4 in the trial-max profile. Another type needs its vCPU and allocatable CPU in the budget checks first (#69)."
  }
}

variable "node_disk_gb" {
  description = "Boot disk of each GKE node in GiB. The PDF estimate needs 50 GiB, not the 100 GiB default."
  type        = number
  default     = 50
}

variable "initial_node_count" {
  description = "Nodes when the pool is created."
  type        = number
  default     = 1
}

variable "fixed_node_pool" {
  description = "Keep max_node_count nodes at all times: the cluster autoscaler minimum is the cap (#341). The trial-max measurement layout sets it; B2B_FIXED_NODE_POOL=0 infra/scripts/session-recreate.sh turns it off."
  type        = bool
  default     = false

  # The cluster autoscaler does not count a node that it drains toward the
  # cap, and that VM keeps its vCPU until GKE deletes it. When the cap uses
  # the whole quota, a scale-up during a drain fails with "GCE quota
  # exceeded", and the node pool then waits in a backoff of 20 to 30 minutes
  # (#341). A fixed pool never removes a node, so no drain holds quota.
  # test-manifests.sh requires it for a profile whose cap leaves less than
  # one node of quota free.
}

variable "max_node_count" {
  description = "Upper bound of the cluster autoscaler. PDF section 3.1 plans two nodes; the P2 runs of 5 December 2026 need four for the HPA maximum of eight API pods, and the trial-max profile uses six e2-standard-4 nodes (#69)."
  type        = number
  default     = 4

  # The trial project may run 32 vCPU (CPUS_ALL_REGIONS). The PostgreSQL VM
  # (at most 4), the Redis VM (2) and the Locust VM (2) leave 24 for the
  # nodes at the cap (infra/README.md, "Sizing profiles"). An unknown machine
  # type counts as 25 vCPU for each node, so it never passes.
  validation {
    condition     = var.max_node_count >= 1 && var.max_node_count * lookup({ "e2-standard-2" = 2, "e2-standard-4" = 4, "t2d-standard-4" = 4 }, var.node_machine_type, 25) <= 24
    error_message = "The node pool may use at most 24 vCPU at its cap, on e2-standard-2, e2-standard-4 or t2d-standard-4 nodes (#69)."
  }
}

variable "nat_min_ports_per_vm" {
  description = "Cloud NAT ports of each VM for one destination address and port. The trial-max profile needs more for the Locust VM (#69)."
  type        = number
  default     = 1024
}

variable "nat_tcp_time_wait_timeout_sec" {
  description = "Seconds that Cloud NAT keeps the port of a closed TCP connection."
  type        = number
  default     = 120
}
