import { expect, type Download, type Locator, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { awsCfg } from './config';
import { OUTPUT_DIR } from './profile';
import { waitForAwsSignIn } from './signin';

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
  /** Extra headers to sign and send (e.g. x-amz-target, content-type). Names in lower case. */
  headers?: Record<string, string>;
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
  const all: Record<string, string> = { ...(o.headers ?? {}), host: u.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const canonicalHeaders = names.map((k) => `${k}:${lower[k]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [o.method, u.pathname || '/', query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${o.region}/${o.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');
  const hmac = (key: crypto.BinaryLike, data: string) => crypto.createHmac('sha256', key).update(data).digest();
  let k = hmac(`AWS4${o.secretAccessKey}`, date);
  for (const part of [o.region, o.service, 'aws4_request']) k = hmac(k, part);
  const signature = crypto.createHmac('sha256', k).update(stringToSign).digest('hex');
  return {
    ...(o.headers ?? {}),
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

/** Region the bucket lives in (S3 says so in x-amz-bucket-region), or undefined if it can't be read. */
export async function bucketRegion(c: AwsCredentials, bucket: string): Promise<string | undefined> {
  const url = `https://s3.us-east-1.amazonaws.com/${bucket}`;
  const headers = sigv4({ method: 'HEAD', url, region: 'us-east-1', service: 's3', accessKeyId: c.accessKeyId!, secretAccessKey: c.secretAccessKey! });
  const r = await fetchRetry(url, { method: 'HEAD', headers });
  return r.headers.get('x-amz-bucket-region') ?? undefined;
}

/** One signed S3 REST call (path-style URL in `region`). Returns status and body text. */
async function s3(c: AwsCredentials, method: string, region: string, pathAndQuery: string, body = '') {
  const url = `https://s3.${region}.amazonaws.com/${pathAndQuery}`;
  const headers = sigv4({ method, url, region, service: 's3', body, accessKeyId: c.accessKeyId!, secretAccessKey: c.secretAccessKey! });
  const r = await fetchRetry(url, { method, headers, body: body || undefined });
  return { status: r.status, text: await r.text() };
}

/**
 * Creates the Terraform state bucket like the pipeline does: in `region`, versioning on, all public
 * access blocked. Throws with S3's answer if it can't.
 */
export async function createStateBucket(c: AwsCredentials, bucket: string, region: string): Promise<void> {
  const config = region === 'us-east-1' ? ''
    : `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`;
  const made = await s3(c, 'PUT', region, bucket, config);
  if (made.status !== 200 && !/BucketAlreadyOwnedByYou/.test(made.text)) {
    throw new Error(`Could not create S3 bucket "${bucket}" in ${region}: ${made.status} ${made.text.slice(0, 300)}`);
  }
  const ver = await s3(c, 'PUT', region, `${bucket}?versioning=`,
    '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>');
  if (ver.status !== 200) console.warn(`  Could not turn on versioning for "${bucket}" (${ver.status}) - the pipeline tries again.`);
  const block = await s3(c, 'PUT', region, `${bucket}?publicAccessBlock=`,
    '<PublicAccessBlockConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><BlockPublicAcls>true</BlockPublicAcls>' +
      '<IgnorePublicAcls>true</IgnorePublicAcls><BlockPublicPolicy>true</BlockPublicPolicy><RestrictPublicBuckets>true</RestrictPublicBuckets></PublicAccessBlockConfiguration>');
  if (block.status !== 200) console.warn(`  Could not block public access for "${bucket}" (${block.status}) - the pipeline tries again.`);
}

/** DynamoDB lock table the pipeline uses (Terraform state locking). */
export const LOCK_TABLE = 'crack-detection-tflock';

async function dynamo(c: AwsCredentials, region: string, action: string, payload: object) {
  const url = `https://dynamodb.${region}.amazonaws.com/`;
  const body = JSON.stringify(payload);
  const headers = sigv4({
    method: 'POST', url, region, service: 'dynamodb', body, accessKeyId: c.accessKeyId!, secretAccessKey: c.secretAccessKey!,
    headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': `DynamoDB_20120810.${action}` },
  });
  const r = await fetchRetry(url, { method: 'POST', headers, body });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as { Table?: { TableStatus?: string }; __type?: string; message?: string } };
}

/** Creates the lock table in `region` if missing and waits until it is ACTIVE. Returns 'exists' or 'created'. */
export async function ensureLockTable(c: AwsCredentials, region: string): Promise<'exists' | 'created'> {
  const d = await dynamo(c, region, 'DescribeTable', { TableName: LOCK_TABLE });
  if (d.status === 200) return 'exists';
  if (!/ResourceNotFoundException/.test(d.json.__type ?? '')) {
    throw new Error(`Could not read DynamoDB table "${LOCK_TABLE}" in ${region}: ${d.status} ${d.json.__type ?? ''} ${d.json.message ?? ''}`);
  }
  const made = await dynamo(c, region, 'CreateTable', {
    TableName: LOCK_TABLE,
    AttributeDefinitions: [{ AttributeName: 'LockID', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'LockID', KeyType: 'HASH' }],
    BillingMode: 'PAY_PER_REQUEST',
  });
  if (made.status !== 200 && !/ResourceInUseException/.test(made.json.__type ?? '')) {
    throw new Error(`Could not create DynamoDB table "${LOCK_TABLE}" in ${region}: ${made.status} ${made.json.__type ?? ''} ${made.json.message ?? ''}`);
  }
  for (let i = 0; i < 30; i++) {
    const s = await dynamo(c, region, 'DescribeTable', { TableName: LOCK_TABLE });
    if (s.json.Table?.TableStatus === 'ACTIVE') return 'created';
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error(`DynamoDB table "${LOCK_TABLE}" in ${region} did not become ACTIVE in time.`);
}

/** Default state bucket: crack-detection-tfstate-<account id> (as in aws-iam-user/bootstrap-aws.sh). */
export const defaultStateBucket = (accountId: string) => `crack-detection-tfstate-${accountId}`;

export function expectValidCredentials(c: AwsCredentials) {
  expect(c.accessKeyId, 'access key ID').toMatch(ACCESS_KEY_RE);
  expect(c.secretAccessKey, 'secret access key').toMatch(SECRET_RE);
  expect(c.accountId, 'account ID').toMatch(/^\d{12}$/);
  expect(c.stateBucket, 'state bucket').toMatch(BUCKET_RE);
}

// ---------------------------------------------------------------- AWS Console

const CONSOLE = 'https://us-east-1.console.aws.amazon.com/iam/home';

/**
 * Page object for the IAM console: deployer user, its policies and its access key.
 *
 * Every step is clicked by the test, and every result is confirmed afterwards (read from the page,
 * or checked with the AWS APIs). If a step can't be done, the run stops with the reason and a
 * screenshot in output/ - you are never asked to click anything.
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

  /** Polls `check` until it returns a value; stops with a screenshot and `what` if it never does. */
  async waitFor<T>(check: () => Promise<T | undefined>, what: string, timeoutMs = 3 * 60_000): Promise<T> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const v = await check();
      if (v !== undefined) return v;
      await this.page.waitForTimeout(3_000);
    }
    // test-results/ is wiped by the next run, so keep a screenshot where it survives.
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const shot = path.join(OUTPUT_DIR, 'aws-console-error.png');
    await this.page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    throw new Error(`AWS Console: ${what} (screenshot: ${shot}).`);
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

  /**
   * "Attach policies directly" -> for each policy: type it in the table's own search box ("Search items",
   * not the console's search bar at the top) and tick its checkbox (aria-label = the policy name).
   */
  private async pickPolicies(policies: string[], skipAttached = false) {
    const direct = this.page.locator('input[type="radio"][value="attachPoliciesDirectly"]');
    if (await direct.count()) await direct.check({ force: true }).catch(() => {});
    else await this.click([this.page.getByText(/^attach policies directly$/i)], 15_000);
    for (const p of policies) {
      const search = this.page.locator('input[type="search"][aria-label="Search items"]').filter({ visible: true }).first();
      await expect(search, 'policy search box').toBeVisible({ timeout: 30_000 });
      await search.fill(p);
      const box = this.page.locator(`input[type="checkbox"][aria-label="${p}"]`).filter({ visible: true }).first();
      if (skipAttached && !(await box.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false))) {
        // "Add permissions" leaves out policies the user already has.
        console.log(`  ${p} is not offered - the user already has it.`);
        continue;
      }
      await expect(box, `policy "${p}" in the list`).toBeVisible({ timeout: 20_000 });
      if (!(await box.isChecked())) await box.check({ force: true });
      await expect(box, `policy "${p}" ticked`).toBeChecked();
      console.log(`  Ticked ${p}.`);
    }
  }

  /** Users -> Create user: name, no console access, attach the policies directly. */
  async createUser(name: string, policies: string[]): Promise<void> {
    // Each step says in the terminal where it stopped, so a changed console page is easy to spot.
    const stuck = (what: string) => console.warn(`  Create user: ${what} not found.`);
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

  /** Add permissions -> Attach policies directly -> tick -> Next -> Add permissions. */
  async addPolicies(name: string, policies: string[]): Promise<void> {
    await this.goto(`#/users/details/${name}/add-permissions`);
    await this.pickPolicies(policies, true);
    const ticked = this.page.locator('input[type="checkbox"]:checked').filter({ visible: true });
    if (!(await ticked.count())) return; // nothing left to add
    await this.page.getByRole('button', { name: 'Next', exact: true }).click();
    const add = this.page.getByRole('button', { name: 'Add permissions', exact: true }).filter({ visible: true }).last();
    await expect(add).toBeEnabled({ timeout: 20_000 });
    await add.click();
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
      // Step 1: use case "Command Line Interface (CLI)" + the "I understand" box (id ack-risk) -> Next.
      await this.goto(`#/users/details/${name}/create-access-key`);
      const cli = this.page.locator('input[type="radio"][value="CLI"]');
      await expect(cli, '"Command Line Interface (CLI)" option').toBeAttached({ timeout: 30_000 });
      await cli.check({ force: true });
      const ack = this.page.locator('#ack-risk');
      await expect(ack, '"I understand" checkbox').toBeAttached({ timeout: 10_000 });
      await ack.check({ force: true });
      await this.page.getByRole('button', { name: 'Next', exact: true }).click();
      // Step 2 (description, optional) -> Create access key. Step 3 shows the key; the secret after "Show".
      const create = this.page.getByRole('button', { name: 'Create access key', exact: true }).filter({ visible: true }).last();
      await expect(create).toBeEnabled({ timeout: 20_000 });
      await create.click();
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
        `could not read the new access key of "${name}" (Security credentials -> Create access key)`,
      );
    } finally {
      this.page.off('download', onDownload);
    }
  }

  /**
   * Fills a confirmation dialog's text box with what it asks for: the word in 'type "confirm"' (or
   * "type X to confirm"), else the box's placeholder, else "confirm".
   */
  private async typeConfirmation(dialog: Locator, waitMs = 3_000): Promise<void> {
    const box = dialog.locator('input[type="text"], input:not([type])').filter({ visible: true }).first();
    if (!(await box.waitFor({ state: 'visible', timeout: waitMs }).then(() => true, () => false))) return;
    const text = await dialog.innerText().catch(() => '');
    const word =
      text.match(/type\s+["\u201c]([^"\u201d]+)["\u201d]/i)?.[1] ??
      text.match(/type\s+(\S+)\s+to confirm/i)?.[1] ??
      ((await box.getAttribute('placeholder')) || 'confirm');
    await box.fill(word);
    console.log(`  Typed "${word}" to confirm.`);
  }

  /**
   * Users -> the user -> Delete: deactivates its active access keys (the dialog requires that), types
   * the confirmation word ("confirm"), then Delete user. The console removes the user's keys and policy
   * attachments with it.
   */
  async deleteUser(name: string): Promise<void> {
    await this.goto(`#/users/details/${name}`);
    if (!(await this.click([this.page.getByRole('button', { name: /^delete$/i })], 30_000))) {
      throw new Error(`AWS Console: the "Delete" button of user "${name}" was not found.`);
    }
    const dialog = this.page.getByRole('dialog').filter({ visible: true }).filter({ hasText: /delete/i }).last();
    await expect(dialog, 'delete confirmation').toBeVisible({ timeout: 15_000 });
    // "User has an active access key ... you must deactivate this access key": click each
    // "Deactivate access key". That opens a second dialog ("Deactivate access key?") which may ask you to
    // type a word/the key ID before its "Deactivate" button works. Until the keys are inactive, the
    // delete dialog's confirm box and "Delete user" stay disabled.
    const deactivate = dialog.getByRole('button', { name: /deactivate access key/i })
      .or(this.page.locator('[data-testid="user-delete-modal-access-key-deactivate-btn"]')).filter({ visible: true }).first();
    const input = dialog.locator('input[type="text"], input:not([type])').filter({ visible: true }).first();
    // The dialog's body loads a moment after it opens: wait until it shows either a "Deactivate access key"
    // button or an enabled confirm box - whichever comes first (no fixed waits).
    const settled = async () => (await deactivate.isVisible().catch(() => false)) || (await input.isEnabled().catch(() => false));
    await expect.poll(settled, { timeout: 20_000, intervals: [250] }).toBe(true);

    for (let i = 0; i < 4 && (await deactivate.isVisible().catch(() => false)); i++) {
      await deactivate.click();
      // Second dialog "Deactivate access key?": its button is data-testid="access-key-confirm-deactivate-btn".
      const ok = this.page.locator('[data-testid="access-key-confirm-deactivate-btn"]')
        .or(this.page.getByRole('dialog').filter({ hasText: /deactivate access key\s*\?/i }).getByRole('button', { name: /^deactivate$/i }))
        .filter({ visible: true }).last();
      if (await ok.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) {
        await this.typeConfirmation(this.page.getByRole('dialog').filter({ has: ok }), 500); // only if it asks for a word
        await expect(ok, '"Deactivate" in the deactivate dialog').toBeEnabled({ timeout: 15_000 });
        await ok.click();
        await expect(ok).toBeHidden({ timeout: 30_000 }).catch(() => {});
      }
      console.log('  Deactivated an access key of the user (required before deleting it).');
      // Next key's button, or the confirm box unlocking once no active key is left.
      await expect.poll(settled, { timeout: 15_000, intervals: [250] }).toBe(true).catch(() => {});
    }
    // 'To confirm this deletion, type "confirm".'
    if (await input.isVisible().catch(() => false)) {
      await expect(input, 'confirmation box (enabled once the access keys are deactivated)').toBeEnabled({ timeout: 30_000 });
      await this.typeConfirmation(dialog);
    }
    const confirm = dialog.locator('[data-testid="confirm-delete-users"]')
      .or(dialog.getByRole('button', { name: /^delete( user)?$/i })).filter({ visible: true }).last();
    await expect(confirm, '"Delete user" in the confirmation').toBeEnabled({ timeout: 20_000 });
    await confirm.click();
    // Done when the dialog closes (the console then shows the user list).
    await expect(confirm, 'delete dialog closed').toBeHidden({ timeout: 30_000 });
  }

  /** Access key IDs already listed on the user's Security credentials tab. */
  async existingKeys(name: string): Promise<Set<string>> {
    await this.goto(`#/users/details/${name}?section=security_credentials`);
    await this.page.waitForTimeout(3_000);
    return new Set((await this.text()).match(new RegExp(ACCESS_KEY_RE, 'g')) ?? []);
  }
}

/** EKS clusters in `region`, read with the deployer key; undefined if the key can't tell. */
export async function eksClusters(c: AwsCredentials, region: string): Promise<string[] | undefined> {
  if (!c.accessKeyId || !c.secretAccessKey) return undefined;
  const url = `https://eks.${region}.amazonaws.com/clusters`;
  const headers = sigv4({ method: 'GET', url, region, service: 'eks', accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey });
  const r = await fetchRetry(url, { headers }).catch(() => undefined);
  if (r?.status !== 200) return undefined;
  return ((await r.json()) as { clusters?: string[] }).clusters ?? [];
}
