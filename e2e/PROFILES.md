# Running the e2e tests on several cloud accounts (profiles)

One **profile** = one person's set of cloud accounts: a GCP project, a DigitalOcean team, an Azure
subscription and an AWS account. With profiles you can create the credentials, the cluster and the app
on **any** of those accounts with the same commands, and two accounts never mix.

This repo uses two profiles:

| Profile  | Whose accounts                   |
| -------- | -------------------------------- |
| `piyush` | The older accounts (EmpowerInnovate) |
| `mahesh` | The newer accounts (Mahesh Rajannan) |

**In short: a new account needs only `.env` files.** No code changes, for any GCP project, DigitalOcean team, Azure subscription or AWS account. Section 3 shows the files; section 4 shows the one value you must fill in (`GCP_PROJECT_ID`, GCP only).

---

## 1. How it works

Choose the account once, then run the normal commands:

```bash
cd e2e
npm run use piyush        # every command now uses Piyush's accounts
npm run aws:all
npm run gcp:all

npm run use mahesh        # switch to Mahesh's accounts
npm run aws:all           # same command, other AWS account
```

For a single command without switching: `PROFILE=mahesh npm run azure:all`.

`npm run use` with no name shows the active profile and the clouds each profile has settings for.

Every run starts with a banner, so you always see which account it is about to use:

```
========================================================================
  ACCOUNT PROFILE: mahesh   (cloud: aws, chosen by e2e/.profile)
  settings: .env.mahesh.aws + .env.mahesh   sign-ins: .auth/mahesh/   keys: output/mahesh/
========================================================================
```

**There is no default account.** A command run with no profile chosen stops with
*"No account profile chosen"* and lists your profiles. This is on purpose: a run can never silently
use the wrong account.

---

## 2. What each profile keeps separately

| What | File / folder | Example (`mahesh`) |
| --- | --- | --- |
| Shared settings (GitHub repo, browser) | `.env.<profile>` | `.env.mahesh` |
| One cloud's settings | `.env.<profile>.<cloud>` | `.env.mahesh.aws`, `.env.mahesh.gcp`, `.env.mahesh.digitalocean`, `.env.mahesh.azure` |
| Cloud sign-ins (browser sessions) | `.auth/<profile>/` | `.auth/mahesh/aws-user.json` |
| Keys, secrets, saved credentials | `output/<profile>/` | `output/mahesh/aws-credentials.json` |
| Test report and failure screenshots | `playwright-report/<profile>/`, `test-results/<profile>/` | |

**Shared by all profiles:**

- the **GitHub sign-in** (`.auth/github-user.json`)
- the **GitHub repo and pipeline**

Both accounts start the same per-cloud workflow (`deploy-<cloud>-cluster.yaml`). Each run is given its own
account's keys, so the workflow works on whichever account the inputs belong to.

All of these files are gitignored: `.env.*` (except the `*.example` templates), `.profile`, `.auth/`
and `output/`.

---

## 3. Add a profile (a new set of accounts)

```bash
cd e2e
cp .env.example        .env.mahesh          # shared settings
cp .env.gcp.example    .env.mahesh.gcp      # only the clouds this person uses
cp .env.digitalocean.example     .env.mahesh.digitalocean
cp .env.azure.example  .env.mahesh.azure
cp .env.aws.example    .env.mahesh.aws
npm run use mahesh
```

Then run any cloud. The first run opens a browser and asks you to sign in to that cloud **with this
profile's account**. That session is saved in `.auth/mahesh/` and reused afterwards.

```bash
npm run aws:all      # IAM user + access key + state bucket + EKS cluster
npm run azure:all    # app + secret + roles + state storage + AKS cluster
npm run digitalocean:all       # API token + Spaces key + state bucket + DOKS cluster
npm run gcp:all      # APIs + service account + key + state bucket + GKE cluster
```

---

## 4. What to fill in per account

Most settings can stay empty. The tests find or create the values themselves, and make every global
name unique to the account.

| Cloud | Must set | Can stay empty (found or made automatically) |
| --- | --- | --- |
| **GCP** | `GCP_PROJECT_ID`: that account's project | `GCP_BACKEND_BUCKET` → `<project-id>-terraform-state` |
| **DigitalOcean** | nothing | API token and Spaces key are created. State bucket → `terraform-crack-detection-<id from the DO account>` |
| **Azure** | nothing | Subscription and tenant are found from your sign-in (all directories are searched). Storage account → `cracktf<12 chars of the subscription ID>` |
| **AWS** | nothing | IAM user and access key are created. State bucket → `crack-detection-tfstate-<AWS account ID>` |

Names that only have to be unique **inside one account** can be the same in every profile, for
example `GCP_CLUSTER_NAME`, `GCP_SERVICE_ACCOUNT_ID`, `AWS_IAM_USER` and `AZURE_SERVICE_PRINCIPAL_NAME`.

---

## 5. Things that differ between accounts, and how they are handled

| Topic | Why it matters with two accounts | How it is handled |
| --- | --- | --- |
| **Globally unique names** (GCS buckets, S3 buckets, DO Spaces, Azure storage accounts) | A name one account uses is refused for every other account in the world | Default names include the project ID, account ID or subscription ID, so they never clash. Only set your own name if it is unique too |
| **Which account the browser is signed in to** | One browser session = one account | Each profile has its own sign-ins in `.auth/<profile>/`. To sign in again: delete that profile's file, e.g. `rm .auth/mahesh/azure-user.json` |
| **Saved keys and secrets** | Using one account's key on the other fails ("invalid key") | Each profile has its own `output/<profile>/`. Keys are checked before use and re-created if they no longer work |
| **Several Azure directories** | One account can belong to more than one directory; the subscription is in only one of them | The test searches every directory and uses the Enabled subscription. With several subscriptions, set `AZURE_SUBSCRIPTION_ID` |
| **New accounts need billing first** | Azure: no subscription until the free trial / Pay-As-You-Go sign-up is finished. GCP: billing must be linked to the project. AWS / DO: card added | One-time and by hand: payment details are never typed by the tests |
| **Cloud limits and capacity** | New accounts have low quotas; some regions have no capacity | DO tries other regions automatically. For GCP CPU quota or an AWS vCPU limit, raise it in the console |
| **DNS / domain for the app** | A DigitalOcean domain name can exist in only **one** DO account in the world | The app deploy uses the "DNS home" (`DNS_DO_TOKEN` in the Helm repo): DNS stays in one account while the cluster can be in any |
| **Same GitHub repo** | Both accounts' runs use the same workflow | Each account's Terraform state is in its **own** bucket, so the runs don't share state. Don't run the same cloud for both profiles at the exact same time |
| **Order of deleting** | The pipeline needs the credentials to delete the cluster | Run `<cloud>:cluster:destroy` **before** `<cloud>:credentials:destroy`; the credentials destroy refuses while a cluster exists |

---

## 6. Everyday commands

```bash
npm run use                     # which profile is active? which profiles exist?
npm run use mahesh              # switch account
npm run aws:all                 # credentials + cluster on the active profile's account
npm run aws:cluster:destroy     # delete the cluster
npm run aws:credentials:destroy # delete the IAM user (state bucket kept)
PROFILE=piyush npm run gcp:all  # one command on another profile, without switching
```

Replace `aws` with `gcp`, `do` or `azure`. Every cloud has `all`, `credentials`, `cluster`,
`cluster:destroy`, `credentials:destroy` and `auth`.

---

## 7. Troubleshooting

| Message | What to do |
| --- | --- |
| `No account profile chosen` | `npm run use piyush` (or `mahesh`) |
| `Profile "mahesh" has no AWS settings yet` | `cp .env.aws.example .env.mahesh.aws` |
| A sign-in page for the **wrong** account | `rm .auth/<profile>/<cloud>-user.json`, then run again and sign in with the right account |
| `... is taken by someone else` (bucket / storage name) | Clear your own name in `.env.<profile>.<cloud>` so the unique default is used, or pick another unique name |
| Azure: `no subscription` | Finish the Azure sign-up until Portal → Subscriptions shows one as **Active** |
