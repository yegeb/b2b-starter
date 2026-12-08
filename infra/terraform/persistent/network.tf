# VPC, subnet and firewall rules (G2). Cloud Router and Cloud NAT are session
# resources: see ../session/network.tf.

resource "google_compute_network" "vpc" {
  name                    = "b2b-vpc"
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"
}

resource "google_compute_subnetwork" "main" {
  name                     = "b2b-${var.region}"
  region                   = var.region
  network                  = google_compute_network.vpc.id
  ip_cidr_range            = var.subnet_cidr
  private_ip_google_access = true

  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = var.pods_cidr
  }

  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = var.services_cidr
  }

  # No VPC Flow Logs (PDF section 3.4).
}

# Fixed internal addresses for the data VMs. Internal addresses have no charge.
resource "google_compute_address" "postgres" {
  name         = "b2b-postgres-internal"
  region       = var.region
  subnetwork   = google_compute_subnetwork.main.id
  address_type = "INTERNAL"
  address      = var.postgres_ip
}

resource "google_compute_address" "redis" {
  name         = "b2b-redis-internal"
  region       = var.region
  subnetwork   = google_compute_subnetwork.main.id
  address_type = "INTERNAL"
  address      = var.redis_ip
}

# GKE pods are the only clients of the data services. With VPC-native
# networking, the packet source is the pod address, so the rules allow only
# the pods range. Node addresses, the data VMs and the Locust VM stay denied.
resource "google_compute_firewall" "postgres_from_pods" {
  name        = "b2b-allow-postgres-from-pods"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  priority    = 1000
  description = "PostgreSQL from the GKE pods range only."

  source_ranges = [var.pods_cidr]
  target_tags   = ["b2b-postgres"]

  allow {
    protocol = "tcp"
    ports    = ["5432"]
  }
}

# Port of the cache Redis server on the Redis VM (#305). The backend config map
# (infra/kubernetes/config.yaml, CACHE_REDIS_PORT) and the network policies
# (infra/kubernetes/network-policies.yaml) name the same port.
locals {
  redis_cache_port = 6380
}

resource "google_compute_firewall" "redis_from_pods" {
  name        = "b2b-allow-redis-from-pods"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  priority    = 1000
  description = "Redis and the cache Redis from the GKE pods range only."

  source_ranges = [var.pods_cidr]
  target_tags   = ["b2b-redis"]

  allow {
    protocol = "tcp"
    ports    = ["6379", tostring(local.redis_cache_port)]
  }
}

# SSH only through IAP TCP forwarding (P5 and data VM administration).
resource "google_compute_firewall" "ssh_from_iap" {
  name        = "b2b-allow-ssh-from-iap"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  priority    = 1000
  description = "SSH from the IAP TCP forwarding range only."

  source_ranges = ["35.235.240.0/20"]
  target_tags   = ["b2b-ssh-iap"]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}
