variable "project_id" {
  type    = string
  default = "b2b-starter-48a"
}

variable "domain" {
  description = "The one public hostname of the shop, the Store API and the Admin (K1, K4)."
  type        = string
  default     = "b2b-starter-48a.site"
}

variable "labels" {
  description = "Labels on every labeled resource."
  type        = map(string)
  default = {
    project = "b2b-starter"
    scope   = "persistent"
  }
}
