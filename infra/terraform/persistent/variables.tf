variable "project_id" {
  description = "Google Cloud project ID."
  type        = string
  default     = "b2b-starter-48a"
}

variable "region" {
  description = "Region of the subnet, buckets, topics, registry and secrets."
  type        = string
  default     = "us-central1"
}

variable "zone" {
  description = "Zone of the data VMs. The session root puts the cluster in the same zone."
  type        = string
  default     = "us-central1-a"
}

variable "subnet_cidr" {
  description = "Primary range of the subnet: GKE nodes, data VMs and the Locust VM."
  type        = string
  default     = "10.10.0.0/24"
}

variable "pods_cidr" {
  description = "Secondary range of the GKE pods. The data firewall rules and pg_hba.conf allow it."
  type        = string
  default     = "10.20.0.0/20"
}

variable "services_cidr" {
  description = "Secondary range of the GKE Services."
  type        = string
  default     = "10.30.0.0/22"
}

variable "postgres_ip" {
  description = "Reserved internal address of the PostgreSQL VM. The server certificate names it."
  type        = string
  default     = "10.10.0.10"
}

variable "redis_ip" {
  description = "Reserved internal address of the Redis VM."
  type        = string
  default     = "10.10.0.11"
}

variable "postgres_machine_type" {
  description = "Machine type of the PostgreSQL VM (PDF section 3.1). The trial-max sizing profile sets c2d-standard-4 (#69, #309): 4 vCPU and 16 GB as e2-standard-4, on a newer AMD core."
  type        = string
  default     = "e2-medium"

  validation {
    condition     = contains(["e2-medium", "e2-standard-4", "c2d-standard-4"], var.postgres_machine_type)
    error_message = "The PostgreSQL VM is e2-medium, or e2-standard-4 or c2d-standard-4 in the trial-max profile. Another type changes the vCPU budget of the trial quota (infra/README.md, \"Sizing profiles\")."
  }
}

variable "postgres_max_connections" {
  description = "PostgreSQL max_connections. It must hold the pool (DATABASE_POOL_MAX of the sizing profile) of every API and worker process at the HPA maximum and the migration Job; test-manifests.sh checks it (#238)."
  type        = number
  default     = 150
}

variable "postgres_shared_buffers" {
  description = "PostgreSQL shared_buffers, about a quarter of the VM memory: 1GB of the 4 GB e2-medium."
  type        = string
  default     = "1GB"
}

variable "postgres_effective_cache_size" {
  description = "PostgreSQL effective_cache_size, about half to three quarters of the VM memory."
  type        = string
  default     = "2GB"
}

variable "redis_machine_type" {
  description = "Machine type of the Redis VM (PDF section 3.1). The trial-max sizing profile sets e2-standard-2 (#309)."
  type        = string
  default     = "e2-small"

  # Both types count 2 vCPU in the trial quota. e2-small reserves 0.5 vCPU
  # and bursts above it only on its credits. e2-standard-2 has its 2 vCPU
  # for itself (infra/README.md, "Sizing profiles").
  validation {
    condition     = contains(["e2-small", "e2-standard-2"], var.redis_machine_type)
    error_message = "The Redis VM is e2-small, or e2-standard-2 in the trial-max profile. Another type changes the vCPU budget of the trial quota (infra/README.md, \"Sizing profiles\")."
  }
}

# 40 GiB since 9 December 2026 (#346): the load runs had filled the 30 GiB disk
# (27 GB of data, 15 GB of it workflow executions) and PostgreSQL stopped on a
# failed WAL write. A disk only grows: a smaller value would replace it, which
# prevent_destroy refuses. The four VM disks now use the 70 GiB allowance.
variable "postgres_data_disk_gb" {
  description = "Size of the PostgreSQL data disk in GiB."
  type        = number
  default     = 40
}

variable "redis_data_disk_gb" {
  description = "Size of the Redis data disk in GiB."
  type        = number
  default     = 10
}

variable "boot_disk_gb" {
  description = "Size of each data VM boot disk in GiB. Boot and data disks of both VMs must fit 70 GiB (07-foundation.md)."
  type        = number
  default     = 10
}

variable "backup_interval_hours" {
  description = "Hours between two scheduled snapshots of each data disk (G5). It bounds the data-loss window of a restore."
  type        = number
  default     = 4
}

variable "backup_retention_days" {
  description = "Days that a scheduled snapshot of a data disk stays (G5)."
  type        = number
  default     = 3
}

variable "vm_image" {
  description = "Boot image of the data VMs."
  type        = string
  default     = "debian-cloud/debian-12"
}

variable "redis_maxmemory_mb" {
  description = "Redis maxmemory in MiB. The e2-small VM has 2 GiB."
  type        = number
  default     = 1024
}

variable "redis_cache_maxmemory_mb" {
  description = "maxmemory in MiB of the cache Redis server on the Redis VM (#305). It runs next to the main Redis, so the two limits and the operating system must fit in the 2 GiB of the e2-small VM."
  type        = number
  default     = 256

  validation {
    condition     = var.redis_cache_maxmemory_mb >= 16 && var.redis_cache_maxmemory_mb + var.redis_maxmemory_mb <= 1536
    error_message = "The cache needs at least 16 MiB, and the main Redis and the cache together at most 1536 MiB of the 2 GiB VM."
  }
}

variable "redis_memory_alert_percent" {
  description = "Alert when the shared Redis uses more than this percentage of its maxmemory for five minutes (#338). See monitoring.tf."
  type        = number
  default     = 50

  validation {
    condition     = var.redis_memory_alert_percent > 0 && var.redis_memory_alert_percent < 100
    error_message = "The memory alert needs a percentage between 0 and 100."
  }
}

variable "redis_event_queue_alert_jobs" {
  description = "Alert when more than this many event bus jobs stay queued in the shared Redis for five minutes (#338). See monitoring.tf."
  type        = number
  default     = 25000

  validation {
    condition     = var.redis_event_queue_alert_jobs > 0
    error_message = "The event queue alert needs a positive number of jobs."
  }
}

variable "alert_notification_channels" {
  description = "IDs of Cloud Monitoring notification channels (projects/<project>/notificationChannels/<id>) of the alert policies. Empty: the incidents appear only in the Cloud Monitoring console."
  type        = list(string)
  default     = []
}

variable "kubernetes_namespace" {
  description = "Namespace of the workload Kubernetes service accounts."
  type        = string
  default     = "b2b"
}

variable "workload_identity_bindings" {
  description = "Bind the Kubernetes service accounts to their Google service accounts. The workload identity pool exists only after the first GKE cluster, so the first apply sets false."
  type        = bool
  default     = true
}

variable "files_bucket_cors_origins" {
  description = "Admin origins that may PUT to the files bucket with a signed URL (06-images.md, I5). The default is the one public origin of K4. The edge root domain variable names the same host."
  type        = list(string)
  default     = ["https://b2b-starter-48a.site"]
}

variable "labels" {
  description = "Labels on every labeled resource."
  type        = map(string)
  default = {
    project = "b2b-starter"
    scope   = "persistent"
  }
}
