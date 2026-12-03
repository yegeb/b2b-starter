# DNS records that the domain registrar needs. No output holds a secret.

output "gateway_address_name" {
  value = google_compute_global_address.gateway.name
}

output "gateway_address" {
  value = google_compute_global_address.gateway.address
}

output "dns_authorization_name" {
  value = google_certificate_manager_dns_authorization.domain.name
}

output "dns_records" {
  description = "Records to add at the registrar of the domain."
  value = [
    {
      type = "A"
      name = "${var.domain}."
      data = google_compute_global_address.gateway.address
    },
    {
      type = google_certificate_manager_dns_authorization.domain.dns_resource_record[0].type
      name = google_certificate_manager_dns_authorization.domain.dns_resource_record[0].name
      data = google_certificate_manager_dns_authorization.domain.dns_resource_record[0].data
    },
  ]
}

output "ssl_policy" {
  value = google_compute_ssl_policy.gateway.name
}

output "certificate_map" {
  value = google_certificate_manager_certificate_map.gateway.name
}

output "private_google_access_cidr" {
  value = "199.36.153.8/30"
}
