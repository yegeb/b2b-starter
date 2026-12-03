variable "enable_locust" {
  description = "Create the temporary load generator for this evaluation session."
  type        = bool
  default     = false
}

resource "google_compute_instance" "locust" {
  count        = var.enable_locust ? 1 : 0
  name         = "b2b-locust"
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

  network_interface {
    subnetwork = local.p.subnetwork_id
  }

  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  labels = {
    project = "b2b-starter"
    scope   = "session"
  }

  depends_on = [google_compute_router_nat.nat]
}
