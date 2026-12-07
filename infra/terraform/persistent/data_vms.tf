# PostgreSQL and Redis VMs (G4). Both are persistent: the session teardown
# stops them and the recreate starts them. Neither has an external address.
# Each startup script mounts the data disk, installs the service on first
# boot, applies the versioned configuration on each boot and sets the guest
# attribute b2b/ready when the service accepts connections.

resource "google_compute_disk" "postgres_data" {
  name   = "b2b-postgres-data"
  zone   = var.zone
  type   = "pd-balanced"
  size   = var.postgres_data_disk_gb
  labels = merge(var.labels, { role = "postgres" })

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_compute_disk" "redis_data" {
  name   = "b2b-redis-data"
  zone   = var.zone
  type   = "pd-balanced"
  size   = var.redis_data_disk_gb
  labels = merge(var.labels, { role = "redis" })

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_compute_instance" "postgres" {
  name         = "b2b-postgres"
  zone         = var.zone
  machine_type = var.postgres_machine_type
  tags         = ["b2b-postgres", "b2b-ssh-iap"]
  labels       = merge(var.labels, { role = "postgres" })

  allow_stopping_for_update = true

  boot_disk {
    auto_delete = true
    initialize_params {
      image = var.vm_image
      size  = var.boot_disk_gb
      type  = "pd-standard"
    }
  }

  attached_disk {
    source      = google_compute_disk.postgres_data.id
    device_name = "b2b-data"
  }

  network_interface {
    subnetwork = google_compute_subnetwork.main.id
    network_ip = google_compute_address.postgres.address
    # No access_config block: no external address. Egress uses Cloud NAT.
  }

  service_account {
    email  = google_service_account.this["postgres"].email
    scopes = ["cloud-platform"]
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  metadata = {
    enable-oslogin          = "TRUE"
    enable-guest-attributes = "TRUE"
    block-project-ssh-keys  = "TRUE"
    startup-script = templatefile("${path.module}/templates/postgres-startup.sh.tftpl", {
      pods_cidr            = var.pods_cidr
      max_connections      = var.postgres_max_connections
      shared_buffers       = var.postgres_shared_buffers
      effective_cache_size = var.postgres_effective_cache_size
    })
  }

  # The teardown stops the VM outside Terraform. Do not start it on apply.
  lifecycle {
    ignore_changes = [desired_status]
  }

  depends_on = [google_secret_manager_secret_iam_member.grants]
}

resource "google_compute_instance" "redis" {
  name         = "b2b-redis"
  zone         = var.zone
  machine_type = var.redis_machine_type
  tags         = ["b2b-redis", "b2b-ssh-iap"]
  labels       = merge(var.labels, { role = "redis" })

  allow_stopping_for_update = true

  boot_disk {
    auto_delete = true
    initialize_params {
      image = var.vm_image
      size  = var.boot_disk_gb
      type  = "pd-standard"
    }
  }

  attached_disk {
    source      = google_compute_disk.redis_data.id
    device_name = "b2b-data"
  }

  network_interface {
    subnetwork = google_compute_subnetwork.main.id
    network_ip = google_compute_address.redis.address
  }

  service_account {
    email  = google_service_account.this["redis"].email
    scopes = ["cloud-platform"]
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  metadata = {
    enable-oslogin          = "TRUE"
    enable-guest-attributes = "TRUE"
    block-project-ssh-keys  = "TRUE"
    startup-script = templatefile("${path.module}/templates/redis-startup.sh.tftpl", {
      maxmemory_mb       = var.redis_maxmemory_mb
      cache_maxmemory_mb = var.redis_cache_maxmemory_mb
      cache_port         = local.redis_cache_port
    })
  }

  lifecycle {
    ignore_changes = [desired_status]
  }

  depends_on = [google_secret_manager_secret_iam_member.grants]
}
