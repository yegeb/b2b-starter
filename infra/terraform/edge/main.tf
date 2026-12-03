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

# The project comes from the persistent root, as in the session root, so the
# edge resources cannot land in another project.
data "terraform_remote_state" "persistent" {
  backend = "gcs"
  config = {
    bucket = "b2b-starter-48a-tfstate"
    prefix = "persistent"
  }
}

locals {
  p = data.terraform_remote_state.persistent.outputs
}

provider "google" {
  project = local.p.project_id
}

# One global external address for the gke-l7-global-external-managed Gateway.
# Unattached between sessions, it bills about USD 0.01 per hour.
resource "google_compute_global_address" "gateway" {
  name         = "b2b-gateway"
  address_type = "EXTERNAL"
  ip_version   = "IPV4"
  description  = "Public entry point of ${var.domain} (K4)."
  labels       = var.labels

  # The registrar A record names this address. Destroying it breaks the domain.
  lifecycle {
    prevent_destroy = true
  }
}

# DNS authorization of the domain. Its CNAME record proves domain control to
# Certificate Manager, independently of the address.
resource "google_certificate_manager_dns_authorization" "domain" {
  name        = "b2b-starter-48a-site"
  domain      = var.domain
  description = "Google-managed certificate of ${var.domain} (K4)."
  labels      = var.labels

  # The registrar CNAME record names this authorization. Destroying it breaks the domain.
  lifecycle {
    prevent_destroy = true
  }
}

# Google-managed certificate of the domain, issued through the DNS
# authorization, and the certificate map that the Gateway names in its
# networking.gke.io/certmap annotation. Certificate Manager renews it without
# a load balancer, so it survives the session teardown.
resource "google_certificate_manager_certificate" "domain" {
  name        = "b2b-starter-48a-site"
  description = "Public certificate of ${var.domain} (K4)."
  labels      = var.labels

  managed {
    domains            = [var.domain]
    dns_authorizations = [google_certificate_manager_dns_authorization.domain.id]
  }

  # Certificate Manager needs a new issuance after a destroy.
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_certificate_manager_certificate_map" "gateway" {
  name        = "b2b-gateway"
  description = "Certificates of the K4 Gateway."
  labels      = var.labels

  # The Gateway names this map in its annotation.
  lifecycle {
    prevent_destroy = true
  }
}

# TLS policy of the Gateway's HTTPS proxy: TLS 1.2 or later with the MODERN
# profile. The Google default allows TLS 1.0. The GCPGatewayPolicy of
# gateway.yaml names it.
resource "google_compute_ssl_policy" "gateway" {
  name            = "b2b-gateway-tls"
  description     = "TLS 1.2 or later for ${var.domain} (K4)."
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"
}

resource "google_certificate_manager_certificate_map_entry" "domain" {
  name         = "b2b-starter-48a-site"
  map          = google_certificate_manager_certificate_map.gateway.name
  hostname     = var.domain
  certificates = [google_certificate_manager_certificate.domain.id]
  labels       = var.labels
}

# Google APIs through the private.googleapis.com range (#185). In b2b-vpc,
# every *.googleapis.com name resolves to 199.36.153.8/30, which Private
# Google Access serves without the internet. The network policies of the API
# and the worker then allow HTTPS to that range only, not to every public
# address. The nodes and the data VMs use the same range.
locals {
  private_google_access_ips = ["199.36.153.8", "199.36.153.9", "199.36.153.10", "199.36.153.11"]
}

resource "google_dns_managed_zone" "googleapis" {
  name        = "googleapis-private"
  dns_name    = "googleapis.com."
  description = "Google APIs through private.googleapis.com for b2b-vpc (#185)."
  visibility  = "private"
  labels      = var.labels

  private_visibility_config {
    networks {
      network_url = local.p.network_id
    }
  }
}

resource "google_dns_record_set" "private_googleapis" {
  managed_zone = google_dns_managed_zone.googleapis.name
  name         = "private.googleapis.com."
  type         = "A"
  ttl          = 300
  rrdatas      = local.private_google_access_ips
}

resource "google_dns_record_set" "googleapis_wildcard" {
  managed_zone = google_dns_managed_zone.googleapis.name
  name         = "*.googleapis.com."
  type         = "CNAME"
  ttl          = 300
  rrdatas      = ["private.googleapis.com."]
}
