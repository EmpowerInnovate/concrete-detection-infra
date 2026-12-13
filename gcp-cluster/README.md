# GCP Infrastructure for Crack Detection

This Terraform configuration sets up the GKE cluster and related resources for the Crack Detection application.

## Prerequisites

1. The GCP bootstrap configuration must be applied first to create the required resources, including the Terraform state bucket.
2. You need the name of the Terraform state bucket created by the bootstrap configuration.

## Usage

1. Initialize Terraform with the backend configuration:
   ```bash
   terraform init -backend-config="bucket=YOUR_TERRAFORM_STATE_BUCKET"
   ```
   Replace `YOUR_TERRAFORM_STATE_BUCKET` with the bucket name from the bootstrap outputs.

2. Apply the configuration:
   ```bash
   terraform apply
   ```

## Outputs

- `cluster_name`: The name of the created GKE cluster
- `kubectl_config`: The command to configure kubectl to connect to the cluster

## Automated with Playwright

Instead of the manual steps, the tests in [`e2e/`](../e2e/README.md) do everything up to a running cluster (run from `e2e/`):

```bash
npm run gcp:all               # APIs on -> cluster service account + 5 roles -> new JSON key -> base64 -> state bucket -> GKE cluster
npm run gcp:credentials           # only the account, key and bucket (no cluster); npm run gcp:cluster then creates the cluster
npm run gcp:cluster:destroy   # delete the GKE cluster
npm run gcp:credentials:destroy        # then: delete the service account (roles, account, local key files); the bucket stays
```

The cluster is created by the **Deploy GCP (GKE) Cluster** pipeline (`.github/workflows/deploy-gcp-cluster.yaml`) with that one service account's key (Kubernetes Engine Admin, Compute Admin, Service Account User, Storage Admin, DNS Administrator), see [service_account_architecture_diagram.md](../service_account_architecture_diagram.md).

