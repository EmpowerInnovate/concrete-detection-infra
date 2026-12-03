import crypto from 'node:crypto';
import fs from 'node:fs';

/**
 * Terraform state bucket (GCP_BACKEND_BUCKET) through the Cloud Storage JSON API, signed in as the main
 * admin service account with the key that npm run gcp:credentials just downloaded (it has Owner on the project).
 */

type Key = { client_email: string; private_key: string; token_uri?: string };

/** OAuth access token for a service account key (JWT bearer grant). */
export async function accessToken(keyFile: string, scope = 'https://www.googleapis.com/auth/devstorage.full_control', tries = 6): Promise<string> {
  const key = JSON.parse(fs.readFileSync(keyFile, 'utf8')) as Key;
  const aud = key.token_uri || 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope, aud, iat: now, exp: now + 3600 })}`;
  const assertion = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url')}`;
  // A brand-new key can take a few seconds before Google accepts it.
  for (let i = 0; ; i++) {
    const r = await fetch(aud, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (r.ok) return ((await r.json()) as { access_token: string }).access_token;
    if (i >= tries - 1) throw new Error(`Could not get a token for ${key.client_email}: ${r.status} ${await r.text()}`);
    await new Promise((res) => setTimeout(res, 10_000));
  }
}

/**
 * True if Google accepts the key (it can sign in with it). A key that was deleted or disabled in the
 * Console fails with "invalid_grant: Invalid JWT Signature" - exactly what Terraform would hit in the pipeline.
 */
export async function keyWorks(keyFile: string, tries = 1): Promise<boolean> {
  try {
    await accessToken(keyFile, 'https://www.googleapis.com/auth/cloud-platform', tries);
    return true;
  } catch {
    return false;
  }
}

const API = 'https://storage.googleapis.com/storage/v1';

/** 'ours' = exists and this account can use it, 'free' = nobody has it, 'taken' = another project owns it. */
export async function bucketStatus(token: string, bucket: string): Promise<'ours' | 'free' | 'taken'> {
  const r = await fetch(`${API}/b/${encodeURIComponent(bucket)}?fields=name`, { headers: { authorization: `Bearer ${token}` } });
  if (r.status === 200) return 'ours';
  if (r.status === 404) return 'free';
  return 'taken';
}

/** Creates the bucket: versioning on, uniform access, public access blocked (as a state bucket should be). */
export async function createBucket(token: string, projectId: string, bucket: string, location: string): Promise<void> {
  const r = await fetch(`${API}/b?project=${encodeURIComponent(projectId)}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: bucket,
      location,
      versioning: { enabled: true },
      iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: 'enforced' },
    }),
  });
  if (r.status === 409) return; // created meanwhile (or already ours)
  if (!r.ok) throw new Error(`Creating bucket gs://${bucket} failed: ${r.status} ${await r.text()}`);
}
