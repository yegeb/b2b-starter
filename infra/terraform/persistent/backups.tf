# Scheduled backups of the data disks (G5). The schedule snapshots the
# PostgreSQL and Redis data disks every few hours, also while the session
# teardown keeps the VMs stopped. A snapshot of a running disk is crash
# consistent: PostgreSQL replays its write-ahead log on the same disk, and
# Redis loads its append-only file (appendfsync everysec, G4). The snapshots
# are regional, so a restore can use another zone of the region when the zone
# of the data VMs is lost. infra/scripts/backup-restore-check.sh restores them
# to isolated resources.

resource "google_compute_resource_policy" "data_snapshots" {
  name        = "b2b-data-snapshots"
  region      = var.region
  description = "Snapshots of the PostgreSQL and Redis data disks (G5)."

  snapshot_schedule_policy {
    schedule {
      hourly_schedule {
        hours_in_cycle = var.backup_interval_hours
        start_time     = "00:00"
      }
    }

    retention_policy {
      max_retention_days = var.backup_retention_days
      # Keep the snapshots when a data disk is lost or deleted: that is when
      # they are needed.
      on_source_disk_delete = "KEEP_AUTO_SNAPSHOTS"
    }

    snapshot_properties {
      storage_locations = [var.region]
      labels            = merge(var.labels, { purpose = "backup" })
    }
  }
}

# An attachment changes no VM and restarts no service.
resource "google_compute_disk_resource_policy_attachment" "data_snapshots" {
  for_each = {
    postgres = google_compute_disk.postgres_data.name
    redis    = google_compute_disk.redis_data.name
  }

  name = google_compute_resource_policy.data_snapshots.name
  disk = each.value
  zone = var.zone
}

# The temporary restore VM of backup-restore-check.sh carries this tag. It
# holds a full copy of the production data and installs packages from the
# internet, so it may reach only the internet through Cloud NAT: no private
# address, such as a GKE node, a data VM or the control plane. No ingress
# rule names the tag.
resource "google_compute_firewall" "restore_deny_private_egress" {
  name        = "b2b-deny-g5-restore-private-egress"
  network     = google_compute_network.vpc.id
  direction   = "EGRESS"
  priority    = 900
  description = "The G5 restore VM reaches no private address."

  destination_ranges = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]
  target_tags        = ["b2b-g5-restore"]

  deny {
    protocol = "all"
  }
}
