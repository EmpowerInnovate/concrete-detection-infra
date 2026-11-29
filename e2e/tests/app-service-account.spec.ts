import { test, expect, type Browser } from '@playwright/test';
import fs from 'node:fs';
import { appSaCfg, cfg, choiceInputs, emailOf, githubCfg, keyFiles, TARGET_ROLES } from '../lib/config';
import { GcpConsole } from '../lib/gcp-console';
import * as gcloud from '../lib/gcloud';
import { GitHubActions } from '../lib/github';
import { keyWorks } from '../lib/gcs';
import { createOrReuseJsonKey } from '../lib/keys';
import { AUTH_FILE } from '../lib/paths';

/**
 * Level 2 of service_account_architecture_diagram.md (APP_SA=1: `npm run all`, `npm run app-sa`):
 *   1. Actions → "Setup GCP Service Account" with the main admin key from gcp-service-account.spec.ts.
 *      Terraform enables the APIs, creates the target deployment account (APP_SA_NAME, e.g.
 *      crack-detection-1) and binds its roles: Compute Engine Service Agent, Container Registry Service
 *      Agent, Kubernetes Engine Service Agent, Storage Admin.
 *      Skipped when the account already exists WITH all four roles (FORCE_APP_SA_PIPELINE=true runs it
 *      anyway); if a role is missing the pipeline runs again (Terraform only adds what's missing).
 *   2. GCP Console: reuse a still-active key you have, or create a new JSON key, and encode it as
 *      single-line base64.
 * The cluster pipeline (Level 3) then authenticates with this target account's key.
 */

test.skip(!appSaCfg.enabled, 'Target service account step runs only with APP_SA=1 (npm run all / npm run app-sa)');
test.describe.configure({ mode: 'serial' });

const appEmail = emailOf(appSaCfg.name);

/** Run `fn` with a Console page. This project's default session is GitHub; the Console needs Google's. */
async function withConsole<T>(browser: Browser, fn: (gcp: GcpConsole) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ storageState: AUTH_FILE });
  try {
    return await fn(new GcpConsole(await context.newPage()));
  } finally {
    await context.close();
  }
}

const targetRoleNames = TARGET_ROLES.map((r) => r.name);
/** Target roles the account is missing, read on the IAM page (or with gcloud when it can see the project). */
const missingTargetRoles = (browser: Browser): Promise<string[]> =>
  gcloud.gcloudAvailable()
    ? Promise.resolve(TARGET_ROLES.filter((r) => !gcloud.projectRolesOf(appEmail).includes(r.id)).map((r) => r.name))
    : withConsole(browser, (gcp) => gcp.missingRoles(appEmail, targetRoleNames));

const appSaExists = (browser: Browser) =>
  gcloud.gcloudAvailable()
    ? Promise.resolve(gcloud.serviceAccountExists(appEmail))
    : withConsole(browser, (gcp) => gcp.serviceAccountListed(appEmail));

test(`target service account "${appSaCfg.name}" exists with its 4 roles (Setup GCP Service Account pipeline if not)`, async ({
  page,
  browser,
}) => {
  test.setTimeout(appSaCfg.timeoutMs + githubCfg.manualWaitMs + 10 * 60_000);

  const exists = await test.step(`Check whether ${appEmail} already exists`, () => appSaExists(browser));
  const missingBefore = exists ? await test.step(`${appEmail}: roles on the IAM page`, () => missingTargetRoles(browser)) : [];
  if (exists && !missingBefore.length && !appSaCfg.forcePipeline) {
    console.log(`${appEmail} already exists with ${targetRoleNames.join(', ')} - using it, not running ${appSaCfg.workflowFile}.`);
    return;
  }
  console.log(
    !exists ? `${appEmail} not found - ${appSaCfg.workflowFile} creates it with its roles.`
      : missingBefore.length ? `${appEmail} is missing ${missingBefore.join(', ')} - running ${appSaCfg.workflowFile} again to bind them.`
      : `FORCE_APP_SA_PIPELINE=true - running ${appSaCfg.workflowFile}.`,
  );

  const admin = keyFiles(cfg.saId);
  if (!cfg.isRealAccount) throw new Error('Set SA_ID in .env.gcp to the admin service account whose key the pipeline uses.');
  if (!fs.existsSync(admin.b64)) {
    throw new Error(`${admin.b64} not found. Create the main admin service account and its key first: npm run main-sa (with SA_ID set in .env.gcp).`);
  }
  const adminKeyB64 = fs.readFileSync(admin.b64, 'utf8').trim();
  // The pipeline's Terraform fails with "Invalid JWT Signature" if this key was deleted or disabled.
  if (!(await keyWorks(admin.json, 2))) {
    throw new Error(
      `Google rejects the main admin key ${admin.json} (deleted, disabled or expired). ` +
        'Run `npm run main-sa` again: it replaces a key Google rejects.',
    );
  }

  const gh = new GitHubActions(page, githubCfg.repo);
  let runUrl = '';

  await test.step(`Start ${appSaCfg.workflowFile} in ${githubCfg.repo}`, async () => {
    const inputs: Record<string, string> = {
      action: 'apply',
      ...choiceInputs(),
      gcp_project_id: cfg.projectId,
      gcp_sa_key_base64: adminKeyB64,
      gcp_region: appSaCfg.region,
      gcp_sa_name: appSaCfg.name,
    };
    console.log(`Starting ${appSaCfg.workflowFile}:`);
    runUrl = await gh.startWorkflow(appSaCfg.workflowFile, inputs, ['gcp_sa_key_base64'], {
      manual: githubCfg.manualForm,
      manualWaitMs: githubCfg.manualWaitMs,
      notes: [
        `Key file (gcp_sa_key_base64): ${admin.b64}`,
        'gcp_sa_key_base64 must NOT be empty: an empty field makes the pipeline use the old MAHESH_GCP_SERVICE_ACCOUNT_KEY secret instead.',
      ],
    });
    console.log(`Run started: ${runUrl}`);
  });

  await test.step('Wait for the run to finish', async () => {
    const status = await gh.waitForRun(runUrl, appSaCfg.timeoutMs);
    expect(status, `pipeline run ${runUrl}`).toMatch(/^Success$/i);
  });

  await test.step(`${appEmail} now exists`, async () => {
    await expect.poll(() => appSaExists(browser), { timeout: 120_000, intervals: [10_000] }).toBe(true);
  });

  await test.step(`${appEmail} has ${targetRoleNames.join(', ')}`, async () => {
    // IAM changes can take a minute or two to show on the IAM page.
    let missing: string[] = [];
    try {
      await expect.poll(async () => (missing = await missingTargetRoles(browser)), { timeout: 300_000, intervals: [20_000] }).toEqual([]);
    } catch {
      // The pipeline succeeded but a role is still not shown: grant it on the IAM page as a fallback.
      console.log(`${appEmail} is still missing ${missing.join(', ')} - granting on the IAM page.`);
      await withConsole(browser, (gcp) => gcp.grantRoles(appEmail, missing));
      await expect.poll(async () => (missing = await missingTargetRoles(browser)), { timeout: 300_000, intervals: [20_000] }).toEqual([]);
    }
    console.log(`${appEmail} has all target roles: ${targetRoleNames.join(', ')}.`);
  });
});

test(`JSON key for "${appSaCfg.name}" (reused if still active, else new), encoded as single-line base64`, async ({
  browser,
}) => {
  await withConsole(browser, (gcp) => createOrReuseJsonKey(gcp, appSaCfg.name, appEmail, appSaCfg.keyFile));
});
