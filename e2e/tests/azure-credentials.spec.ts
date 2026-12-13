import path from 'node:path';
import { CLOUD_ENV_FILE, PROFILE } from '../lib/profile';
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { azureCfg } from '../lib/config';
import {
  AzurePortal, ROLES, armToken, assignRole, defaultStorageAccount, ensureApp, registerStorageProvider, ensureStateBackend, expectValidCredentials,
  loadCredentials, newClientSecret, rolesOf, saveCredentials, storageAccountStatus, subscriptionState, tenantOfSubscription,
  type AzureCredentials, type RoleName,
} from '../lib/azure';
import { AZURE_AUTH_FILE } from '../lib/paths';

/**
 * Azure credentials for the "Deploy Azure (AKS) Cluster" pipeline (deploy-azure-cluster.yaml), all automatic:
 *   1. App registration + service principal + client secret -> azure_client_id, azure_client_secret
 *   2. Contributor + User Access Administrator on the subscription
 *   3. Subscription is Enabled; Terraform state backend: resource group + storage account + "tfstate"
 *      container, created if missing -> azure_storage_account
 *
 * Everything is done with the Azure APIs as you: the test opens the Portal only to borrow your
 * signed-in session (Microsoft Graph for the app, Azure Resource Manager for the roles), so there is
 * nothing to click. If the session has expired you are asked to sign in - the only manual step.
 * Saved credentials (output/azure-credentials.json, gitignored) are reused while they still work.
 * A new secret replaces the older ones these tests made. AZURE_NEW_SECRET=true always makes a new one.
 */

test.skip(!azureCfg.needed, 'Azure credentials run only with the npm run azure:* commands (AZURE=1)');
test.describe.configure({ mode: 'serial' });

/** Opens the Portal (your saved sign-in), runs `fn`, closes it. */
async function withPortal<T>(browser: import('@playwright/test').Browser, fn: (az: AzurePortal) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ storageState: fs.existsSync(AZURE_AUTH_FILE) ? AZURE_AUTH_FILE : undefined });
  try {
    return await fn(new AzurePortal(await context.newPage()));
  } finally {
    await context.close().catch((e) => console.warn(`(ignored) closing the Portal window: ${e.message.split('\n')[0]}`));
  }
}

const expiryDays = () => Number(azureCfg.secretExpiry.match(/\d+/)?.[0] ?? 180);

test('1. app registration + service principal + client secret (reused if the secret still works, else created)', async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  // Subscription: AZURE_SUBSCRIPTION_ID, else the one saved last time, else found from your Portal sign-in.
  let subscriptionId = azureCfg.subscriptionId || loadCredentials().subscriptionId || '';
  if (!subscriptionId) {
    const found = await withPortal(browser, (az) => az.discoverSubscription());
    subscriptionId = found.subscriptionId;
    console.log(
      `AZURE_SUBSCRIPTION_ID is not set - using your subscription "${found.name}" (${subscriptionId}).` +
        (found.all.length > 1 ? ` Others: ${found.all.slice(1).join(', ')} - set AZURE_SUBSCRIPTION_ID in ${path.basename(CLOUD_ENV_FILE)} to pick another.` : ''),
    );
  }
  const tenantId = azureCfg.tenantId || (await tenantOfSubscription(subscriptionId));
  let creds: AzureCredentials = { ...loadCredentials(), subscriptionId, tenantId, appName: azureCfg.appName };
  console.log(`Subscription ${subscriptionId}, tenant ${tenantId}.`);

  const sameApp = loadCredentials().appName === azureCfg.appName && loadCredentials().subscriptionId === subscriptionId;
  if (!azureCfg.newSecret && sameApp && (await armToken(creds))) {
    console.log(`Reusing service principal "${azureCfg.appName}" (${creds.clientId}) - its saved secret still works.`);
    saveCredentials(creds);
    return;
  }
  console.log(creds.clientSecret && sameApp ? 'The saved client secret no longer works - creating a new one.' : 'No saved client secret - creating one.');

  await withPortal(browser, async (az) => {
    const token = await test.step('Your Microsoft Graph session (from the Portal)', async () => {
      const t = await az.userGraphToken(tenantId);
      if (!t) throw new Error('Could not get your Microsoft Graph session from the Azure Portal. Run `npm run azure:auth` and sign in, then try again.');
      return t;
    });
    const { app, created } = await test.step(`App registration + service principal "${azureCfg.appName}"`, async () => {
      const r = await ensureApp(token, azureCfg.appName);
      console.log(r.created ? `Registered app "${azureCfg.appName}" (${r.app.appId}) and its service principal.` : `App "${azureCfg.appName}" (${r.app.appId}) exists - reusing it.`);
      return r;
    });
    const secret = await test.step(`New client secret (${expiryDays()} days), older test secrets removed`, () => newClientSecret(token, app, expiryDays()));
    creds = { ...creds, clientId: app.appId, clientSecret: secret };
    saveCredentials(creds);
    await test.step('The secret works (token from Microsoft Entra ID)', async () => {
      // A new app/secret can take a minute or two before Entra ID accepts it.
      await expect.poll(async () => !!(await armToken(creds)), { timeout: created ? 300_000 : 180_000, intervals: [10_000] }).toBe(true);
    });
    console.log(`Saved service principal ${app.appId} and its new secret to ${azureCfg.credentialsFile}`);
  });
});

test('2. Contributor + User Access Administrator on the subscription (missing ones are assigned)', async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  const creds = loadCredentials();
  let have = await rolesOf(creds);
  const missing = (Object.keys(ROLES) as RoleName[]).filter((r) => !have.has(r));
  if (!missing.length) {
    console.log(`"${creds.appName}" already has Contributor and User Access Administrator on the subscription.`);
  } else {
    console.log(`"${creds.appName}" is missing: ${missing.join(', ')} - assigning them.`);
    const principalId = (await armToken(creds))?.objectId;
    if (!principalId) throw new Error(`The saved secret of "${creds.appName}" does not work - run npm run azure:credentials again.`);
    await withPortal(browser, async (az) => {
      // Assigned with the Azure API as you - the same call "Add role assignment -> Review + assign" makes.
      const userToken = await az.userArmToken(creds.subscriptionId!, creds.tenantId!);
      if (!userToken) throw new Error('Could not get your Azure Resource Manager session from the Portal. Run `npm run azure:auth` and sign in, then try again.');
      for (const role of missing) {
        await test.step(`Assign ${role}`, async () => {
          // A brand-new service principal may not be visible to ARM for a minute: retry.
          let error: string | undefined;
          for (let i = 0; i < 12; i++) {
            error = await assignRole(userToken, creds.subscriptionId!, role, principalId);
            if (!error || !/PrincipalNotFound/i.test(error)) break;
            await new Promise((r) => setTimeout(r, 10_000));
          }
          if (error && /RequestDisallowedByAzure|MFA/i.test(error)) {
            // Azure requires multi-factor sign-in for every change to resources (mandatory MFA, aka.ms/MFAforAzure).
            throw new Error(
              `Azure refused to assign ${role}: your Portal sign-in was made without MFA, and Azure now requires MFA for every change.\n` +
                `  1. Turn on MFA for this account (Microsoft Authenticator): https://aka.ms/MFAforAzure\n` +
                `  2. Sign in again with MFA: rm .auth/${PROFILE}/azure-user.json && PROFILE=${PROFILE} npm run azure:auth\n` +
                `  3. Run the command again.`,
            );
          }
          if (error) throw new Error(`Could not assign ${role} to "${creds.appName}": ${error}. Your account must be Owner (or User Access Administrator) on the subscription.`);
          console.log(`  ${role}: assigned.`);
        });
      }
    });
    await expect
      .poll(async () => [...(have = await rolesOf(creds))].sort(), { timeout: 300_000, intervals: [10_000] })
      .toEqual(Object.keys(ROLES).sort());
  }
  expect([...have].sort(), 'roles of the service principal on the subscription').toEqual(Object.keys(ROLES).sort());
});

test('3. subscription is Enabled, Terraform state storage (created if missing)', async () => {
  test.setTimeout(15 * 60_000);
  const creds = loadCredentials();
  const t = await armToken(creds);
  expect(t, 'service principal token').toBeTruthy();

  await test.step('Subscription state is Enabled', async () => {
    const state = await subscriptionState(t!.token, creds.subscriptionId!);
    expect(
      state,
      `Subscription ${creds.subscriptionId} is "${state}" - it must be Enabled (a disabled/warned subscription is read-only: billing, ended trial or spending limit).`,
    ).toBe('Enabled');
  });

  const name = azureCfg.storageAccount || creds.storageAccount || defaultStorageAccount(creds.subscriptionId!);
  await test.step(`Storage account "${name}" is ours or free`, async () => {
    expect(name, 'storage account names are 3-24 lowercase letters/digits').toMatch(/^[a-z0-9]{3,24}$/);
    // A new subscription needs the Storage provider registered, and roles assigned a moment ago take a
    // few minutes to apply: until then Azure can't answer, so ask again for up to 5 minutes.
    await registerStorageProvider(t!.token, creds.subscriptionId!).catch(() => {});
    let status = await storageAccountStatus(t!.token, creds.subscriptionId!, name);
    for (let i = 1; status === 'unknown' && i <= 10; i++) {
      console.log(`  Azure can't check the storage name yet (new roles still applying) - asking again in 30 s (${i}/10).`);
      await new Promise((r) => setTimeout(r, 30_000));
      status = await storageAccountStatus(t!.token, creds.subscriptionId!, name);
    }
    expect(status, `Azure did not answer whether "${name}" is free - run again in a few minutes.`).not.toBe('unknown');
    expect(status, `Storage account name "${name}" is taken by someone else. Set another one in AZURE_STORAGE_ACCOUNT.`).not.toBe('taken');
    console.log(status === 'ours' ? `  Storage account "${name}" exists in this subscription - reusing it.` : `  Storage account name "${name}" is free.`);
  });

  let group = '';
  await test.step(`State backend: resource group, storage account "${name}", container "tfstate"`, async () => {
    // A role assigned a moment ago can take a few minutes to apply - retry while Azure says "not authorized".
    for (let i = 1; ; i++) {
      try {
        const r = await ensureStateBackend(t!.token, creds.subscriptionId!, name, azureCfg.stateResourceGroup, azureCfg.location);
        group = r.group;
        console.log(r.created.length ? `Created ${r.created.join(', ')} (in ${group}).` : `Storage account "${name}" (${group}) and its "tfstate" container exist - reusing them.`);
        return;
      } catch (e) {
        const msg = (e as Error).message;
        if (i >= 10 || !/AuthorizationFailed|LinkedAuthorizationFailed|403/.test(msg)) throw e;
        console.log(`  Not authorized yet (the role is still being applied) - retrying in 30 s (${i}/9).`);
        await new Promise((r) => setTimeout(r, 30_000));
      }
    }
  });
  saveCredentials({ ...creds, storageAccount: name, stateResourceGroup: group });
  expectValidCredentials(loadCredentials());
});
