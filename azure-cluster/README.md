# Azure AKS Infrastructure for Crack Detection

This Terraform configuration sets up an Azure Kubernetes Service (AKS) cluster with an autoscaling node pool and a dedicated Resource Group for the Crack Detection application.

## Architecture

- **Azure Kubernetes Service (AKS)**: Managed Kubernetes control plane.
- **Autoscaling Node Pool**: `Standard_D2_v4` nodes (`node_size`), 30 GB OS disks, scaling between `min_nodes` (default 1) and `max_nodes` (default 2).
- **Resource Group**: Creates `${cluster_name}-rg` (or `resource_group_name`), or uses an existing one when `create_resource_group=false` (the deploy workflow sets this for you).
- **Networking**: Azure CNI by default (`network_plugin`, or `kubenet`) with a standard Azure Load Balancer.
- **Identity**: System-assigned managed identity; OIDC issuer enabled.
- **Remote State**: Stored in an Azure Blob Storage container (`tfstate`) with per-cluster isolation (`aks/<cluster_name>.tfstate`).

## Prerequisites

1. An **Azure Subscription**.
2. An **Azure Service Principal** with `Contributor` and `User Access Administrator` (or `Owner`) role.
3. An **Azure Storage Account** and Blob container for Terraform backend state.

> **Tip:** You can provision the Service Principal and Storage Account automatically using the `Setup Azure Service Principal & Backend` workflow, via Azure CLI ([`../azure-service-principal/`](../azure-service-principal/README.md)), or in the Azure Portal with Playwright (`cd e2e && npm run azure:credentials`, see below).
>
> **MFA:** Azure requires multi-factor authentication for accounts that create or change resources. Turn it on for the account you sign in with.

## Manual Usage

### 1. Set Azure Environment Variables

```bash
export ARM_SUBSCRIPTION_ID="<your-subscription-id>"
export ARM_TENANT_ID="<your-tenant-id>"
export ARM_CLIENT_ID="<your-service-principal-app-id>"
export ARM_CLIENT_SECRET="<your-service-principal-password>"
```

### 2. Initialize Terraform

```bash
terraform init \
  -backend-config="resource_group_name=<tfstate-rg>" \
  -backend-config="storage_account_name=<tfstate-storage-account>" \
  -backend-config="container_name=tfstate" \
  -backend-config="key=aks/crack-detection-cluster.tfstate"
```

### 3. Plan & Apply

```bash
terraform plan \
  -var="cluster_name=crack-detection-cluster" \
  -var="location=eastus" \
  -out=tfplan

terraform apply tfplan
```

### 4. Connect to AKS

```bash
az aks get-credentials --resource-group crack-detection-cluster-rg --name crack-detection-cluster --overwrite-existing
kubectl get nodes
```

### 5. Destroy

```bash
# Clean up Kubernetes load balancers and ingresses first
kubectl delete ingress --all --all-namespaces || true
kubectl delete svc --all --all-namespaces --field-selector metadata.name!=kubernetes || true

terraform plan -destroy -var="cluster_name=crack-detection-cluster" -out=tfplan
terraform apply tfplan
```

## Pipeline

**Deploy Azure (AKS) Cluster** ([`.github/workflows/deploy-azure-cluster.yaml`](../.github/workflows/deploy-azure-cluster.yaml)) runs the same steps: Actions → Deploy Azure (AKS) Cluster → Run workflow. Inputs: `action` (`apply` / `destroy`), `cluster_name`, `azure_subscription_id`, `azure_tenant_id`, `azure_client_id`, `azure_client_secret`, `azure_resource_group` (blank = `<cluster_name>-rg`), `azure_storage_account`, `azure_location` (default `eastus`).

## Automated with Playwright

The tests in [`e2e/`](../e2e/README.md) do the Portal steps and start the pipeline (run from `e2e/`, after `npm run use <profile>` or with `PROFILE=<profile>` in front):

```bash
npm run azure:all                   # app registration + secret -> Contributor + User Access Administrator -> state storage -> AKS cluster
npm run azure:credentials           # only the service principal, secret, roles and state storage; npm run azure:cluster then creates the cluster
npm run azure:cluster:destroy       # delete the AKS cluster
npm run azure:credentials:destroy   # then: delete the roles and the app registration; the state storage stays
```
