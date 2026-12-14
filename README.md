# Multi-Cloud Kubernetes Infrastructure & Deployment Guide (GCP / DigitalOcean / Azure AKS / AWS EKS)

This repository contains the Infrastructure-as-Code (IaC) workflows and Terraform configurations to bootstrap Cloud Credentials and provision production Kubernetes Clusters (GKE, DOKS, AKS, EKS) for the Crack Detection Application.

For a detailed visual mapping of the IAM role hierarchy and architecture for GCP, refer to the [Service Account Architecture Diagram](service_account_architecture_diagram.md).

> **Automated (Playwright):** [`e2e/`](e2e/README.md) does the manual GCP Console, DigitalOcean, Azure Portal and AWS Console steps (service account, roles, key; API token, Spaces key; service principal, secret, roles; IAM user, policies, access key) in a real browser, then starts that cloud's cluster pipeline (`deploy-<cloud>-cluster.yaml`) and follows it. GCP: `cd e2e && npm run gcp:all` (one cluster service account + new key + cluster, see [the architecture diagram](service_account_architecture_diagram.md#4-automated-with-playwright-e2e)); DigitalOcean: `cd e2e && npm run digitalocean:all`; Azure: `cd e2e && npm run azure:all`; AWS: `cd e2e && npm run aws:all`. See [e2e/README.md](e2e/README.md).
>
> **Any cloud account:** each person's accounts are a *profile* (`piyush`, `mahesh`). Choose one with `cd e2e && npm run use <profile>`, then run the commands above. A new GCP project or a new DigitalOcean, Azure or AWS account needs only new `e2e/.env.<profile>.<cloud>` files (for GCP just `GCP_PROJECT_ID`) - no code changes. See [e2e/PROFILES.md](e2e/PROFILES.md).

---

## Supported Cloud Providers

| Cloud Provider | Cluster Type | Terraform Directory | Phase 1 Setup | Backend State |
| :--- | :--- | :--- | :--- | :--- |
| **Google Cloud (GCP)** | GKE | [`gcp-cluster/`](gcp-cluster/) | [`setup-gcp-service-account.yaml`](.github/workflows/setup-gcp-service-account.yaml) | Google Cloud Storage (GCS) |
| **DigitalOcean** | DOKS | [`digitalocean-cluster/`](digitalocean-cluster/) | API token & Spaces key (control panel, no setup workflow) | DigitalOcean Spaces (S3 compatible) |
| **Microsoft Azure** | AKS | [`azure-cluster/`](azure-cluster/) | [`setup-azure-service-principal.yaml`](.github/workflows/setup-azure-service-principal.yaml) | Azure Blob Storage (`azurerm`) |
| **Amazon Web Services** | EKS | [`aws-cluster/`](aws-cluster/) | [`setup-aws-iam-user.yaml`](.github/workflows/setup-aws-iam-user.yaml) | Amazon S3 + DynamoDB lock (`s3`) |

---

## Prerequisites

### For GCP:
1. A **GCP Project** created (e.g., `concrete-detection-8`).
2. *(Manual path only - not needed with `cd e2e && npm run gcp:all`)* A **Main Admin Service Account** key with required admin roles (`Owner`, `Project IAM Admin`, `Service Account Admin`, `Service Account Key Admin`, `Service Usage Admin`).
3. A **GCS Bucket** to hold Terraform state files. The manual path uses `crack-detection-terraform` (or `crack-detection-terraform-1`); `npm run gcp:credentials` creates `<project id>-terraform-state` if missing (or the name in `GCP_BACKEND_BUCKET`).

### For DigitalOcean:
1. A **DigitalOcean Personal Access Token** with read/write access.
2. DigitalOcean **Spaces Access Key** and **Secret Key** for Terraform backend state. The pipeline finds (or creates) a `terraform-crack-detection*` Spaces bucket with that key.

### For Azure (AKS):
1. An active **Azure Subscription**.
2. An **Azure Service Principal** with `Contributor` and `User Access Administrator` permissions on the subscription (can be auto-generated in Phase 1).
3. An **Azure Storage Account** and Blob container (`tfstate`) for Terraform backend state (can be auto-generated in Phase 1).

### For AWS (EKS):
1. An active **AWS Account**.
2. An **admin IAM access key** (for Phase 1 only), passed as workflow inputs.
3. A **deployer IAM user** with `PowerUserAccess` + `IAMFullAccess`, an **S3 bucket** and a **DynamoDB lock table** (all auto-generated in Phase 1).

---

## Deployment Process

Deploying the infrastructure is done in two phases using Gitea / GitHub Actions workflows.

---

### Phase 1: Service Account & Cloud Credentials Provisioning

#### Option A: Google Cloud (GCP)

> **Automated (replaces Phase 1 and the cluster step):** `cd e2e && npm run gcp:all` creates **one** cluster service account in the Console (Kubernetes Engine Admin, Compute Admin, Service Account User, Storage Admin, DNS Administrator - no admin account, no Setup GCP Service Account run), a new JSON key + base64, the state bucket, and starts the cluster pipeline with that key. See [section 4 of the architecture diagram](service_account_architecture_diagram.md#4-automated-with-playwright-e2e).

1. Navigate to the **Actions** tab in the Gitea/GitHub interface.
2. Select the **`Setup GCP Service Account`** workflow.
3. Click **Run workflow** and fill in the parameters:
   * **Terraform action**: `apply`
   * **GCP Account Name**: Choose `maheshrajannan`, `empowerinnovate`, or select `custom`.
   * **GCP Project ID**: The ID of your target project (e.g., `concrete-detection-8`).
   * **GCS bucket name**: Select one of the defaults (`crack-detection-terraform`, `crack-detection-terraform-1`) or `custom`.
   * **GCP Service Account Name**: The name of the new deployment SA to be created (e.g., `crack-detection-1`).
   * **GCP Service Account JSON key (base64)**: (Optional) Paste the base64-encoded JSON key. If left blank, falls back to `MAHESH_GCP_SERVICE_ACCOUNT_KEY` secret.
4. Click **Run Workflow**.
5. Once complete, copy the generated service account JSON key from your GCP console and encode it to base64:
   ```bash
   # Linux
   base64 -w 0 key.json
   # macOS
   base64 -i key.json | tr -d '\n'
   ```

#### Option B: Microsoft Azure

> **Automated:** `cd e2e && npm run azure:credentials` creates the service principal, secret, roles and state storage in the Azure Portal (`npm run azure:all` also creates the cluster).

1. Navigate to the **Actions** tab.
2. Select the **`Setup Azure Service Principal & Backend`** workflow.
3. Click **Run workflow** and fill in the parameters:
   * **Terraform action**: `apply`
   * **Azure Subscription ID**: Your Azure Subscription ID.
   * **Azure Tenant ID**: Your Azure Tenant / Directory ID.
   * **Target Storage Account**: Name for the Terraform backend storage (e.g., `cracktfstatesa`).
   * **Target Service Principal**: Name for the new AKS deployment SP (e.g., `crack-detection-aks-sp`).
4. Click **Run Workflow**.
5. Note the generated `azure_client_id`, `azure_client_secret`, and `azure_storage_account` from the workflow summary.

*(Alternative: You can also bootstrap Azure locally in 30 seconds using [`azure-service-principal/bootstrap-azure.sh`](azure-service-principal/bootstrap-azure.sh).)*

#### Option C: Amazon Web Services (AWS)

> **Automated:** `cd e2e && npm run aws:credentials` creates the deployer IAM user, its policies, an access key, the S3 state bucket and the lock table (`npm run aws:all` also creates the cluster).

1. Navigate to the **Actions** tab.
2. Select the **`Setup AWS IAM User & Backend`** workflow.
3. Click **Run workflow** and fill in the parameters:
   * **Terraform action**: `apply`
   * **AWS Admin Access Key ID / Secret**: Access key of an existing IAM user with `AdministratorAccess`.
   * **AWS Region**: e.g. `us-east-1`.
   * **S3 bucket name**: Globally unique bucket for Terraform state (e.g. `crack-detection-tfstate`).
   * **DynamoDB table**: Lock table name (default `crack-detection-tflock`).
   * **IAM user name**: Name for the new EKS deployer user (e.g. `crack-detection-eks-deployer`).
4. Click **Run Workflow**.
5. In the AWS console go to **IAM → Users → `<user>` → Security credentials → Create access key**, and keep the key ID and secret for Phase 2.
6. Keep the default lock table name `crack-detection-tflock` — the deploy workflow always uses that name.

*(Alternative: bootstrap AWS locally — including the access key — using [`aws-iam-user/bootstrap-aws.sh`](aws-iam-user/bootstrap-aws.sh).)*

#### Option D: DigitalOcean

> **Automated:** `cd e2e && npm run digitalocean:credentials` creates the API token and the Spaces key in the control panel (`npm run digitalocean:all` also creates the cluster).

There is no setup workflow for DigitalOcean. In the [control panel](https://cloud.digitalocean.com/):
1. **API → Tokens → Generate New Token** with read and write scope. Keep the token for Phase 2 (`do_token`).
2. **Spaces Object Storage → Access Keys → Create Access Key** with full access. Keep the access key and secret for Phase 2 (`do_access_key`, `do_secret_key`).
3. Nothing else: the deploy workflow finds a `terraform-crack-detection*` bucket the key can see, or creates one.

---

### Phase 2: Kubernetes Cluster Provisioning (GKE / DOKS / AKS / EKS)

Each cloud has its own workflow. Each cluster receives an isolated backend state file based on its `cluster_name`, allowing multiple clusters to run simultaneously.

| Cloud | Workflow (Actions tab) | File |
| --- | --- | --- |
| GCP (GKE) | **Deploy GCP (GKE) Cluster** | `.github/workflows/deploy-gcp-cluster.yaml` |
| DigitalOcean (DOKS) | **Deploy DigitalOcean (DOKS) Cluster** | `.github/workflows/deploy-digitalocean-cluster.yaml` |
| Azure (AKS) | **Deploy Azure (AKS) Cluster** | `.github/workflows/deploy-azure-cluster.yaml` |
| AWS (EKS) | **Deploy AWS (EKS) Cluster** | `.github/workflows/deploy-aws-cluster.yaml` |

1. Navigate to the **Actions** tab.
2. Select your cloud's workflow from the table above.
3. Click **Run workflow** and fill in the parameters:
   * **Action**: `apply` (to create/update) or `destroy` (to delete)
   * **Cluster name**: Name of your cluster (e.g., `crack-detection-cluster`). *Note: Specifying a unique cluster name provisions a new independent cluster without affecting existing clusters. Re-using an existing name updates that specific cluster.*

#### Cloud-specific inputs (each workflow shows only its own):
* **For GCP**:
  * `gcp_account_name` / `gcp_custom_account_name`: account label for the logs (`custom` = use the custom name)
  * `gcp_project_id`: Target GCP Project ID
  * `gcp_sa_key_base64`: Base64 encoded JSON key from Phase 1 (blank = repository secret)
  * `gcp_backend_bucket` / `gcp_custom_backend_bucket`: GCS bucket for backend state (`custom` = use the custom name)
  * `gcp_cluster_zone`: e.g. `us-central1-a`
* **For DigitalOcean**:
  * `do_token`: DigitalOcean API Token
  * `do_access_key`: Spaces access key
  * `do_secret_key`: Spaces secret key
  * `do_cluster_region`: default `nyc1`. If DigitalOcean has no capacity there, the workflow tries other regions (`nyc1 tor1 sfo3 ams3 fra1 lon1 blr1 sgp1 syd1`)
* **For Azure**:
  * `azure_subscription_id`: Azure Subscription ID
  * `azure_tenant_id`: Azure Tenant ID
  * `azure_client_id`: Service Principal Application (Client) ID
  * `azure_client_secret`: Service Principal Secret / Password
  * `azure_resource_group`: Resource group for AKS (blank = `<cluster_name>-rg`, created if missing)
  * `azure_storage_account`: Storage Account name for backend state
  * `azure_location`: Azure region (e.g. `eastus`)
* **For AWS**:
  * `aws_access_key_id`: Deployer IAM user Access Key ID from Phase 1
  * `aws_secret_access_key`: Deployer IAM user Secret Access Key
  * `aws_region`: AWS region (e.g. `us-east-1`)
  * `aws_state_bucket`: S3 bucket for backend state (default `crack-detection-tfstate`; the lock table is always `crack-detection-tflock`)

4. Click **Run Workflow**.

This will automatically:
* Provision the Kubernetes Cluster with autoscaling node pools using isolated backend state (`gke/<cluster_name>`, `DO-cluster/<cluster_name>.tfstate`, `aks/<cluster_name>.tfstate`, `eks/<cluster_name>.tfstate`).
* Retry `terraform init` up to 4 times when the Terraform registry times out or answers 502/503.
* Configure networking, identities, and cluster credentials.
* Output the cluster connect command for `kubectl`.

---

## Cluster Connect Commands

Once the pipeline successfully finishes:

### GKE (Google Cloud):
```bash
gcloud container clusters get-credentials <cluster_name> --zone <zone> --project <project_id>
```

### DOKS (DigitalOcean):
```bash
doctl auth init -t <YOUR_DO_TOKEN>
doctl kubernetes cluster kubeconfig save <cluster_name>
```

### AKS (Azure):
```bash
az login --service-principal -u <azure_client_id> -p <azure_client_secret> --tenant <azure_tenant_id>
az aks get-credentials --resource-group <cluster_name>-rg --name <cluster_name> --overwrite-existing
kubectl get nodes
```

### EKS (AWS):
```bash
aws configure   # use the deployer IAM user's access key
aws eks update-kubeconfig --region <aws_region> --name <cluster_name>
kubectl get nodes
```

---

## Troubleshooting & Verification

### 1. Verification of Input Token Preview
During workflow execution, the `Verify Input Token` / preview steps print a spaced preview of the provided base64 keys/secrets to the execution logs (e.g., `e w o g I C J 0 e X B l I j o`). Use this preview to confirm that your pasted token is intact without exposing full credentials.

### 2. `terraform init` fails with a registry timeout or `502`
A temporary problem at `registry.terraform.io`. Every deploy workflow already retries `init` up to 4 times (30, 60, 90 s apart). If all tries fail, run the workflow again a few minutes later.

### 3. Managed Certificate Status: `FailedNotVisible` (GCP)
If your managed SSL certificate shows `FailedNotVisible` and the app is not loading:
1. Get your ingress external IP address:
   ```bash
   kubectl describe ingress concrete-gallery-ingress
   ```
2. Note the IP address (e.g. `8.233.148.110`).
3. Log into your domain registrar (e.g., Namecheap, Hostinger) and point the DNS `A Record` for your domain (e.g., `maheshconcretegallery.online`) to that IP address.
4. Google will automatically verify ownership and activate the SSL certificate.
