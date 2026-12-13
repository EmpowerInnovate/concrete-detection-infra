import path from 'node:path';
import { CLOUD_ENV_FILE } from '../lib/profile';
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { cfg, clusterCfg, keyFiles, REQUIRED_ROLES } from '../lib/config';
import { GcpConsole } from '../lib/gcp-console';
import * as gcloud from '../lib/gcloud';
import { accessToken } from '../lib/gcs';
import { announce } from '../lib/signin';

/**
 * npm run gcp:credentials:destroy - the opposite of npm run gcp:credentials, for the cluster
 * service account GCP_SERVICE_ACCOUNT_ID:
 *   1. Refuses while the GKE cluster GCP_CLUSTER_NAME still exists (run npm run gcp:cluster:destroy first):
 *      without this account's key the pipeline could no longer delete the cluster.
 *   2. Removes the account's 5 project role bindings (IAM page -> Edit principal), so no
 *      "deleted:serviceAccount:..." entries stay behind.
 *   3. Deletes the account (IAM & Admin -> Service accounts), which invalidates all its keys.
 *   4. Removes output/<GCP_SERVICE_ACCOUNT_ID>-key.json, the .b64 copy and the key history.
 * The state bucket is kept. The next npm run gcp:all (or gcp:credentials) creates the account again with its
 * roles, a new key and the base64.
 */

test.skip(process.env.GCP_DESTROY !== '1', 'Runs only with npm run gcp:credentials:destroy');

const roleNames = REQUIRED_ROLES.map((r) => r.name);
const roleIds = REQUIRED_ROLES.map((r) => r.id);

/** GKE clusters in the project, listed with the account's own key; undefined if that isn't possible. */
async function clusterNames(keyFile: string): Promise<string[] | undefined> {
  if (!fs.existsSync(keyFile)) return undefined;
  try {
    const token = await accessToken(keyFile, 'https://www.googleapis.com/auth/cloud-platform', 2);
    const r = await fetch(`https://container.googleapis.com/v1/projects/${cfg.projectId}/locations/-/clusters`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!r.ok) return undefined;
    return (((await r.json()) as { clusters?: { name: string }[] }).clusters ?? []).map((c) => c.name);
  } catch {
    return undefined;
  }
}

test(`delete the cluster service account "${cfg.serviceAccountId}" (roles, account, local key files)`, async ({ page }) => {
  test.setTimeout(20 * 60_000);
  if (!cfg.isRealAccount) throw new Error(`Set GCP_SERVICE_ACCOUNT_ID in ${path.basename(CLOUD_ENV_FILE)} to the cluster service account to delete.`);
  const files = keyFiles(cfg.serviceAccountId);
  const gcp = new GcpConsole(page);

  await test.step(`GKE cluster "${clusterCfg.clusterName}" is gone`, async () => {
    const names = await clusterNames(files.json);
    if (names?.includes(clusterCfg.clusterName) && process.env.FORCE_SA_DESTROY !== 'true') {
      throw new Error(
        `Cluster "${clusterCfg.clusterName}" still exists in ${cfg.projectId}. Delete it first with npm run gcp:cluster:destroy ` +
          '(it needs this account\'s key), then run npm run gcp:credentials:destroy again. FORCE_SA_DESTROY=true skips this check.',
      );
    }
    console.log(
      names ? `  Clusters in ${cfg.projectId}: ${names.join(', ') || 'none'} - OK.`
        : '  Could not list the clusters with the saved key (no key or it no longer works) - make sure the cluster is deleted.',
    );
  });

  const exists = gcloud.gcloudAvailable() ? gcloud.serviceAccountExists(cfg.serviceAccountEmail) : await gcp.serviceAccountListed(cfg.serviceAccountEmail);
  if (!exists) {
    console.log(`${cfg.serviceAccountEmail} doesn't exist - nothing to delete in the Console.`);
  } else if (gcloud.gcloudAvailable()) {
    await test.step('gcloud: remove the role bindings, then delete the account', async () => {
      gcloud.deleteServiceAccount(cfg.serviceAccountEmail, roleIds);
    });
  } else {
    await test.step('IAM page: remove the account\'s role bindings', async () => {
      await gcp.removeAllRoles(cfg.serviceAccountEmail).catch((e) => console.warn(`  ${(e as Error).message.split('\n')[0]}`));
      let left: string[] = [...roleNames];
      for (let i = 0; i < 10 && left.length; i++) {
        const missing = await gcp.missingRoles(cfg.serviceAccountEmail, roleNames);
        left = roleNames.filter((r) => !missing.includes(r));
        if (!left.length) break;
        if (i === 2) {
          announce([
            `ACTION NEEDED: remove the roles of ${cfg.serviceAccountEmail} on the IAM page`,
            `IAM -> the row of ${cfg.serviceAccountEmail} -> Edit principal (pencil) -> delete every role -> Save.`,
            'The test continues by itself once they are gone.',
          ]);
        }
        await page.waitForTimeout(30_000);
      }
      expect(left, `roles still bound to ${cfg.serviceAccountEmail}`).toEqual([]);
      console.log(`  Removed the role bindings of ${cfg.serviceAccountEmail}.`);
    });
    await test.step('Service accounts: delete the account', async () => {
      await gcp.deleteServiceAccount(cfg.serviceAccountEmail);
    });
  }

  await test.step(`${cfg.serviceAccountEmail} is gone`, async () => {
    await expect
      .poll(() => (gcloud.gcloudAvailable() ? gcloud.serviceAccountExists(cfg.serviceAccountEmail) : gcp.serviceAccountListed(cfg.serviceAccountEmail)), {
        timeout: 120_000,
        intervals: [10_000],
      })
      .toBe(false);
  });

  for (const f of [files.json, files.b64, `${files.json}.history.json`]) fs.rmSync(f, { force: true });
  console.log(
    `Deleted ${cfg.serviceAccountEmail} and its local key files. The state bucket is kept. ` +
      'npm run gcp:all (or gcp:credentials) creates the account again with its roles and a new key.',
  );
});
