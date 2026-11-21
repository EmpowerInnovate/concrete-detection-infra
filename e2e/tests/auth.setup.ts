import { test as setup } from '@playwright/test';
import fs from 'node:fs';
import { awsCfg, azCfg, doCfg, gcpNotNeeded, githubCfg } from '../lib/config';
import { AUTH_FILE, AWS_AUTH_FILE, AZ_AUTH_FILE, DO_AUTH_FILE, GITHUB_AUTH_FILE } from '../lib/paths';
import { SIGN_IN_WAIT_MS, githubUser, saveSession, waitForAwsSignIn, waitForAzureSignIn, waitForDoSignIn, waitForGitHubSignIn, waitForGoogleSignIn } from '../lib/signin';

/**
 * Sign-in, done by hand. The saved session in .auth/ is tried first; if it still works,
 * nothing is asked. Otherwise the terminal says "ACTION NEEDED", you sign in in the Chrome
 * window, and the session is saved for the real tests to reuse.
 *
 * `npm run auth` forces a fresh sign-in (FORCE_AUTH=1); `npm run do:auth` / `npm run az:auth` / `npm run aws:auth` do the same for
 * DigitalOcean / Azure / AWS, which are otherwise signed in to only when something has to be created there.
 */

const savedState = (file: string) => (fs.existsSync(file) && !process.env.FORCE_AUTH ? file : undefined);

setup('sign in to the Google Cloud Console', async ({ browser }) => {
  setup.skip(gcpNotNeeded, 'Google is not needed for the DigitalOcean / Azure flows');
  setup.setTimeout(SIGN_IN_WAIT_MS + 2 * 60_000);
  const context = await browser.newContext({ storageState: savedState(AUTH_FILE) });
  const page = await context.newPage();

  await page.goto('https://console.cloud.google.com/', { waitUntil: 'domcontentloaded' });
  if (!(await waitForGoogleSignIn(page))) {
    console.log('Google session is still valid - no sign-in needed.');
    await saveSession(page, AUTH_FILE); // refresh cookies
  }
  await context.close();
});

setup('sign in to GitHub', async ({ browser }) => {
  setup.skip(!githubCfg.needed, 'GitHub is only needed for the pipelines (CLUSTER=1 or APP_SA=1)');
  setup.setTimeout(SIGN_IN_WAIT_MS + 2 * 60_000);
  const context = await browser.newContext({ storageState: savedState(GITHUB_AUTH_FILE) });
  const page = await context.newPage();

  await page.goto('https://github.com/', { waitUntil: 'domcontentloaded' });
  if (!(await waitForGitHubSignIn(page, githubCfg.repo))) {
    console.log(`GitHub: still signed in as ${await githubUser(page)}.`);
    await saveSession(page, GITHUB_AUTH_FILE);
  }
  await context.close();
});

setup('sign in to DigitalOcean', async ({ browser }) => {
  setup.skip(!(doCfg.needed && process.env.FORCE_AUTH), 'DigitalOcean sign-in happens on demand (npm run do:auth forces it)');
  setup.setTimeout(SIGN_IN_WAIT_MS + 2 * 60_000);
  const context = await browser.newContext({ storageState: savedState(DO_AUTH_FILE) });
  const page = await context.newPage();
  await page.goto('https://cloud.digitalocean.com/', { waitUntil: 'domcontentloaded' });
  if (!(await waitForDoSignIn(page))) {
    console.log('DigitalOcean session is still valid - no sign-in needed.');
    await saveSession(page, DO_AUTH_FILE);
  }
  await context.close();
});

setup('sign in to the Azure Portal', async ({ browser }) => {
  setup.skip(!(azCfg.needed && process.env.FORCE_AUTH), 'Azure sign-in happens on demand (npm run az:auth forces it)');
  setup.setTimeout(SIGN_IN_WAIT_MS + 2 * 60_000);
  const context = await browser.newContext({ storageState: savedState(AZ_AUTH_FILE) });
  const page = await context.newPage();
  await page.goto('https://portal.azure.com/', { waitUntil: 'domcontentloaded' });
  if (!(await waitForAzureSignIn(page))) {
    console.log('Azure session is still valid - no sign-in needed.');
    await saveSession(page, AZ_AUTH_FILE);
  }
  await context.close();
});

setup('sign in to the AWS Console', async ({ browser }) => {
  setup.skip(!(awsCfg.needed && process.env.FORCE_AUTH), 'AWS sign-in happens on demand (npm run aws:auth forces it)');
  setup.setTimeout(SIGN_IN_WAIT_MS + 2 * 60_000);
  const context = await browser.newContext({ storageState: savedState(AWS_AUTH_FILE) });
  const page = await context.newPage();
  await page.goto('https://console.aws.amazon.com/iam/home', { waitUntil: 'domcontentloaded' });
  if (!(await waitForAwsSignIn(page))) {
    console.log('AWS session is still valid - no sign-in needed.');
    await saveSession(page, AWS_AUTH_FILE);
  }
  await context.close();
});
