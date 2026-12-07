# Handoff to the session root and to 08 (K1, K3, K4). No output holds a
# secret value.

output "project_id" {
  value = var.project_id
}

output "region" {
  value = var.region
}

output "zone" {
  value = var.zone
}

output "network" {
  value = google_compute_network.vpc.name
}

output "network_id" {
  value = google_compute_network.vpc.id
}

output "subnetwork" {
  value = google_compute_subnetwork.main.name
}

output "subnetwork_id" {
  value = google_compute_subnetwork.main.id
}

output "pods_range_name" {
  value = "pods"
}

output "services_range_name" {
  value = "services"
}

output "gke_node_service_account" {
  value = google_service_account.this["gke-node"].email
}

output "service_accounts" {
  description = "Google service account e-mail of each actor."
  value       = { for k, v in google_service_account.this : k => v.email }
}

output "kubernetes_service_accounts" {
  description = "Kubernetes service account -> Google service account annotation (iam.gke.io/gcp-service-account)."
  value = {
    for ksa, actor in { api = "api", worker = "worker", migration = "migration", storefront = "storefront" } :
    "${var.kubernetes_namespace}/${ksa}" => google_service_account.this[actor].email
  }
}

output "bucket_env" {
  description = "Application environment variable -> bucket name."
  value = {
    CLOUD_STORAGE_ORIGINALS_BUCKET       = google_storage_bucket.app["originals"].name
    CLOUD_STORAGE_CATALOG_BUCKET         = google_storage_bucket.app["catalog"].name
    CLOUD_STORAGE_FILES_BUCKET           = google_storage_bucket.app["files"].name
    CLOUD_STORAGE_IMAGE_RESULTS_BUCKET   = google_storage_bucket.app["image-results"].name
    CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET = google_storage_bucket.app["quote-documents"].name
    CLOUD_STORAGE_NOTIFICATIONS_BUCKET   = google_storage_bucket.app["notifications"].name
  }
}

output "pubsub_env" {
  description = "Application environment variable -> Pub/Sub value."
  value = {
    PUBSUB_PROJECT_ID            = var.project_id
    PUBSUB_TOPIC_NOTIFICATIONS   = google_pubsub_topic.app["notifications"].name
    PUBSUB_TOPIC_QUOTE_DOCUMENTS = google_pubsub_topic.app["quote-documents"].name
  }
}

output "registry" {
  description = "Docker repository path for release images."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}"
}

output "secret_names" {
  description = "Secret Manager secret IDs. infra/scripts/seed-secrets.sh adds their versions."
  value       = sort(keys(google_secret_manager_secret.app))
}

output "postgres_host" {
  value = google_compute_address.postgres.address
}

output "redis_host" {
  value = google_compute_address.redis.address
}

output "data_vms" {
  value = [google_compute_instance.postgres.name, google_compute_instance.redis.name]
}

output "data_snapshot_policy" {
  description = "Snapshot schedule of the data disks (G5)."
  value       = google_compute_resource_policy.data_snapshots.name
}

output "backup_interval_hours" {
  description = "Hours between two scheduled snapshots. session-teardown.sh derives the maximum backup age from it (G5)."
  value       = var.backup_interval_hours
}

output "vm_image" {
  description = "Boot image of the data VMs, as <project>/<image family or image>. backup-restore-check.sh boots the restore VM from it (G5)."
  value       = var.vm_image
}
