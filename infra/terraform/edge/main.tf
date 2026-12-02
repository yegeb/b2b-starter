# Edge root (K4): the public entry point resources that outlive a session.
# The reserved global address keeps the DNS A record valid between sessions,
# and the DNS authorization lets Certificate Manager issue and renew the
# Google-managed certificate without a load balancer. The GKE Gateway of each
# session references both by name. The root has its own state prefix, so a
# plan of the persistent root from another branch cannot remove them.

terraform {
  required_version = ">= 1.14.0, < 2.0.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }

  backend "gcs" {
    bucket = "b2b-starter-48a-tfstate"
    prefix = "edge"
  }
}

provider "google" {
  project = var.project_id
}

# One global external address for the gke-l7-global-external-managed Gateway.
# Unattached between sessions, it bills about USD 0.01 per hour.
resource "google_compute_global_address" "gateway" {
  name         = "b2b-gateway"
  address_type = "EXTERNAL"
  ip_version   = "IPV4"
  description  = "Public entry point of ${var.domain} (K4)."
  labels       = var.labels
}

# DNS authorization of the domain. Its CNAME record proves domain control to
# Certificate Manager, independently of the address.
resource "google_certificate_manager_dns_authorization" "domain" {
  name        = "b2b-starter-48a-site"
  domain      = var.domain
  description = "Google-managed certificate of ${var.domain} (K4)."
  labels      = var.labels
}
