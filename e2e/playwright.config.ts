import { defineConfig } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { AUTH_FILE, AWS_AUTH_FILE, AZ_AUTH_FILE, DO_AUTH_FILE, GITHUB_AUTH_FILE } from './lib/paths';
import { ENV_FILE, PROFILE } from './lib/profile';

// .env, or .env.<profile> with PROFILE=<profile> (see lib/profile.ts).
dotenv.config({ path: ENV_FILE });

// Switches the npm commands set themselves. In a .env file they would apply to EVERY command
// (e.g. CLUSTER_ACTION=destroy would turn `npm run all` into a delete), so they are refused there.
const COMMAND_SWITCHES = [
  'CLUSTER', 'APP_SA', 'FULL_FLOW', 'CLUSTER_ACTION', 'FORCE_AUTH', 'PROFILE',
  'DO', 'DO_CLUSTER', 'DO_FULL_FLOW', 'DO_ONLY', 'AZ', 'AZ_CLUSTER', 'AZ_FULL_FLOW', 'AZ_ONLY',
  'AWS', 'AWS_CLUSTER', 'AWS_FULL_FLOW', 'AWS_ONLY',
];
const fileSettings = fs.existsSync(ENV_FILE) ? dotenv.parse(fs.readFileSync(ENV_FILE)) : {};
const misplaced = COMMAND_SWITCHES.filter((k) => k in fileSettings);
if (misplaced.length) {
  throw new Error(
    `${path.basename(ENV_FILE)} sets ${misplaced.join(', ')} - these are set by the npm commands ` +
      `(e.g. npm run cluster:destroy sets CLUSTER_ACTION=destroy). Remove them from ${path.basename(ENV_FILE)}.`,
  );
}
// Settings from .env.example that this .env file doesn't have yet: they use the built-in default.
if (!process.env.E2E_SETTINGS_CHECKED) {
  process.env.E2E_SETTINGS_CHECKED = '1';
  const template = path.join(__dirname, '.env.example');
  const known = fs.existsSync(template) ? Object.keys(dotenv.parse(fs.readFileSync(template))) : [];
  const missing = known.filter((k) => !(k in fileSettings));
  if (fs.existsSync(ENV_FILE) && missing.length) {
    console.log(`Note: ${path.basename(ENV_FILE)} doesn't set ${missing.join(', ')} - using the built-in defaults (the values shown in .env.example).`);
  }
}
if (PROFILE && !process.env.E2E_PROFILE_SHOWN) {
  process.env.E2E_PROFILE_SHOWN = '1';
  console.log(`Profile: ${PROFILE} (${path.basename(ENV_FILE)}, .auth/${PROFILE}/, output/${PROFILE}/)`);
}

// One run ID shared by the main process and every worker, so all tests use the
// same generated service-account ID.
process.env.E2E_RUN_ID ??= Date.now().toString(36);

// Headed by default: you watch the browser and sign in when the terminal says ACTION NEEDED.
const headless = (process.env.HEADLESS ?? 'false').toLowerCase() === 'true';
const fullFlow = process.env.FULL_FLOW === '1';
const appSa = process.env.APP_SA === '1';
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
      // Level 2 (APP_SA=1, npm run all): "Setup GCP Service Account" creates the target account + roles, then its key.
      name: 'app-sa',
      testMatch: /app-service-account\.spec\.ts/,
      // The main admin account (Level 1) is a separate step: npm run main-sa. This uses its saved key.
      dependencies: ['setup'],
      use: { storageState: GITHUB_AUTH_FILE },
    },
    {
      // GKE cluster pipeline (CLUSTER=1). In the full flow it waits for the key steps above;
      // `npm run cluster` reuses the key already in output/.
      name: 'cluster',
      testMatch: /gke-cluster-pipeline\.spec\.ts/,
      dependencies: fullFlow ? [appSa ? 'app-sa' : 'gcp-console'] : ['setup'],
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
      // DigitalOcean cluster pipeline (DO_CLUSTER=1). `npm run do:all` gets the credentials first;
      // `npm run do:cluster` reuses the ones already in output/do-credentials.json.
      name: 'do-cluster',
      testMatch: /do-cluster-pipeline\.spec\.ts/,
      dependencies: doFullFlow ? ['do-console'] : ['setup'],
      use: { storageState: GITHUB_AUTH_FILE },
    },
    {
      // Azure: service principal + client secret + roles (reused while they work, else made in the Portal).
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
      // AKS cluster pipeline (AZ_CLUSTER=1). `npm run az:all` gets the credentials first;
      // `npm run az:cluster` reuses the ones already in output/azure-credentials.json.
      name: 'az-cluster',
      testMatch: /az-cluster-pipeline\.spec\.ts/,
      dependencies: azFullFlow ? ['az-portal'] : ['setup'],
      use: { storageState: GITHUB_AUTH_FILE },
    },
    {
      // AWS: deployer IAM user + its policies + access key (reused while they work, else made in the console).
      name: 'aws-console',
      testMatch: /aws-credentials\.spec\.ts/,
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
