# E2E automation (Playwright): GCP, DigitalOcean, Azure and AWS clusters

These Playwright tests do the **manual steps** for this repo in a real Chrome window, so you don't have to click through them. They then start that cloud's cluster pipeline and follow it to the end. Each cloud has its own pipeline in `.github/workflows/`: `deploy-gcp-cluster.yaml`, `deploy-digitalocean-cluster.yaml`, `deploy-azure-cluster.yaml`, `deploy-aws-cluster.yaml`.

| Cloud | What the tests do for you | Then |
| --- | --- | --- |
| **GCP (GKE)** | In the GCP Console: turn on the APIs, create or reuse **one** cluster service account with Kubernetes Engine Admin, Compute Admin, Service Account User, Storage Admin and DNS Administrator, create a **new JSON key every run** (older test-made keys deleted), encode it as single-line base64, and create the state bucket if missing | Start **Deploy GCP (GKE) Cluster** (`deploy-gcp-cluster.yaml`) with that key filled in, and follow the run |
| **DigitalOcean (DOKS)** | In the DigitalOcean control panel: create or reuse an API token and a Spaces access key, and create the Spaces state bucket if missing | Start **Deploy DigitalOcean (DOKS) Cluster** (`deploy-digitalocean-cluster.yaml`) with the token and Spaces key filled in, and follow the run |
| **Azure (AKS)** | In the Azure Portal: create or reuse the app registration (service principal), create a client secret, and give it **Contributor** + **User Access Administrator** on the subscription, and create the state storage account if missing | Start **Deploy Azure (AKS) Cluster** (`deploy-azure-cluster.yaml`) with the app's ID and secret filled in, and follow the run |
| **AWS (EKS)** | In the AWS Console: create or reuse the deployer IAM user, give it **PowerUserAccess** + **IAMFullAccess**, create an access key, and create the S3 state bucket and lock table if missing | Start **Deploy AWS (EKS) Cluster** (`deploy-aws-cluster.yaml`) with the access key filled in, and follow the run |

They only **create or delete the cluster**. Deploying the app is a separate step.

Key points:

- **Signing in:** **you sign in yourself**, so no passwords or tokens go into any file.
- **Reuse:** **nothing is created twice**. An existing service account, a still-active key and still-working DigitalOcean, Azure and AWS credentials are reused.
- **The GitHub form:** the test **pre-fills it and waits for you** to check it and click **Run workflow**.
- **Any account:** every run uses an **account profile** (`piyush`, `mahesh`, ...). A new GCP project or a new DigitalOcean, Azure or AWS account needs **only new `.env` files** - no code changes. See [Run on any cloud account](#run-on-any-cloud-account-only-env-files).

---

## Contents

0. [Run on any cloud account (only .env files)](#run-on-any-cloud-account-only-env-files)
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

## Run on any cloud account (only .env files)

The code never names an account. Everything account-specific is in the **profile's `.env` files**, and every global name (state buckets, storage accounts) is built from the account's own ID. So creating a cluster on **any** GCP project, DigitalOcean team, Azure subscription or AWS account is:

```bash
cd e2e
cp .env.example        .env.<name>          # 1. a profile for that person's accounts
cp .env.<cloud>.example .env.<name>.<cloud> # 2. one file per cloud they use (gcp | digitalocean | azure | aws)
                                            # 3. GCP only: set GCP_PROJECT_ID in .env.<name>.gcp
npm run use <name>                          # 4. choose the profile
npm run <cloud>:all                         # 5. sign in with THAT account when asked -> credentials -> cluster
```

**What you must put in the `.env` files per account:**

| Cloud | Must set | Everything else |
| --- | --- | --- |
| GCP | `GCP_PROJECT_ID` | State bucket = `<project-id>-terraform-state`; service account, key and APIs are created |
| DigitalOcean | nothing | API token, Spaces key and state bucket (`terraform-crack-detection-<account id>`) are created |
| Azure | nothing | Subscription and tenant are found from your sign-in; app, secret, roles and storage (`cracktf<subscription id>`) are created |
| AWS | nothing | IAM user, access key, state bucket (`crack-detection-tfstate-<account id>`) and lock table are created |

Optional per account: cluster name, region/zone/location, or your own unique bucket name. Names that only need to be unique **inside** an account (`GCP_CLUSTER_NAME`, `GCP_SERVICE_ACCOUNT_ID`, `AWS_IAM_USER`, `AZURE_SERVICE_PRINCIPAL_NAME`) can be the same in every profile.

**Not a `.env` setting, done once per new account in the cloud's own website** (payment and identity steps are never automated):

| Cloud | One-time |
| --- | --- |
| GCP | A project with **billing linked**; your Google account is **Owner** of it |
| DigitalOcean | Account with a payment method; a new team may need Kubernetes enabled by DO support |
| Azure | The **free trial / Pay-As-You-Go sign-up finished** (Portal → Subscriptions shows one **Active**); you are **Owner** |
| AWS | Account with a payment method; sign in as the **root user** or an IAM admin |

**Profiles in this repo:** `piyush` (the older EmpowerInnovate accounts) and `mahesh` (the newer accounts). `npm run use` shows the active profile and the clouds each one has. The full guide - what each profile keeps separately and what differs between accounts - is **[PROFILES.md](PROFILES.md)**.

---

## 1. Prerequisites

| | Needed for | Notes |
| --- | --- | --- |
| Node.js 18+ and npm | everything | `node --version` |
| Google Chrome | everything | Google rejects Playwright's own Chromium. Install with `npx playwright install chrome` if needed. |
| GitHub account with **write** access to `EmpowerInnovate/concrete-detection-infra` | starting the pipeline | Read-only accounts don't see **Run workflow**. Use PIYUSH9090. |
| GCP project with billing (the state bucket and the IAM API are set up by `npm run gcp:credentials`) | GCP | A Google account with **Owner** on the project |
| DigitalOcean account (team) | DigitalOcean | The pipeline creates or finds the Spaces bucket for Terraform state itself |
| `xclip` (optional) | convenience | Puts the key on your clipboard at the GitHub step: `sudo apt install xclip` |
| `gcloud` (optional) | extra GCP checks | Used only if it's signed in to an account that can access the project |

## 2. One-time setup

```bash
cd ~/ClaudeProjects/ConcreteDetectionInfraProject/concrete-detection-infra/e2e
npm install
npx playwright install chrome     # skip if Google Chrome is already installed

# One profile per person's accounts (here: piyush). Only the clouds that person uses.
cp .env.example       .env.piyush         # shared settings (GitHub, browser), see section 11
cp .env.gcp.example   .env.piyush.gcp     # then set GCP_PROJECT_ID
cp .env.digitalocean.example    .env.piyush.digitalocean
cp .env.azure.example .env.piyush.azure
cp .env.aws.example   .env.piyush.aws
npm run use piyush                        # make it the active profile
```

The only value you must set is `GCP_PROJECT_ID` in `.env.<profile>.gcp`. Everything else has a working default: bucket and storage names are made unique per account, and the Azure subscription is found from your sign-in. See [PROFILES.md](PROFILES.md) for a second account.

## 3. Signing in

Nothing in the tests types a password. The browser is visible, and whenever a sign-in is needed the terminal **beeps** and shows a box like this:

```
========================================================================
  ACTION NEEDED: sign in to Google Cloud
  Sign in in the Chrome window, with the Google account that owns the GCP project.
  The run continues by itself once the Cloud Console opens. Waiting up to 10 minutes...
========================================================================
```

Sign in in that Chrome window and the run carries on by itself. Sessions are saved per profile in `.auth/<profile>/` (GitHub: `.auth/github-user.json`, shared) and reused, so you're asked again only when one expires. This also works partway through a run.

| Service | When you're asked | Saved in | Sign in again with |
| --- | --- | --- | --- |
| Google Cloud | GCP commands | `.auth/<profile>/gcp-user.json` | `npm run gcp:auth` |
| GitHub | commands that start a pipeline | `.auth/github-user.json` | `GCP_CLUSTER=1 npm run gcp:auth` |
| DigitalOcean | only when a token or Spaces key has to be created | `.auth/<profile>/digitalocean-user.json` | `npm run digitalocean:auth` |
| Azure | Azure commands | `.auth/<profile>/azure-user.json` | `npm run azure:auth` |
| AWS | when the IAM user or key has to be created or deleted | `.auth/<profile>/aws-user.json` | `npm run aws:auth` |

## 4. Quick start (copy-paste runbook)

Every command starts with its cloud: **`gcp:`**, **`digitalocean:`**, **`azure:`** or **`aws:`**. Each cloud has the same set:

| Command | What it does |
| --- | --- |
| `npm run <cloud>:all` | **Creates all the infra:** credentials (account/token/keys + roles, created if missing) → cluster |
| `npm run <cloud>:credentials` | Only the credentials (no cluster) |
| `npm run <cloud>:cluster` | Only the cluster, with the saved credentials |
| `npm run <cloud>:cluster:destroy` | Deletes the cluster |
| `npm run <cloud>:credentials:destroy` | Deletes the credentials, keeps the state storage (GCP: service account; DO: Spaces key + API token; Azure: app + service principal; AWS: IAM user). Run after `:cluster:destroy` |
| `npm run <cloud>:auth` | Sign in to that cloud again |

So: `npm run gcp:all`, `npm run digitalocean:all`, `npm run azure:all`, `npm run aws:all`. They run on the **active profile** (`npm run use <name>`); for one command on another profile put `PROFILE=<name>` in front.

Every block below is run from the `e2e/` folder. When the terminal says **ACTION NEEDED**, do that one thing in the Chrome window (sign in, or click **Run workflow** on the pre-filled GitHub form) and the test continues by itself.

### First time on a computer

```bash
cd ~/ClaudeProjects/ConcreteDetectionInfraProject/concrete-detection-infra/e2e
npm install
npx playwright install chrome            # skip if Google Chrome is already installed
cp -n .env.example       .env.piyush         # shared settings: GitHub repo, form, timeouts
cp -n .env.gcp.example   .env.piyush.gcp     # then edit the cloud files you use
cp -n .env.digitalocean.example    .env.piyush.digitalocean
cp -n .env.azure.example .env.piyush.azure
cp -n .env.aws.example   .env.piyush.aws
npm run use piyush
```

### GCP (GKE)

Set in `.env.<profile>.gcp`: `GCP_PROJECT_ID` (required). Optional: `GCP_SERVICE_ACCOUNT_ID` (default `crack-detection-deployer`), `GCP_BACKEND_BUCKET` (empty = `<project-id>-terraform-state`), `GCP_CLUSTER_NAME`, `GCP_CLUSTER_ZONE`.

```bash
# Everything in one go: APIs on -> cluster SA + 5 roles -> NEW JSON key -> base64 -> state bucket -> cluster pipeline
npm run gcp:all

# ...or in two separate commands
npm run gcp:credentials     # APIs + cluster SA + roles + new key (older test keys deleted) + base64 + state bucket
npm run gcp:cluster         # cluster pipeline; the key from gcp:credentials is filled in automatically

# Connect
gcloud container clusters get-credentials <GCP_CLUSTER_NAME> --zone <GCP_CLUSTER_ZONE> --project <GCP_PROJECT_ID>
kubectl get nodes

# Delete the cluster (the service account and the bucket stay)
npm run gcp:cluster:destroy

# Then, if you also want the service account gone: its 5 roles, the account (and so all its keys),
# and the local key files. The state bucket stays. Refuses while the cluster still exists.
npm run gcp:credentials:destroy

# Everything again from scratch: account (if missing) + roles + new key + base64 + bucket + cluster
npm run gcp:all
```

### DigitalOcean (DOKS)

Set in `.env.<profile>.digitalocean` (all optional): `DIGITALOCEAN_CLUSTER_NAME`, `DIGITALOCEAN_REGION` (default `nyc1`), `DIGITALOCEAN_TOKEN_NAME` (default `Playwright_DO_TOKEN`).

```bash
# Everything in one go: API token -> Spaces access key -> state bucket -> cluster pipeline
npm run digitalocean:all

# ...or in two separate commands
npm run digitalocean:credentials      # API token (Playwright_DO_TOKEN) + Spaces access key + state bucket
npm run digitalocean:cluster          # cluster pipeline; token, access key and secret are filled in automatically

# Connect
doctl auth init -t "$(python3 -c 'import json;print(json.load(open("output/"+open(".profile").read().strip()+"/digitalocean-credentials.json"))["token"])')"
doctl kubernetes cluster kubeconfig save <DIGITALOCEAN_CLUSTER_NAME>
kubectl get nodes

# Delete the cluster
npm run digitalocean:cluster:destroy

# Delete the credentials: Spaces access key + secret and API token (the state bucket is KEPT)
npm run digitalocean:credentials:destroy

# New credentials for the same bucket later
npm run digitalocean:credentials      # or npm run digitalocean:all
```

Existing credentials are reused on every run while they still work; deleted ones are created again.

### Azure (AKS)

Set in `.env.<profile>.azure` (all optional): `AZURE_SUBSCRIPTION_ID` (empty = found from your Portal sign-in), `AZURE_CLUSTER_NAME`, `AZURE_LOCATION`, `AZURE_SERVICE_PRINCIPAL_NAME`.

```bash
# Everything in one go: app registration + client secret -> Contributor + User Access Administrator -> cluster pipeline
npm run azure:all

# ...or in two separate commands
npm run azure:credentials      # app + service principal + secret + roles + state storage
npm run azure:cluster          # cluster pipeline with the saved service principal

# Connect
az aks get-credentials --resource-group <AZURE_CLUSTER_NAME>-rg --name <AZURE_CLUSTER_NAME>
kubectl get nodes

# Delete the cluster
npm run azure:cluster:destroy

# Delete the credentials (app registration, service principal, secret, roles) - the state storage is KEPT
npm run azure:credentials:destroy
```

### AWS (EKS)

Set in `.env.<profile>.aws` (all optional): `AWS_CLUSTER_NAME`, `AWS_REGION`, `AWS_IAM_USER` (default `crack-detection-eks-deployer`).

```bash
# Everything in one go: IAM user + PowerUserAccess + IAMFullAccess -> access key -> state bucket name -> cluster pipeline
npm run aws:all

# ...or in two separate commands
npm run aws:credentials     # IAM user + policies + access key + state bucket + lock table
npm run aws:cluster         # cluster pipeline with the saved access key

# Connect
aws eks update-kubeconfig --region <AWS_REGION> --name <AWS_CLUSTER_NAME>
kubectl get nodes

# Delete the cluster
npm run aws:cluster:destroy

# Delete the credentials (IAM user + its access keys) - the state bucket and lock table are KEPT
npm run aws:credentials:destroy
```

### Useful extras

```bash
GITHUB_FORM=auto npm run digitalocean:cluster   # submit the GitHub form without waiting for your click (any cluster command)
npm run report                        # open the last HTML report (screenshots of failures)
npm run gcp:auth                          # sign in to Google again (also: digitalocean:auth, azure:auth, aws:auth)
npm run use mahesh                        # switch account profile (see PROFILES.md)
```

Creating a cluster takes about 10–20 minutes on GCP, Azure and AWS, and 5–10 minutes on DigitalOcean. The terminal prints the run URL and every status change, and the test passes when the run succeeds.

### Several accounts (profiles)

Every command runs on an **account profile**: `piyush` (the older accounts) or `mahesh` (the newer ones). Each profile has its own settings (`.env.<profile>` + `.env.<profile>.<cloud>`), sign-ins (`.auth/<profile>/`) and keys (`output/<profile>/`), so accounts never mix. There is no default: choose one first.

```bash
npm run use piyush        # active profile (saved in e2e/.profile); npm run use = show it
npm run aws:all           # runs on Piyush's AWS account
PROFILE=mahesh npm run aws:all   # one command on Mahesh's account, without switching
```

Every run prints `ACCOUNT PROFILE: <name>` first. Full guide - adding a profile, what to fill in per cloud, unique names, and what differs between accounts: **[PROFILES.md](PROFILES.md)**.

## 5. All npm commands

Run them from the `e2e/` folder.

### GCP

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run gcp:credentials` | In the GCP Console: required APIs on → cluster service account `GCP_SERVICE_ACCOUNT_ID` + its 5 roles → **new** JSON key + single-line base64 (older keys this test made are deleted) → state bucket | no |
| `npm run gcp:all` | `gcp:credentials`, then **Deploy GCP (GKE) Cluster** (`action = apply`) with that new key filled in → follows the run | yes |
| `npm run gcp:cluster` | Only the cluster pipeline (`apply`), with the key already in `output/` | yes |
| `npm run gcp:cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the GKE cluster** | yes |
| `npm run gcp:credentials:destroy` | **Deletes the cluster service account** `GCP_SERVICE_ACCOUNT_ID`: removes its 5 role bindings (IAM page → Edit principal), deletes the account (all its keys stop working) and the local key files. Refuses while the GKE cluster still exists (`FORCE_SA_DESTROY=true` skips that check). The state bucket is kept; the next `npm run gcp:all` creates everything again. | no |
| `npm run gcp:auth` | Sign in to Google again (`GCP_CLUSTER=1 npm run gcp:auth` also signs in to GitHub again) | no |

### DigitalOcean

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run digitalocean:all` | **Full DigitalOcean flow:** API token → Spaces access key → state bucket → **Deploy DigitalOcean (DOKS) Cluster** (`action = apply`) → follows the run | yes |
| `npm run digitalocean:credentials` | Only the API token, Spaces access key and state bucket, reused if they still work/exist | no |
| `npm run digitalocean:cluster` | Only the pipeline (`apply`), with the saved credentials | yes |
| `npm run digitalocean:cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the DOKS cluster** | yes |
| `npm run digitalocean:credentials:destroy` | **Deletes** the Spaces access key (ID + secret) and the API token. The state bucket is **kept**. | no |
| `npm run digitalocean:auth` | Sign in to DigitalOcean again | no |

### Azure (AKS)

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run azure:all` | **Full Azure flow:** app registration + client secret → Contributor + User Access Administrator → **Deploy Azure (AKS) Cluster** (`action = apply`) → follows the run | yes |
| `npm run azure:credentials` | Only the credentials: app registration, secret, roles and state storage, reused if they still work (Azure APIs as you, nothing to click) | no |
| `npm run azure:cluster` | Only the pipeline (`apply`), with the saved credentials | yes |
| `npm run azure:cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the AKS cluster** | yes |
| `npm run azure:credentials:destroy` | **Deletes the app registration + service principal** (and its secrets) and its role assignments. Keeps the state storage. Refuses while an AKS cluster exists | no |
| `npm run azure:auth` | Sign in to the Azure Portal again | no |

### AWS (EKS)

| Command | What it does | Starts a pipeline? |
| --- | --- | --- |
| `npm run aws:all` | **Full AWS flow:** deployer IAM user + PowerUserAccess + IAMFullAccess → access key → state bucket name → **Deploy AWS (EKS) Cluster** (`action = apply`) → follows the run | yes |
| `npm run aws:credentials` | Only the credentials: IAM user, policies, access key, state bucket and lock table, reused if they still work (clicked in the IAM console by the test) | no |
| `npm run aws:cluster` | Only the pipeline (`apply`), with the saved access key | yes |
| `npm run aws:cluster:destroy` | Only the pipeline with `action = destroy`, which **deletes the EKS cluster** | yes |
| `npm run aws:credentials:destroy` | **Deletes the IAM user** with its access keys and policy attachments. Keeps the state bucket and lock table. Refuses while an EKS cluster exists in `AWS_REGION` | no |
| `npm run aws:auth` | Sign in to the AWS Console again | no |

### Tools

| Command | What it does |
| --- | --- |
| `npm run report` | Opens the HTML report of the last run, with screenshots, video and trace of any failure |
| `npm run gcp:credentials -- --debug` | Runs step by step in the Playwright Inspector (works with any command) |
| `HEADLESS=true npm run <cloud>:all` | Runs without a visible browser. Sign-ins must already be saved, because nobody can sign in. |
| `npm run gcp:codegen` | Records locators in the GCP Console, for when Google changes a page |
| `npm run typecheck` | TypeScript check |

**One-off settings** go in front of any command, for example:

```bash
GCP_CLUSTER_NAME=test-cluster npm run gcp:all             # another GKE cluster name
DIGITALOCEAN_CLUSTER_NAME=test-cluster npm run digitalocean:all       # another DOKS cluster name
GCP_NEW_KEY=true npm run gcp:credentials                           # force a new GCP key
DIGITALOCEAN_NEW_CREDENTIALS=true npm run digitalocean:credentials    # force a new DO token + Spaces key
AZURE_NEW_SECRET=true npm run azure:credentials         # force a new Azure client secret
AWS_NEW_KEY=true npm run aws:credentials          # force a new AWS access key
GITHUB_FORM=auto npm run gcp:cluster                  # submit the GitHub form without waiting for you
```

## 6. GCP flow in detail

One service account does everything: it is created in the Console (as you), and its key is what **Deploy GCP (GKE) Cluster** (and the app deploy) uses. There is no separate admin account and no **Setup GCP Service Account** step. See [`service_account_architecture_diagram.md`](../service_account_architecture_diagram.md).

| Role | Why |
| --- | --- |
| Kubernetes Engine Admin (`roles/container.admin`) | create/delete the GKE cluster; Helm installs and ClusterRoles for the app |
| Compute Admin (`roles/compute.admin`) | node VMs, network, firewall, static IP, load balancer |
| Service Account User (`roles/iam.serviceAccountUser`) | let the nodes run as the compute service account |
| Storage Admin (`roles/storage.admin`) | Terraform state bucket |
| DNS Administrator (`roles/dns.admin`) | DNS zone and records for the app |

`npm run gcp:all` runs these tests in order (`npm run gcp:credentials` runs 1–5 only):

| # | Test | What happens |
| --- | --- | --- |
| 1 | `auth.setup.ts` | Checks the Google and GitHub sessions, and asks you to sign in if needed |
| 2 | `gcp-credentials.spec.ts` › 0 | **APIs:** opens **APIs & Services → Library** for each API in `GCP_REQUIRED_APIS` (IAM, Cloud Resource Manager, Service Usage, Compute, Kubernetes Engine, Container Registry, Storage, Cloud DNS) and clicks **Enable** if it's off |
| 3 | `gcp-credentials.spec.ts` › 1 | **Service account `GCP_SERVICE_ACCOUNT_ID`:** creates it if missing; an existing one is **reused, never created again, never deleted**. Then checks the 5 roles on the IAM page and **grants any that are missing** (IAM → Grant access) |
| 4 | `gcp-credentials.spec.ts` › 2 | **New JSON key:** **Add key → Create new key → JSON**, saved as `output/<profile>/<GCP_SERVICE_ACCOUNT_ID>-key.json`. The test waits until Google accepts it, then **deletes the older keys this test created** for the account (keys you made by hand are never touched), and writes `output/<profile>/<GCP_SERVICE_ACCOUNT_ID>-key.json.b64`, identical to `base64 -w 0` |
| 5 | `gcp-credentials.spec.ts` › 3 | **Terraform state bucket** (`GCP_BACKEND_BUCKET`): checked with the new key. If it doesn't exist it's created in `GCP_BUCKET_LOCATION` with versioning on and public access blocked. If the name belongs to another project, it stops and asks you to pick another name |
| 6 | `gcp-cluster.spec.ts` | Checks the key belongs to `GCP_SERVICE_ACCOUNT_ID` and the project and still works, then opens **Deploy GCP (GKE) Cluster** (`deploy-gcp-cluster.yaml`) and fills in the project, zone, bucket, account name and **the base64 key**, and waits for you to click **Run workflow** (section 10; `GITHUB_FORM=auto` submits it). Follows the run, then prints the `gcloud ... get-credentials` command |

**Keys.** A new key is made on every run, so the pipeline always gets the key this run created. With `GCP_NEW_KEY=false` the saved key is reused while Google still accepts it. The keys this test created are listed in `output/<profile>/<GCP_SERVICE_ACCOUNT_ID>-key.json.history.json`; only those are deleted. An account can have at most 10 keys.

**Deleting the account:** `npm run gcp:cluster:destroy` first (the pipeline needs this account's key to delete the cluster), then `npm run gcp:credentials:destroy`. It removes the role bindings before deleting the account, so no `deleted:serviceAccount:…` entries stay on the IAM page (if any do, from an older deletion, the tests ignore them). `npm run gcp:all` afterwards creates the account again with the same name, its roles and a new key.

**Use a new account name.** An existing account (e.g. the old admin account with Owner) keeps any extra roles it already has; the test only adds missing ones.

## 7. DigitalOcean flow in detail

`npm run digitalocean:all` runs these tests in order. It needs no GCP settings and doesn't sign in to Google.

| # | Test | What happens |
| --- | --- | --- |
| 1 | `digitalocean-credentials.spec.ts` › 1 | **API token** (`do_token`): the saved token is reused if the DigitalOcean API still accepts it. Otherwise it creates one in **API → Tokens → Generate New Token**, with full access and the `DIGITALOCEAN_TOKEN_EXPIRY` expiry. |
| 2 | `digitalocean-credentials.spec.ts` › 2 | **Spaces access key** (`do_access_key`, `do_secret_key`): the saved key is reused if Spaces still accepts it (a signed S3 request). Otherwise it creates one in **Spaces Object Storage → Access Keys → Create Access Key**, with full access. |
| 3 | `digitalocean-credentials.spec.ts` › 3 | **Terraform state bucket** (Spaces): looks in every Spaces region for the bucket the pipeline uses (`terraform-crack-detection` or `terraform-crack-detection-*`). If there is none, it creates `terraform-crack-detection-<8 chars of your account ID>` in `DIGITALOCEAN_REGION` with the Spaces key, which is the same name the pipeline would pick. Then it checks the Spaces key can use that bucket. |
| 4 | `digitalocean-cluster.spec.ts` | Opens **Deploy DigitalOcean (DOKS) Cluster** (`deploy-digitalocean-cluster.yaml`), pre-fills the cluster name, region, token and Spaces key, then **waits for you** to click **Run workflow**. Follows the run until it succeeds, then prints the `doctl` connect command. |

The credentials are saved in `output/<profile>/digitalocean-credentials.json`. The control panel opens only when something has to be created, and only then are you asked to sign in to DigitalOcean.

**Deleting the credentials:** `npm run digitalocean:credentials:destroy`

1. **Spaces access key** (access key ID + secret): deleted in **Spaces Object Storage → Access Keys**.
2. **API token** (`Playwright_DO_TOKEN`): deleted in **API → Tokens**.

The **state bucket is kept**, so the clusters' Terraform state stays where it is. Each deletion is checked with the DigitalOcean APIs (the old key and token must stop working). If a click doesn't land, the terminal says **ACTION NEEDED**.

**Creating them again:** `npm run digitalocean:credentials` (or `npm run digitalocean:all`) creates a new `Playwright_DO_TOKEN` and a new Spaces key, finds the **same** bucket with the new key, and saves them. `npm run digitalocean:cluster` (or the rest of `digitalocean:all`) then puts the token, access key and secret **directly into the pipeline's inputs** (`do_token`, `do_access_key`, `do_secret_key`). Before starting the pipeline it checks the token and key still work, so a deleted one is caught before the run. Without the destroy command, every run reuses the same token and key.

**If the control panel looks different** (DigitalOcean changes it now and then), the terminal says **ACTION NEEDED** with exactly what to click. Do that step by hand: the test still reads the new token or key from the page as soon as DigitalOcean shows it.

**Connect** after `digitalocean:all`:

```bash
doctl auth init -t "$(python3 -c 'import json;print(json.load(open("output/"+open(".profile").read().strip()+"/digitalocean-credentials.json"))["token"])')"
doctl kubernetes cluster kubeconfig save crack-detection-cluster
kubectl get nodes
```

## 8. Azure (AKS) flow in detail

`npm run azure:all` runs these tests in order. It needs no GCP settings and doesn't sign in to Google. Nothing is required: without `AZURE_SUBSCRIPTION_ID` the subscription is found from your Portal sign-in (the only Enabled one, or the first by name - then saved and reused), and the tenant from the subscription.

| # | Test | What happens |
| --- | --- | --- |
| 1 | `azure-credentials.spec.ts` › 1 | **App + service principal + secret** (`azure_client_id`, `azure_client_secret`): the saved secret is reused if Azure still accepts it. Otherwise, with **Microsoft Graph as you** (your Portal sign-in), it reuses the app `AZURE_SERVICE_PRINCIPAL_NAME` or registers it with its service principal, adds a new client secret and removes the older secrets these tests made. |
| 2 | `azure-credentials.spec.ts` › 2 | **Roles:** checks the role assignments with the Azure API. A missing role is assigned with the Azure API **as you**, using your Portal sign-in (the same call as **Add role assignment → Review + assign**). Same roles as `azure-service-principal/main.tf`: **Contributor** and **User Access Administrator** at subscription scope. |
| 3 | `azure-credentials.spec.ts` › 3 | Checks that the subscription is enabled, then **creates the Terraform state backend if missing**, as the service principal: resource group `AZURE_STATE_RESOURCE_GROUP` → storage account `AZURE_STORAGE_ACCOUNT` → container `tfstate`. Existing ones are reused. Retries for a few minutes while a just-assigned role is still being applied. |
| 4 | `azure-cluster.spec.ts` | Opens **Deploy Azure (AKS) Cluster** (`deploy-azure-cluster.yaml`), pre-fills subscription, tenant, client ID and secret, storage account and location, then **waits for you** to click **Run workflow**. The resource group is left empty, so the pipeline uses `<cluster>-rg`. Follows the run, then prints the `az aks` connect command. |

The credentials are saved in `output/<profile>/azure-credentials.json`. The Portal opens only to borrow your signed-in session; **nothing is clicked** - the app, secret and roles are made with the Azure APIs as you. The only manual step is signing in, and only when your saved session has expired.

**You need** permission to register apps in Entra ID and to assign roles on the subscription (**Owner** or **User Access Administrator**). If something is refused, the run stops with Azure's reason.

**`npm run azure:credentials:destroy`** removes the service principal's role assignments and deletes the app registration (its service principal and secrets go with it). The resource group, storage account and `tfstate` container are **kept**, so the next `azure:credentials` / `azure:all` makes a new app + secret, gives it the roles and uses the same state. It refuses while an AKS cluster still exists (`FORCE_CREDENTIALS_DESTROY=true` to skip that check).

**Connect** after `azure:all`:

```bash
az aks get-credentials --resource-group crack-detection-cluster-rg --name crack-detection-cluster
kubectl get nodes
```

## 9. AWS (EKS) flow in detail

`npm run aws:all` runs these tests in order. It needs no GCP settings and doesn't sign in to Google. Nothing is required in `.env.<profile>.aws`; the defaults match `aws-iam-user/`.

| # | Test | What happens |
| --- | --- | --- |
| 1 | `aws-credentials.spec.ts` › 1 | **IAM user + access key** (`aws_access_key_id`, `aws_secret_access_key`): the saved key is reused if AWS still accepts it and the user still has both policies (checked with the AWS API). Otherwise, in **IAM → Users**, the test reuses `crack-detection-eks-deployer` or creates it (**Create user** → **Attach policies directly**: **PowerUserAccess** + **IAMFullAccess**), then **Security credentials → Create access key → Command Line Interface (CLI)**, clicks **Show** and reads the **Access key** and **Secret access key** from the page. These go straight into the GitHub form - no base64, no files to copy. |
| 2 | `aws-credentials.spec.ts` › 2 | **State bucket** (`aws_state_bucket`): `crack-detection-tfstate-<account id>` unless `AWS_STATE_BUCKET` is set. **Creates the bucket if missing** (versioning on, public access blocked) and the DynamoDB lock table `crack-detection-tflock` in the bucket's region. Existing ones are reused; a name owned by another account stops the run. |
| 3 | `aws-cluster.spec.ts` | Opens **Deploy AWS (EKS) Cluster** (`deploy-aws-cluster.yaml`), pre-fills the cluster name, access key, region and bucket, then **waits for you** to click **Run workflow**. Follows the run, then prints the `aws eks` connect command. |

The credentials are saved in `output/<profile>/aws-credentials.json`. Every console step is clicked by the test; the only manual step is signing in (root user, or an IAM user that can manage IAM), and only when your saved session has expired. If AWS refuses something, the run stops with AWS's reason (and a screenshot in `output/`).

**`npm run aws:credentials:destroy`** deletes the IAM user in the console (**IAM → Users → the user → Delete**, confirming with the user name); its access keys and policy attachments go with it. The S3 state bucket and the lock table are **kept**, so the next `aws:credentials` / `aws:all` makes the user and a new key again and uses the same state. It refuses while an EKS cluster still exists in `AWS_REGION` (`FORCE_CREDENTIALS_DESTROY=true` to skip that check).

**Connect** after `aws:all`:

```bash
aws eks update-kubeconfig --region us-east-1 --name crack-detection-cluster
kubectl get nodes
```

## 10. The GitHub "Run workflow" step

All cluster commands start their cloud's pipeline (`deploy-<cloud>-cluster.yaml`) like this (`GITHUB_FORM=manual`, the default):

1. Chrome opens the workflow page on GitHub and clicks **Run workflow**.
2. The test pre-fills every input it can. The secret input is also copied to your clipboard if `xclip` is installed.
3. The terminal beeps and shows **ACTION NEEDED** with every value. Values it couldn't fill are marked `*`, and the key file's path is listed.
4. **You** check or enter the inputs and click **Run workflow**. The test waits up to `GITHUB_FORM_WAIT_MIN` minutes (default 20).
5. As soon as your run appears, the test follows it until it finishes. It never reloads the page you're typing in; a background tab watches for your run.

To let the test submit the form itself, use `GITHUB_FORM=auto`.

## 11. Settings (`.env` files)

**Naming convention:** full cloud names everywhere, no short forms. Commands `gcp:` / `digitalocean:` / `azure:` / `aws:`; files `.env.<profile>.<cloud>`; every cloud setting starts with its cloud: `GCP_…`, `DIGITALOCEAN_…`, `AZURE_…`, `AWS_…` (e.g. `GCP_SERVICE_ACCOUNT_ID`, `GCP_CLUSTER_NAME`, `DIGITALOCEAN_REGION`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SERVICE_PRINCIPAL_NAME`). Shared settings (GitHub, browser, timeouts) have no cloud prefix. If your own `.env` files still use the old short names (`DO_…`, `AZ_…`, `SA_ID`, `CLUSTER_NAME`, …) or `.env.<profile>.do`, every run stops and says so; `npm run rename-to-full-names` renames them once.

Settings are per **profile** (one person's accounts) and split into a shared file and **one file per cloud**. A command reads only the active profile's shared file and its own cloud's file, so a value for one cloud or one account can never affect another:

| File | Template | Read by | Contains |
| --- | --- | --- | --- |
| `.env.<profile>` | `.env.example` | every command | GitHub repo and form, pipeline file, run timeouts, `HEADLESS` |
| `.env.<profile>.gcp` | `.env.gcp.example` | `gcp:*` | project, service account, state bucket, GKE cluster |
| `.env.<profile>.digitalocean` | `.env.digitalocean.example` | `digitalocean:*` | DOKS cluster, region, token and key names |
| `.env.<profile>.azure` | `.env.azure.example` | `azure:*` | subscription (optional), service principal, AKS cluster |
| `.env.<profile>.aws` | `.env.aws.example` | `aws:*` | IAM user, region, EKS cluster, state bucket |

The active profile comes from `npm run use <name>` (saved in `e2e/.profile`) or `PROFILE=<name>` in front of a command. A cloud command stops with a clear message if no profile is chosen or the profile has no file for that cloud yet.

**Every setting is listed in the templates with its value.** If a file lacks some settings, the run prints a `Note:` naming them and uses the built-in defaults (the same values as in the templates). If both files set a value, the cloud file wins, and a value in front of the command (`NAME=value npm run ...`) beats both.

The command switches (`GCP_CLUSTER`, `CLUSTER_ACTION`, `GCP_FULL_FLOW`, `DO…`/`AZ…`/`AWS…` switches, `*_ONLY`, `PROFILE`) are set by the npm commands or `npm run use` and **must not** be in a `.env` file: there they would apply to every command (e.g. `CLUSTER_ACTION=destroy` would turn `npm run gcp:all` into a delete), so the run stops with an error if a `.env` file sets them.

### GCP

| Setting | Default | Meaning |
| --- | --- | --- |
| `GCP_PROJECT_ID` | *(required for GCP)* | Target project |
| `GCP_SERVICE_ACCOUNT_ID` | throw-away `e2e-sa-<random>` | The cluster service account (e.g. `crack-detection-deployer`). Its key is used by the cluster pipeline. |
| `GCP_SERVICE_ACCOUNT_DISPLAY_NAME` | `GCP_SERVICE_ACCOUNT_ID` | Display name, used only when the account is created |
| `GCP_SERVICE_ACCOUNT_DESCRIPTION` | `Created by Playwright e2e test` | Description, used only when the account is created |
| `GCP_CLEANUP` | `true` for throw-away accounts, `false` when `GCP_SERVICE_ACCOUNT_ID` is set | Delete the account after the run. An account that existed before is never deleted. |
| `GCP_NEW_KEY` | `true` | Create a new key every run (`false` = reuse the saved key while Google accepts it) |
| `GCP_DELETE_OLD_KEYS` | `true` | After the new key works, delete the older keys this test created |
| `GCP_SERVICE_ACCOUNT_KEY_FILE` | — | Only with `GCP_NEW_KEY=false`: a key file you already have for `GCP_SERVICE_ACCOUNT_ID` |
| `GCP_VERIFY_WITH_GCLOUD` | `auto` | Cross-check with `gcloud`: `auto`, `true` or `false` |
| `GCP_PAGE_LOAD_TIMEOUT_SEC` | `180` | How long to wait for a slow Console page |

### GCP cluster pipeline

| Setting | Default | Meaning |
| --- | --- | --- |
| `GCP_CLUSTER_NAME` | `crack-detection-cluster` | GKE cluster name |
| `GCP_CLUSTER_ZONE` | `us-central1-a` | Zone |
| `GCP_BACKEND_BUCKET` | `crack-detection-terraform` | Terraform state bucket (created by `npm run gcp:credentials` if missing) |
| `GCP_CREATE_BACKEND_BUCKET` | `true` | Let `npm run gcp:credentials` create the state bucket if it doesn't exist |
| `GCP_BUCKET_LOCATION` | `us-central1` | Location for a new state bucket (region, or `US` / `EU`) |
| `GCP_REQUIRED_APIS` | `iam…, cloudresourcemanager…, serviceusage….googleapis.com` | APIs `npm run gcp:credentials` enables first |
| `GCP_ACCOUNT_NAME` | `empowerinnovate` | Account name shown in the pipeline log |

### DigitalOcean

| Setting | Default | Meaning |
| --- | --- | --- |
| `DIGITALOCEAN_CLUSTER_NAME` | `crack-detection-cluster` | DOKS cluster name |
| `DIGITALOCEAN_REGION` | `nyc1` | Region (sfo3/nyc3 often have no capacity; the pipeline tries others if needed) |
| `DIGITALOCEAN_TOKEN_NAME` | `Playwright_DO_TOKEN` | Name of a new API token |
| `DIGITALOCEAN_TOKEN_EXPIRY` | `90 days` | `30 days`, `60 days`, `90 days`, `1 year` or `No expiry` |
| `DIGITALOCEAN_SPACES_KEY_NAME` | `crack-detection-terraform` | Name of a new Spaces key |
| `DIGITALOCEAN_NEW_CREDENTIALS` | `false` | Always create a new token + Spaces key |
| `DIGITALOCEAN_MANUAL_WAIT_MIN` | `10` | How long to wait if the control panel needs a hand |

### Azure (AKS)

| Setting | Default | Meaning |
| --- | --- | --- |
| `AZURE_SUBSCRIPTION_ID` | found from your Portal sign-in | Subscription for the cluster (set it if you have several) |
| `AZURE_TENANT_ID` | found from the subscription | Directory (tenant) ID |
| `AZURE_SERVICE_PRINCIPAL_NAME` | `crack-detection-aks-sp` | App registration (service principal) name |
| `AZURE_SECRET_EXPIRY` | `180 days` | Client secret expiry as offered in the Portal |
| `AZURE_CLUSTER_NAME` | `crack-detection-cluster` | AKS cluster name |
| `AZURE_LOCATION` | `eastus` | Azure region |
| `AZURE_RESOURCE_GROUP` | empty = `<AZURE_CLUSTER_NAME>-rg` | Resource group for the AKS cluster |
| `AZURE_STORAGE_ACCOUNT` | `cracktf` + 12 characters of the subscription ID | Terraform state storage account (created by `azure:credentials` if missing) |
| `AZURE_STATE_RESOURCE_GROUP` | `crack-detection-tfstate-rg` | Resource group for that storage account (only used when it's created) |
| `AZURE_NEW_SECRET` | `false` | Always create a new client secret |
| `AZURE_MANUAL_WAIT_MIN` | `10` | How long to wait if the Portal needs a hand |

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
| `<CLOUD>_CLUSTER_WORKFLOW_FILE` (in the cloud file) | `deploy-<cloud>-cluster.yaml` | That cloud's cluster pipeline - only set it to use a different workflow file |
| `HEADLESS` | `false` | Run without a visible browser |

## 12. Files the tests create

All of these are **gitignored. Never commit them.**

| Path | Contents |
| --- | --- |
| `.env.<profile>`, `.env.<profile>.<cloud>` | Your settings (no secrets) |
| `.profile` | The active profile (`npm run use`) |
| `.auth/<profile>/gcp-user.json`, `digitalocean-user.json`, `azure-user.json`, `aws-user.json` | That profile's cloud sign-ins (cookies) |
| `.auth/github-user.json` | GitHub sign-in, shared by all profiles |
| `output/<profile>/<account>-key.json` | GCP service account JSON key |
| `output/<profile>/<account>-key.json.b64` | The same key as single-line base64, as the pipeline expects |
| `output/<profile>/digitalocean-credentials.json` | DigitalOcean API token + Spaces access key + state bucket |
| `output/<profile>/azure-credentials.json` | Azure subscription, tenant, client ID + secret, storage account |
| `output/<profile>/aws-credentials.json` | AWS IAM user, account ID, access key + secret, state bucket |
| `test-results/<profile>/`, `playwright-report/<profile>/` | Screenshots of failures; open with `npx playwright show-report playwright-report/<profile>` |

The key and credential files are readable only by you (mode 600). Delete keys you no longer need on the service account's **Keys** tab, tokens or keys in the DigitalOcean control panel, client secrets under the app registration's **Certificates & secrets**, and access keys on the IAM user's **Security credentials** tab.

## 13. Troubleshooting

| Problem | Fix |
| --- | --- |
| `GCP_PROJECT_ID is empty for profile "x"` | Set `GCP_PROJECT_ID` in `.env.x.gcp`. The `digitalocean:`, `azure:` and `aws:` commands don't need it. |
| `Old short setting names found` | `npm run rename-to-full-names` (one time, renames the names in your own `.env` files) |
| `S3 bucket … belongs to another AWS account` | Set `AWS_STATE_BUCKET` in `.env.<profile>.aws` to another (globally unique) name |
| `No Enabled subscription` / `no subscription` (Azure) | Finish the Azure sign-up until Portal → **Subscriptions** shows one **Active**, or set `AZURE_SUBSCRIPTION_ID` in `.env.<profile>.azure` |
| `No account profile chosen` | `npm run use <profile>` (`npm run use` lists them) |
| `Profile "x" has no AWS settings yet` (or GCP / DIGITALOCEAN / AZURE) | `cp .env.aws.example .env.x.aws` (or `.env.gcp.example`, `.env.digitalocean.example`, `.env.azure.example`) |
| Sign-in page shows the wrong account | `rm .auth/<profile>/<cloud>-user.json`, run again, sign in with the right account |
| The roles check keeps waiting | Your account can't assign roles on the subscription. Ask an **Owner** to add the two roles to the app, then the test continues. |
| A Google, GitHub or DigitalOcean page says you're signed out | Sign in in Chrome when the terminal says **ACTION NEEDED**, or run `npm run gcp:auth` / `npm run digitalocean:auth` / `npm run azure:auth` / `npm run aws:auth` |
| `… not found - the signed-in GitHub account has no access` | Signed in with the wrong GitHub account. Run `GCP_CLUSTER=1 npm run gcp:auth` and use one with write access. |
| No **Run workflow** button | The GitHub account needs **write** access to the repository |
| `… not found` for `deploy-<cloud>-cluster.yaml` | The per-cloud workflows aren't on GitHub yet: push `.github/workflows/deploy-<cloud>-cluster.yaml` to the default branch |
| Azure `401 RequestDisallowedByAzure` | Azure requires **multi-factor authentication** for changes. Turn on MFA for that account, then `rm .auth/<profile>/azure-user.json`, `PROFILE=<profile> npm run azure:auth` (sign in with MFA) and run again |
| AWS credentials destroy refuses: EKS cluster still exists | Intended: run `npm run aws:cluster:destroy` first (the pipeline needs the key to delete the cluster) |
| `gcloud: not used - signed in as …, which cannot read the IAM policy of project …` | Only a note: your local `gcloud` is signed in as an account without access to this project, so the checks are done in the Console instead. To use gcloud too: `gcloud auth login` with an account that can read the project's IAM policy |
| GCP stops on **Action required: Update your Essential Contacts** | Handled: the test clicks **Remind me later** and goes on (nothing is saved). To stop the pop-up for good, add a contact under **IAM & Admin → Essential Contacts** in that project |
| `… already has 10 keys` | Delete old keys on the account's **Keys** tab, or run with `GCP_NEW_KEY=true` after deleting |
| Key creation blocked by `iam.disableServiceAccountKeyCreation` | An org admin has to allow key creation for the project |
| The test stops at a Console or GitHub page that looks different | Open the report (`npm run report`) for the screenshot. Selectors are in `lib/gcp-console.ts`, `lib/github.ts`, `lib/digitalocean.ts`, `lib/azure.ts` and `lib/aws.ts`. |
| The pipeline run itself fails | Open the run URL printed in the terminal; the failed step shows the reason |
| Pipeline `terraform init` fails with a registry timeout or `502` | A temporary Terraform registry problem. The pipelines already try `init` up to 4 times (30, 60, 90 s apart); if every try fails, run the command again a few minutes later |
| DigitalOcean apply: `insufficient capacity` | Handled by the pipeline: it tries the next region (`nyc1 tor1 sfo3 ams3 fra1 lon1 blr1 sgp1 syd1`). Set `DIGITALOCEAN_REGION` to pick the first one |
| A slow Console page times out | Increase `GCP_PAGE_LOAD_TIMEOUT_SEC` (for example `300`) |

## 14. Project layout

```
e2e/
├── .env.example                          shared settings template (copy to .env.<profile>)
├── .env.<cloud>.example                  per-cloud templates: gcp, digitalocean, azure, aws (copy to .env.<profile>.<cloud>)
├── PROFILES.md                           running on several accounts (profiles)
├── playwright.config.ts                  test projects: setup, then <cloud>-credentials, <cloud>-credentials-destroy, <cloud>-cluster
├── package.json                          npm commands (section 5)
├── scripts/
│   ├── use-profile.mjs                   npm run use <profile>
│   └── rename-to-full-names.mjs          npm run rename-to-full-names (one-time rename of your local settings)
├── lib/
│   ├── profile.ts                        active profile -> .env.<profile>[.<cloud>], .auth/<profile>/, output/<profile>/
│   ├── config.ts                         all settings from the profile's .env files
│   ├── signin.ts                         "ACTION NEEDED" sign-in for Google, GitHub, DigitalOcean, Azure, AWS
│   ├── github.ts                         GitHub Actions: Run workflow form (manual/auto), follow the run
│   ├── workflow.ts                       reads the workflow's inputs from its YAML
│   ├── gcp-console.ts                    GCP Console pages: service accounts, roles, keys, IAM
│   ├── keys.ts                           reuse or create a GCP key, write the single-line base64
│   ├── gcs.ts                            GCP state bucket (Cloud Storage API)
│   ├── gcloud.ts                         optional gcloud cross-checks
│   ├── digitalocean.ts                   DigitalOcean: token + Spaces key + state bucket (create/delete)
│   ├── azure.ts                          Azure: app registration, secret, roles, state storage (Azure APIs)
│   ├── aws.ts                            AWS: IAM user, policies, access key, state bucket (console + AWS APIs)
│   └── paths.ts                          where sign-ins are saved
└── tests/                                <cloud>-credentials / <cloud>-credentials-destroy / <cloud>-cluster
    ├── auth.setup.ts                     sign-ins
    ├── gcp-credentials.spec.ts           GCP: APIs, service account + roles, key + base64, state bucket
    ├── gcp-credentials-destroy.spec.ts   GCP: delete the service account (bucket kept)
    ├── gcp-cluster.spec.ts               GCP (GKE) cluster pipeline
    ├── digitalocean-credentials.spec.ts  DigitalOcean: token, Spaces key, state bucket
    ├── digitalocean-credentials-destroy.spec.ts  DigitalOcean: delete Spaces key + token (bucket kept)
    ├── digitalocean-cluster.spec.ts      DigitalOcean (DOKS) cluster pipeline
    ├── azure-credentials.spec.ts         Azure: app + secret, roles, state storage
    ├── azure-credentials-destroy.spec.ts Azure: delete roles + app (storage kept)
    ├── azure-cluster.spec.ts             Azure (AKS) cluster pipeline
    ├── aws-credentials.spec.ts           AWS: IAM user, policies, access key, state bucket
    ├── aws-credentials-destroy.spec.ts   AWS: delete the IAM user (bucket kept)
    └── aws-cluster.spec.ts               AWS (EKS) cluster pipeline
```
