output "state_bucket" {
  description = "Bucket of the Terraform state of every root."
  value       = google_storage_bucket.tfstate.name
}

output "budget_name" {
  description = "Resource name of the project budget."
  value       = google_billing_budget.project.name
}

output "budget_amount" {
  description = "Budget amount in the billing currency."
  value       = "${local.budget_amount_units} ${var.billing_currency}"
}
