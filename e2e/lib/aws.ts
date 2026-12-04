import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { awsCfg } from './config';
import { AWS_AUTH_FILE } from './paths';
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

// ---------------------------------------------------------------- AWS CloudShell (as you, nothing to click)

/**
 * Runs a Python script in AWS CloudShell, i.e. with YOUR signed-in console identity, and returns the
 * JSON object the script writes to the file named in $OUT. CloudShell has the AWS CLI and boto3
 * preinstalled, so creating or deleting the deployer user needs no console clicks at all.
 *
 * The script is typed into the terminal as one base64 line; its result file is fetched with
 * CloudShell's "Actions -> Download file" and then removed from CloudShell. A failure throws with the
 * reason and a screenshot in output/ - you are never asked to do the step by hand.
 */
export class AwsCloudShell {
  constructor(readonly page: Page, readonly region: string) {}

  private url = () => `https://${this.region}.console.aws.amazon.com/cloudshell/home?region=${this.region}`;

  private frames() {
    return [this.page.mainFrame(), ...this.page.frames().filter((f) => f !== this.page.mainFrame())];
  }

  private async first(build: (f: ReturnType<AwsCloudShell['frames']>[number]) => Locator, timeoutMs: number): Promise<Locator | undefined> {
    const deadline = Date.now() + timeoutMs;
    do {
      for (const f of this.frames()) {
        const el = build(f).filter({ visible: true }).first();
        if (await el.isVisible().catch(() => false)) return el;
      }
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return undefined;
  }

  private async fail(what: string): Promise<never> {
    const shot = path.join(OUTPUT_DIR, 'aws-cloudshell-error.png');
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await this.page.screenshot({ path: shot }).catch(() => {});
    throw new Error(`AWS CloudShell: ${what} (screenshot: ${shot}).`);
  }

  /** Opens CloudShell (signing in if the session expired) and waits until its terminal accepts input. */
  async open(): Promise<void> {
    await this.page.goto(this.url(), { waitUntil: 'domcontentloaded' });
    if (await waitForAwsSignIn(this.page)) await this.page.goto(this.url(), { waitUntil: 'domcontentloaded' });
    // First use shows a welcome/tips dialog; a new environment takes a minute or two to start.
    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      const close = await this.first((f) => f.getByRole('dialog').getByRole('button', { name: /^(close|dismiss|get started|ok)$/i }), 1_000);
      if (close) await close.click().catch(() => {});
      const term = await this.first((f) => f.locator('.xterm-helper-textarea, .xterm'), 2_000);
      if (term) {
        // The terminal is drawn before the shell is ready; give the prompt a moment.
        await this.page.waitForTimeout(8_000);
        return;
      }
    }
    await this.fail('the terminal did not open within 5 minutes');
  }

  private async type(line: string): Promise<void> {
    const term = (await this.first((f) => f.locator('.xterm-screen, .xterm'), 10_000)) ?? (await this.fail('terminal not found'));
    await term.click().catch(() => {});
    await this.page.keyboard.type(line, { delay: 0 });
    await this.page.keyboard.press('Enter');
  }

  /** Actions -> Download file -> `file`. Returns its text, or undefined if CloudShell has no such file (yet). */
  private async download(file: string): Promise<string | undefined> {
    const actions = await this.first((f) => f.getByRole('button', { name: /^actions$/i }), 15_000);
    if (!actions) return this.fail('the "Actions" menu was not found');
    await actions.click();
    const item = await this.first((f) => f.getByRole('menuitem', { name: /download file/i }).or(f.getByText(/^download file$/i)), 10_000);
    if (!item) return this.fail('"Download file" was not found in the Actions menu');
    await item.click();
    const dialog = (await this.first((f) => f.getByRole('dialog').filter({ hasText: /download/i }), 10_000)) ?? (await this.fail('the "Download file" dialog did not open'));
    await dialog.locator('input[type="text"], input:not([type])').first().fill(file);
    const got = this.page.waitForEvent('download', { timeout: 20_000 }).catch(() => undefined);
    await dialog.getByRole('button', { name: /^download$/i }).click();
    const dl = await got;
    if (!dl) {
      // File not there yet (CloudShell shows an error): close the dialog and try again later.
      await this.page.keyboard.press('Escape').catch(() => {});
      const cancel = await this.first((f) => f.getByRole('dialog').getByRole('button', { name: /^(cancel|close)$/i }), 2_000);
      if (cancel) await cancel.click().catch(() => {});
      return undefined;
    }
    const p = await dl.path();
    const text = p ? fs.readFileSync(p, 'utf8') : undefined;
    await dl.delete().catch(() => {});
    return text;
  }

  /** Runs `python` (gets the result path in os.environ["OUT"]) and returns the JSON it wrote. */
  async run<T extends { ok: boolean; error?: string }>(python: string, timeoutMs = 5 * 60_000): Promise<T> {
    const id = crypto.randomBytes(4).toString('hex');
    const out = `/home/cloudshell-user/crack-e2e-${id}.json`;
    const b64 = Buffer.from(python, 'utf8').toString('base64');
    await this.type(`echo ${b64} | base64 -d > /tmp/crack-e2e-${id}.py && OUT=${out} python3 /tmp/crack-e2e-${id}.py; rm -f /tmp/crack-e2e-${id}.py`);
    const deadline = Date.now() + timeoutMs;
    let text: string | undefined;
    while (!text && Date.now() < deadline) {
      await this.page.waitForTimeout(10_000);
      text = await this.download(out);
    }
    // The result may hold a secret key: never leave it in CloudShell's home folder.
    await this.type(`rm -f ${out} ${out}.tmp; clear`);
    if (!text) return this.fail(`no result after ${Math.round(timeoutMs / 60_000)} minutes`);
    const result = JSON.parse(text) as T;
    if (!result.ok) throw new Error(`AWS CloudShell: ${result.error ?? 'the script failed'}`);
    return result;
  }
}

/** Opens CloudShell with your saved console sign-in, runs `fn`, closes it. */
export async function withCloudShell<T>(browser: Browser, fn: (cs: AwsCloudShell) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ storageState: fs.existsSync(AWS_AUTH_FILE) ? AWS_AUTH_FILE : undefined, acceptDownloads: true });
  try {
    const cs = new AwsCloudShell(await context.newPage(), awsCfg.region);
    await cs.open();
    return await fn(cs);
  } finally {
    await context.close().catch((e) => console.warn(`(ignored) closing the console window: ${e.message.split('\n')[0]}`));
  }
}

/** Python run in CloudShell: makes the result file atomically (no partial download). */
const pyPrelude = `import boto3, json, os, traceback
OUT = os.environ["OUT"]
def done(r):
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f: json.dump(r, f)
    os.chmod(tmp, 0o600); os.replace(tmp, OUT)
iam = boto3.client("iam")
`;

/**
 * CloudShell script: the deployer user (created if missing) with `policies` attached, and - when
 * `newKey` - its old access keys deleted and a new one created (returned in the result).
 */
export function deployerScript(user: string, policies: string[], newKey: boolean): string {
  return `${pyPrelude}
U = ${JSON.stringify(user)}
try:
    r = {"ok": True}
    try:
        iam.get_user(UserName=U); r["userCreated"] = False
    except iam.exceptions.NoSuchEntityException:
        iam.create_user(UserName=U, Tags=[{"Key": "Project", "Value": "crack-detection"}]); r["userCreated"] = True
    for p in ${JSON.stringify(policies)}:
        iam.attach_user_policy(UserName=U, PolicyArn="arn:aws:iam::aws:policy/" + p)
    if ${newKey ? 'True' : 'False'}:
        old = [k["AccessKeyId"] for k in iam.list_access_keys(UserName=U)["AccessKeyMetadata"]]
        for k in old: iam.delete_access_key(UserName=U, AccessKeyId=k)
        r["deletedKeys"] = old
        k = iam.create_access_key(UserName=U)["AccessKey"]
        r["accessKeyId"] = k["AccessKeyId"]; r["secretAccessKey"] = k["SecretAccessKey"]
    r["accountId"] = boto3.client("sts").get_caller_identity()["Account"]
    done(r)
except Exception as e:
    done({"ok": False, "error": str(e)})
`;
}

/**
 * CloudShell script: deletes the deployer user and everything attached to it (keys, policies, groups,
 * console password, MFA, ...). Stops without deleting if EKS clusters exist in `region` (unless `force`).
 */
export function deleteDeployerScript(user: string, region: string, force: boolean): string {
  return `${pyPrelude}
U = ${JSON.stringify(user)}
try:
    clusters = boto3.client("eks", region_name=${JSON.stringify(region)}).list_clusters()["clusters"]
    if clusters and not ${force ? 'True' : 'False'}:
        done({"ok": True, "blockedBy": clusters}); raise SystemExit
    try:
        iam.get_user(UserName=U)
    except iam.exceptions.NoSuchEntityException:
        done({"ok": True, "missing": True}); raise SystemExit
    for k in iam.list_access_keys(UserName=U)["AccessKeyMetadata"]: iam.delete_access_key(UserName=U, AccessKeyId=k["AccessKeyId"])
    for p in iam.list_attached_user_policies(UserName=U)["AttachedPolicies"]: iam.detach_user_policy(UserName=U, PolicyArn=p["PolicyArn"])
    for n in iam.list_user_policies(UserName=U)["PolicyNames"]: iam.delete_user_policy(UserName=U, PolicyName=n)
    for g in iam.list_groups_for_user(UserName=U)["Groups"]: iam.remove_user_from_group(UserName=U, GroupName=g["GroupName"])
    # Rarely-used extras: cleaned best effort (if one is left, delete_user below says which).
    def quiet(f):
        try: f()
        except Exception: pass
    quiet(lambda: iam.delete_login_profile(UserName=U))
    quiet(lambda: [iam.delete_signing_certificate(UserName=U, CertificateId=c["CertificateId"]) for c in iam.list_signing_certificates(UserName=U)["Certificates"]])
    quiet(lambda: [iam.delete_ssh_public_key(UserName=U, SSHPublicKeyId=k["SSHPublicKeyId"]) for k in iam.list_ssh_public_keys(UserName=U)["SSHPublicKeys"]])
    quiet(lambda: [iam.delete_service_specific_credential(UserName=U, ServiceSpecificCredentialId=c["ServiceSpecificCredentialId"]) for c in iam.list_service_specific_credentials(UserName=U)["ServiceSpecificCredentials"]])
    for m in iam.list_mfa_devices(UserName=U)["MFADevices"]:
        quiet(lambda: iam.deactivate_mfa_device(UserName=U, SerialNumber=m["SerialNumber"]))
        if ":mfa/" in m["SerialNumber"]: quiet(lambda: iam.delete_virtual_mfa_device(SerialNumber=m["SerialNumber"]))
    iam.delete_user(UserName=U)
    done({"ok": True, "deleted": True})
except SystemExit:
    pass
except Exception as e:
    done({"ok": False, "error": str(e)})
`;
}
