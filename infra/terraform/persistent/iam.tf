# Least-privilege identities (G3). Each actor has its own service account.
# Grants are on the named bucket, topic, secret or service account. Only the
# roles that Google requires at project level are project grants.
#
# Actor -> resource -> operation. The matrix and its checks are in
# docs/project/implementation-plan/07-foundation.md (G3).

locals {
  service_accounts = {
    api                = "Medusa API server pods"
    worker             = "Medusa worker pods"
    migration          = "Medusa migration Job"
    storefront         = "Next.js storefront pods"
    gke-node           = "GKE nodes"
    postgres           = "PostgreSQL VM"
    redis              = "Redis VM"
    build              = "Image builds that push to Artifact Registry"
    fn-image           = "Image processing function runtime"
    fn-quote-document  = "Quote document function runtime"
    fn-notification    = "Notification function runtime"
    trg-image          = "Eventarc trigger of the image function"
    trg-quote-document = "Eventarc trigger of the quote document function"
    trg-notification   = "Eventarc trigger of the notification function"
  }

  sa = { for k, v in google_service_account.this : k => "serviceAccount:${v.email}" }

  # bucket key -> list of { actor, role }
  bucket_grants = [
    # API: creates originals once and reads their metadata (I1).
    { bucket = "originals", actor = "api", role = "roles/storage.objectCreator" },
    { bucket = "originals", actor = "api", role = "roles/storage.objectViewer" },
    # API: File Module writes, reads and deletes stock uploads and private files,
    # and signs URLs for them (I5).
    { bucket = "catalog", actor = "api", role = "roles/storage.objectUser" },
    { bucket = "files", actor = "api", role = "roles/storage.objectUser" },
    # API: streams quote PDFs and reads status objects (Q3). No write.
    { bucket = "quote-documents", actor = "api", role = "roles/storage.objectViewer" },
    # Worker: reads originals, image results and catalog objects (I1, I4).
    { bucket = "originals", actor = "worker", role = "roles/storage.objectViewer" },
    { bucket = "image-results", actor = "worker", role = "roles/storage.objectViewer" },
    { bucket = "catalog", actor = "worker", role = "roles/storage.objectViewer" },
    # Image function: reads originals, creates derivatives and results (I3).
    { bucket = "originals", actor = "fn-image", role = "roles/storage.objectViewer" },
    { bucket = "catalog", actor = "fn-image", role = "roles/storage.objectCreator" },
    { bucket = "catalog", actor = "fn-image", role = "roles/storage.objectViewer" },
    { bucket = "image-results", actor = "fn-image", role = "roles/storage.objectCreator" },
    { bucket = "image-results", actor = "fn-image", role = "roles/storage.objectViewer" },
    # Quote document function: creates PDFs and rejections and replaces status
    # objects under a generation precondition, which needs delete (Q2).
    { bucket = "quote-documents", actor = "fn-quote-document", role = "roles/storage.objectUser" },
    # Notification function: creates messages and rejections and replaces
    # receipts under a generation precondition (N2, N3). It reads no secret.
    { bucket = "notifications", actor = "fn-notification", role = "roles/storage.objectUser" },
  ]

  secret_grants = [
    { secret = "b2b-postgres-server-key", actor = "postgres" },
    { secret = "b2b-postgres-server-cert", actor = "postgres" },
    { secret = "b2b-postgres-owner-password", actor = "postgres" },
    { secret = "b2b-postgres-app-password", actor = "postgres" },
    { secret = "b2b-redis-password", actor = "redis" },
    { secret = "b2b-redis-server-key", actor = "redis" },
    { secret = "b2b-redis-server-cert", actor = "redis" },
    { secret = "b2b-ca-cert", actor = "redis" },
    { secret = "b2b-database-url", actor = "api" },
    { secret = "b2b-redis-url", actor = "api" },
    { secret = "b2b-jwt-secret", actor = "api" },
    { secret = "b2b-cookie-secret", actor = "api" },
    { secret = "b2b-ca-cert", actor = "api" },
    { secret = "b2b-database-url", actor = "worker" },
    { secret = "b2b-redis-url", actor = "worker" },
    { secret = "b2b-jwt-secret", actor = "worker" },
    { secret = "b2b-cookie-secret", actor = "worker" },
    { secret = "b2b-ca-cert", actor = "worker" },
    # Revalidation of the storefront catalog cache (#317): the worker sends
    # the secret, and the storefront checks it.
    { secret = "b2b-revalidate-secret", actor = "worker" },
    { secret = "b2b-revalidate-secret", actor = "storefront" },
    { secret = "b2b-database-migration-url", actor = "migration" },
    { secret = "b2b-ca-cert", actor = "migration" },
  ]

  # Project roles that have no narrower resource. Logs and metrics only.
  project_grants = [
    # The single least-privilege role that GKE documents for node accounts.
    { actor = "gke-node", role = "roles/container.defaultNodeServiceAccount" },
    { actor = "postgres", role = "roles/logging.logWriter" },
    { actor = "postgres", role = "roles/monitoring.metricWriter" },
    { actor = "redis", role = "roles/logging.logWriter" },
    { actor = "redis", role = "roles/monitoring.metricWriter" },
    { actor = "build", role = "roles/logging.logWriter" },
    # Eventarc requires the event receiver role at project level. The function
    # tasks (I2, N4, Q5) grant run.invoker on each function service.
    { actor = "trg-image", role = "roles/eventarc.eventReceiver" },
    { actor = "trg-quote-document", role = "roles/eventarc.eventReceiver" },
    { actor = "trg-notification", role = "roles/eventarc.eventReceiver" },
  ]
}

resource "google_service_account" "this" {
  for_each = local.service_accounts

  account_id   = "b2b-${each.key}"
  display_name = each.value
}

resource "google_storage_bucket_iam_member" "grants" {
  for_each = { for g in local.bucket_grants : "${g.bucket}/${g.actor}/${g.role}" => g }

  bucket = google_storage_bucket.app[each.value.bucket].name
  role   = each.value.role
  member = local.sa[each.value.actor]
}

resource "google_secret_manager_secret_iam_member" "grants" {
  for_each = { for g in local.secret_grants : "${g.secret}/${g.actor}" => g }

  secret_id = google_secret_manager_secret.app[each.value.secret].id
  role      = "roles/secretmanager.secretAccessor"
  member    = local.sa[each.value.actor]
}

resource "google_project_iam_member" "grants" {
  for_each = { for g in local.project_grants : "${g.actor}/${g.role}" => g }

  project = var.project_id
  role    = each.value.role
  member  = local.sa[each.value.actor]
}

# Worker publishes to both application topics (E2, Q1). The API server role
# never publishes.
resource "google_pubsub_topic_iam_member" "worker_publish" {
  for_each = google_pubsub_topic.app

  topic  = each.value.id
  role   = "roles/pubsub.publisher"
  member = local.sa["worker"]
}

# The API signs V4 URLs for File Module downloads and uploads as itself (I5).
# A custom role holds only signBlob, so the API cannot mint access or ID
# tokens or sign JWTs, and the grant is on its own account only.
resource "google_project_iam_custom_role" "sign_blob" {
  role_id     = "b2bSignBlob"
  title       = "Sign blobs as a service account"
  description = "Only iam.serviceAccounts.signBlob, for V4 signed URLs (I5)."
  permissions = ["iam.serviceAccounts.signBlob"]
}

resource "google_service_account_iam_member" "api_sign_self" {
  service_account_id = google_service_account.this["api"].name
  role               = google_project_iam_custom_role.sign_blob.id
  member             = local.sa["api"]
}

# GKE nodes pull release images from this repository only.
resource "google_artifact_registry_repository_iam_member" "node_pull" {
  repository = google_artifact_registry_repository.images.id
  location   = var.region
  role       = "roles/artifactregistry.reader"
  member     = local.sa["gke-node"]
}

resource "google_artifact_registry_repository_iam_member" "build_push" {
  repository = google_artifact_registry_repository.images.id
  location   = var.region
  role       = "roles/artifactregistry.writer"
  member     = local.sa["build"]
}

# Cloud Storage delivers object-finalized events to Eventarc through Pub/Sub.
# Its service agent needs the publisher role (07-foundation.md). Eventarc
# creates its transport topics when it creates a trigger, so a grant on a
# named topic is not possible and the grant is at project level.
data "google_storage_project_service_account" "gcs_agent" {}

resource "google_project_iam_member" "gcs_agent_publish" {
  project = var.project_id
  role    = "roles/pubsub.publisher"
  member  = "serviceAccount:${data.google_storage_project_service_account.gcs_agent.email_address}"
}

# Workload Identity: Kubernetes service account -> Google service account.
locals {
  workload_identities = var.workload_identity_bindings ? {
    api        = "api"
    worker     = "worker"
    migration  = "migration"
    storefront = "storefront"
  } : {}
}

resource "google_service_account_iam_member" "workload_identity" {
  for_each = local.workload_identities

  service_account_id = google_service_account.this[each.value].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.project_id}.svc.id.goog[${var.kubernetes_namespace}/${each.key}]"
}

# Project defaults (B3). The default Compute Engine and App Engine service
# accounts lose their project Editor role, so a deploy or VM that falls back
# to a default account has no broad access. Every workload, function and
# build in this project uses its own account from local.service_accounts.
# restore_policy NONE: destroying this resource keeps the accounts
# deprivileged, so Editor never comes back (review finding R4).
resource "google_project_default_service_accounts" "deprivilege" {
  project        = var.project_id
  action         = "DEPRIVILEGE"
  restore_policy = "NONE"
}

# OS Login for every VM in the project, also a VM created outside Terraform.
resource "google_compute_project_metadata_item" "oslogin" {
  key   = "enable-oslogin"
  value = "TRUE"
}
