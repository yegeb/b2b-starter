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
  description = "Upper bound of the cluster autoscaler (PDF section 3.1: at most two)."
  type        = number
  default     = 2

  validation {
    condition     = var.max_node_count >= 1 && var.max_node_count <= 2
    error_message = "The PDF budget allows at most two nodes."
  }
}
