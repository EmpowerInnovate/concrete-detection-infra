import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { digitaloceanCfg } from '../lib/config';
import {
  DigitalOceanConsole, SPACES_REGIONS, canUseBucket, createBucket, findStateBucket, loadCredentials, newStateBucketName,
  saveCredentials, spacesKeyWorks, tokenWorks, expectValidCredentials, type DoCredentials,
} from '../lib/digitalocean';
import { DIGITALOCEAN_AUTH_FILE } from '../lib/paths';

/**
 * DigitalOcean credentials for the "Deploy DigitalOcean (DOKS) Cluster" pipeline (deploy-digitalocean-cluster.yaml):
 *   1. API token          (do_token)                     - API -> Tokens -> Generate New Token
 *   2. Spaces access key  (do_access_key, do_secret_key) - Spaces -> Access Keys -> Create Access Key
 *   3. Terraform state bucket (Spaces) - reused if it exists, else created with that key, under the
 *      name the pipeline looks for ("terraform-crack-detection-*"), so the pipeline uses it.
 *
 * Saved credentials (output/digitalocean-credentials.json, gitignored) are reused while they still work, so
 * nothing is created twice. Only when one is missing or revoked does the test open the control panel
 * (you sign in by hand when asked) and create a new one. DIGITALOCEAN_NEW_CREDENTIALS=true always makes new ones.
 */

test.skip(!digitaloceanCfg.needed, 'DigitalOcean credentials run only with the npm run digitalocean:* commands (DIGITALOCEAN=1)');
test.describe.configure({ mode: 'serial' });

/** A browser context for the control panel, reusing the saved DigitalOcean session if there is one. */
async function panel(browser: import('@playwright/test').Browser) {
  const context = await browser.newContext({ storageState: fs.existsSync(DIGITALOCEAN_AUTH_FILE) ? DIGITALOCEAN_AUTH_FILE : undefined });
  return { context, doc: new DigitalOceanConsole(await context.newPage()) };
}

test('1. DigitalOcean API token (reused if it still works, else created)', async ({ browser }) => {
  test.setTimeout(digitaloceanCfg.manualWaitMs + 15 * 60_000);
  const creds: DoCredentials = loadCredentials();

  if (!digitaloceanCfg.newCredentials && (await tokenWorks(creds.token))) {
    console.log(`Reusing the saved API token "${creds.tokenName ?? '?'}" (still works).`);
    return;
  }
  console.log(creds.token ? 'The saved API token no longer works - creating a new one.' : 'No saved API token - creating one.');

  const { context, doc } = await panel(browser);
  try {
    const name = digitaloceanCfg.tokenName; // DIGITALOCEAN_TOKEN_NAME, default Playwright_DO_TOKEN
    const token = await test.step(`API -> Tokens -> Generate New Token "${name}" (${digitaloceanCfg.tokenExpiry}, full access)`, () =>
      doc.createApiToken(name, digitaloceanCfg.tokenExpiry));
    await test.step('Token works (GET /v2/account)', async () => {
      expect(await tokenWorks(token), 'the new token is rejected by the DigitalOcean API').toBe(true);
    });
    saveCredentials({ ...loadCredentials(), token, tokenName: name });
    console.log(`Saved the new API token to ${digitaloceanCfg.credentialsFile}`);
  } finally {
    await context.close();
  }
});

test('2. Spaces access key (reused if it still works, else created)', async ({ browser }) => {
  test.setTimeout(digitaloceanCfg.manualWaitMs + 15 * 60_000);
  const creds = loadCredentials();

  if (!digitaloceanCfg.newCredentials && (await spacesKeyWorks(creds))) {
    console.log(`Reusing the saved Spaces access key ${creds.spacesAccessKey} (still works).`);
  } else {
    console.log(creds.spacesAccessKey ? 'The saved Spaces key no longer works - creating a new one.' : 'No saved Spaces key - creating one.');
    const { context, doc } = await panel(browser);
    try {
      const name = digitaloceanCfg.spacesKeyName;
      const key = await test.step(`Spaces -> Access Keys -> Create Access Key "${name}" (full access)`, () => doc.createSpacesKey(name));
      saveCredentials({ ...loadCredentials(), spacesAccessKey: key.accessKey, spacesSecretKey: key.secretKey, spacesKeyName: name });
      // A new key can take a few seconds before Spaces accepts it.
      await test.step('Spaces key works (S3 ListBuckets)', async () => {
        await expect.poll(() => spacesKeyWorks(loadCredentials()), { timeout: 60_000, intervals: [5_000] }).toBe(true);
      });
      console.log(`Saved the new Spaces access key ${key.accessKey} to ${digitaloceanCfg.credentialsFile}`);
    } finally {
      await context.close();
    }
  }

  await test.step('All three pipeline inputs are ready', async () => {
    expectValidCredentials(loadCredentials());
  });
});

test('3. Terraform state bucket in Spaces (reused if it exists, else created) and the Spaces key can use it', async () => {
  const creds = loadCredentials();
  let found = await test.step('Look for the state bucket (terraform-crack-detection*) in every Spaces region', () => findStateBucket(creds));
  if (found) {
    console.log(`State bucket ${found.bucket} (${found.region}) exists - the pipeline uses it.`);
  } else {
    const region = SPACES_REGIONS.includes(digitaloceanCfg.region) ? digitaloceanCfg.region : 'nyc3';
    const bucket = await newStateBucketName(creds.token!);
    await test.step(`Create Spaces bucket ${bucket} in ${region}`, async () => {
      await createBucket(creds, bucket, region);
      await expect.poll(async () => (found = await findStateBucket(creds)), { timeout: 120_000, intervals: [10_000] }).toBeTruthy();
    });
    console.log(`Created state bucket ${bucket} in ${region} - the pipeline will use it.`);
  }
  await test.step(`Spaces key ${creds.spacesAccessKey} can use ${found!.bucket}`, async () => {
    expect(await canUseBucket(creds, found!.bucket, found!.region), 'the Spaces key cannot read the state bucket - use a Full Access key').toBe(true);
  });
  saveCredentials({ ...loadCredentials(), stateBucket: found!.bucket, stateBucketRegion: found!.region });
});
