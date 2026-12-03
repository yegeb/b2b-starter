# Temporary Locust generator (P5). It exists only while an evaluation
# session sets enable_locust. See locust.md.

variable "enable_locust" {
  description = "Create the temporary load generator for this evaluation session."
  type        = bool
  default     = false
}

locals {
  locust_name = "b2b-locust"
}

# The generator's own identity. It only reads the cluster: run_load.py gets
# the credentials through the DNS endpoint and reads the nodes, the HPA, the
# Deployments, the pending pods and the pod metrics (scaling mode preflight
# and --sample-cluster). It has no other role, so no secret and no bucket.
resource "google_service_account" "locust" {
  count        = var.enable_locust ? 1 : 0
  account_id   = local.locust_name
  display_name = "Locust generator (P5)"
  description  = "Session load generator. Read-only access to the GKE cluster."
}

resource "google_project_iam_member" "locust_cluster_viewer" {
  count   = var.enable_locust ? 1 : 0
  project = local.p.project_id
  role    = "roles/container.viewer"
  member  = "serviceAccount:${google_service_account.locust[0].email}"
}

resource "google_compute_instance" "locust" {
  count        = var.enable_locust ? 1 : 0
  name         = local.locust_name
  machine_type = "e2-standard-2"
  zone         = local.p.zone

  # The persistent firewall permits TCP 22 from IAP for this tag.
  tags = ["b2b-ssh-iap"]

  boot_disk {
    auto_delete = true
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 10
      type  = "pd-standard"
    }
  }

  # No access_config: no external IP. Egress goes through the session NAT.
  network_interface {
    subnetwork = local.p.subnetwork_id
  }

  # IAM limits the access. The scope only lets the roles apply.
  service_account {
    email  = google_service_account.locust[0].email
    scopes = ["cloud-platform"]
  }

  metadata = {
    enable-oslogin          = "TRUE"
    enable-guest-attributes = "TRUE"
    block-project-ssh-keys  = "TRUE"
    # Installs the system packages, so operators need no sudo.
    startup-script = file("${path.module}/templates/locust-startup.sh")
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  labels = {
    project = "b2b-starter"
    scope   = "session"
    role    = "locust"
  }

  depends_on = [
    google_compute_router_nat.nat,
    google_project_iam_member.locust_cluster_viewer,
  ]
}

output "locust_ssh" {
  description = "Command that opens an SSH session on the Locust VM through IAP, when it exists."
  value       = var.enable_locust ? "gcloud compute ssh ${local.locust_name} --tunnel-through-iap --zone ${local.p.zone} --project ${local.p.project_id}" : null
}
