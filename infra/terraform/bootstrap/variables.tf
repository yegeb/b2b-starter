variable "project_id" {
  description = "Google Cloud project ID."
  type        = string
  default     = "b2b-starter-48a"
}

variable "region" {
  description = "Region of the state bucket and the regional resources."
  type        = string
  default     = "us-central1"
}

variable "billing_account_id" {
  description = "Billing account of the project. The budget is created on it."
  type        = string
  default     = "0136F5-A7FFFB-9AB49E"
}

variable "billing_currency" {
  description = "Currency of the billing account. A budget amount must use it."
  type        = string
  default     = "TRY"
}

variable "usd_exchange_rate" {
  description = "Units of the billing currency for one USD. Recorded in 07-foundation.md (G2)."
  type        = number
  default     = 50.833
}

variable "budget_amount_usd" {
  description = "Budget amount in USD. The last alert threshold is equal to it."
  type        = number
  default     = 250
}

variable "budget_alert_thresholds_usd" {
  description = "Alert thresholds in USD (PDF section 3.4)."
  type        = list(number)
  default     = [50, 100, 150, 200, 250]

  validation {
    condition     = alltrue([for t in var.budget_alert_thresholds_usd : t > 0 && t <= var.budget_amount_usd])
    error_message = "Each threshold must be above zero and at most the budget amount."
  }
}

variable "services" {
  description = "APIs that the foundation, the workloads and the functions need."
  type        = list(string)
  default = [
    "artifactregistry.googleapis.com",
    "billingbudgets.googleapis.com",
    "certificatemanager.googleapis.com",
    "cloudbilling.googleapis.com",
    "cloudbuild.googleapis.com",
    "cloudfunctions.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "container.googleapis.com",
    "eventarc.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "iap.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "policytroubleshooter.googleapis.com",
    "pubsub.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "serviceusage.googleapis.com",
    "storage.googleapis.com",
  ]
}

variable "labels" {
  description = "Labels on every labeled resource."
  type        = map(string)
  default = {
    project = "b2b-starter"
    scope   = "persistent"
  }
}
