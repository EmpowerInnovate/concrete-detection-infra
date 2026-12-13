import path from 'node:path';
import { CLOUD_ENV_FILE, OUTPUT_DIR, PROFILE } from './profile';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} is empty for profile "${PROFILE}". Set it in e2e/${path.basename(CLOUD_ENV_FILE)}` +
        (name === 'GCP_PROJECT_ID' ? ` (this account's GCP project ID - GCP Console -> project picker).` : '.'),
    );
  }
  return value;
}

function expandHome(p?: string): string | undefined {
  const v = p?.trim();
  if (!v) return undefined;
  return path.resolve(v.replace(/^~(?=$|\/)/, process.env.HOME ?? '~'));
}

const flag = (name: string, fallback: boolean) => {
  const v = process.env[name]?.trim().toLowerCase();
  return v ? v === 'true' || v === '1' : fallback;
};

/**
 * Roles of the ONE service account the cluster pipeline uses (created by npm run gcp:credentials in the
 * Console): enough to create/delete the GKE cluster with Terraform and to deploy the app - no Owner,
 * no Service Account Admin / Key Admin. `name` is the title in the Console role picker; `id` the IAM role.
 */
export const REQUIRED_ROLES = [
  { name: 'Kubernetes Engine Admin', id: 'roles/container.admin' },
  { name: 'Compute Admin', id: 'roles/compute.admin' },
  { name: 'Service Account User', id: 'roles/iam.serviceAccountUser' },
  { name: 'Storage Admin', id: 'roles/storage.admin' },
  { name: 'DNS Administrator', id: 'roles/dns.admin' },
] as const;

const runId = process.env.E2E_RUN_ID ?? Date.now().toString(36);
/** DigitalOcean-only runs (npm run digitalocean:*) don't need any GCP settings. */
export const doOnly = process.env.DIGITALOCEAN_ONLY === '1';
/** Azure-only runs (npm run azure:*) don't need any GCP settings either. */
export const azOnly = process.env.AZURE_ONLY === '1';
/** True for runs that never touch GCP (no GCP_PROJECT_ID, no Google sign-in). */
export const awsOnly = process.env.AWS_ONLY === '1';
export const gcpNotNeeded = doOnly || azOnly || awsOnly;
const projectId = gcpNotNeeded ? process.env.GCP_PROJECT_ID?.trim() || 'not-used' : required('GCP_PROJECT_ID');
// SA IDs must be 6-30 chars: lowercase letters, digits and hyphens, starting with a letter.
const explicitSaId = process.env.GCP_SERVICE_ACCOUNT_ID?.trim();
const serviceAccountId = explicitSaId || `e2e-sa-${runId}`;

export const cfg = {
  projectId,
  serviceAccountId,
  /** True when GCP_SERVICE_ACCOUNT_ID is set: this is a real account you want to keep, not a throw-away one. */
  isRealAccount: !!explicitSaId,
  serviceAccountDisplayName: process.env.GCP_SERVICE_ACCOUNT_DISPLAY_NAME?.trim() || serviceAccountId,
  serviceAccountDescription: process.env.GCP_SERVICE_ACCOUNT_DESCRIPTION?.trim() || 'Created by Playwright e2e test',
  serviceAccountEmail: `${serviceAccountId}@${projectId}.iam.gserviceaccount.com`,
  /**
   * Delete the account after the run. Defaults to true only for throw-away accounts.
   * Even when true, an account that existed before the run is never deleted.
   */
  cleanup: flag('GCP_CLEANUP', !explicitSaId),
  /** Always create a new key, even if a still-active key is already available. */
  newKey: flag('GCP_NEW_KEY', true),
  /** After a new key works, delete the older keys this test created for the account (never others). */
  deleteOldKeys: flag('GCP_DELETE_OLD_KEYS', true),
  /** A key you already have for GCP_SERVICE_ACCOUNT_ID (e.g. ~/Downloads/key.json), used instead of creating one. */
  serviceAccountKeyFile: expandHome(process.env.GCP_SERVICE_ACCOUNT_KEY_FILE),
  verifyWithGcloud: (process.env.GCP_VERIFY_WITH_GCLOUD ?? 'auto').toLowerCase(),
  outputDir: OUTPUT_DIR,
  /** Headed by default so you can see the browser and sign in when asked. */
  headless: flag('HEADLESS', false),
  /**
   * APIs npm run gcp:credentials turns on in the Console (a new project has them off): IAM for the account,
   * Compute/Kubernetes Engine/Container Registry/Storage for the cluster, Cloud DNS for the app.
   */
  requiredApis: (process.env.GCP_REQUIRED_APIS?.trim() || 'iam.googleapis.com,cloudresourcemanager.googleapis.com,serviceusage.googleapis.com,compute.googleapis.com,container.googleapis.com,containerregistry.googleapis.com,storage.googleapis.com,dns.googleapis.com')
    .split(',').map((a) => a.trim()).filter(Boolean),
  /** Create the Terraform state bucket (GCP_BACKEND_BUCKET) if it doesn't exist (npm run gcp:credentials). */
  createBackendBucket: flag('GCP_CREATE_BACKEND_BUCKET', true),
  /** Location for a new state bucket: a region (us-central1) or multi-region (US). */
  bucketLocation: process.env.GCP_BUCKET_LOCATION?.trim() || 'us-central1',
};

const CONSOLE = 'https://console.cloud.google.com';
const q = () => `project=${encodeURIComponent(cfg.projectId)}`;

export const urls = {
  console: CONSOLE,
  serviceAccounts: () => `${CONSOLE}/iam-admin/serviceaccounts?${q()}`,
  createServiceAccount: () => `${CONSOLE}/iam-admin/serviceaccounts/create?${q()}`,
  iam: () => `${CONSOLE}/iam-admin/iam?${q()}`,
  apiLibrary: (api: string) => `${CONSOLE}/apis/library/${api}?${q()}`,
};

/** Key files for a service account: the downloaded JSON and its single-line base64 copy. */
export function keyFiles(accountId: string) {
  const json = path.join(cfg.outputDir, `${accountId}-key.json`);
  return { json, b64: `${json}.b64` };
}

export const emailOf = (accountId: string) => `${accountId}@${cfg.projectId}.iam.gserviceaccount.com`;

// ---------------------------------------------------------------- GitHub Actions pipelines

const accountName = process.env.GCP_ACCOUNT_NAME?.trim() || 'empowerinnovate';
// Bucket names are global across ALL Google accounts: by default make it unique per project.
const backendBucket =
  process.env.GCP_BACKEND_BUCKET?.trim() ||
  (process.env.GCP_PROJECT_ID?.trim() ? `${process.env.GCP_PROJECT_ID.trim()}-terraform-state` : 'crack-detection-terraform');

export const githubCfg = {
  /** GitHub sign-in is only needed when a pipeline runs. */
  needed: process.env.GCP_CLUSTER === '1' || process.env.DIGITALOCEAN_CLUSTER === '1' || process.env.AZURE_CLUSTER === '1' || process.env.AWS_CLUSTER === '1',
  repo: process.env.GITHUB_REPO?.trim() || 'EmpowerInnovate/concrete-detection-infra',
  /**
   * manual (default): the test opens the "Run workflow" form, pre-fills it, and waits for YOU to
   * check the inputs and click "Run workflow". auto: the test fills and submits it itself.
   */
  manualForm: (process.env.GITHUB_FORM?.trim().toLowerCase() || 'manual') !== 'auto',
  /** How long to wait for you to click "Run workflow" (minutes). */
  manualWaitMs: Number(process.env.GITHUB_FORM_WAIT_MIN || 20) * 60_000,
  accountName,
  backendBucket,
};

/**
 * The cluster pipeline of each cloud: one workflow per cloud in .github/workflows/. Override with
 * GCP_ / DIGITALOCEAN_ / AZURE_ / AWS_CLUSTER_WORKFLOW_FILE in that cloud's settings file.
 */
export function clusterWorkflowFile(cloud: 'gcp' | 'digitalocean' | 'azure' | 'aws'): string {
  return process.env[`${cloud.toUpperCase()}_CLUSTER_WORKFLOW_FILE`]?.trim() || `deploy-${cloud}-cluster.yaml`;
}

/** Settings for tests/gcp-cluster.spec.ts. Only read when that test runs. */
export const clusterCfg = {
  /** Set by `npm run gcp:cluster` / `npm run gcp:all`; without it the cluster test is skipped. */
  enabled: process.env.GCP_CLUSTER === '1',
  workflowFile: clusterWorkflowFile('gcp'),
  action: process.env.CLUSTER_ACTION?.trim() || 'apply',
  clusterName: process.env.GCP_CLUSTER_NAME?.trim() || 'crack-detection-cluster',
  zone: process.env.GCP_CLUSTER_ZONE?.trim() || 'us-central1-a',
  /** Wait for the run to finish and fail the test unless it succeeds. */
  waitForRun: flag('WAIT_FOR_CLUSTER', true),
  timeoutMs: Number(process.env.CLUSTER_TIMEOUT_MIN || 45) * 60_000,
};

/** Workflow choice inputs: a known option is picked directly, anything else goes through "custom". */
export function choiceInputs(): Record<string, string> {
  const inputs: Record<string, string> = {};
  if (['maheshrajannan', 'empowerinnovate'].includes(accountName)) {
    inputs.gcp_account_name = accountName;
  } else {
    inputs.gcp_account_name = 'custom';
    inputs.gcp_custom_account_name = accountName;
  }
  if (['crack-detection-terraform', 'crack-detection-terraform-1'].includes(backendBucket)) {
    inputs.gcp_backend_bucket = backendBucket;
  } else {
    inputs.gcp_backend_bucket = 'custom';
    inputs.gcp_custom_backend_bucket = backendBucket;
  }
  return inputs;
}

// ---------------------------------------------------------------- DigitalOcean

/**
 * Settings for the DigitalOcean flow (tests/digitalocean-*.spec.ts):
 *   API token + Spaces access key in the DigitalOcean control panel -> "Deploy DigitalOcean (DOKS) Cluster"
 *   (deploy-digitalocean-cluster.yaml).
 */
export const digitaloceanCfg = {
  /** DigitalOcean sign-in is only needed when the token or Spaces key has to be created. */
  needed: process.env.DIGITALOCEAN === '1',
  /** Set by npm run digitalocean:all / digitalocean:cluster / digitalocean:cluster:destroy. */
  clusterEnabled: process.env.DIGITALOCEAN_CLUSTER === '1',
  action: process.env.CLUSTER_ACTION?.trim() || 'apply',
  clusterName: process.env.DIGITALOCEAN_CLUSTER_NAME?.trim() || 'crack-detection-cluster',
  /** nyc3/sfo3 often have no DOKS capacity; the pipeline falls back to other regions by itself. */
  region: process.env.DIGITALOCEAN_REGION?.trim() || 'nyc1',
  tokenName: process.env.DIGITALOCEAN_TOKEN_NAME?.trim() || 'Playwright_DO_TOKEN',
  /** As offered in the control panel: 30 days | 60 days | 90 days | 1 year | No expiry */
  tokenExpiry: process.env.DIGITALOCEAN_TOKEN_EXPIRY?.trim() || '90 days',
  spacesKeyName: process.env.DIGITALOCEAN_SPACES_KEY_NAME?.trim() || 'crack-detection-terraform',
  /** Always create a new token / Spaces key, even if the saved ones still work. */
  newCredentials: flag('DIGITALOCEAN_NEW_CREDENTIALS', false),
  /** Saved token + Spaces key (gitignored with output/). */
  credentialsFile: path.join(OUTPUT_DIR, 'digitalocean-credentials.json'),
  waitForRun: flag('WAIT_FOR_CLUSTER', true),
  timeoutMs: Number(process.env.CLUSTER_TIMEOUT_MIN || 45) * 60_000,
  /** How long to wait for you, if the control panel needs a hand (minutes). */
  manualWaitMs: Number(process.env.DIGITALOCEAN_MANUAL_WAIT_MIN || 10) * 60_000,
};

// ---------------------------------------------------------------- Azure (AKS)

/**
 * Settings for the Azure flow (tests/azure-*.spec.ts):
 *   Azure Portal: service principal (app registration) + client secret + Contributor and
 *   User Access Administrator on the subscription -> "Deploy Azure (AKS) Cluster" (deploy-azure-cluster.yaml).
 */
export const azureCfg = {
  /** Portal sign-in is only needed when something has to be created or assigned. */
  needed: process.env.AZURE === '1',
  /** Set by npm run azure:all / azure:cluster / azure:cluster:destroy. */
  clusterEnabled: process.env.AZURE_CLUSTER === '1',
  action: process.env.CLUSTER_ACTION?.trim() || 'apply',
  /** Required for the Azure commands. Azure Portal -> Subscriptions -> Subscription ID. */
  subscriptionId: process.env.AZURE_SUBSCRIPTION_ID?.trim() || '',
  /** Found automatically from the subscription when left empty. */
  tenantId: process.env.AZURE_TENANT_ID?.trim() || '',
  /** Name of the app registration / service principal (created only if missing). */
  appName: process.env.AZURE_SERVICE_PRINCIPAL_NAME?.trim() || 'crack-detection-aks-sp',
  /** As offered in the Portal: 90 days (3 months) | 180 days (6 months) | 365 days (12 months) | 545 days (18 months) | 730 days (24 months) */
  secretExpiry: process.env.AZURE_SECRET_EXPIRY?.trim() || '180 days',
  clusterName: process.env.AZURE_CLUSTER_NAME?.trim() || 'crack-detection-cluster',
  location: process.env.AZURE_LOCATION?.trim() || 'eastus',
  /** Resource group for the AKS cluster. Empty = the pipeline creates "<cluster_name>-rg". */
  resourceGroup: process.env.AZURE_RESOURCE_GROUP?.trim() || '',
  /** Terraform state storage account (3-24 lowercase letters/digits, globally unique). azure:credentials
   *  creates it (with its resource group and tfstate container) if missing. Empty = derived from the subscription. */
  storageAccount: process.env.AZURE_STORAGE_ACCOUNT?.trim() || '',
  /** Resource group for the state storage account (used only when the account is created). */
  stateResourceGroup: process.env.AZURE_STATE_RESOURCE_GROUP?.trim() || 'crack-detection-tfstate-rg',
  /** Always create a new client secret, even if the saved one still works. */
  newSecret: flag('AZURE_NEW_SECRET', false),
  credentialsFile: path.join(OUTPUT_DIR, 'azure-credentials.json'),
  waitForRun: flag('WAIT_FOR_CLUSTER', true),
  timeoutMs: Number(process.env.CLUSTER_TIMEOUT_MIN || 45) * 60_000,
  /** How long to wait for you if the Portal needs a hand (minutes). */
  manualWaitMs: Number(process.env.AZURE_MANUAL_WAIT_MIN || 10) * 60_000,
};

// ---------------------------------------------------------------- AWS (EKS)

export const awsCfg = {
  /** Console sign-in is only needed when something has to be created. */
  needed: process.env.AWS === '1',
  /** Set by npm run aws:all / aws:cluster / aws:cluster:destroy. */
  clusterEnabled: process.env.AWS_CLUSTER === '1',
  action: process.env.CLUSTER_ACTION?.trim() || 'apply',
  /** Deployer IAM user (same default as aws-iam-user/variables.tf). Created only if missing. */
  userName: process.env.AWS_IAM_USER?.trim() || 'crack-detection-eks-deployer',
  /** Policies the deployer needs (aws-iam-user/main.tf). */
  policies: ['PowerUserAccess', 'IAMFullAccess'],
  clusterName: process.env.AWS_CLUSTER_NAME?.trim() || 'crack-detection-cluster',
  region: process.env.AWS_REGION?.trim() || 'us-east-1',
  /** Terraform state bucket (globally unique). Empty = crack-detection-tfstate-<account id>, like
   *  aws-iam-user/bootstrap-aws.sh. aws:credentials creates the bucket and the lock table if missing. */
  stateBucket: process.env.AWS_STATE_BUCKET?.trim() || '',
  /** Always create a new access key, even if the saved one still works. */
  newKey: flag('AWS_NEW_KEY', false),
  credentialsFile: path.join(OUTPUT_DIR, 'aws-credentials.json'),
  waitForRun: flag('WAIT_FOR_CLUSTER', true),
  timeoutMs: Number(process.env.CLUSTER_TIMEOUT_MIN || 45) * 60_000,
  /** How long to wait for you if the console needs a hand (minutes). */
  manualWaitMs: Number(process.env.AWS_MANUAL_WAIT_MIN || 10) * 60_000,
};
