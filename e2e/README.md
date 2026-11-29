# E2E automation (Playwright): GCP, DigitalOcean, Azure and AWS clusters

These Playwright tests do the **manual steps** for this repo in a real Chrome window, so you don't have to click through them. They then start the existing **Deploy Kubernetes Cluster** pipeline and follow it to the end.

| Cloud | What the tests do for you | Then |
| --- | --- | --- |
| **GCP (GKE)** | As in [`service_account_architecture_diagram.md`](../service_account_architecture_diagram.md): **main admin service account** with its 5 roles + key (separate step), then the **Setup GCP Service Account** pipeline creates the **target deployment account** (`crack-detection-1`) with its 4 roles, and the test downloads its key as single-line base64 | Start **Deploy Kubernetes Cluster** with `provider = gcp` and the target account's key, and follow the run |
| **DigitalOcean (DOKS)** | In the DigitalOcean control panel: create or reuse an API token and a Spaces access key | Start **Deploy Kubernetes Cluster** with `provider = digitalocean` and follow the run |
| **Azure (AKS)** | In the Azure Portal: create or reuse the app registration (service principal), create a client secret, and give it **Contributor** + **User Access Administrator** on the subscription | Start **Deploy Kubernetes Cluster** with `provider = azure` and follow the run |
| **AWS (EKS)** | In the AWS Console: create or reuse the deployer IAM user, give it **PowerUserAccess** + **IAMFullAccess**, and create an access key | Start **Deploy Kubernetes Cluster** with `provider = aws` and follow the run |

They only **create or delete the cluster**. Deploying the app is a separate step.

Key points:

- **Signing in:** **you sign in yourself**, so no passwords or tokens go into any file.
- **Reuse:** **nothing is created twice**. An existing service account, a still-active key and still-working DigitalOcean, Azure and AWS credentials are reused.
- **The GitHub form:** the test **pre-fills it and waits for you** to check it and click **Run workflow**.

---

## Contents

1. [Prerequisites](#1-prerequisites)
2. [One-time setup](#2-one-time-setup)
3. [Signing in](#3-signing-in)
4. [Quick start (copy-paste runbook)](#4-quick-start-copy-paste-runbook)
5. [All npm commands](#5-all-npm-commands)
6. [GCP flow in detail](#6-gcp-flow-in-detail)
7. [DigitalOcean flow in detail](#7-digitalocean-flow-in-detail)
8. [Azure (AKS) flow in detail](#8-azure-aks-flow-in-detail)
9. [AWS (EKS) flow in detail](#9-aws-eks-flow-in-detail)
10. [The GitHub "Run workflow" step](#10-the-github-run-workflow-step)
11. [Settings (.env)](#11-settings-env)
12. [Files the tests create](#12-files-the-tests-create)
13. [Troubleshooting](#13-troubleshooting)
14. [Project layout](#14-project-layout)

---

## 1. Prerequisites

| | Needed for | Notes |
| --- | --- | --- |
| Node.js 18+ and npm | everything | `node --version` |
| Google Chrome | everything | Google rejects Playwright's own Chromium. Install with `npx playwright install chrome` if needed. |
| GitHub account with **write** access to `EmpowerInnovate/concrete-detection-infra` | starting the pipeline | Read-only accounts don't see **Run workflow**. Use PIYUSH9090. |
| GCP project with billing (the state bucket and the IAM API are set up by `npm run main-sa`) | GCP | A Google account with **Owner** on the project |
| DigitalOcean account (team) | DigitalOcean | The pipeline creates or finds the Spaces bucket for Terraform state itself |
| `xclip` (optional) | convenience | Puts the key on your clipboard at the GitHub step: `sudo apt install xclip` |
| `gcloud` (optional) | extra GCP checks | Used only if it's signed in to an account that can access the project |

## 2. One-time setup

```bash
cd ~/ClaudeProjects/ConcreteDetectionInfraProject/concrete-detection-infra/e2e
npm install
npx playwright install chrome     # skip if Google Chrome is already installed
cp .env.example .env              # shared settings (GitHub, browser), see section 11
cp .env.gcp.example .env.gcp      # one file per cloud you use - edit the values
cp .env.do.example .env.do
cp .env.azure.example .env.azure
cp .env.aws.example .env.aws
```

The values you usually change, per file:

```bash
# .env (shared)
GITHUB_REPO=EmpowerInnovate/concrete-detection-infra

# .env.gcp
GCP_PROJECT_ID=concrete-detection-8
SA_ID=empowerinnovate-sa-1
SA_DISPLAY_NAME=empowerinnovate-sa-1
APP_SA_NAME=crack-detection-1
GCP_ACCOUNT_NAME=empowerinnovate
GCP_BACKEND_BUCKET=crack-detection-terraform-1
CLUSTER_NAME=crack-detection-cluster
GCP_CLUSTER_ZONE=us-central1-a

# .env.azure
AZ_SUBSCRIPTION_ID=<your subscription id>
```

DigitalOcean and AWS work with the defaults in their templates and need no GCP values.

## 3. Signing in

Nothing in the tests types a password. The browser is visible, and whenever a sign-in is needed the terminal **beeps** and shows a box like this:

```
========================================================================
  ACTION NEEDED: sign in to Google Cloud
  Sign in in the Chrome window, with the Google account that owns the GCP project.
  The run continues by itself once the Cloud Console opens. Waiting up to 10 minutes...
========================================================================
```

Sign in in that Chrome window and the run carries on by itself. Sessions are saved in `.auth/` and reused, so you're asked again only when one expires. This also works partway through a run.

| Service | When you're asked | Saved in | Sign in again with |
| --- | --- | --- | --- |
| Google Cloud | GCP commands | `.auth/gcp-user.json` | `npm run auth` |
| GitHub | commands that start a pipeline | `.auth/github-user.json` | `CLUSTER=1 npm run auth` |
| DigitalOcean | only when a token or Spaces key has to be created | `.auth/do-user.json` | `npm run do:auth` |

## 4. Quick start (copy-paste runbook)

Every block below is run from the `e2e/` folder. When the terminal says **ACTION NEEDED**, do that one thing in the Chrome window (sign in, or click **Run workflow** on the pre-filled GitHub form) and the test continues by itself.

### First time on a computer

```bash
cd ~/ClaudeProjects/ConcreteDetectionInfraProject/concrete-detection-infra/e2e
npm install
npx playwright install chrome            # skip if Google Chrome is already installed
cp -n .env.example .env                  # shared settings: GitHub repo, form, timeouts
cp -n .env.gcp.example .env.gcp          # then edit the cloud files you use
cp -n .env.do.example .env.do
cp -n .env.azure.example .env.azure
cp -n .env.aws.example .env.aws
```

### GCP (GKE)

Set in `.env.gcp`: `GCP_PROJECT_ID`, `SA_ID` (main admin account), `APP_SA_NAME` (cluster account), `GCP_BACKEND_BUCKET`, `CLUSTER_NAME`, `GCP_CLUSTER_ZONE`.

```bash
# 1. Once per project: APIs on -> main admin SA + 5 roles -> JSON key -> base64 -> state bucket
npm run main-sa

# 2. Target SA (Setup GCP Service Account pipeline) + 4 roles -> its key -> GKE cluster
npm run all

# Connect
gcloud container clusters get-credentials <CLUSTER_NAME> --zone <GCP_CLUSTER_ZONE> --project <GCP_PROJECT_ID>
kubectl get nodes

# Delete the cluster (the service accounts, keys and bucket stay)
npm run cluster:destroy
```

Only parts of it:

```bash
npm run app-sa              # target SA + roles + key, no cluster
npm run cluster             # cluster only, with the target key already in output/
NEW_KEY=true npm run main-sa  # force a new main admin key
```

### DigitalOcean (DOKS)

Set in `.env.do`: `DO_CLUSTER_NAME`, `DO_REGION`, `DO_TOKEN_NAME` (default `Playwright_DO_TOKEN`).

```bash
# Everything in one go: API token -> Spaces access key -> state bucket -> cluster pipeline
npm run do:all

# ...or in two separate commands
npm run do:credentials      # API token (Playwright_DO_TOKEN) + Spaces access key + state bucket
npm run do:cluster          # cluster pipeline; token, access key and secret are filled in automatically

# Connect
doctl auth init -t "$(python3 -c 'import json;print(json.load(open("output/do-credentials.json"))["token"])')"
doctl kubernetes cluster kubeconfig save <DO_CLUSTER_NAME>
kubectl get nodes

# Delete the cluster
npm run do:cluster:destroy

# Delete the credentials: Spaces access key + secret and API token (the state bucket is KEPT)
npm run do:credentials:destroy

# New credentials for the same bucket later
npm run do:credentials      # or npm run do:all
```

Existing credentials are reused on every run while they still work; deleted ones are created again.

### Azure (AKS)

Set in `.env.azure`: `AZ_SUBSCRIPTION_ID` (required), `AZ_CLUSTER_NAME`, `AZ_LOCATION`, `AZ_SP_NAME`.

```bash
# Everything in one go: app registration + client secret -> Contributor + User Access Administrator -> cluster pipeline
npm run az:all

# ...or in two separate commands
npm run az:credentials      # service principal + secret + roles
npm run az:cluster          # cluster pipeline with the saved service principal

# Connect
az aks get-credentials --resource-group <AZ_CLUSTER_NAME>-rg --name <AZ_CLUSTER_NAME>
kubectl get nodes

# Delete the cluster
npm run az:cluster:destroy
```

### AWS (EKS)

Set in `.env.aws`: `AWS_CLUSTER_NAME`, `AWS_REGION`, `AWS_IAM_USER` (default `crack-detection-eks-deployer`).

```bash
# Everything in one go: IAM user + PowerUserAccess + IAMFullAccess -> access key -> state bucket name -> cluster pipeline
npm run aws:all

# ...or in two separate commands
npm run aws:credentials     # IAM user + policies + access key + bucket name
npm run aws:cluster         # cluster pipeline with the saved access key

# Connect
aws eks update-kubeconfig --region <AWS_REGION> --name <AWS_CLUSTER_NAME>
kubectl get nodes

# Delete the cluster
npm run aws:cluster:destroy
```

### Useful extras

```bash
GITHUB_FORM=auto npm run do:cluster   # submit the GitHub form without waiting for your click (any cluster command)
npm run report                        # open the last HTML report (screenshots of failures)
npm run auth                          # sign in to Google again (also: do:auth, az:auth, aws:auth)
PROFILE=mahesh npm run all            # another account: .env.mahesh + .env.mahesh.gcp (see below)
```

Creating a cluster takes about 10–20 minutes on GCP, Azure and AWS, and 5–10 minutes on DigitalOcean. The terminal prints the run URL and every status change, and the test passes when the run succeeds.

### Several accounts (profiles)

To run the same flow for more than one account (another Google account, another GCP project, another cloud account), give each one a **profile**. A profile has its own settings file, its own sign-ins and its own keys, so accounts never overwrite each other:

| | Without a profile | With `PROFILE=mahesh` |
| --- | --- | --- |
| Settings | `.env` + `.env.<cloud>` | `.env.mahesh` + `.env.mahesh.<cloud>` |
| Cloud sign-ins (Google, DigitalOcean, Azure, AWS) | `.auth/` | `.auth/mahesh/` |
| Keys and credentials | `output/` | `output/mahesh/` |
| Report and failure screenshots | `playwright-report/`, `test-results/` | `playwright-report/mahesh/`, `test-results/mahesh/` |

The GitHub session is shared, since every profile uses the same repository and pipeline.

```bash
cp .env.example .env.mahesh            # shared settings for that account
cp .env.gcp.example .env.mahesh.gcp    # then set GCP_PROJECT_ID, SA_ID, GCP_ACCOUNT_NAME, ... for that account
PROFILE=mahesh npm run main-sa     # sign in with that Google account when asked
PROFILE=mahesh npm run all
PROFILE=mahesh npm run cluster:destroy
```

Every `npm run` command works with `PROFILE=...` in front, for all clouds (e.g. `PROFILE=client2 npm run aws:all`). Set `PROFILE` in the shell, not inside a `.env` file. `.env.<profile>` and `.env.<profile>.<cloud>` files are gitignored.

**Checking that it works for an account.** For each profile:

1. `PROFILE=<p> npm run main-sa`: passes, and `output/<p>/<SA_ID>-key.json.b64` exists.
2. `PROFILE=<p> npm run all`: passes, and the GitHub run is green. The tests themselves check the roles on the IAM page and that the key decodes to the right account and project.
3. Run `PROFILE=<p> npm run all` **again**: it should say *already exists … using it* and *Reusing key …*, start no Setup pipeline and create no new key. This shows nothing is created twice.
4. Connect: `gcloud container clusters get-credentials <cluster> --zone <zone> --project <project>` then `kubectl get nodes`.
5. `PROFILE=<p> npm run cluster:destroy` when you're done.

If two profiles use the **same GCP project**, give them different `CLUSTER_NAME`s. If your local `gcloud` is signed in as an account that can't see a profile's project, the test just uses the Console; set `VERIFY_WITH_GCLOUD=false` in that `.env.<p>.gcp` to skip `gcloud` entirely.

## 5. All npm commands

Run them from the `e2e/` folder.

### GCP

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run main-sa` | **Level 1 (separate step):** main admin service account `SA_ID` + its 5 roles → JSON key + single-line base64 (plus the form-validation test). Run it once; later runs reuse everything. | no |
| `npm run all` | **Levels 2 + 3:** **Setup GCP Service Account** (with the main admin key) → target account `crack-detection-1` + its 4 roles → its JSON key + base64 → **Deploy Kubernetes Cluster** (`provider = gcp`, `action = apply`) with **the target key** → follows the run. Needs `npm run main-sa` first. | yes (1–2) |
| `npm run app-sa` | Only Level 2: target account + roles + its key, no cluster | yes |
| `npm run cluster` | Only the cluster pipeline (`apply`), with the target key already in `output/` | yes |
| `npm run cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the GKE cluster** (target key) | yes |
| `npm run all:admin` | Old shortcut: main admin SA + key → cluster pipeline **with the admin key** (no target account) | yes |
| `npm run sa`, `npm test` | Same as `npm run main-sa`. With `SA_ID` unset, `npm test` uses a throw-away account that's deleted afterwards. | no |
| `npm run auth` | Sign in to Google again (`CLUSTER=1 npm run auth` also signs in to GitHub again) | no |

### DigitalOcean

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run do:all` | **Full DigitalOcean flow:** API token → Spaces access key → state bucket → **Deploy Kubernetes Cluster** (`provider = digitalocean`, `action = apply`) → follows the run | yes |
| `npm run do:credentials` | Only the API token, Spaces access key and state bucket, reused if they still work/exist | no |
| `npm run do:cluster` | Only the pipeline (`apply`), with the saved credentials | yes |
| `npm run do:cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the DOKS cluster** | yes |
| `npm run do:credentials:destroy` | **Deletes** the Spaces access key (ID + secret) and the API token. The state bucket is **kept**. | no |
| `npm run do:auth` | Sign in to DigitalOcean again | no |

### Azure (AKS)

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run az:all` | **Full Azure flow:** app registration + client secret → Contributor + User Access Administrator → **Deploy Kubernetes Cluster** (`provider = azure`, `action = apply`) → follows the run | yes |
| `npm run az:credentials` | Only the Portal part: app registration, secret and roles, reused if they still work | no |
| `npm run az:cluster` | Only the pipeline (`apply`), with the saved credentials | yes |
| `npm run az:cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the AKS cluster** | yes |
| `npm run az:auth` | Sign in to the Azure Portal again | no |

### AWS (EKS)

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run aws:all` | **Full AWS flow:** deployer IAM user + PowerUserAccess + IAMFullAccess → access key → state bucket name → **Deploy Kubernetes Cluster** (`provider = aws`, `action = apply`) → follows the run | yes |
| `npm run aws:credentials` | Only the console part: IAM user, policies, access key and bucket name, reused if they still work | no |
| `npm run aws:cluster` | Only the pipeline (`apply`), with the saved access key | yes |
| `npm run aws:cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the EKS cluster** | yes |
| `npm run aws:auth` | Sign in to the AWS Console again | no |

### Tools

| Command | What it does |
| --- | --- |
| `npm run report` | Opens the HTML report of the last run, with screenshots, video and trace of any failure |
| `npm run test:debug` | Runs step by step in the Playwright Inspector |
| `npm run test:headless` | Runs without a visible browser. Sign-ins must already be saved, because nobody can sign in. |
| `npm run codegen` | Records locators in the GCP Console, for when Google changes a page |
| `npm run typecheck` | TypeScript check |

**One-off settings** go in front of any command, for example:

```bash
CLUSTER_NAME=test-cluster npm run all             # another GKE cluster name
DO_CLUSTER_NAME=test-cluster npm run do:all       # another DOKS cluster name
NEW_KEY=true npm run sa                           # force a new GCP key
DO_NEW_CREDENTIALS=true npm run do:credentials    # force a new DO token + Spaces key
AZ_NEW_SECRET=true npm run az:credentials         # force a new Azure client secret
AWS_NEW_KEY=true npm run aws:credentials          # force a new AWS access key
GITHUB_FORM=auto npm run cluster                  # submit the GitHub form without waiting for you
```

## 6. GCP flow in detail

The flow follows [`service_account_architecture_diagram.md`](../service_account_architecture_diagram.md):

| Level | Account | Roles | Created by | Used by |
| --- | --- | --- | --- | --- |
| 1 | **Main admin SA** (`SA_ID`, e.g. `empowerinnovate-sa-2`) | Owner, Project IAM Admin, Service Account Admin, Service Account Key Admin, Service Usage Admin | `npm run main-sa` (GCP Console) | **Setup GCP Service Account** |
| 2 | **Target deployment SA** (`APP_SA_NAME`, default `crack-detection-1`) | Compute Engine Service Agent, Container Registry Service Agent, Kubernetes Engine Service Agent, Storage Admin | **Setup GCP Service Account** pipeline (Terraform), started by `npm run all` | **Deploy Kubernetes Cluster** |
| 3 | GKE cluster, state bucket, images, Helm apps | — | **Deploy Kubernetes Cluster** with the target key | — |

### Step 1: `npm run main-sa` (main admin service account, separate)

| # | Test | What happens |
| --- | --- | --- |
| 1 | `auth.setup.ts` | Checks the Google session, and asks you to sign in if needed |
| 2 | `gcp-service-account.spec.ts` › 0 | **APIs:** opens **APIs & Services → Library** for each API in `GCP_REQUIRED_APIS` (IAM, Cloud Resource Manager, Service Usage) and clicks **Enable** if it's off. A brand-new project needs this before a service account can be created. |
| 3 | `gcp-service-account.spec.ts` › form validation | Types an invalid ID in **Create service account** and checks that the Console rejects it |
| 4 | `gcp-service-account.spec.ts` › 1 | **Service account `SA_ID`:** creates it if missing; an existing one is **reused, never created again, never deleted**. Then checks the 5 roles on the IAM page and **grants any that are missing** (IAM → Grant access). |
| 5 | `gcp-service-account.spec.ts` › 2 | **JSON key:** reuses a key you still have if it's active in the Console (`SA_KEY_FILE`, or `output/<SA_ID>-key.json`). Otherwise it creates and downloads a new one. Writes `output/<SA_ID>-key.json.b64`, identical to `base64 -w 0`. |
| 6 | `gcp-service-account.spec.ts` › 3 | **Terraform state bucket** (`GCP_BACKEND_BUCKET`): signed in as the main admin account with its new key, checks the bucket. If it doesn't exist it creates it in `GCP_BUCKET_LOCATION` with versioning on and public access blocked. If the name belongs to another project, it stops and asks you to pick another name. |

### Step 2: `npm run all` (target account + cluster)

| # | Test | What happens |
| --- | --- | --- |
| 1 | `auth.setup.ts` | Checks the Google and GitHub sessions, and asks you to sign in if needed |
| 2 | `app-service-account.spec.ts` › 1 | **Target account `crack-detection-1`:** if it already exists **with all 4 roles**, it's reused and no pipeline runs. If it's missing, or a role is missing, the test starts **Setup GCP Service Account** with the **main admin key** (`output/<SA_ID>-key.json.b64`) and waits for you to click **Run workflow**. Terraform creates the account and binds the roles; the test then checks the 4 roles on the IAM page (and grants any still missing there). |
| 3 | `app-service-account.spec.ts` › 2 | **Target key:** reuses `output/crack-detection-1-key.json` if it's still active, otherwise creates a new JSON key, and writes `output/crack-detection-1-key.json.b64` (single line). |
| 4 | `gke-cluster-pipeline.spec.ts` | Opens **Deploy Kubernetes Cluster**, pre-fills `provider = gcp`, the project, zone, bucket, account name and **the target account's base64 key**, then **waits for you** to click **Run workflow** (section 10). Follows the run until it succeeds, then prints the `gcloud ... get-credentials` command. |

**Keys.** Google lets you download a key only once, when it's created. "Reusing a key" therefore means a key file you still have. An account can have at most 10 keys. Use `NEW_KEY=true` to force a new one.

**Another target account:** `APP_SA_NAME=crack-detection-3 npm run all`. Each account gets its own key files in `output/`.

## 7. DigitalOcean flow in detail

`npm run do:all` runs these tests in order. It needs no GCP settings and doesn't sign in to Google.

| # | Test | What happens |
| --- | --- | --- |
| 1 | `do-credentials.spec.ts` › 1 | **API token** (`do_token`): the saved token is reused if the DigitalOcean API still accepts it. Otherwise it creates one in **API → Tokens → Generate New Token**, with full access and the `DO_TOKEN_EXPIRY` expiry. |
| 2 | `do-credentials.spec.ts` › 2 | **Spaces access key** (`do_access_key`, `do_secret_key`): the saved key is reused if Spaces still accepts it (a signed S3 request). Otherwise it creates one in **Spaces Object Storage → Access Keys → Create Access Key**, with full access. |
| 3 | `do-credentials.spec.ts` › 3 | **Terraform state bucket** (Spaces): looks in every Spaces region for the bucket the pipeline uses (`terraform-crack-detection` or `terraform-crack-detection-*`). If there is none, it creates `terraform-crack-detection-<8 chars of your account ID>` in `DO_REGION` with the Spaces key, which is the same name the pipeline would pick. Then it checks the Spaces key can use that bucket. |
| 4 | `do-cluster-pipeline.spec.ts` | Opens **Deploy Kubernetes Cluster**, pre-fills `provider = digitalocean`, the cluster name, region, token and Spaces key, then **waits for you** to click **Run workflow**. Follows the run until it succeeds, then prints the `doctl` connect command. |

The credentials are saved in `output/do-credentials.json`. The control panel opens only when something has to be created, and only then are you asked to sign in to DigitalOcean.

**Deleting the credentials:** `npm run do:credentials:destroy`

1. **Spaces access key** (access key ID + secret): deleted in **Spaces Object Storage → Access Keys**.
2. **API token** (`Playwright_DO_TOKEN`): deleted in **API → Tokens**.

The **state bucket is kept**, so the clusters' Terraform state stays where it is. Each deletion is checked with the DigitalOcean APIs (the old key and token must stop working). If a click doesn't land, the terminal says **ACTION NEEDED**.

**Creating them again:** `npm run do:credentials` (or `npm run do:all`) creates a new `Playwright_DO_TOKEN` and a new Spaces key, finds the **same** bucket with the new key, and saves them. `npm run do:cluster` (or the rest of `do:all`) then puts the token, access key and secret **directly into the pipeline's inputs** (`do_token`, `do_access_key`, `do_secret_key`). Before starting the pipeline it checks the token and key still work, so a deleted one is caught before the run. Without the destroy command, every run reuses the same token and key.

**If the control panel looks different** (DigitalOcean changes it now and then), the terminal says **ACTION NEEDED** with exactly what to click. Do that step by hand: the test still reads the new token or key from the page as soon as DigitalOcean shows it.

**Connect** after `do:all`:

```bash
doctl auth init -t "$(python3 -c 'import json;print(json.load(open("output/do-credentials.json"))["token"])')"
doctl kubernetes cluster kubeconfig save crack-detection-cluster
kubectl get nodes
```

## 8. Azure (AKS) flow in detail

`npm run az:all` runs these tests in order. It needs no GCP settings and doesn't sign in to Google. Only `AZ_SUBSCRIPTION_ID` is required; the tenant is found from the subscription.

| # | Test | What happens |
| --- | --- | --- |
| 1 | `az-credentials.spec.ts` › 1 | **Service principal + secret** (`azure_client_id`, `azure_client_secret`): the saved secret is reused if Azure still accepts it. Otherwise, in **Microsoft Entra ID → App registrations**, it reuses the app `AZ_SP_NAME` (or registers it once), reads the **Application (client) ID**, and adds a **New client secret** in **Certificates & secrets**. |
| 2 | `az-credentials.spec.ts` › 2 | **Roles:** checks the role assignments with the Azure API. A missing role is assigned with the Azure API **as you**, using your Portal sign-in (the same call as **Add role assignment → Review + assign**). Same roles as `azure-service-principal/main.tf`: **Contributor** and **User Access Administrator** at subscription scope. |
| 3 | `az-credentials.spec.ts` › 3 | Checks that the subscription is enabled and that the Terraform state storage account name is yours or still free. |
| 4 | `az-cluster-pipeline.spec.ts` | Opens **Deploy Kubernetes Cluster**, pre-fills `provider = azure`, subscription, tenant, client ID and secret, storage account and location, then **waits for you** to click **Run workflow**. The resource group is left empty, so the pipeline uses `<cluster>-rg`. Follows the run, then prints the `az aks` connect command. |

The credentials are saved in `output/azure-credentials.json`. The Portal opens only when something has to be created, and only then are you asked to sign in.

**You need** permission to register apps in Entra ID and to assign roles on the subscription (**Owner** or **User Access Administrator**). If the Portal looks different, the terminal says **ACTION NEEDED** with exactly what to click; do that step by hand and the test continues by itself (it reads the client ID and secret from the page, and checks the roles with the API).

**Connect** after `az:all`:

```bash
az aks get-credentials --resource-group crack-detection-cluster-rg --name crack-detection-cluster
kubectl get nodes
```

## 9. AWS (EKS) flow in detail

`npm run aws:all` runs these tests in order. It needs no GCP settings and doesn't sign in to Google. Nothing is required in `.env.aws`; the defaults match `aws-iam-user/`.

| # | Test | What happens |
| --- | --- | --- |
| 1 | `aws-credentials.spec.ts` › 1 | **IAM user + access key** (`aws_access_key_id`, `aws_secret_access_key`): the saved key is reused if AWS still accepts it and the user still has both policies (checked with the AWS API). Otherwise, in **IAM → Users**, it reuses `crack-detection-eks-deployer` (or creates it once with **PowerUserAccess** + **IAMFullAccess**), adds a missing policy, and creates an access key (**Command Line Interface (CLI)**), reading the secret after clicking **Show**. |
| 2 | `aws-credentials.spec.ts` › 2 | **State bucket** (`aws_state_bucket`): `crack-detection-tfstate-<account id>` unless `AWS_STATE_BUCKET` is set. Checks it's yours or still free; the pipeline creates the bucket and the lock table if missing. |
| 3 | `aws-cluster-pipeline.spec.ts` | Opens **Deploy Kubernetes Cluster**, pre-fills `provider = aws`, the cluster name, access key, region and bucket, then **waits for you** to click **Run workflow**. Follows the run, then prints the `aws eks` connect command. |

The credentials are saved in `output/aws-credentials.json`. The console opens only when something has to be created, and only then are you asked to sign in (root user, or an IAM user that can manage IAM).

If the console looks different, the terminal says **ACTION NEEDED** with exactly what to click; do that step by hand and the test continues by itself (it reads the new key from the page, or from the **Download .csv file** download). A user can have at most **2 access keys**: if it already has 2, delete an old one when asked.

**Connect** after `aws:all`:

```bash
aws eks update-kubeconfig --region us-east-1 --name crack-detection-cluster
kubectl get nodes
```

## 10. The GitHub "Run workflow" step

All pipeline commands start **Deploy Kubernetes Cluster** like this (`GITHUB_FORM=manual`, the default):

1. Chrome opens the workflow page on GitHub and clicks **Run workflow**.
2. The test pre-fills every input it can. The secret input is also copied to your clipboard if `xclip` is installed.
3. The terminal beeps and shows **ACTION NEEDED** with every value. Values it couldn't fill are marked `*`, and the key file's path is listed.
4. **You** check or enter the inputs and click **Run workflow**. The test waits up to `GITHUB_FORM_WAIT_MIN` minutes (default 20).
5. As soon as your run appears, the test follows it until it finishes. It never reloads the page you're typing in; a background tab watches for your run.

To let the test submit the form itself, use `GITHUB_FORM=auto`.

## 11. Settings (`.env` files)

Settings are split into a shared file and **one file per cloud**. A command reads only the shared file and its own cloud's file, so a value for one cloud can never affect another:

| File | Template | Read by | Contains |
| --- | --- | --- | --- |
| `.env` | `.env.example` | every command | GitHub repo and form, pipeline file, run timeouts, `HEADLESS` |
| `.env.gcp` | `.env.gcp.example` | `main-sa`, `all`, `app-sa`, `cluster`, `cluster:destroy`, `test` | project, service accounts, buckets, GKE cluster |
| `.env.do` | `.env.do.example` | `do:*` | DOKS cluster, region, token and key names |
| `.env.azure` | `.env.azure.example` | `az:*` | subscription, service principal, AKS cluster |
| `.env.aws` | `.env.aws.example` | `aws:*` | IAM user, region, EKS cluster, state bucket |

**Every setting is listed in the templates with its value.** If a file lacks some settings, the run prints a `Note:` naming them and uses the built-in defaults (the same values as in the templates). If both files set a value, the cloud file wins, and a value in front of the command (`NAME=value npm run ...`) beats both. An older single `.env` with every setting in it still works.

The command switches (`CLUSTER`, `CLUSTER_ACTION`, `APP_SA`, `FULL_FLOW`, `DO…`/`AZ…`/`AWS…` switches, `*_ONLY`, `PROFILE`) are set by the npm commands and **must not** be in a `.env` file: there they would apply to every command (e.g. `CLUSTER_ACTION=destroy` would turn `npm run all` into a delete), so the run stops with an error if a `.env` file sets them.

### GCP

| Setting | Default | Meaning |
| --- | --- | --- |
| `GCP_PROJECT_ID` | *(required for GCP)* | Target project |
| `SA_ID` | throw-away `e2e-sa-<random>` | Main admin service account ID (Level 1). Set it to your real account (for example `empowerinnovate-sa-1`). |
| `SA_DISPLAY_NAME` | `SA_ID` | Display name, used only when the account is created |
| `SA_DESCRIPTION` | `Created by Playwright e2e test` | Description, used only when the account is created |
| `CLEANUP` | `true` for throw-away accounts, `false` when `SA_ID` is set | Delete the account after the run. An account that existed before is never deleted. |
| `SA_KEY_FILE` | — | A key file you already have for `SA_ID`, reused while it's active |
| `NEW_KEY` | `false` | Always create a new key |
| `VERIFY_WITH_GCLOUD` | `auto` | Cross-check with `gcloud`: `auto`, `true` or `false` |
| `PAGE_LOAD_TIMEOUT_SEC` | `180` | How long to wait for a slow Console page |
| `APP_SA_NAME` | `crack-detection-1` | Target deployment service account (`all` / `app-sa`) |
| `GCP_REGION` | `us-central1` | Region for **Setup GCP Service Account** |
| `FORCE_APP_SA_PIPELINE` | `false` | Run **Setup GCP Service Account** even if the target account exists with all its roles |
| `APP_SA_KEY_FILE` | — | A key file you already have for the target account |
| `PIPELINE_SA` | `app` (target account) | Whose key the cluster pipeline gets: `app` or `admin` |

### GCP cluster pipeline

| Setting | Default | Meaning |
| --- | --- | --- |
| `CLUSTER_NAME` | `crack-detection-cluster` | GKE cluster name |
| `GCP_CLUSTER_ZONE` | `us-central1-a` | Zone |
| `GCP_BACKEND_BUCKET` | `crack-detection-terraform` | Terraform state bucket (created by `npm run main-sa` if missing) |
| `CREATE_BACKEND_BUCKET` | `true` | Let `npm run main-sa` create the state bucket if it doesn't exist |
| `GCP_BUCKET_LOCATION` | `us-central1` | Location for a new state bucket (region, or `US` / `EU`) |
| `GCP_REQUIRED_APIS` | `iam…, cloudresourcemanager…, serviceusage….googleapis.com` | APIs `npm run main-sa` enables first |
| `GCP_ACCOUNT_NAME` | `empowerinnovate` | Account name shown in the pipeline log |

### DigitalOcean

| Setting | Default | Meaning |
| --- | --- | --- |
| `DO_CLUSTER_NAME` | `crack-detection-cluster` | DOKS cluster name |
| `DO_REGION` | `sfo3` | Region (the pipeline tries others if there's no capacity) |
| `DO_TOKEN_NAME` | `Playwright_DO_TOKEN` | Name of a new API token |
| `DO_TOKEN_EXPIRY` | `90 days` | `30 days`, `60 days`, `90 days`, `1 year` or `No expiry` |
| `DO_SPACES_KEY_NAME` | `crack-detection-terraform` | Name of a new Spaces key |
| `DO_NEW_CREDENTIALS` | `false` | Always create a new token + Spaces key |
| `DO_MANUAL_WAIT_MIN` | `10` | How long to wait if the control panel needs a hand |

### Azure (AKS)

| Setting | Default | Meaning |
| --- | --- | --- |
| `AZ_SUBSCRIPTION_ID` | *(required for Azure)* | Subscription for the cluster |
| `AZ_TENANT_ID` | found from the subscription | Directory (tenant) ID |
| `AZ_SP_NAME` | `crack-detection-aks-sp` | App registration (service principal) name |
| `AZ_SECRET_EXPIRY` | `180 days` | Client secret expiry as offered in the Portal |
| `AZ_CLUSTER_NAME` | `crack-detection-cluster` | AKS cluster name |
| `AZ_LOCATION` | `eastus` | Azure region |
| `AZ_RESOURCE_GROUP` | empty = `<AZ_CLUSTER_NAME>-rg` | Resource group for the AKS cluster |
| `AZ_STORAGE_ACCOUNT` | `cracktf` + 12 characters of the subscription ID | Terraform state storage account |
| `AZ_NEW_SECRET` | `false` | Always create a new client secret |
| `AZ_MANUAL_WAIT_MIN` | `10` | How long to wait if the Portal needs a hand |

### AWS (EKS)

| Setting | Default | Meaning |
| --- | --- | --- |
| `AWS_IAM_USER` | `crack-detection-eks-deployer` | Deployer IAM user (as in `aws-iam-user/`) |
| `AWS_CLUSTER_NAME` | `crack-detection-cluster` | EKS cluster name |
| `AWS_REGION` | `us-east-1` | AWS region |
| `AWS_STATE_BUCKET` | `crack-detection-tfstate-<account id>` | Terraform state bucket (globally unique) |
| `AWS_NEW_KEY` | `false` | Always create a new access key |
| `AWS_MANUAL_WAIT_MIN` | `10` | How long to wait if the console needs a hand |

### GitHub and pipeline runs (all clouds)

| Setting | Default | Meaning |
| --- | --- | --- |
| `GITHUB_REPO` | `EmpowerInnovate/concrete-detection-infra` | Repository with the pipeline |
| `GITHUB_FORM` | `manual` | `manual`: pre-fill and wait for your click. `auto`: submit by itself. |
| `GITHUB_FORM_WAIT_MIN` | `20` | How long to wait for your click |
| `WAIT_FOR_CLUSTER` | `true` | Follow the run until it finishes |
| `CLUSTER_TIMEOUT_MIN` | `45` | How long to follow the run |
| `CLUSTER_ACTION` | `apply` | Set by the `…:destroy` commands (not in any `.env` file) |
| `CLUSTER_WORKFLOW_FILE` | `deploy-kubernetes-cluster.yaml` | Pipeline that creates/deletes the clusters (all clouds) |
| `SA_WORKFLOW_FILE` | `setup-gcp-service-account.yaml` | Pipeline that creates the GCP target account |
| `APP_SA_TIMEOUT_MIN` | `15` | How long to follow the Setup GCP Service Account run |
| `HEADLESS` | `false` | Run without a visible browser |

## 12. Files the tests create

All of these are **gitignored. Never commit them.**

| Path | Contents |
| --- | --- |
| `.env`, `.env.gcp`, `.env.do`, `.env.azure`, `.env.aws` | Your settings (no secrets) |
| `.auth/gcp-user.json`, `.auth/github-user.json`, `.auth/do-user.json`, `.auth/azure-user.json`, `.auth/aws-user.json` | Saved sign-in sessions (cookies) |
| `output/<account>-key.json` | GCP service account JSON key |
| `output/<account>-key.json.b64` | The same key as single-line base64, as the pipeline expects |
| `output/do-credentials.json` | DigitalOcean API token + Spaces access key |
| `output/azure-credentials.json` | Azure subscription, tenant, client ID + secret, storage account |
| `output/aws-credentials.json` | AWS IAM user, account ID, access key + secret, state bucket |
| `test-results/`, `playwright-report/` | Screenshots, videos and traces of failures; opened by `npm run report` |

The key and credential files are readable only by you (mode 600). Delete keys you no longer need on the service account's **Keys** tab, tokens or keys in the DigitalOcean control panel, client secrets under the app registration's **Certificates & secrets**, and access keys on the IAM user's **Security credentials** tab.

## 13. Troubleshooting

| Problem | Fix |
| --- | --- |
| `Missing required env var GCP_PROJECT_ID` | `cp .env.gcp.example .env.gcp` and fill it in. The `do:`, `az:` and `aws:` commands don't need it. |
| `S3 bucket … belongs to another AWS account` | Set `AWS_STATE_BUCKET` in `.env.aws` to another (globally unique) name |
| `Set AZ_SUBSCRIPTION_ID in e2e/.env.azure` | Add your subscription ID (Portal → **Subscriptions**) to `.env.azure` |
| The roles check keeps waiting | Your account can't assign roles on the subscription. Ask an **Owner** to add the two roles to the app, then the test continues. |
| A Google, GitHub or DigitalOcean page says you're signed out | Sign in in Chrome when the terminal says **ACTION NEEDED**, or run `npm run auth` / `npm run do:auth` / `npm run az:auth` / `npm run aws:auth` |
| `… not found - the signed-in GitHub account has no access` | Signed in with the wrong GitHub account. Run `CLUSTER=1 npm run auth` and use one with write access. |
| No **Run workflow** button | The GitHub account needs **write** access to the repository |
| `gcloud: not used - signed in as …, which cannot access project …` | Only a note: the checks are then done in the Console |
| `… already has 10 keys` | Delete old keys on the account's **Keys** tab, or run with `NEW_KEY=true` after deleting |
| Key creation blocked by `iam.disableServiceAccountKeyCreation` | An org admin has to allow key creation for the project |
| The test stops at a Console or GitHub page that looks different | Open the report (`npm run report`) for the screenshot. Selectors are in `lib/gcp-console.ts`, `lib/github.ts`, `lib/do.ts`, `lib/azure.ts` and `lib/aws.ts`. |
| The pipeline run itself fails | Open the run URL printed in the terminal; the failed step shows the reason |
| A slow Console page times out | Increase `PAGE_LOAD_TIMEOUT_SEC` (for example `300`) |

## 14. Project layout

```
e2e/
├── .env.example                      shared settings template (copy to .env)
├── .env.<cloud>.example              per-cloud templates: gcp, do, azure, aws (copy to .env.<cloud>)
├── playwright.config.ts              test projects: setup, gcp-console, app-sa, cluster, do-console, do-cluster, az-portal, az-cluster, aws-console, aws-cluster
├── package.json                      npm commands (section 5)
│   (lib/profile.ts: PROFILE=<name> -> .env.<name>, .auth/<name>/, output/<name>/)
├── lib/
│   ├── config.ts                     all settings from .env
│   ├── signin.ts                     "ACTION NEEDED" sign-in for Google, GitHub, DigitalOcean, Azure, AWS
│   ├── gcp-console.ts                GCP Console pages: service accounts, roles, keys, IAM
│   ├── keys.ts                       reuse or create a GCP key, write the single-line base64
│   ├── gcloud.ts                     optional gcloud cross-checks
│   ├── github.ts                     GitHub Actions: Run workflow form (manual/auto), follow the run
│   ├── workflow.ts                   reads the workflow's inputs from its YAML
│   ├── do.ts                         DigitalOcean: token + Spaces key + state bucket (create/delete)
│   ├── azure.ts                      Azure: app registration, secret, roles (Portal + API checks)
│   ├── aws.ts                        AWS: IAM user, policies, access key (console + signed API checks)
│   └── paths.ts                      where sessions are saved
└── tests/
    ├── auth.setup.ts                 sign-ins
    ├── gcp-service-account.spec.ts   GCP service account + roles, key + base64
    ├── app-service-account.spec.ts   optional: Setup GCP Service Account + app key
    ├── gke-cluster-pipeline.spec.ts  GCP cluster pipeline
    ├── do-credentials.spec.ts        DigitalOcean token + Spaces key
    ├── do-credentials-destroy.spec.ts  DigitalOcean: delete bucket, Spaces key, token
    ├── do-cluster-pipeline.spec.ts   DigitalOcean cluster pipeline
    ├── az-credentials.spec.ts        Azure service principal, secret, roles
    ├── az-cluster-pipeline.spec.ts   Azure (AKS) cluster pipeline
    ├── aws-credentials.spec.ts       AWS IAM user, policies, access key, state bucket
    └── aws-cluster-pipeline.spec.ts  AWS (EKS) cluster pipeline
```
