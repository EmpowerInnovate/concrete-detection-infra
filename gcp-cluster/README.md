# GCP Infrastructure for Crack Detection

This Terraform configuration sets up the GKE cluster for the Crack Detection application.

## Architecture

- **GKE cluster** (`var.cluster_name`): zonal, in `var.zone` (default `us-central1-a`), on the `default` network, `REGULAR` release channel. The default node pool is removed.
- **Node pool** `primary-node-pool`: `e2-medium` nodes, 20 GB standard disk, **autoscaling 3–7 nodes** ([`nodepool-autoscaling.tf`](nodepool-autoscaling.tf)).
- **Deletion protection:** off by default (`var.deletion_protection`), so the pipeline can delete the cluster.
- **Remote state:** a GCS bucket, one state per cluster (prefix `gke/<cluster_name>`).

## Prerequisites

1. A GCP project with the Kubernetes Engine, Compute and Storage APIs enabled.
2. A service account with **Kubernetes Engine Admin, Compute Admin, Service Account User, Storage Admin and DNS Administrator**, and its JSON key ([service_account_architecture_diagram.md](../service_account_architecture_diagram.md)).
3. A GCS bucket for the Terraform state (e.g. `crack-detection-terraform`, or `<project id>-terraform-state` as created by `npm run gcp:credentials`).

## Manual Usage

```bash
export GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json

terraform init \
  -backend-config="bucket=<terraform-state-bucket>" \
  -backend-config="prefix=gke/crack-detection-cluster"

terraform apply \
  -var="project_id=<project id>" \
  -var="cluster_name=crack-detection-cluster" \
  -var="zone=us-central1-a"

# Connect
eval "$(terraform output -raw kubectl_config)"
kubectl get nodes

# Delete
terraform destroy -var="project_id=<project id>" -var="cluster_name=crack-detection-cluster" -var="zone=us-central1-a"
```

The `bucket` in [`backend.tf`](backend.tf) is only a default; `-backend-config` overrides it.

## Outputs

- `cluster_name`: the name of the GKE cluster
- `kubectl_config`: the `gcloud container clusters get-credentials` command (sensitive: read it with `terraform output -raw kubectl_config`)

## Pipeline

**Deploy GCP (GKE) Cluster** ([`.github/workflows/deploy-gcp-cluster.yaml`](../.github/workflows/deploy-gcp-cluster.yaml)) runs the same steps: Actions → Deploy GCP (GKE) Cluster → Run workflow (`action` = `apply` or `destroy`).

## Automated with Playwright

Instead of the manual steps, the tests in [`e2e/`](../e2e/README.md) do everything up to a running cluster (run from `e2e/`, after `npm run use <profile>` or with `PROFILE=<profile>` in front):

```bash
npm run gcp:all                   # APIs on -> cluster service account + 5 roles -> new JSON key -> base64 -> state bucket -> GKE cluster
npm run gcp:credentials           # only the account, key and bucket (no cluster); npm run gcp:cluster then creates the cluster
npm run gcp:cluster:destroy       # delete the GKE cluster
npm run gcp:credentials:destroy   # then: delete the service account (roles, account, local key files); the bucket stays
```

The cluster is created by the **Deploy GCP (GKE) Cluster** pipeline (`.github/workflows/deploy-gcp-cluster.yaml`) with that one service account's key (Kubernetes Engine Admin, Compute Admin, Service Account User, Storage Admin, DNS Administrator), see [service_account_architecture_diagram.md](../service_account_architecture_diagram.md).

