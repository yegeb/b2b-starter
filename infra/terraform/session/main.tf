# Session root (K2, G6). Everything here is deleted at the end of each cloud
# session by infra/scripts/session-teardown.sh and created again by
# infra/scripts/session-recreate.sh. Persistent resources are read from the
# persistent root state and never changed here.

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
    prefix = "session"
  }
}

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
  region  = local.p.region
  zone    = local.p.zone
}

# Cloud Router and Cloud NAT: egress for the private nodes, the data VMs and
# the Locust VM (P5).
resource "google_compute_router" "nat" {
  name    = "b2b-router"
  region  = local.p.region
  network = local.p.network_id
}

resource "google_compute_router_nat" "nat" {
  name   = "b2b-nat"
  router = google_compute_router.nat.name
  region = local.p.region

  # One automatically allocated address (PDF section 3.2).
  nat_ip_allocate_option = "AUTO_ONLY"

  # Ports for each VM to one destination address and port. The default, 64,
  # is too few for the Locust VM (P5): each user keeps a connection to the
  # storefront host and one to the API host, and both resolve to the one
  # Gateway address, so 100 users need about 200. A closed connection holds
  # its port for the TIME_WAIT. One address has 64,512 ports: enough for
  # 1024 on each of the four nodes, the two data VMs and the generator, and
  # for the 4096 of the trial-max profile on its nine VMs (#69).
  min_ports_per_vm          = var.nat_min_ports_per_vm
  tcp_time_wait_timeout_sec = var.nat_tcp_time_wait_timeout_sec

  source_subnetwork_ip_ranges_to_nat = "LIST_OF_SUBNETWORKS"
  subnetwork {
    name                    = local.p.subnetwork_id
    source_ip_ranges_to_nat = ["ALL_IP_RANGES"]
  }

  log_config {
    enable = false
    filter = "ERRORS_ONLY"
  }
}

# One zonal Standard cluster in the zone of the data VMs (PDF section 3.1).
resource "google_container_cluster" "main" {
  name     = "b2b-gke"
  location = local.p.zone

  network    = local.p.network_id
  subnetwork = local.p.subnetwork_id

  # No default node pool: GKE 1.36.4-gke.1469000 and later create none when
  # initial_node_count and node_config are omitted. The node pool below is
  # the only pool.

  deletion_protection = false

  release_channel {
    channel = "REGULAR"
  }

  networking_mode = "VPC_NATIVE"
  ip_allocation_policy {
    cluster_secondary_range_name  = local.p.pods_range_name
    services_secondary_range_name = local.p.services_range_name
  }

  # Dataplane V2 enforces Kubernetes NetworkPolicy (K3).
  datapath_provider = "ADVANCED_DATAPATH"

  # Nodes have no external address. The control plane has no public IP
  # endpoint: its IP endpoint is private, and only the nodes and the VPC
  # reach it. Operators use the DNS-based endpoint, which accepts only
  # requests with a Google identity that has IAM permission on the cluster
  # (`gcloud container clusters get-credentials --dns-endpoint`).
  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = true
  }

  control_plane_endpoints_config {
    dns_endpoint_config {
      allow_external_traffic = true
    }
  }

  # No source address may use the IP endpoint, Google Cloud public ranges
  # included. Nodes reach the private endpoint without an entry.
  master_authorized_networks_config {
    gcp_public_cidrs_access_enabled = false
  }

  workload_identity_config {
    workload_pool = "${local.p.project_id}.svc.id.goog"
  }

  gateway_api_config {
    channel = "CHANNEL_STANDARD"
  }

  secret_manager_config {
    enabled = true
  }

  addons_config {
    http_load_balancing {
      disabled = false
    }
    horizontal_pod_autoscaling {
      disabled = false
    }
    # No workload uses Filestore. Its node agent would take node capacity.
    gcp_filestore_csi_driver_config {
      enabled = false
    }
  }

  # Consolidate after a scale-out (#211). With the default BALANCED profile
  # the scheduler places a restarted pod, such as the worker after a release,
  # on the least allocated node, which is a near-empty second node after an
  # HPA scale-out, and the cluster autoscaler then kept that node for up to
  # an hour. OPTIMIZE_UTILIZATION schedules on the most allocated node that
  # fits and removes unneeded nodes sooner. Node auto-provisioning stays off:
  # the node pool below is the only pool, with its K2 bounds.
  cluster_autoscaling {
    autoscaling_profile = "OPTIMIZE_UTILIZATION"
  }

  # System and workload logs only. No managed Prometheus collection
  # (PDF section 3.4: bounded log and metric volume).
  logging_config {
    enable_components = ["SYSTEM_COMPONENTS", "WORKLOADS"]
  }

  monitoring_config {
    enable_components = ["SYSTEM_COMPONENTS"]
    managed_prometheus {
      enabled = false
    }
  }

  resource_labels = {
    project = "b2b-starter"
    scope   = "session"
  }

  depends_on = [google_compute_router_nat.nat]
}

resource "google_container_node_pool" "main" {
  name     = "b2b-pool"
  cluster  = google_container_cluster.main.id
  location = local.p.zone

  initial_node_count = var.initial_node_count

  # One node for normal use. At most four for the HPA peak of eight API pods
  # (#69); the PDF section 3.1 estimate plans two. The trial-max profile
  # (sizing/trial-max.tfvars) has six t2d-standard-4 nodes. For its
  # measurements it keeps all six (fixed_node_pool): its cap uses the whole
  # vCPU quota, so it has no room for a new node while the autoscaler drains
  # an old one (#341). Without fixed_node_pool it rests on fewer nodes.
  autoscaling {
    min_node_count = var.fixed_node_pool ? var.max_node_count : 1
    max_node_count = var.max_node_count
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }

  # A surge upgrade adds one node before it removes an old one. A fixed pool
  # at its cap (#341) has no quota for that node, so GKE replaces its nodes
  # one at a time without a surge node.
  upgrade_settings {
    strategy        = "SURGE"
    max_surge       = var.fixed_node_pool ? 0 : 1
    max_unavailable = var.fixed_node_pool ? 1 : 0
  }

  node_config {
    machine_type    = var.node_machine_type
    disk_type       = "pd-balanced"
    disk_size_gb    = var.node_disk_gb
    image_type      = "COS_CONTAINERD"
    service_account = local.p.gke_node_service_account
    oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]

    workload_metadata_config {
      mode = "GKE_METADATA"
    }

    shielded_instance_config {
      enable_secure_boot          = true
      enable_integrity_monitoring = true
    }

    labels = {
      project = "b2b-starter"
      scope   = "session"
    }

    resource_labels = {
      project = "b2b-starter"
      scope   = "session"
    }
  }

  lifecycle {
    ignore_changes = [initial_node_count]
  }
}
