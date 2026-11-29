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
npm run main-sa           # once: APIs on, main admin service account + 5 roles -> JSON key -> base64, state bucket
npm run all               # target service account (crack-detection-1) + 4 roles -> its key -> GKE cluster
npm run cluster:destroy   # delete the GKE cluster
```

The cluster is created by the **Deploy Kubernetes Cluster** pipeline with the target service account's key, as described in [service_account_architecture_diagram.md](../service_account_architecture_diagram.md).

