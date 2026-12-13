import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { AUTH_FILE, AWS_AUTH_FILE, AZURE_AUTH_FILE, DIGITALOCEAN_AUTH_FILE, GITHUB_AUTH_FILE } from './paths';

/**
 * Manual sign-in. Google and GitHub block scripted logins (CAPTCHA, 2FA, "browser not secure"),
 * so nothing here ever types a password. When a session is missing or expires, the terminal
 * prints "ACTION NEEDED", you sign in in the Chrome window, and the run continues by itself.
 */

export const SIGN_IN_WAIT_MS = 10 * 60_000;

const headless = () => (process.env.HEADLESS ?? 'false').toLowerCase() === 'true';

export function announce(lines: string[]) {
  const bar = '='.repeat(72);
  // \x07 rings the terminal bell so you notice even if the window is in the background.
  console.log(`\n\x07${bar}\n${lines.map((l) => `  ${l}`).join('\n')}\n${bar}\n`);
}

export async function saveSession(page: Page, file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.context().storageState({ path: file });
  fs.chmodSync(file, 0o600);
  console.log(`Saved session to ${path.relative(process.cwd(), file)}`);
}

// ---------------------------------------------------------------- Google

export const onGoogleConsole = (page: Page) => new URL(page.url()).hostname === 'console.cloud.google.com';

/**
 * Call after navigating to a Console URL. If Google sent us to the sign-in page, wait for you
 * to sign in by hand, save the session, and return true (the caller should navigate again).
 */
export async function waitForGoogleSignIn(page: Page): Promise<boolean> {
  // The Console redirects to sign-in client-side, sometimes a moment after load.
  await page.waitForTimeout(2_000);
  if (onGoogleConsole(page)) return false;

  if (headless()) {
    throw new Error('Google session expired or missing. Run `npm run gcp:auth` in e2e/ (or run with HEADLESS=false) and sign in.');
  }
  await page.bringToFront();
  announce([
    'ACTION NEEDED: sign in to Google Cloud',
    'Sign in in the Chrome window, with the Google account that owns the GCP project.',
    'The run continues by itself once the Cloud Console opens. Waiting up to 10 minutes...',
  ]);
  await page.waitForURL((u) => u.hostname === 'console.cloud.google.com', { timeout: SIGN_IN_WAIT_MS });
  await page.waitForLoadState('domcontentloaded');
  console.log('Google: signed in.');
  await saveSession(page, AUTH_FILE);
  return true;
}

// ---------------------------------------------------------------- GitHub

export async function githubUser(page: Page): Promise<string> {
  return (
    (await page.locator('meta[name="user-login"]').getAttribute('content', { timeout: 5_000 }).catch(() => '')) ?? ''
  );
}

/**
 * Call after navigating to a GitHub URL. If you're not signed in, open the login page, wait for
 * you to sign in by hand, save the session, and return true (the caller should navigate again).
 */
export async function waitForGitHubSignIn(page: Page, repo: string): Promise<boolean> {
  if (await githubUser(page)) return false;

  if (headless()) {
    throw new Error('GitHub session expired or missing. Run `npm run gcp:auth` in e2e/ (or run with HEADLESS=false) and sign in.');
  }
  await page.goto('https://github.com/login', { waitUntil: 'domcontentloaded' });
  await page.bringToFront();
  announce([
    'ACTION NEEDED: sign in to GitHub',
    `Sign in in the Chrome window with an account that can run workflows in ${repo}.`,
    'The run continues by itself once you are in. Waiting up to 10 minutes...',
  ]);
  // GitHub leaves /login and /sessions/* (2FA) once you are signed in.
  await page.waitForURL((u) => u.hostname === 'github.com' && !/^\/(login|sessions)/.test(u.pathname), {
    timeout: SIGN_IN_WAIT_MS,
  });
  await page.waitForLoadState('domcontentloaded');
  const user = await githubUser(page);
  if (!user) throw new Error('GitHub sign-in did not complete.');
  console.log(`GitHub: signed in as ${user}.`);
  await saveSession(page, GITHUB_AUTH_FILE);
  return true;
}

// ---------------------------------------------------------------- DigitalOcean

/** Signed in when the control panel stays on cloud.digitalocean.com and isn't a login page. */
export const onDoPanel = (page: Page) => {
  const u = new URL(page.url());
  return u.hostname === 'cloud.digitalocean.com' && !/^\/(login|registrations|sessions|two_factor|oauth)/.test(u.pathname);
};

/**
 * Call after navigating to a DigitalOcean control panel URL. If you are not signed in, wait for you
 * to sign in by hand (password, Google/GitHub SSO and 2FA all work), save the session, return true.
 */
export async function waitForDoSignIn(page: Page): Promise<boolean> {
  await page.waitForTimeout(2_000); // the panel redirects to /login client-side
  if (onDoPanel(page)) return false;

  if (headless()) {
    throw new Error('DigitalOcean session expired or missing. Run `npm run digitalocean:auth` in e2e/ (or run with HEADLESS=false) and sign in.');
  }
  await page.bringToFront();
  announce([
    'ACTION NEEDED: sign in to DigitalOcean',
    'Sign in in the Chrome window (with the team that should own the cluster).',
    'The run continues by itself once the control panel opens. Waiting up to 10 minutes...',
  ]);
  await page.waitForURL(
    (u) => u.hostname === 'cloud.digitalocean.com' && !/^\/(login|registrations|sessions|two_factor|oauth)/.test(u.pathname),
    { timeout: SIGN_IN_WAIT_MS },
  );
  await page.waitForLoadState('domcontentloaded');
  console.log('DigitalOcean: signed in.');
  await saveSession(page, DIGITALOCEAN_AUTH_FILE);
  return true;
}

// ---------------------------------------------------------------- Azure Portal

/** Signed in when the Portal itself is shown (not login.microsoftonline.com / login.live.com). */
export const onAzurePortal = (page: Page) => new URL(page.url()).hostname === 'portal.azure.com';

/**
 * Call after navigating to a Portal URL. If Microsoft sent you to its sign-in page, wait for you to
 * sign in by hand (password, MFA, account picker), save the session, and return true.
 */
export async function waitForAzureSignIn(page: Page): Promise<boolean> {
  await page.waitForTimeout(3_000); // the Portal redirects to login.microsoftonline.com client-side
  if (onAzurePortal(page)) return false;

  if (headless()) {
    throw new Error('Azure session expired or missing. Run `npm run azure:auth` in e2e/ (or run with HEADLESS=false) and sign in.');
  }
  await page.bringToFront();
  announce([
    'ACTION NEEDED: sign in to the Azure Portal',
    'Sign in in the Chrome window with an account that is Owner (or User Access Administrator) on the subscription.',
    'The run continues by itself once the Portal opens. Waiting up to 10 minutes...',
  ]);
  await page.waitForURL((u) => u.hostname === 'portal.azure.com', { timeout: SIGN_IN_WAIT_MS });
  await page.waitForLoadState('domcontentloaded');
  console.log('Azure: signed in.');
  await saveSession(page, AZURE_AUTH_FILE);
  return true;
}

// ---------------------------------------------------------------- AWS Console

/** Signed in when a console page is shown (not signin.aws.amazon.com / an SSO portal). */
export const onAwsConsole = (page: Page) => new URL(page.url()).hostname.endsWith('console.aws.amazon.com');

/**
 * Call after navigating to a console URL. If AWS sent you to its sign-in page, wait for you to sign
 * in by hand, then save the session. Returns true if a sign-in happened.
 */
export async function waitForAwsSignIn(page: Page): Promise<boolean> {
  await page.waitForTimeout(3_000); // the console redirects to signin.aws.amazon.com client-side too
  if (onAwsConsole(page)) return false;

  if (headless()) {
    throw new Error('AWS session expired or missing. Run `npm run aws:auth` in e2e/ (or run with HEADLESS=false) and sign in.');
  }
  await page.bringToFront();
  announce([
    'ACTION NEEDED: sign in to the AWS Console',
    'Sign in in the Chrome window as an administrator (root user or an IAM user that can manage IAM).',
    'The run continues by itself once the console opens. Waiting up to 10 minutes...',
  ]);
  await page.waitForURL((u) => u.hostname.endsWith('console.aws.amazon.com'), { timeout: SIGN_IN_WAIT_MS, waitUntil: 'commit' });
  await page.waitForLoadState('domcontentloaded');
  console.log('AWS: signed in.');
  await saveSession(page, AWS_AUTH_FILE);
  return true;
}
