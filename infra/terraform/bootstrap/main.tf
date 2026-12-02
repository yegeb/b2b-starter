# Bootstrap root (G2). It creates the project budget first, then the required
# APIs and the bucket that keeps the state of every Terraform root.
# The first apply uses local state. Then `terraform init -migrate-state`
# moves this state into the bucket under the `bootstrap` prefix. See
# infra/README.md.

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
    prefix = "bootstrap"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region

  # The Billing Budget API needs a quota project. Use this project.
  billing_project       = var.project_id
  user_project_override = true
}

data "google_project" "this" {
  project_id = var.project_id
}

locals {
  # One alert for each USD threshold of PDF section 3.4, converted to a
  # fraction of the budget amount.
  threshold_fractions = [for usd in var.budget_alert_thresholds_usd : usd / var.budget_amount_usd]

  # The billing account bills in its own currency. Convert the USD amount with
  # the recorded rate and round up, so that no USD threshold fires late.
  budget_amount_units = ceil(var.budget_amount_usd * var.usd_exchange_rate)
}

# The budget comes first. Every other billable resource of every root depends
# on it, directly or through the state bucket.
resource "google_billing_budget" "project" {
  billing_account = var.billing_account_id
  display_name    = "b2b-starter-48a trial spend"

  budget_filter {
    # Only this project. The billing account also has spend from earlier use.
    projects = ["projects/${data.google_project.this.number}"]

    # Track gross usage. The trial credit offsets the cost, so a budget that
    # includes credits would stay at zero.
    credit_types_treatment = "EXCLUDE_ALL_CREDITS"

    # A cumulative period from the start of the project, without a reset.
    custom_period {
      start_date {
        year  = 2026
        month = 12
        day   = 1
      }
    }
  }

  amount {
    specified_amount {
      currency_code = var.billing_currency
      units         = tostring(local.budget_amount_units)
    }
  }

  dynamic "threshold_rules" {
    for_each = local.threshold_fractions
    content {
      threshold_percent = threshold_rules.value
      spend_basis       = "CURRENT_SPEND"
    }
  }

  all_updates_rule {
    # E-mail the billing account administrators and users (the default) and
    # the project Owners, so both team members get each alert without an
    # address in this repository.
    disable_default_iam_recipients   = false
    enable_project_level_recipients  = true
    monitoring_notification_channels = []
  }
}

resource "google_project_service" "required" {
  for_each = toset(var.services)

  project            = var.project_id
  service            = each.value
  disable_on_destroy = false

  depends_on = [google_billing_budget.project]
}

resource "google_storage_bucket" "tfstate" {
  name     = "${var.project_id}-tfstate"
  location = var.region

  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  versioning {
    enabled = true
  }

  # Keep the five most recent earlier versions of each state file for 30 days.
  lifecycle_rule {
    condition {
      num_newer_versions = 5
      with_state         = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }

  lifecycle_rule {
    condition {
      days_since_noncurrent_time = 30
      with_state                 = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }

  labels = var.labels

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_billing_budget.project, google_project_service.required]
}
