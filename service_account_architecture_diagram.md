# GCP Service Account Architecture & Provisioning Hierarchy

This document provides a clear, full-name architectural layout and sequence flow for GCP Service Account role delegation and infrastructure provisioning.

---

## 1. Service Account Hierarchy & Role Delegation Diagram

```mermaid
graph TD
    subgraph Level1["Level 1: Administrative Control Plane"]
        MainSA["Main Admin Service Account<br/>(secrets.MAHESH_GCP_SERVICE_ACCOUNT_KEY)"]
        
        subgraph MainRoles["Admin IAM Roles (Full Project Control)"]
            OwnerRole["Owner"]
            IAMAdminRole["Project IAM Admin"]
            SAAdminRole["Service Account Admin"]
            SAKeyAdminRole["Service Account Key Admin"]
            UsageAdminRole["Service Usage Admin"]
        end

        MainSA --> OwnerRole
        MainSA --> IAMAdminRole
        MainSA --> SAAdminRole
        MainSA --> SAKeyAdminRole
        MainSA --> UsageAdminRole
    end

    subgraph Level2["Level 2: Target Deployment Service Account"]
        TargetSA["Target Deployment Service Account<br/>(e.g., crack-detection-1@project.iam.gserviceaccount.com)"]
        
        subgraph TargetRoles["Assigned Target IAM Roles"]
            CompRole["Compute Engine Service Agent"]
            CRRole["Container Registry Service Agent"]
            GKERole["Kubernetes Engine Service Agent"]
            StoreRole["Storage Admin"]
        end

        TargetSA --> CompRole
        TargetSA --> CRRole
        TargetSA --> GKERole
        TargetSA --> StoreRole
    end

    subgraph Level3["Level 3: Infrastructure & Application Workloads"]
        GKECluster["GKE Kubernetes Cluster<br/>(crack-detection-cluster)"]
        Containers["Google Container Registry<br/>(Docker Images)"]
        TFState["GCS Storage Buckets<br/>(Terraform State Files)"]
        HelmApps["Kubernetes Application Workloads<br/>(masterChart & nfsServerChart)"]
    end

    %% Hierarchy Relationships
    MainSA ==>|1. Provisions Service Account & Assigns Roles| TargetSA
    
    TargetSA ==>|2. Provisions Compute & Nodes| GKECluster
    TargetSA ==>|3. Stores & Retrieves State| TFState
    TargetSA ==>|4. Manages Container Images| Containers
    TargetSA ==>|5. Deploys Helm Applications| HelmApps
```

---

## 2. End-to-End Workflow Execution Sequence

```mermaid
sequenceDiagram
    autonumber
    actor Developer as DevOps Engineer
    participant CreationWF as Workflow: Setup GCP Service Account
    participant MainSA as Main Admin Service Account
    participant TargetSA as Target Deployment Service Account
    participant ClusterWF as Workflow: Deploy GCP (GKE) Cluster
    participant GCPProject as GCP Target Project

    Note over Developer, GCPProject: STEP 1: Service Account & Role Provisioning
    Developer->>CreationWF: Trigger workflow with Project ID, Account Name & SA Name
    CreationWF->>MainSA: Authenticate using Main SA Key
    Note over MainSA: Main SA uses Admin Roles:<br/>• Owner<br/>• Project IAM Admin<br/>• Service Account Admin<br/>• Service Account Key Admin<br/>• Service Usage Admin
    MainSA->>GCPProject: Enable APIs (compute, container, iam, cloudresourcemanager, etc.)
    MainSA->>GCPProject: Create Target Service Account (e.g. crack-detection-1)
    MainSA->>GCPProject: Bind Roles to Target SA:<br/>• Compute Engine Service Agent<br/>• Container Registry Service Agent<br/>• Kubernetes Engine Service Agent<br/>• Storage Admin
    GCPProject-->>CreationWF: Target Service Account Provisioned & Roles Assigned

    Note over Developer, GCPProject: STEP 2: Cluster Provisioning & Application Deployment
    Developer->>ClusterWF: Trigger cluster workflow with Target SA Key
    ClusterWF->>TargetSA: Authenticate using Target SA Key
    Note over TargetSA: Target SA uses Assigned Roles:<br/>• Compute Engine Service Agent<br/>• Container Registry Service Agent<br/>• Kubernetes Engine Service Agent<br/>• Storage Admin
    TargetSA->>GCPProject: Provision GKE Cluster & Node Pools
    TargetSA->>GCPProject: Manage GCS Backend State Buckets
    TargetSA->>GCPProject: Pull Docker Images & Deploy Helm Charts
    GCPProject-->>ClusterWF: Cluster & Workloads Successfully Deployed
```

---

## 3. Role Breakdown & Purpose Matrix

### **Level 1: Main Admin Service Account**
Used by **`setup-gcp-service-account.yaml`** to perform administrative bootstrap operations.

| Full Role Display Name | GCP Technical Identifier | Purpose & Access Scope |
| :--- | :--- | :--- |
| **Owner** | `roles/owner` | Provides full access to all project resources. |
| **Project IAM Admin** | `roles/resourcemanager.projectIamAdmin` | Allows assigning and managing IAM role bindings for created service accounts. |
| **Service Account Admin** | `roles/iam.serviceAccountAdmin` | Allows creating, deleting, and managing custom Service Accounts. |
| **Service Account Key Admin** | `roles/iam.serviceAccountKeyAdmin` | Allows creating and managing Service Account JSON credential keys. |
| **Service Usage Admin** | `roles/serviceusage.serviceUsageAdmin` | Allows enabling required Google Cloud APIs (`compute`, `container`, `iam`, etc.). |

---

### **Level 2: Target Deployment Service Account**
Created dynamically (e.g., `crack-detection-1`, `crack-detection-3`) and used by **`deploy-gcp-cluster.yaml`** for routine infrastructure provisioning and app deployment.

| Full Role Display Name | GCP Technical Identifier | Purpose & Access Scope |
| :--- | :--- | :--- |
| **Compute Engine Service Agent** | `roles/compute.serviceAgent` | Allows managing Virtual Machines, VPC networks, firewalls, and load balancers for GKE nodes. |
| **Container Registry Service Agent** | `roles/containerregistry.ServiceAgent` | Allows storing, pulling, and pushing Docker container images. |
| **Kubernetes Engine Service Agent** | `roles/container.serviceAgent` | Allows GKE control plane operations to manage Kubernetes cluster nodes and workloads. |
| **Storage Admin** | `roles/storage.admin` | Full control over Google Cloud Storage (GCS) buckets used for Terraform backend state files. |

---

## 4. Automated with Playwright (`e2e/`)

The Playwright tests in [`e2e/`](e2e/README.md) use a **simpler, single-account setup** instead of Levels 1 and 2 above: there is no main admin service account and no **Setup GCP Service Account** run. You sign in to the GCP Console yourself (as a project Owner) and the test creates **one** service account that the cluster pipeline and the app deploy both use.

| Full Role Display Name | GCP Technical Identifier | Why |
| :--- | :--- | :--- |
| **Kubernetes Engine Admin** | `roles/container.admin` | Create/delete the GKE cluster; Helm installs and ClusterRoles for the app |
| **Compute Admin** | `roles/compute.admin` | Node VMs, network, firewall, static IP, load balancer |
| **Service Account User** | `roles/iam.serviceAccountUser` | Let the nodes run as the compute service account |
| **Storage Admin** | `roles/storage.admin` | Terraform state bucket |
| **DNS Administrator** | `roles/dns.admin` | DNS zone and records for the app |

No Owner, no Service Account Admin, no Service Account Key Admin.

| Command (run from `e2e/`) | What it does |
| :--- | :--- |
| `npm run gcp:all` | Turns on the required APIs, creates or reuses the service account (`GCP_SERVICE_ACCOUNT_ID` in `e2e/.env.<profile>.gcp`) with the 5 roles, creates a **new JSON key every run** (older keys the test made are deleted), writes the single-line base64, creates the Terraform state bucket if missing, then starts **Deploy GCP (GKE) Cluster** with that key filled in and follows it until the GKE cluster is ready. |
| `npm run gcp:credentials` | Only the account, roles, key and bucket (no cluster). `npm run gcp:cluster` then creates the cluster with that key. |
| `npm run gcp:cluster:destroy` | Deletes the GKE cluster with the same pipeline (`action = destroy`). |
| `npm run gcp:credentials:destroy` | After the cluster is gone: removes the service account's 5 role bindings, deletes the account (and so all its keys) and the local key files. The state bucket is kept; `npm run gcp:all` creates everything again. |

You sign in to Google and GitHub yourself when the terminal says **ACTION NEEDED**; the GitHub **Run workflow** form is pre-filled with the key. Details: [e2e/README.md](e2e/README.md), section 6.
