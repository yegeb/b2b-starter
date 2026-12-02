output "cluster_name" {
  value = google_container_cluster.main.name
}

output "cluster_location" {
  value = google_container_cluster.main.location
}

output "get_credentials" {
  description = "Command that writes the kubectl credentials of the cluster."
  value       = "gcloud container clusters get-credentials ${google_container_cluster.main.name} --zone ${google_container_cluster.main.location} --project ${local.p.project_id} --dns-endpoint"
}

output "nat_router" {
  value = google_compute_router.nat.name
}
