terraform {
  required_version = ">= 1.14.0, < 2.0.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }

  # The bootstrap root creates this bucket. The session root reads the outputs
  # of this root from the same bucket.
  backend "gcs" {
    bucket = "b2b-starter-48a-tfstate"
    prefix = "persistent"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
  zone    = var.zone
}

data "google_project" "this" {
  project_id = var.project_id
}
