terraform {
  # bucket, key and endpoint are defaults for a local init. The deploy workflow overrides
  # them (backend.hcl): it finds the 'terraform-crack-detection*' bucket the Spaces key can
  # see, in whichever region it lives, or creates a uniquely named one.
  backend "s3" {
    endpoints = {
      s3 = "https://nyc3.digitaloceanspaces.com"
    }
    bucket                      = "terraform-crack-detection"
    key                         = "DO-cluster/terraform.tfstate"
    region                      = "us-east-1"
    skip_credentials_validation = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
  }
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.34.0"
    }
  }
}

provider "digitalocean" {
  token = var.digitalocean_token
}

# ─── Variables ────────────────────────────────────────────────────────────────

variable "digitalocean_token" {
  description = "DigitalOcean API Token"
  type        = string
  sensitive   = true
}

variable "cluster_name" {
  description = "Name of the Kubernetes cluster"
  type        = string
}

# nyc3 and sfo3 often reject new DOKS clusters with "region has insufficient
# capacity", so default to nyc1 (the pipeline still falls back to other regions).
variable "region" {
  description = "DigitalOcean region"
  default     = "nyc1"
}

# s-1vcpu-2gb is below DOKS's recommended minimum node size.
variable "node_size" {
  description = "Node size for the Kubernetes cluster"
  default     = "s-2vcpu-4gb"
}

# Autoscaling: minimum number of nodes
variable "min_nodes" {
  description = "Minimum number of nodes in the autoscaling node pool"
  type        = number
  default     = 1
}

# Autoscaling: maximum number of nodes
variable "max_nodes" {
  description = "Maximum number of nodes in the autoscaling node pool"
  type        = number
  default     = 5
}

# ─── Data Sources ─────────────────────────────────────────────────────────────

# Fetch the latest available Kubernetes version in the selected region
data "digitalocean_kubernetes_versions" "latest" {}

# ─── Kubernetes Cluster ───────────────────────────────────────────────────────

resource "digitalocean_kubernetes_cluster" "crack-detection-cluster" {
  name    = var.cluster_name
  region  = var.region
  version = data.digitalocean_kubernetes_versions.latest.valid_versions[0]

  node_pool {
    name = "default-pool"
    size = var.node_size

    # When auto_scale is enabled, node_count sets the *initial* node count.
    # DigitalOcean will then manage the count between min_nodes and max_nodes.
    auto_scale = true
    min_nodes  = var.min_nodes
    max_nodes  = var.max_nodes
  }

  # The workflow may fall back to another region when DOKS has no capacity,
  # so later applies must not replace an existing cluster just because
  # var.region differs. To move regions, destroy and re-apply.
  lifecycle {
    ignore_changes = [region]
  }
}

# ─── Outputs ──────────────────────────────────────────────────────────────────

output "kubeconfig" {
  value     = digitalocean_kubernetes_cluster.crack-detection-cluster.kube_config[0].raw_config
  sensitive = true
}

output "cluster_endpoint" {
  value = digitalocean_kubernetes_cluster.crack-detection-cluster.endpoint
}

output "region" {
  description = "Region the cluster was actually created in"
  value       = digitalocean_kubernetes_cluster.crack-detection-cluster.region
}

output "cluster_id" {
  value = digitalocean_kubernetes_cluster.crack-detection-cluster.id
}

output "node_pool_id" {
  description = "ID of the default autoscaling node pool"
  value       = digitalocean_kubernetes_cluster.crack-detection-cluster.node_pool[0].id
}
