import { test, expect, type Browser } from '@playwright/test';
import fs from 'node:fs';
import { awsCfg } from '../lib/config';
import {
  AwsConsole, BUCKET_RE, LOCK_TABLE, bucketRegion, bucketStatus, callerIdentity, createStateBucket, defaultStateBucket,
  ensureLockTable, expectValidCredentials, loadCredentials, policiesOf, saveCredentials, type AwsCredentials,
} from '../lib/aws';
import { AWS_AUTH_FILE } from '../lib/paths';

/**
 * AWS credentials for the "Deploy AWS (EKS) Cluster" pipeline (deploy-aws-cluster.yaml), clicked in the IAM console:
 *   1. IAM user "crack-detection-eks-deployer" with PowerUserAccess + IAMFullAccess, and an access key
 *      (Access key ID + Secret access key, read from the page) -> aws_access_key_id, aws_secret_access_key
 *   2. Terraform state: S3 bucket (versioned, private) + DynamoDB lock table, created if missing
 *      -> aws_state_bucket
 * The cluster command puts these values straight into the GitHub "Run workflow" form.
 *
 * The saved key (output/aws-credentials.json, gitignored) is reused while AWS accepts it, so nothing is
 * created twice. You only sign in when the console asks; every other step is clicked by the test.
 * AWS_NEW_KEY=true makes a new access key.
 */

test.skip(!awsCfg.needed, 'AWS credentials run only with the npm run aws:* commands (AWS=1)');
test.describe.configure({ mode: 'serial' });

async function withConsole<T>(browser: Browser, fn: (aws: AwsConsole) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ storageState: fs.existsSync(AWS_AUTH_FILE) ? AWS_AUTH_FILE : undefined, acceptDownloads: true });
  try {
    return await fn(new AwsConsole(await context.newPage()));
  } finally {
    await context.close().catch((e) => console.warn(`(ignored) closing the console window: ${e.message.split('\n')[0]}`));
  }
}

const missingOf = (have: Set<string> | undefined) => awsCfg.policies.filter((p) => !have?.has(p));

test(`1. IAM user "${awsCfg.userName}" + PowerUserAccess + IAMFullAccess + access key (reused if it still works)`, async ({ browser }) => {
  test.setTimeout(25 * 60_000);
  const user = awsCfg.userName;
  let creds: AwsCredentials = loadCredentials();
  const sameUser = creds.userName === user;
  const who = !awsCfg.newKey && sameUser ? await callerIdentity(creds) : undefined;

  if (who && !missingOf(await policiesOf(creds)).length) {
    console.log(`Reusing the access key ${creds.accessKeyId} of "${user}" - it still works and has ${awsCfg.policies.join(' + ')}.`);
    saveCredentials({ ...creds, accountId: who.accountId });
    return;
  }
  console.log(
    who ? `The saved key works, but "${user}" is missing ${missingOf(await policiesOf(creds)).join(' + ')}.`
      : sameUser && creds.accessKeyId ? 'The saved access key no longer works - creating a new one.' : 'No saved access key - creating one.',
  );

  await withConsole(browser, async (aws) => {
    await test.step(`IAM -> Users: "${user}" (created only if missing)`, async () => {
      if (await aws.userExists(user)) {
        console.log(`IAM user "${user}" already exists - reusing it (not created again).`);
        return;
      }
      console.log(`IAM user "${user}" not found - creating it with ${awsCfg.policies.join(' + ')}.`);
      await aws.createUser(user, awsCfg.policies);
      await aws.waitFor(async () => ((await aws.userExistsInBackground(user)) ? true : undefined), `IAM user "${user}" was not created`);
      console.log(`  Created IAM user "${user}".`);
    });

    await test.step(`Permissions: ${awsCfg.policies.join(' + ')}`, async () => {
      // The Permissions table loads a moment after the page (and a just-created user's policies a
      // moment after that): look a few times before deciding something is missing.
      let missing: string[] = [...awsCfg.policies];
      for (let i = 0; i < 6 && missing.length; i++) {
        await aws.goto(`#/users/details/${user}?section=permissions`);
        await aws.page.waitForTimeout(5_000);
        missing = missingOf(await aws.listedPolicies(user, awsCfg.policies));
      }
      if (!missing.length) return console.log(`  "${user}" has ${awsCfg.policies.join(' + ')}.`);
      console.log(`  Adding ${missing.join(' + ')}.`);
      await aws.addPolicies(user, missing);
      await aws.waitFor(async () => {
        await aws.goto(`#/users/details/${user}?section=permissions`);
        await aws.page.waitForTimeout(3_000);
        return missingOf(await aws.listedPolicies(user, awsCfg.policies)).length ? undefined : true;
      }, `"${user}" did not get ${missing.join(', ')}`);
    });

    if (who) return; // the saved key works; only the policies were missing

    await test.step('Security credentials -> Create access key (CLI) -> read Access key + Secret', async () => {
      const before = await aws.existingKeys(user);
      if (before.size >= 2) {
        throw new Error(`"${user}" already has 2 access keys (the AWS limit): ${[...before].join(', ')}. Run npm run aws:credentials:destroy, then npm run aws:credentials.`);
      }
      const key = await aws.createAccessKey(user, before);
      creds = { ...creds, userName: user, ...key };
      saveCredentials(creds);
      console.log(`Saved the new access key ${key.accessKeyId} of "${user}" to ${awsCfg.credentialsFile}`);
    });
  });

  await test.step('The key works and the user has the policies (AWS API)', async () => {
    // New keys and policy changes take a few seconds to reach every AWS region.
    await expect.poll(async () => (await callerIdentity(creds))?.arn ?? '', { timeout: 120_000, intervals: [5_000] }).toMatch(
      new RegExp(`:user/(?:.+/)?${user}$`),
    );
    await expect.poll(async () => missingOf(await policiesOf(creds)), { timeout: 120_000, intervals: [10_000] }).toEqual([]);
    saveCredentials({ ...creds, accountId: (await callerIdentity(creds))!.accountId });
  });
});

test(`2. Terraform state bucket + lock table "${LOCK_TABLE}" (created if missing)`, async () => {
  test.setTimeout(10 * 60_000);
  const creds = loadCredentials();
  const who = await callerIdentity(creds);
  expect(who, `the access key in ${awsCfg.credentialsFile} works`).toBeTruthy();
  const bucket = awsCfg.stateBucket || (creds.accountId === who!.accountId && creds.stateBucket) || defaultStateBucket(who!.accountId);
  expect(bucket, 'AWS_STATE_BUCKET').toMatch(BUCKET_RE);
  const status = await bucketStatus(creds, bucket);
  expect(status, `S3 bucket "${bucket}" belongs to another AWS account - set AWS_STATE_BUCKET to another name`).not.toBe('taken');
  if (status === 'ours') {
    console.log(`State bucket "${bucket}" exists - reusing it.`);
  } else {
    await test.step(`Create S3 bucket "${bucket}" in ${awsCfg.region}`, async () => {
      await createStateBucket(creds, bucket, awsCfg.region);
      await expect.poll(() => bucketStatus(creds, bucket), { timeout: 60_000, intervals: [3_000] }).toBe('ours');
      console.log(`Created state bucket "${bucket}" in ${awsCfg.region} (versioning on, public access blocked).`);
    });
  }
  // The lock table lives in the bucket's region (that's where the pipeline looks for it).
  const lockRegion = (await bucketRegion(creds, bucket)) || awsCfg.region;
  await test.step(`DynamoDB lock table "${LOCK_TABLE}" in ${lockRegion}`, async () => {
    const r = await ensureLockTable(creds, lockRegion);
    console.log(r === 'exists' ? `Lock table "${LOCK_TABLE}" exists - reusing it.` : `Created lock table "${LOCK_TABLE}" in ${lockRegion}.`);
  });
  const saved = { ...creds, accountId: who!.accountId, region: awsCfg.region, stateBucket: bucket };
  saveCredentials(saved);
  expectValidCredentials(saved);
});
