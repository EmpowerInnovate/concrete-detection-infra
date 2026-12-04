import { defineConfig } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { AUTH_FILE, AWS_AUTH_FILE, AZ_AUTH_FILE, DO_AUTH_FILE, GITHUB_AUTH_FILE } from './lib/paths';
import { CLOUD, CLOUD_ENV_FILE, ENV_FILE, PROFILE } from './lib/profile';

// Settings: this cloud's file (.env.gcp / .env.do / .env.azure / .env.aws) first, then the shared .env
// (the first file to set a value wins; a value in front of the command beats both). With
// PROFILE=<p>: .env.<p>.<cloud> and .env.<p>. An older single .env with every setting still works.
const ENV_FILES = [CLOUD_ENV_FILE, ENV_FILE].filter((f) => fs.existsSync(f));
for (const f of ENV_FILES) dotenv.config({ path: f });

// Switches the npm commands set themselves. In a settings file they would apply to EVERY command
// (e.g. CLUSTER_ACTION=destroy would turn `npm run gcp:all` into a delete), so they are refused there.
const COMMAND_SWITCHES = [
  'CLUSTER', 'FULL_FLOW', 'CLUSTER_ACTION', 'GCP_SA_DESTROY', 'FORCE_AUTH', 'PROFILE',
  'DO', 'DO_CLUSTER', 'DO_FULL_FLOW', 'DO_ONLY', 'DO_DESTROY', 'AZ', 'AZ_CLUSTER', 'AZ_FULL_FLOW', 'AZ_ONLY',
  'AZ_DESTROY', 'AWS', 'AWS_CLUSTER', 'AWS_FULL_FLOW', 'AWS_ONLY', 'AWS_DESTROY',
];
const parse = (f: string) => (fs.existsSync(f) ? dotenv.parse(fs.readFileSync(f)) : {});
for (const f of ENV_FILES) {
  const misplaced = COMMAND_SWITCHES.filter((k) => k in parse(f));
  if (misplaced.length) {
    throw new Error(
      `${path.basename(f)} sets ${misplaced.join(', ')} - these are set by the npm commands ` +
        `(e.g. npm run gcp:cluster:destroy sets CLUSTER_ACTION=destroy). Remove them from ${path.basename(f)}.`,
    );
  }
}
// Settings from the templates (.env.example + .env.<cloud>.example) that no file sets: built-in default.
if (!process.env.E2E_SETTINGS_CHECKED) {
  process.env.E2E_SETTINGS_CHECKED = '1';
  const have = { ...parse(ENV_FILE), ...parse(CLOUD_ENV_FILE) };
  const known = [path.join(__dirname, '.env.example'), path.join(__dirname, `.env.${CLOUD}.example`)].flatMap((t) => Object.keys(parse(t)));
  const missing = known.filter((k) => !(k in have));
  if (!ENV_FILES.length) {
    console.log(`Note: no settings file yet - create them with: cp .env.example .env && cp .env.${CLOUD}.example .env.${CLOUD}  (then edit them)`);
  } else if (missing.length) {
    console.log(
      `Note: ${ENV_FILES.map((f) => path.basename(f)).join(' / ')} don't set ${missing.join(', ')} - using the built-in defaults ` +
        `(the values shown in .env.example / .env.${CLOUD}.example).`,
    );
  }
}
if (PROFILE && !process.env.E2E_PROFILE_SHOWN) {
  process.env.E2E_PROFILE_SHOWN = '1';
  console.log(`Profile: ${PROFILE} (${ENV_FILES.map((f) => path.basename(f)).join(', ')}, .auth/${PROFILE}/, output/${PROFILE}/)`);
}

// One run ID shared by the main process and every worker, so all tests use the
// same generated service-account ID.
process.env.E2E_RUN_ID ??= Date.now().toString(36);

// Headed by default: you watch the browser and sign in when the terminal says ACTION NEEDED.
const headless = (process.env.HEADLESS ?? 'false').toLowerCase() === 'true';
const fullFlow = process.env.FULL_FLOW === '1';
const doFullFlow = process.env.DO_FULL_FLOW === '1';
const azFullFlow = process.env.AZ_FULL_FLOW === '1';
const awsFullFlow = process.env.AWS_FULL_FLOW === '1';

export default defineConfig({
  testDir: './tests',
  // The tests create real cloud resources and depend on each other: run them one at a time.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // The GCP Console is slow (the IAM page alone can spin for minutes), so allow 15 min per test.
  timeout: 15 * 60_000,
  expect: { timeout: 30_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: PROFILE ? `playwright-report/${PROFILE}` : 'playwright-report' }]],
  outputDir: PROFILE ? `test-results/${PROFILE}` : 'test-results',

  use: {
    headless,
    // Google sign-in rejects Playwright's bundled Chromium ("This browser may not be secure"),
    // so use the installed Google Chrome.
    channel: 'chrome',
    launchOptions: {
      args: ['--disable-blink-features=AutomationControlled'],
      ignoreDefaultArgs: ['--enable-automation'],
    },
    viewport: { width: 1600, height: 1000 },
    actionTimeout: 30_000,
    navigationTimeout: 90_000,
    acceptDownloads: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      // Signing in is done by hand, so this project always runs headed.
      use: { headless: false },
    },
    {
      // Admin service account + roles, then its JSON key + single-line base64.
      name: 'gcp-console',
      testMatch: /gcp-service-account\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: AUTH_FILE },
    },
    {
      // npm run gcp:credentials:destroy: removes the cluster service account's roles, the account and its local key files.
      name: 'gcp-sa-destroy',
      testMatch: /gcp-sa-destroy\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: AUTH_FILE, trace: 'off', video: 'off' },
    },
    {
      // GKE cluster pipeline (CLUSTER=1). In the full flow it waits for the key steps above;
      // `npm run gcp:cluster` reuses the key already in output/.
      name: 'cluster',
      testMatch: /gke-cluster-pipeline\.spec\.ts/,
      dependencies: fullFlow ? ['gcp-console'] : ['setup'],
      use: { storageState: GITHUB_AUTH_FILE },
    },
    {
      // DigitalOcean: API token + Spaces access key (reused while they work, else created in the panel).
      name: 'do-console',
      testMatch: /do-credentials\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: fs.existsSync(DO_AUTH_FILE) ? DO_AUTH_FILE : undefined },
    },
    {
      // npm run do:credentials:destroy: deletes the state bucket, Spaces key and API token.
      name: 'do-destroy',
      testMatch: /do-credentials-destroy\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: fs.existsSync(DO_AUTH_FILE) ? DO_AUTH_FILE : undefined, trace: 'off', video: 'off' },
    },
    {
      // DigitalOcean cluster pipeline (DO_CLUSTER=1). `npm run do:all` gets the credentials first;
      // `npm run do:cluster` reuses the ones already in output/do-credentials.json.
      name: 'do-cluster',
      testMatch: /do-cluster-pipeline\.spec\.ts/,
      dependencies: doFullFlow ? ['do-console'] : ['setup'],
      use: { storageState: GITHUB_AUTH_FILE },
    },
    {
      // Azure: service principal + client secret + roles (reused while they work, else made with the Azure APIs as you).
      name: 'az-portal',
      testMatch: /az-credentials\.spec\.ts/,
      dependencies: ['setup'],
      use: {
        storageState: fs.existsSync(AZ_AUTH_FILE) ? AZ_AUTH_FILE : undefined,
        // The Portal streams a lot; a trace/video of a long manual wait is huge and saving it can fail
        // after the real work is done. Failure screenshots are still kept.
        trace: 'off',
        video: 'off',
      },
    },
    {
      // npm run azure:credentials:destroy: deletes the app registration/service principal and its roles (storage kept).
      name: 'az-destroy',
      testMatch: /az-credentials-destroy\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: fs.existsSync(AZ_AUTH_FILE) ? AZ_AUTH_FILE : undefined, trace: 'off', video: 'off' },
    },
    {
      // AKS cluster pipeline (AZ_CLUSTER=1). `npm run azure:all` gets the credentials first;
      // `npm run azure:cluster` reuses the ones already in output/azure-credentials.json.
      name: 'az-cluster',
      testMatch: /az-cluster-pipeline\.spec\.ts/,
      dependencies: azFullFlow ? ['az-portal'] : ['setup'],
      use: { storageState: GITHUB_AUTH_FILE },
    },
    {
      // AWS: deployer IAM user + its policies + access key (reused while they work, else made in CloudShell).
      name: 'aws-console',
      testMatch: /aws-credentials\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: fs.existsSync(AWS_AUTH_FILE) ? AWS_AUTH_FILE : undefined, trace: 'off', video: 'off' },
    },
    {
      // npm run aws:credentials:destroy: deletes the deployer IAM user and its keys (bucket + lock table kept).
      name: 'aws-destroy',
      testMatch: /aws-credentials-destroy\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: fs.existsSync(AWS_AUTH_FILE) ? AWS_AUTH_FILE : undefined, trace: 'off', video: 'off' },
    },
    {
      // EKS cluster pipeline (AWS_CLUSTER=1). `npm run aws:all` gets the credentials first;
      // `npm run aws:cluster` reuses the ones already in output/aws-credentials.json.
      name: 'aws-cluster',
      testMatch: /aws-cluster-pipeline\.spec\.ts/,
      dependencies: awsFullFlow ? ['aws-console'] : ['setup'],
      use: { storageState: GITHUB_AUTH_FILE },
    },
  ],
});
