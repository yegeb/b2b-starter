variable "node_machine_type" {
  description = "Machine type of the GKE nodes (PDF section 3.1)."
  type        = string
  default     = "e2-standard-2"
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

variable "max_node_count" {
  description = "Upper bound of the cluster autoscaler. PDF section 3.1 plans two nodes; the P2 runs of 5 December 2026 need four for the HPA maximum of eight API pods (#69)."
  type        = number
  default     = 4

  validation {
    condition     = var.max_node_count >= 1 && var.max_node_count <= 4
    error_message = "The node pool may grow to at most four nodes (#69)."
  }
}
