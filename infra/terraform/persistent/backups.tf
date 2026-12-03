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
