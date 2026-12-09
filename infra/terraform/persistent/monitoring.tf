# Alerts on the shared Redis (#338).
#
# The shared Redis holds sessions, events, workflows and locks with a fixed
# maxmemory and noeviction: when it is full, it refuses those writes and the
# API answers HTTP 500. A backlog of the event bus queue fills it. In the
# final ceiling run the queue grew to 925,000 jobs and filled 1 GiB after
# 30 minutes. Healthy runs stay below about 2,700 queued jobs and 12 MiB.
#
# A timer on the Redis VM writes both values once a minute: see
# templates/redis-startup.sh.tftpl (b2b-redis-metrics). Each policy opens an
# incident in Cloud Monitoring when its value stays above the threshold for
# five minutes, and notifies the channels of
# var.alert_notification_channels. Runbook: infra/README.md, "Shared Redis
# alerts".

locals {
  redis_metric_prefix = "custom.googleapis.com/b2b/redis"
}

resource "google_monitoring_metric_descriptor" "redis_memory_used_fraction" {
  type         = "${local.redis_metric_prefix}/memory_used_fraction"
  metric_kind  = "GAUGE"
  value_type   = "DOUBLE"
  unit         = "1"
  display_name = "Shared Redis memory used / maxmemory"
  description  = "used_memory of the shared Redis divided by its maxmemory, written by b2b-redis-metrics on the Redis VM."
}

resource "google_monitoring_metric_descriptor" "redis_event_queue_jobs" {
  type         = "${local.redis_metric_prefix}/event_queue_jobs"
  metric_kind  = "GAUGE"
  value_type   = "INT64"
  unit         = "1"
  display_name = "Event bus jobs queued in the shared Redis"
  description  = "Jobs of Medusa's event bus queue that wait, wait by priority, wait for a retry or run, written by b2b-redis-metrics on the Redis VM."
}

resource "google_monitoring_alert_policy" "redis_memory" {
  display_name          = "b2b: shared Redis memory above ${var.redis_memory_alert_percent} % of maxmemory"
  combiner              = "OR"
  notification_channels = var.alert_notification_channels

  conditions {
    display_name = "Memory used above ${var.redis_memory_alert_percent} % for 5 minutes"
    condition_threshold {
      filter          = "metric.type = \"${google_monitoring_metric_descriptor.redis_memory_used_fraction.type}\" AND resource.type = \"gce_instance\""
      comparison      = "COMPARISON_GT"
      threshold_value = var.redis_memory_alert_percent / 100
      duration        = "300s"
      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_MAX"
      }
      trigger {
        count = 1
      }
    }
  }

  alert_strategy {
    auto_close = "1800s"
  }

  documentation {
    mime_type = "text/markdown"
    content   = "The shared Redis (sessions, events, workflows, locks) is filling up. At maxmemory it refuses writes and the API answers HTTP 500. Check the event queue backlog first. Runbook: infra/README.md, \"Shared Redis alerts\"."
  }
}

resource "google_monitoring_alert_policy" "redis_event_queue" {
  display_name          = "b2b: event bus backlog above ${var.redis_event_queue_alert_jobs} jobs"
  combiner              = "OR"
  notification_channels = var.alert_notification_channels

  conditions {
    display_name = "Queued event bus jobs above ${var.redis_event_queue_alert_jobs} for 5 minutes"
    condition_threshold {
      filter          = "metric.type = \"${google_monitoring_metric_descriptor.redis_event_queue_jobs.type}\" AND resource.type = \"gce_instance\""
      comparison      = "COMPARISON_GT"
      threshold_value = var.redis_event_queue_alert_jobs
      duration        = "300s"
      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_MAX"
      }
      trigger {
        count = 1
      }
    }
  }

  alert_strategy {
    auto_close = "1800s"
  }

  documentation {
    mime_type = "text/markdown"
    content   = "The worker does not keep up with the event bus queue in the shared Redis. Each job takes about 1.1 KB, so the backlog fills the shared Redis if it keeps growing. Runbook: infra/README.md, \"Shared Redis alerts\"."
  }
}
