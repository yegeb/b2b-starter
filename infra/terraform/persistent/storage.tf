# Buckets, topics, registry and secret containers (G2). The application
# environment variable of each bucket is in the outputs.

locals {
  buckets = {
    # Private originals of merchant image uploads. The image function trigger
    # watches only this bucket (06-images.md).
    originals = { public = false }
    # Catalog derivatives and stock Admin uploads. Buyers read them anonymously
    # (06-images.md).
    catalog = { public = true }
    # Private File Module objects, such as product imports and exports (I5).
    files = { public = false }
    # Private image processing results that the worker reads (I4).
    "image-results" = { public = false }
    # Private quote PDFs and their status objects (Q2).
    "quote-documents" = { public = false }
    # Private captured notification messages and receipts (N2, DV3).
    notifications = { public = false }
  }
}

resource "google_storage_bucket" "app" {
  for_each = local.buckets

  name          = "${var.project_id}-${each.key}"
  location      = var.region
  storage_class = "STANDARD"

  uniform_bucket_level_access = true
  public_access_prevention    = each.value.public ? "inherited" : "enforced"

  # The application code assumes no object versioning. A zero soft delete
  # retention stops the charge for deleted test objects (PDF section 3.4).
  versioning {
    enabled = false
  }

  soft_delete_policy {
    retention_duration_seconds = 0
  }

  dynamic "cors" {
    for_each = each.key == "files" && length(var.files_bucket_cors_origins) > 0 ? [1] : []
    content {
      origin          = var.files_bucket_cors_origins
      method          = ["PUT"]
      response_header = ["Content-Type"]
      max_age_seconds = 3600
    }
  }

  labels = merge(var.labels, { bucket = each.key })

  force_destroy = false
}

resource "google_storage_bucket_iam_member" "catalog_public_read" {
  bucket = google_storage_bucket.app["catalog"].name
  role   = "roles/storage.objectViewer"
  member = "allUsers"
}

resource "google_pubsub_topic" "app" {
  for_each = toset(["notifications", "quote-documents"])

  name   = each.value
  labels = var.labels

  message_storage_policy {
    allowed_persistence_regions = [var.region]
  }
}

resource "google_artifact_registry_repository" "images" {
  repository_id = "b2b-starter"
  location      = var.region
  format        = "DOCKER"
  description   = "Release images of the backend and the storefront."
  labels        = var.labels

  # Keep the recent digests that a recreate can deploy and remove the rest.
  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 15
    }
  }

  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition {
      older_than = "1209600s"
    }
  }
}

# Secret containers. Terraform owns the names and the access. The values never
# enter Terraform state: infra/scripts/seed-secrets.sh adds the versions.
locals {
  secrets = {
    "b2b-postgres-server-key"     = "PostgreSQL TLS server private key"
    "b2b-postgres-server-cert"    = "PostgreSQL TLS server certificate"
    "b2b-ca-cert"                 = "Team CA certificate that clients use to verify PostgreSQL and Redis"
    "b2b-redis-server-key"        = "Redis TLS server private key"
    "b2b-redis-server-cert"       = "Redis TLS server certificate"
    "b2b-postgres-owner-password" = "Password of the schema owner role b2b_owner"
    "b2b-postgres-app-password"   = "Password of the runtime role b2b_app"
    "b2b-redis-password"          = "Password of the Redis default user"
    "b2b-database-url"            = "Runtime DATABASE_URL of the API and the worker (role b2b_app)"
    "b2b-database-migration-url"  = "DATABASE_URL of the migration Job (role b2b_owner)"
    "b2b-redis-url"               = "REDIS_URL of the API and the worker"
    "b2b-jwt-secret"              = "JWT_SECRET of the API and the worker"
    "b2b-cookie-secret"           = "COOKIE_SECRET of the API and the worker"
    "b2b-revalidate-secret"       = "Secret of the storefront revalidation route, which the worker calls (#317)"
  }
}

resource "google_secret_manager_secret" "app" {
  for_each = local.secrets

  secret_id = each.key
  labels    = merge(var.labels, { purpose = "runtime" })

  annotations = {
    description = each.value
  }

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  # A targeted destroy would delete the CA certificate and every password.
  lifecycle {
    prevent_destroy = true
  }
}
