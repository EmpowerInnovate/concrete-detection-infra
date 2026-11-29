import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { cfg, githubCfg, keyFiles, REQUIRED_ROLES } from '../lib/config';
import { GcpConsole } from '../lib/gcp-console';
import * as gcloud from '../lib/gcloud';
import { accessToken, bucketStatus, createBucket } from '../lib/gcs';
import { createOrReuseJsonKey } from '../lib/keys';
import { announce } from '../lib/signin';

/**
 * Automates the manual prerequisites in ConcreteDetectionFromScratch.md:
 *   Step 2 - Create the service account and assign the admin roles.
 *   Step 3 - Create and download a JSON key, and encode it as single-line base64.
 *
 * The flow tests run in order against a real GCP project; test 2 needs the account from test 1.
 * Safe to re-run: an account that already exists is used as it is (its roles are checked, it is
 * not created again and never deleted), and a still-active key you already have is reused.
 */

const roleNames = REQUIRED_ROLES.map((r) => r.name);
const roleIds = REQUIRED_ROLES.map((r) => r.id);
const files = keyFiles(cfg.saId);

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

test.describe('Create service account form validation', () => {
  test('rejects an invalid service account ID', async ({ page }) => {
    const gcp = new GcpConsole(page);
    await gcp.openCreateServiceAccount();

    await gcp.fillName('Invalid id check');
    await gcp.idInput.fill('Bad_ID'); // uppercase + underscore, and too short

    await gcp.idInput.press('Tab');
    // Wording varies between Console versions; any ID-format error message will do.
    await expect(
      page.getByText(/lowercase|alphanumeric|must (start|begin|be)|between 6 and 30|invalid/i).first(),
    ).toBeVisible();

    // Some Console versions disable the button; others leave it enabled and refuse on click.
    // Either way the wizard must not move on to step 2 (Permissions).
    if (await gcp.createAndContinueButton.isEnabled()) {
      await gcp.createAndContinueButton.click();
      await page.waitForTimeout(3_000);
    }
    await expect(gcp.rolePickers, 'the wizard must not continue with an invalid ID').toHaveCount(0);
    await expect(gcp.idInput).toHaveValue('Bad_ID');
  });
});

test.describe(`GCP service account "${cfg.saId}" in project "${cfg.projectId}"`, () => {
  test.describe.configure({ mode: 'serial' });

  test('1. creates the service account with the required roles', async ({ page }) => {
    const gcp = new GcpConsole(page);

    // An account that already exists is used as it is: never created again, never deleted.
    let exists = await test.step(`Check whether ${cfg.saEmail} already exists`, async () => {
      if (gcloud.gcloudAvailable()) {
        try {
          return gcloud.serviceAccountExists(cfg.saEmail);
        } catch (e) {
          console.warn(`${(e as Error).message} - checking in the Console instead.`);
        }
      }
      return gcp.serviceAccountListed(cfg.saEmail);
    });
    console.log(`${cfg.saEmail}: ${exists ? 'already exists' : 'not found, will create it'}.`);

    if (!exists) {
      await test.step('Step 1: fill in name, ID and description', async () => {
        await gcp.openCreateServiceAccount();
        const filled = await gcp.fillDetails({ name: cfg.saDisplayName, id: cfg.saId, description: cfg.saDescription });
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
        throw new Error(`Generated account ${cfg.saEmail} already exists - unexpected. Re-run to get a new ID.`);
      }
      console.log(`${cfg.saEmail} already exists - using it as it is (not creating it again), checking its roles.`);
    } else {
      // If a role can't be picked in the wizard, the account still exists: leave the wizard and
      // let the IAM step below grant whatever is missing.
      let wizardRolesOk = true;
      await test.step(`Step 2: assign roles: ${roleNames.join(', ')}`, async () => {
        try {
          for (const [index, role] of roleNames.entries()) {
            await gcp.addRole(role, index);
          }
        } catch (e) {
          wizardRolesOk = false;
          console.warn(`Could not assign roles in the wizard (${(e as Error).message.split('\n')[0]}). ` +
            'They will be granted on the IAM page instead.');
        }
      });

      await test.step('Step 3: finish the wizard', async () => {
        if (wizardRolesOk) await gcp.finishWizard();
        else await gcp.abandonWizard();
      });
    }

    await test.step('Service account is listed and enabled', async () => {
      await gcp.serviceAccountListed(cfg.saEmail); // opens the list, filtered to this account
      const row = gcp.serviceAccountRow(cfg.saEmail).first();
      await expect(row).toBeVisible();
      await expect(row).toContainText(/enabled/i);
      if (!exists) await expect(row).toContainText(cfg.saDisplayName);
    });

    await test.step('IAM page shows all required roles (missing ones are granted)', async () => {
      let missing = await gcp.missingRoles(cfg.saEmail, roleNames);
      if (missing.length) {
        console.log(`${cfg.saEmail} is missing: ${missing.join(', ')} - granting them on the IAM page.`);
        await gcp.grantRoles(cfg.saEmail, missing);
        // IAM changes take a moment to show up.
        await expect
          .poll(async () => (missing = await gcp.missingRoles(cfg.saEmail, roleNames)), { timeout: 300_000, intervals: [15_000] })
          .toEqual([]);
      }
      expect(missing, `${cfg.saEmail} is missing roles`).toEqual([]);
      console.log(`${cfg.saEmail} has all required roles: ${roleNames.join(', ')}.`);
    });

    if (gcloud.gcloudAvailable()) {
      await test.step('gcloud: project IAM policy has the required roles', async () => {
        // IAM changes are eventually consistent - poll for a short while.
        const check = expect.poll(() => gcloud.projectRolesOf(cfg.saEmail).sort(), {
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
    await createOrReuseJsonKey(new GcpConsole(page), cfg.saId, cfg.saEmail, cfg.saKeyFile);
  });

  test(`3. Terraform state bucket "${githubCfg.backendBucket}" exists (created if missing)`, async () => {
    const bucket = githubCfg.backendBucket;
    // Signed in as the main admin account with its new key (Owner on the project).
    const token = await accessToken(files.json);
    const status = await bucketStatus(token, bucket);
    if (status === 'ours') return console.log(`gs://${bucket} exists - the pipelines use it.`);
    if (status === 'taken') {
      throw new Error(`gs://${bucket} belongs to another project (bucket names are global). Set GCP_BACKEND_BUCKET in .env.gcp to a unique name.`);
    }
    if (!cfg.createBackendBucket || !cfg.isRealAccount) {
      throw new Error(`gs://${bucket} doesn't exist. Create it, or run with SA_ID set and CREATE_BACKEND_BUCKET=true.`);
    }
    await test.step(`Create gs://${bucket} in ${cfg.bucketLocation} (versioning on, public access blocked)`, async () => {
      await createBucket(token, cfg.projectId, bucket, cfg.bucketLocation);
      await expect.poll(() => bucketStatus(token, bucket), { timeout: 60_000, intervals: [5_000] }).toBe('ours');
    });
    console.log(`Created gs://${bucket} in project ${cfg.projectId}.`);
  });

  test.afterAll(async ({ browser }) => {
    if (!cfg.cleanup || !createdThisRun) {
      console.log(`Keeping ${cfg.saEmail}. Key files: ${files.json}, ${files.b64}`);
      return;
    }

    // The key is useless once the account is gone, so don't leave secrets on disk.
    for (const file of [files.json, files.b64]) fs.rmSync(file, { force: true });

    if (gcloud.gcloudAvailable()) {
      gcloud.deleteServiceAccount(cfg.saEmail, roleIds);
      return;
    }

    console.warn(
      'gcloud not available - deleting the service account through the UI. ' +
        'Its project role bindings will remain as "deleted:serviceAccount:..." entries.',
    );
    const context = await browser.newContext({ storageState: test.info().project.use.storageState });
    try {
      await new GcpConsole(await context.newPage()).deleteServiceAccount(cfg.saEmail);
    } finally {
      await context.close();
    }
  });
});
