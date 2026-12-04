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
    prefix = "functions"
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
  foundation = data.terraform_remote_state.persistent.outputs
  buckets    = local.foundation.bucket_env
  accounts   = local.foundation.service_accounts
  project    = local.foundation.project_id
  region     = local.foundation.region
  # The repository ID is the last segment of the registry path.
  repository = basename(local.foundation.registry)

  functions = {
    image = {
      entry  = "processProductImage"
      memory = "1Gi"
      env = {
        CLOUD_STORAGE_ORIGINALS_BUCKET     = local.buckets.CLOUD_STORAGE_ORIGINALS_BUCKET
        CLOUD_STORAGE_CATALOG_BUCKET       = local.buckets.CLOUD_STORAGE_CATALOG_BUCKET
        CLOUD_STORAGE_IMAGE_RESULTS_BUCKET = local.buckets.CLOUD_STORAGE_IMAGE_RESULTS_BUCKET
      }
    }
    notification = {
      entry  = "notification"
      memory = "512Mi"
      env = {
        CLOUD_STORAGE_NOTIFICATIONS_BUCKET = local.buckets.CLOUD_STORAGE_NOTIFICATIONS_BUCKET
        NOTIFICATION_DESTINATION_MODE      = "recipient"
      }
    }
    quote-document = {
      entry  = "quoteDocument"
      memory = "512Mi"
      env = {
        CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET = local.buckets.CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET
      }
    }
  }

  topic_names = {
    notification   = local.foundation.pubsub_env.PUBSUB_TOPIC_NOTIFICATIONS
    quote-document = local.foundation.pubsub_env.PUBSUB_TOPIC_QUOTE_DOCUMENTS
  }
}

provider "google" {
  project = local.project
  region  = local.region
}

variable "source_archive" {
  type        = string
  description = "Path to the ZIP from infra/scripts/package-functions.py."
}

# No default: every plan states the trigger state, so a source update during
# P2 cannot re-create the paused consumers unnoticed.
variable "pubsub_triggers_enabled" {
  type        = bool
  description = "Create the two Pub/Sub consumers. Set false for P2."
}

resource "google_storage_bucket" "source" {
  name                        = "${local.project}-function-source"
  location                    = local.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = { project = "b2b-starter", scope = "persistent" }

  # Replaced archives need no recovery copy (PDF section 3.4).
  soft_delete_policy {
    retention_duration_seconds = 0
  }
}

resource "google_storage_bucket_iam_member" "build_read" {
  bucket = google_storage_bucket.source.name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${local.accounts.build}"
}

data "google_project" "this" {
  project_id = local.project
}

# Cloud Functions copies the provided archive to its managed build source bucket.
resource "google_project_iam_member" "build_read_managed_source" {
  project = local.project
  role    = "roles/storage.objectViewer"
  member  = "serviceAccount:${local.accounts.build}"

  condition {
    title      = "b2b-function-build-source"
    expression = "resource.type == 'storage.googleapis.com/Object' && resource.name.startsWith('projects/_/buckets/gcf-v2-sources-${data.google_project.this.number}-${local.region}/objects/')"
  }
}

resource "google_storage_bucket_object" "source" {
  name   = "functions-${filesha256(var.source_archive)}.zip"
  bucket = google_storage_bucket.source.name
  source = var.source_archive

  # The name carries the archive digest, so a content change still replaces
  # the object. Ignore the local path of the archive and the hash that the
  # provider reads from that path: the same archive can be at another path.
  lifecycle {
    create_before_destroy = true
    ignore_changes        = [source, detect_md5hash]
  }
}

resource "google_cloudfunctions2_function" "function" {
  for_each = local.functions
  name     = "b2b-${each.key}"
  location = local.region

  build_config {
    runtime           = "nodejs22"
    entry_point       = each.value.entry
    service_account   = "projects/${local.project}/serviceAccounts/${local.accounts.build}"
    docker_repository = "projects/${local.project}/locations/${local.region}/repositories/${local.repository}"

    source {
      storage_source {
        bucket     = google_storage_bucket.source.name
        object     = google_storage_bucket_object.source.name
        generation = google_storage_bucket_object.source.generation
      }
    }
  }

  service_config {
    available_cpu                    = "1"
    available_memory                 = each.value.memory
    timeout_seconds                  = 60
    min_instance_count               = 0
    max_instance_count               = 2
    max_instance_request_concurrency = 1
    ingress_settings                 = "ALLOW_INTERNAL_ONLY"
    service_account_email            = local.accounts["fn-${each.key}"]
    environment_variables            = each.value.env
  }

  depends_on = [
    google_storage_bucket_iam_member.build_read,
    google_project_iam_member.build_read_managed_source,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "invoke" {
  for_each = local.functions
  location = local.region
  name     = basename(google_cloudfunctions2_function.function[each.key].service_config[0].service)
  role     = "roles/run.invoker"
  member   = "serviceAccount:${local.accounts["trg-${each.key}"]}"
}

# Both triggers take the short Cloud Run service name, which is the function
# name. The IAM resource can return a fully qualified service path after
# applying a grant, so the triggers do not read it.
resource "google_eventarc_trigger" "image" {
  name     = "b2b-image"
  location = local.region

  matching_criteria {
    attribute = "type"
    value     = "google.cloud.storage.object.v1.finalized"
  }

  matching_criteria {
    attribute = "bucket"
    value     = local.buckets.CLOUD_STORAGE_ORIGINALS_BUCKET
  }

  destination {
    cloud_run_service {
      service = google_cloudfunctions2_function.function["image"].name
      region  = local.region
    }
  }

  service_account = local.accounts["trg-image"]

  depends_on = [google_cloud_run_v2_service_iam_member.invoke]
}

resource "google_eventarc_trigger" "pubsub" {
  for_each = var.pubsub_triggers_enabled ? local.topic_names : {}
  name     = "b2b-${each.key}"
  location = local.region

  matching_criteria {
    attribute = "type"
    value     = "google.cloud.pubsub.topic.v1.messagePublished"
  }

  transport {
    pubsub {
      topic = "projects/${local.project}/topics/${each.value}"
    }
  }

  destination {
    cloud_run_service {
      service = google_cloudfunctions2_function.function[each.key].name
      region  = local.region
    }
  }

  service_account = local.accounts["trg-${each.key}"]

  depends_on = [google_cloud_run_v2_service_iam_member.invoke]
}

output "pubsub_trigger_subscriptions" {
  description = "The Eventarc-managed subscriptions for the two Pub/Sub consumers."
  value       = { for name, trigger in google_eventarc_trigger.pubsub : name => trigger.transport[0].pubsub[0].subscription }
}
