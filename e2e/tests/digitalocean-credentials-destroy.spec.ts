import { test } from '@playwright/test';
import fs from 'node:fs';
import { digitaloceanCfg } from '../lib/config';
import { DigitalOceanConsole, loadCredentials, saveCredentials, spacesKeyWorks, tokenWorks } from '../lib/digitalocean';
import { DIGITALOCEAN_AUTH_FILE } from '../lib/paths';

/**
 * npm run digitalocean:credentials:destroy - deletes the DigitalOcean credentials, but NOT the state bucket:
 *   1. Spaces access key (access key ID + secret) - deleted in Spaces -> Access Keys.
 *   2. API token (Playwright_DO_TOKEN)              - deleted in API -> Tokens.
 * The Terraform state bucket (terraform-crack-detection*) is kept, so the clusters' state stays where it
 * is. The next npm run digitalocean:credentials / digitalocean:all creates a new token and Spaces key, finds the same bucket
 * with the new key and puts both straight into the cluster pipeline's inputs.
 * Each deletion is confirmed with the DigitalOcean APIs (the old key/token must stop working).
 */

test.skip(process.env.DIGITALOCEAN_DESTROY !== '1', 'Runs only with npm run digitalocean:credentials:destroy');

test('delete the DigitalOcean Spaces key and API token (the state bucket is kept)', async ({ browser }) => {
  test.setTimeout(2 * digitaloceanCfg.manualWaitMs + 10 * 60_000);
  const creds = loadCredentials();
  const keyOk = await spacesKeyWorks(creds);
  const tokenOk = await tokenWorks(creds.token);
  // Keep only what describes the bucket; the token and key are gone after this.
  const keep = { stateBucket: creds.stateBucket, stateBucketRegion: creds.stateBucketRegion };

  if (!keyOk && !tokenOk) {
    console.log(`Nothing to delete: the saved token and Spaces key in ${digitaloceanCfg.credentialsFile} no longer work.`);
    saveCredentials(keep);
    return;
  }

  const context = await browser.newContext({ storageState: fs.existsSync(DIGITALOCEAN_AUTH_FILE) ? DIGITALOCEAN_AUTH_FILE : undefined });
  const doc = new DigitalOceanConsole(await context.newPage());
  try {
    if (keyOk) {
      await test.step(`Spaces access key ${creds.spacesAccessKey}`, async () => {
        await doc.deleteSpacesKey(creds.spacesAccessKey!, creds.spacesKeyName ?? digitaloceanCfg.spacesKeyName);
        await doc.waitUntilGone(async () => !(await spacesKeyWorks(creds)), [
          `ACTION NEEDED: delete the Spaces access key ${creds.spacesAccessKey} in the Chrome window`,
          'Spaces Object Storage -> Access Keys -> the key -> More (...) -> Delete -> confirm.',
        ]);
        console.log(`  Deleted Spaces access key ${creds.spacesAccessKey} (and its secret).`);
      });
    }
    if (tokenOk) {
      const name = creds.tokenName ?? digitaloceanCfg.tokenName;
      await test.step(`API token "${name}"`, async () => {
        await doc.deleteApiToken(name, async () => !(await tokenWorks(creds.token)));
        await doc.waitUntilGone(async () => !(await tokenWorks(creds.token)), [
          `ACTION NEEDED: delete the API token "${name}" in the Chrome window`,
          'API -> Tokens -> the token -> More (...) -> Delete -> confirm.',
        ]);
        console.log(`  Deleted API token "${name}".`);
      });
    }
  } finally {
    await context.close().catch(() => {});
  }

  saveCredentials(keep);
  console.log(
    `Kept the state bucket${keep.stateBucket ? ` ${keep.stateBucket} (${keep.stateBucketRegion})` : ''}. ` +
      'The next npm run digitalocean:credentials / digitalocean:all creates a new token and Spaces key for it.',
  );
});
