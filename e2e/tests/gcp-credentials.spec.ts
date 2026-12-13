import path from 'node:path';
import { CLOUD_ENV_FILE } from '../lib/profile';
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { cfg, githubCfg, keyFiles, REQUIRED_ROLES } from '../lib/config';
import { GcpConsole } from '../lib/gcp-console';
import * as gcloud from '../lib/gcloud';
import { accessToken, bucketStatus, createBucket } from '../lib/gcs';
import { createOrReuseJsonKey } from '../lib/keys';
import { announce } from '../lib/signin';

/**
 * npm run gcp:credentials: everything the GKE cluster pipeline needs, done in the GCP Console as you:
 *   0. Required APIs on (IAM, Compute, Kubernetes Engine, Container Registry, Storage, Cloud DNS, ...).
 *   1. ONE cluster service account (GCP_SERVICE_ACCOUNT_ID) with Kubernetes Engine Admin, Compute Admin, Service Account
 *      User, Storage Admin and DNS Administrator - no Owner, no Service Account Admin.
 *   2. A NEW JSON key every run + its single-line base64; the older keys this test made are deleted.
 *   3. The Terraform state bucket (GCP_BACKEND_BUCKET), created if missing.
 * An account that already exists is used as it is (missing roles are added; it is never deleted).
 */

const roleNames = REQUIRED_ROLES.map((r) => r.name);
const roleIds = REQUIRED_ROLES.map((r) => r.id);
const files = keyFiles(cfg.serviceAccountId);

/** Set once this run has created the account; cleanup only ever deletes such an account. */
let createdThisRun = false;

test(`0. required APIs are enabled (${cfg.requiredApis.join(', ')})`, async ({ page }) => {
  // A brand-new project has the IAM API off: creating a service account needs it, and the
  // Setup pipeline's Terraform needs Cloud Resource Manager and Service Usage.
  const gcp = new GcpConsole(page);
  for (const api of cfg.requiredApis) {
    await test.step(`APIs & Services -> ${api}`, async () => {
      let state = await gcp.ensureApiEnabled(api);
      if (state === 'unknown') {
        announce([
          `ACTION NEEDED: enable ${api} in the Chrome window`,
          `APIs & Services -> Library -> search "${api}" -> Enable (project ${cfg.projectId}).`,
          'The test continues by itself once it shows "API Enabled" / "Manage".',
        ]);
        state = await gcp.ensureApiEnabled(api, 10 * 60_000);
      }
      expect(state, `${api} is enabled`).not.toBe('unknown');
      console.log(`  ${api}: ${state === 'already' ? 'already enabled' : 'enabled now'}.`);
    });
  }
});

test.describe(`GCP service account "${cfg.serviceAccountId}" in project "${cfg.projectId}"`, () => {
  test.describe.configure({ mode: 'serial' });

  test('1. creates the service account with the required roles', async ({ page }) => {
    const gcp = new GcpConsole(page);

    // An account that already exists is used as it is: never created again, never deleted.
    let exists = await test.step(`Check whether ${cfg.serviceAccountEmail} already exists`, async () => {
      if (gcloud.gcloudAvailable()) {
        try {
          return gcloud.serviceAccountExists(cfg.serviceAccountEmail);
        } catch (e) {
          console.warn(`${(e as Error).message} - checking in the Console instead.`);
        }
      }
      return gcp.serviceAccountListed(cfg.serviceAccountEmail);
    });
    console.log(`${cfg.serviceAccountEmail}: ${exists ? 'already exists' : 'not found, will create it'}.`);

    if (!exists) {
      await test.step('Step 1: fill in name, ID and description', async () => {
        await gcp.openCreateServiceAccount();
        const filled = await gcp.fillDetails({ name: cfg.serviceAccountDisplayName, id: cfg.serviceAccountId, description: cfg.serviceAccountDescription });
        if (filled === 'exists') {
          // The Console says this ID is taken: the account exists, use it instead of creating it.
          exists = true;
          return;
        }
        createdThisRun = true;
        if ((await gcp.submitDetails()) === 'exists') {
          // The list check missed it (e.g. very long list); the Console knows better.
          createdThisRun = false;
          exists = true;
        }
      });
    }

    if (exists) {
      if (!cfg.isRealAccount) {
        throw new Error(`Generated account ${cfg.serviceAccountEmail} already exists - unexpected. Re-run to get a new ID.`);
      }
      console.log(`${cfg.serviceAccountEmail} already exists - using it as it is (not creating it again), checking its roles.`);
    } else {
      // A role that can't be picked here is skipped (its empty row removed) and granted on the IAM
      // page below, so the wizard can always finish with "Done".
      await test.step(`Step 2: assign roles: ${roleNames.join(', ')}`, async () => {
        let row = 0;
        for (const role of roleNames) {
          try {
            await gcp.addRole(role, row);
            row++;
          } catch (e) {
            console.warn(`  Could not pick "${role}" in the wizard (${(e as Error).message.split('\n')[0]}) - it is granted on the IAM page instead.`);
            await gcp.removeEmptyRoleRows();
          }
        }
      });

      await test.step('Step 3: finish the wizard (Done)', async () => {
        await gcp.finishWizard();
      });
    }

    await test.step('Service account is listed and enabled', async () => {
      await gcp.serviceAccountListed(cfg.serviceAccountEmail); // opens the list, filtered to this account
      const row = gcp.serviceAccountRow(cfg.serviceAccountEmail).first();
      await expect(row).toBeVisible();
      await expect(row).toContainText(/enabled/i);
      if (!exists) await expect(row).toContainText(cfg.serviceAccountDisplayName);
    });

    await test.step('IAM page shows all required roles (missing ones are granted)', async () => {
      let missing = await gcp.missingRoles(cfg.serviceAccountEmail, roleNames);
      if (missing.length) {
        console.log(`${cfg.serviceAccountEmail} is missing: ${missing.join(', ')} - granting them on the IAM page.`);
        await gcp.grantRoles(cfg.serviceAccountEmail, missing);
        // IAM changes take a moment to show up.
        await expect
          .poll(async () => (missing = await gcp.missingRoles(cfg.serviceAccountEmail, roleNames)), { timeout: 300_000, intervals: [15_000] })
          .toEqual([]);
      }
      expect(missing, `${cfg.serviceAccountEmail} is missing roles`).toEqual([]);
      console.log(`${cfg.serviceAccountEmail} has all required roles: ${roleNames.join(', ')}.`);
    });

    if (gcloud.gcloudAvailable()) {
      await test.step('gcloud: project IAM policy has the required roles', async () => {
        // IAM changes are eventually consistent - poll for a short while.
        const check = expect.poll(() => gcloud.projectRolesOf(cfg.serviceAccountEmail).sort(), {
          timeout: 60_000,
          intervals: [2_000, 5_000],
        });
        // A new account must have exactly these roles; an existing one may have extra.
        if (exists) await check.toEqual(expect.arrayContaining([...roleIds]));
        else await check.toEqual([...roleIds].sort());
      });
    }
  });

  test('2. creates and downloads a JSON key, and encodes it as single-line base64', async ({ page }) => {
    await createOrReuseJsonKey(new GcpConsole(page), cfg.serviceAccountId, cfg.serviceAccountEmail, cfg.serviceAccountKeyFile);
  });

  test(`3. Terraform state bucket "${githubCfg.backendBucket}" exists (created if missing)`, async () => {
    const bucket = githubCfg.backendBucket;
    // Signed in as the cluster service account with its new key (Storage Admin on the project).
    const token = await accessToken(files.json);
    const status = await bucketStatus(token, bucket);
    if (status === 'ours') return console.log(`gs://${bucket} exists - the pipelines use it.`);
    if (status === 'taken') {
      throw new Error(`gs://${bucket} belongs to another project (bucket names are global). Leave GCP_BACKEND_BUCKET empty in ${path.basename(CLOUD_ENV_FILE)} (= <project-id>-terraform-state) or set another unique name.`);
    }
    if (!cfg.createBackendBucket || !cfg.isRealAccount) {
      throw new Error(`gs://${bucket} doesn't exist. Create it, or run with GCP_SERVICE_ACCOUNT_ID set and GCP_CREATE_BACKEND_BUCKET=true.`);
    }
    await test.step(`Create gs://${bucket} in ${cfg.bucketLocation} (versioning on, public access blocked)`, async () => {
      await createBucket(token, cfg.projectId, bucket, cfg.bucketLocation);
      await expect.poll(() => bucketStatus(token, bucket), { timeout: 60_000, intervals: [5_000] }).toBe('ours');
    });
    console.log(`Created gs://${bucket} in project ${cfg.projectId}.`);
  });

  test.afterAll(async ({ browser }) => {
    if (!cfg.cleanup || !createdThisRun) {
      console.log(`Keeping ${cfg.serviceAccountEmail}. Key files: ${files.json}, ${files.b64}`);
      return;
    }

    // The key is useless once the account is gone, so don't leave secrets on disk.
    for (const file of [files.json, files.b64]) fs.rmSync(file, { force: true });

    if (gcloud.gcloudAvailable()) {
      gcloud.deleteServiceAccount(cfg.serviceAccountEmail, roleIds);
      return;
    }

    console.warn(
      'gcloud not available - deleting the service account through the UI. ' +
        'Its project role bindings will remain as "deleted:serviceAccount:..." entries.',
    );
    const context = await browser.newContext({ storageState: test.info().project.use.storageState });
    try {
      await new GcpConsole(await context.newPage()).deleteServiceAccount(cfg.serviceAccountEmail);
    } finally {
      await context.close();
    }
  });
});
