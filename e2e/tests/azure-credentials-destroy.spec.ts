import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { azureCfg } from '../lib/config';
import {
  AzurePortal, aksClusters, deleteApp, findApp, loadCredentials, removeRoleAssignments, saveCredentials, servicePrincipalId,
  tenantOfSubscription,
} from '../lib/azure';
import { AZURE_AUTH_FILE } from '../lib/paths';

/**
 * npm run azure:credentials:destroy - deletes the Azure credentials, all automatic, but NOT the state storage:
 *   1. The service principal's role assignments on the subscription (Contributor, User Access Administrator)
 *   2. The app registration (and with it the service principal and its client secrets)
 * The Terraform state (resource group, storage account, "tfstate" container) is kept, so the next
 * npm run azure:credentials / azure:all makes a new app + secret, gives it the roles and uses the same storage.
 *
 * Done with the Azure APIs as you (your Portal sign-in), nothing to click. Refuses while an AKS cluster
 * still exists in the subscription (delete it first with npm run azure:cluster:destroy), unless
 * FORCE_CREDENTIALS_DESTROY=true.
 */

test.skip(process.env.AZURE_DESTROY !== '1', 'Runs only with npm run azure:credentials:destroy');

test(`delete service principal "${azureCfg.appName}" and its roles (the state storage is kept)`, async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  const saved = loadCredentials();
  const name = azureCfg.appName;

  const context = await browser.newContext({ storageState: fs.existsSync(AZURE_AUTH_FILE) ? AZURE_AUTH_FILE : undefined });
  const az = new AzurePortal(await context.newPage());
  try {
    // Subscription: AZURE_SUBSCRIPTION_ID, else the saved one, else found from your Portal sign-in.
    const subscriptionId = azureCfg.subscriptionId || saved.subscriptionId || (await az.discoverSubscription()).subscriptionId;
    const tenantId = azureCfg.tenantId || saved.tenantId || (await tenantOfSubscription(subscriptionId));
    // Keep only what describes the state storage.
    const keep = { subscriptionId, tenantId, storageAccount: saved.storageAccount, stateResourceGroup: saved.stateResourceGroup };

    const userArm = await az.userArmToken(subscriptionId, tenantId);
    if (!userArm) throw new Error('Could not get your Azure Resource Manager session from the Portal. Run `npm run azure:auth`, then try again.');

    await test.step('No AKS cluster left in the subscription', async () => {
      const clusters = await aksClusters(userArm, subscriptionId);
      if (clusters.length && process.env.FORCE_CREDENTIALS_DESTROY !== 'true') {
        throw new Error(
          `AKS cluster(s) still exist: ${clusters.join(', ')}. Delete them first (npm run azure:cluster:destroy) - the pipeline ` +
            'needs these credentials for that. To delete the credentials anyway: FORCE_CREDENTIALS_DESTROY=true npm run azure:credentials:destroy',
        );
      }
    });

    const graphToken = await az.userGraphToken(tenantId);
    if (!graphToken) throw new Error('Could not get your Microsoft Graph session from the Portal. Run `npm run azure:auth`, then try again.');
    const app = await findApp(graphToken, name);
    if (!app) {
      console.log(`App registration "${name}" does not exist - nothing to delete.`);
      saveCredentials(keep);
      return;
    }

    await test.step('Remove its role assignments on the subscription', async () => {
      const spId = await servicePrincipalId(graphToken, app.appId);
      const n = spId ? await removeRoleAssignments(userArm, subscriptionId, spId) : 0;
      console.log(`  Removed ${n} role assignment(s).`);
    });

    await test.step(`Delete app registration "${name}" (${app.appId}) and its service principal`, async () => {
      await deleteApp(graphToken, app);
      await expect.poll(async () => !!(await findApp(graphToken, name)), { timeout: 120_000, intervals: [5_000] }).toBe(false);
      console.log(`Deleted "${name}" (${app.appId}). Its client secrets are gone with it.`);
    });
    saveCredentials(keep);
    console.log(`State storage kept: ${keep.storageAccount ?? '(not created yet)'}${keep.stateResourceGroup ? ` in ${keep.stateResourceGroup}` : ''}.`);
  } finally {
    await context.close().catch(() => {});
  }
});
