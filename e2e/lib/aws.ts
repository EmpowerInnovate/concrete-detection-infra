import { expect, type Download, type Locator, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { awsCfg } from './config';
import { OUTPUT_DIR } from './profile';
import { announce, waitForAwsSignIn } from './signin';

// ---------------------------------------------------------------- saved credentials

export type AwsCredentials = {
  userName?: string;
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  region?: string;
  stateBucket?: string;
};

/** IAM user access key ID: "AKIA" + 16 upper-case letters/digits. */
export const ACCESS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/;
/** Secret access key: 40 base64 characters. */
export const SECRET_RE = /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/;
/** S3 bucket name rules (simplified). */
export const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

export function loadCredentials(): AwsCredentials {
  try {
    return JSON.parse(fs.readFileSync(awsCfg.credentialsFile, 'utf8'));
  } catch {
    return {};
  }
}

export function saveCredentials(c: AwsCredentials): void {
  fs.mkdirSync(path.dirname(awsCfg.credentialsFile), { recursive: true });
  fs.writeFileSync(awsCfg.credentialsFile, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(awsCfg.credentialsFile, 0o600);
}

// ---------------------------------------------------------------- AWS APIs (from this computer)

/** AWS Signature Version 4 headers for one request. */
export function sigv4(o: {
  method: string;
  url: string;
  region: string;
  service: string;
  body?: string;
  accessKeyId: string;
  secretAccessKey: string;
  now?: Date;
}): Record<string, string> {
  const u = new URL(o.url);
  const amzDate = (o.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash('sha256').update(o.body ?? '').digest('hex');
  const query = [...u.searchParams]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalHeaders = `host:${u.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [o.method, u.pathname || '/', query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${o.region}/${o.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');
  const hmac = (key: crypto.BinaryLike, data: string) => crypto.createHmac('sha256', key).update(data).digest();
  let k = hmac(`AWS4${o.secretAccessKey}`, date);
  for (const part of [o.region, o.service, 'aws4_request']) k = hmac(k, part);
  const signature = crypto.createHmac('sha256', k).update(stringToSign).digest('hex');
  return {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** fetch with a few retries on network errors. */
async function fetchRetry(url: string, init: RequestInit = {}, tries = 4): Promise<Response> {
  for (let i = 1; ; i++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      if (i >= tries) throw e;
      console.warn(`  (network) ${new URL(url).hostname}: ${(e as Error).message} - retrying (${i}/${tries - 1})`);
      await new Promise((r) => setTimeout(r, 5_000 * i));
    }
  }
}

/** Calls a "query" API (STS, IAM) with a signed POST. Returns status and XML text. */
async function queryApi(c: AwsCredentials, service: 'sts' | 'iam', params: Record<string, string>) {
  const url = `https://${service}.amazonaws.com/`;
  const body = new URLSearchParams(params).toString();
  const headers = sigv4({ method: 'POST', url, region: 'us-east-1', service, body, accessKeyId: c.accessKeyId!, secretAccessKey: c.secretAccessKey! });
  const r = await fetchRetry(url, { method: 'POST', body, headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' } });
  return { status: r.status, xml: await r.text() };
}

const xmlAll = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]);

/** STS GetCallerIdentity: who the key belongs to, or undefined if AWS rejects it. */
export async function callerIdentity(c: AwsCredentials): Promise<{ accountId: string; arn: string } | undefined> {
  if (!c.accessKeyId || !c.secretAccessKey) return undefined;
  const r = await queryApi(c, 'sts', { Action: 'GetCallerIdentity', Version: '2011-06-15' }).catch(() => undefined);
  if (r?.status !== 200) return undefined;
  return { accountId: xmlAll(r.xml, 'Account')[0], arn: xmlAll(r.xml, 'Arn')[0] };
}

/**
 * Managed policy names the user has (attached directly or through its groups), read with the
 * user's own key. Undefined if the key can't read IAM (e.g. IAMFullAccess not attached yet).
 */
export async function policiesOf(c: AwsCredentials): Promise<Set<string> | undefined> {
  const v = { Version: '2010-05-08', UserName: c.userName! };
  const direct = await queryApi(c, 'iam', { Action: 'ListAttachedUserPolicies', ...v }).catch(() => undefined);
  if (direct?.status !== 200) return undefined;
  const names = new Set(xmlAll(direct.xml, 'PolicyName'));
  const groups = await queryApi(c, 'iam', { Action: 'ListGroupsForUser', ...v }).catch(() => undefined);
  for (const g of groups?.status === 200 ? xmlAll(groups.xml, 'GroupName') : []) {
    const gp = await queryApi(c, 'iam', { Action: 'ListAttachedGroupPolicies', Version: '2010-05-08', GroupName: g }).catch(() => undefined);
    for (const n of gp?.status === 200 ? xmlAll(gp.xml, 'PolicyName') : []) names.add(n);
  }
  return names;
}

/** 'ours' if the bucket exists and this key can use it, 'free' if nobody has it, else 'taken'. */
export async function bucketStatus(c: AwsCredentials, bucket: string): Promise<'ours' | 'free' | 'taken'> {
  let region = 'us-east-1';
  for (let i = 0; i < 2; i++) {
    const url = `https://s3.${region}.amazonaws.com/${bucket}`;
    const headers = sigv4({ method: 'HEAD', url, region, service: 's3', accessKeyId: c.accessKeyId!, secretAccessKey: c.secretAccessKey! });
    const r = await fetchRetry(url, { method: 'HEAD', headers });
    if (r.status === 200) return 'ours';
    if (r.status === 404) return 'free';
    const other = r.headers.get('x-amz-bucket-region');
    if (other && other !== region) {
      region = other; // bucket lives in another region: ask there
      continue;
    }
    return 'taken';
  }
  return 'taken';
}

/** Default state bucket: crack-detection-tfstate-<account id> (as in aws-iam-user/bootstrap-aws.sh). */
export const defaultStateBucket = (accountId: string) => `crack-detection-tfstate-${accountId}`;

// ---------------------------------------------------------------- AWS Console

const CONSOLE = 'https://us-east-1.console.aws.amazon.com/iam/home';

/**
 * Page object for the IAM console: deployer user, its policies and its access key.
 *
 * AWS changes the console now and then, so every click is "best effort" and every result is
 * confirmed afterwards (read from the page, or checked with the AWS APIs). If a click doesn't land,
 * the test tells you what to do by hand and continues as soon as the result is there.
 */
export class AwsConsole {
  constructor(readonly page: Page) {}

  async goto(hashPath: string): Promise<void> {
    const url = `${CONSOLE}${hashPath}`;
    if (this.page.url() === url) await this.page.reload({ waitUntil: 'domcontentloaded' });
    else await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    if (await waitForAwsSignIn(this.page)) await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    await this.page.waitForTimeout(3_000);
  }

  /** Click the first visible match. */
  private async click(candidates: Locator[], timeoutMs = 10_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      for (const c of candidates) {
        const el = c.filter({ visible: true }).first();
        if (await el.isVisible().catch(() => false)) {
          await el.click().catch(() => {});
          return true;
        }
      }
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return false;
  }

  async text(): Promise<string> {
    return this.page
      .locator('body')
      .evaluate((b) => `${(b as HTMLElement).innerText}\n${[...b.querySelectorAll('input, textarea')].map((i) => (i as HTMLInputElement).value).join('\n')}`)
      .catch(() => '');
  }

  /** Poll until `check` returns a value; show `help` after `helpAfterMs`. */
  async waitFor<T>(check: () => Promise<T | undefined>, help: string[], helpAfterMs = 30_000): Promise<T> {
    const start = Date.now();
    let announced = false;
    while (Date.now() - start < awsCfg.manualWaitMs + helpAfterMs) {
      const v = await check();
      if (v !== undefined) return v;
      if (!announced && Date.now() - start > helpAfterMs) {
        await this.page.bringToFront();
        announce([...help, `The test continues by itself once it is done. Waiting up to ${Math.round(awsCfg.manualWaitMs / 60_000)} minutes...`]);
        announced = true;
      }
      await this.page.waitForTimeout(3_000);
    }
    // test-results/ is wiped by the next run, so keep a screenshot where it survives.
    const shot = path.join(OUTPUT_DIR, 'aws-console-timeout.png');
    await this.page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    throw new Error(`Timed out waiting in the AWS Console (screenshot: ${shot}). ${help.join(' ')}`);
  }

  private userArn = (text: string, name: string) =>
    text.match(new RegExp(`arn:aws:iam::\\d{12}:user/(?:[\\w+=,.@-]+/)*${name.replace(/[.]/g, '\\.')}(?![\\w+=,.@-])`))?.[0];

  /** Does the user exist? Reads its details page (ARN shown) or the "not found" message. */
  async userExists(name: string): Promise<boolean> {
    await this.goto(`#/users/details/${name}`);
    return this.readUserPage(this.page, name);
  }

  /**
   * Same check in a separate background tab, so the tab you may be typing in (creating the user by
   * hand) is never navigated away.
   */
  async userExistsInBackground(name: string): Promise<boolean> {
    const tab = await this.page.context().newPage();
    try {
      await tab.goto(`${CONSOLE}#/users/details/${name}`, { waitUntil: 'domcontentloaded' });
      return await this.readUserPage(tab, name);
    } catch {
      return false;
    } finally {
      await tab.close().catch(() => {});
      await this.page.bringToFront().catch(() => {});
    }
  }

  private async readUserPage(page: Page, name: string): Promise<boolean> {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const t = await page.locator('body').innerText().catch(() => '');
      if (this.userArn(t, name)) return true;
      if (/cannot be found|NoSuchEntity|does not exist|not found/i.test(t)) return false;
      await page.waitForTimeout(1_500);
    }
    return false;
  }

  /** Tick the policies in a "Permissions policies" picker (search box + table with checkboxes). */
  private async pickPolicies(policies: string[]) {
    await this.click([this.page.getByRole('radio', { name: /attach policies directly/i }), this.page.getByText(/attach policies directly/i)], 15_000);
    for (const p of policies) {
      const search = this.page.getByRole('searchbox').or(this.page.getByPlaceholder(/search|filter/i)).filter({ visible: true }).first();
      if (await search.isVisible({ timeout: 10_000 }).catch(() => false)) {
        await search.fill(p);
        await search.press('Enter').catch(() => {});
        await this.page.waitForTimeout(2_500);
      }
      const row = this.page.getByRole('row').filter({ has: this.page.getByText(p, { exact: true }) }).filter({ visible: true }).first();
      const box = row.getByRole('checkbox').or(this.page.getByRole('checkbox', { name: new RegExp(`\\b${p}\\b`) })).first();
      if (await box.isVisible({ timeout: 10_000 }).catch(() => false)) {
        if (!(await box.isChecked().catch(() => false))) await box.check({ force: true }).catch(() => box.click({ force: true }).catch(() => {}));
      } else {
        console.warn(`  Policy "${p}": its checkbox wasn't found - tick it by hand.`);
      }
    }
  }

  /** Users -> Create user: name, no console access, attach the policies directly. */
  async createUser(name: string, policies: string[]): Promise<void> {
    // Each step says in the terminal where it stopped, so a changed console page is easy to spot.
    const stuck = (what: string) => console.warn(`  Create user: ${what} not found - finish this step by hand.`);
    await this.goto('#/users/create');
    const input = this.page
      .getByLabel(/user name/i)
      .or(this.page.getByRole('textbox', { name: /user name/i }))
      .or(this.page.getByPlaceholder(/user name/i))
      .filter({ visible: true })
      .first();
    if (!(await input.isVisible({ timeout: 30_000 }).catch(() => false))) return stuck('"User name" field');
    await input.fill(name);
    if (!(await this.click([this.page.getByRole('button', { name: /^next$/i })]))) return stuck('"Next" (step 1)');
    await this.pickPolicies(policies);
    if (!(await this.click([this.page.getByRole('button', { name: /^next$/i })]))) return stuck('"Next" (permissions)');
    if (!(await this.click([this.page.getByRole('button', { name: /^create user$/i })], 15_000))) return stuck('"Create user"');
    console.log('  Create user: clicked "Create user".');
    await this.page.waitForTimeout(5_000);
  }

  /** Policy names listed on the user's Permissions tab (directly or via groups). */
  async listedPolicies(name: string, policies: string[]): Promise<Set<string>> {
    const t = await this.text();
    return new Set(policies.filter((p) => new RegExp(`\\b${p}\\b`).test(t) && t.includes(name)));
  }

  /** Permissions tab -> Add permissions -> Attach policies directly. */
  async addPolicies(name: string, policies: string[]): Promise<void> {
    await this.goto(`#/users/details/${name}?section=permissions`);
    if (!(await this.click([this.page.getByRole('button', { name: /^add permissions$/i })], 20_000))) return;
    // A dropdown with "Add permissions" / "Create inline policy" - or the page opens directly.
    await this.click([this.page.getByRole('menuitem', { name: /^add permissions$/i })], 3_000);
    await this.pickPolicies(policies);
    if (!(await this.click([this.page.getByRole('button', { name: /^next$/i })]))) return;
    await this.click([this.page.getByRole('button', { name: /^add permissions$/i })], 15_000);
    await this.page.waitForTimeout(5_000);
  }

  /** Security credentials -> Create access key (CLI). Returns the key pair (secret shown only once). */
  async createAccessKey(name: string, before: Set<string>): Promise<{ accessKeyId: string; secretAccessKey: string }> {
    // If you click "Download .csv file", the pair is read from it too.
    let fromCsv: { accessKeyId: string; secretAccessKey: string } | undefined;
    const onDownload = async (d: Download) => {
      const file = await d.path().catch(() => null);
      const csv = file ? fs.readFileSync(file, 'utf8') : '';
      const id = csv.match(ACCESS_KEY_RE)?.[0];
      const secret = csv.match(SECRET_RE)?.[0];
      if (id && secret && !before.has(id)) fromCsv = { accessKeyId: id, secretAccessKey: secret };
    };
    this.page.on('download', onDownload);
    try {
      await this.goto(`#/users/details/${name}?section=security_credentials`);
      if (await this.click([this.page.getByRole('button', { name: /^create access key$/i })], 20_000)) {
        await this.click([this.page.getByRole('radio', { name: /command line interface/i }), this.page.getByText(/^command line interface \(cli\)$/i)], 15_000);
        const ack = this.page.getByRole('checkbox', { name: /i understand/i }).filter({ visible: true }).first();
        if (await ack.isVisible({ timeout: 5_000 }).catch(() => false)) await ack.check({ force: true }).catch(() => ack.click({ force: true }).catch(() => {}));
        await this.click([this.page.getByRole('button', { name: /^next$/i })]);
        await this.click([this.page.getByRole('button', { name: /^create access key$/i })], 15_000);
      }
      return await this.waitFor(
        async () => {
          if (fromCsv) return fromCsv;
          // The secret is masked until "Show" is clicked.
          await this.click([this.page.getByRole('button', { name: /^show$/i }), this.page.getByRole('link', { name: /^show$/i })], 500);
          const t = await this.text();
          const id = (t.match(new RegExp(ACCESS_KEY_RE, 'g')) ?? []).find((k) => !before.has(k));
          if (!id) return undefined;
          const secrets = (t.match(new RegExp(SECRET_RE, 'g')) ?? []).filter((s) => !s.includes(id));
          return secrets.length === 1 ? { accessKeyId: id, secretAccessKey: secrets[0] } : undefined;
        },
        [
          `ACTION NEEDED: create an access key for the IAM user "${name}" in the AWS Console`,
          `IAM -> Users -> ${name} -> Security credentials -> Create access key -> Command Line Interface (CLI) -> tick "I understand" -> Next -> Create access key.`,
          'Then click "Show" next to the secret (or "Download .csv file"). The secret is shown only once.',
          'A user can have at most 2 access keys: if it already has 2, delete an old one first.',
        ],
      );
    } finally {
      this.page.off('download', onDownload);
    }
  }

  /** Access key IDs already listed on the user's Security credentials tab. */
  async existingKeys(name: string): Promise<Set<string>> {
    await this.goto(`#/users/details/${name}?section=security_credentials`);
    await this.page.waitForTimeout(3_000);
    return new Set((await this.text()).match(new RegExp(ACCESS_KEY_RE, 'g')) ?? []);
  }
}

/** Sanity check used by the tests. */
export function expectValidCredentials(c: AwsCredentials) {
  expect(c.accessKeyId, 'access key ID').toMatch(ACCESS_KEY_RE);
  expect(c.secretAccessKey, 'secret access key').toMatch(SECRET_RE);
  expect(c.accountId, 'account ID').toMatch(/^\d{12}$/);
  expect(c.stateBucket, 'state bucket').toMatch(BUCKET_RE);
}
