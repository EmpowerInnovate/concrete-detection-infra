import { test, expect } from '@playwright/test';
import { awsCfg } from '../lib/config';
import {
  BUCKET_RE, LOCK_TABLE, bucketRegion, bucketStatus, callerIdentity, createStateBucket, defaultStateBucket,
  deployerScript, ensureLockTable, withCloudShell, expectValidCredentials, loadCredentials, policiesOf, saveCredentials, type AwsCredentials,
} from '../lib/aws';

/**
 * AWS credentials for the "Deploy Kubernetes Cluster" pipeline (provider = aws), all automatic:
 *   1. IAM user "crack-detection-eks-deployer" with PowerUserAccess + IAMFullAccess, and an access key
 *      -> aws_access_key_id, aws_secret_access_key
 *   2. Terraform state: S3 bucket (versioned, private) + DynamoDB lock table, created if missing
 *      -> aws_state_bucket
 *
 * Step 1 runs a short script in AWS CloudShell, i.e. as you (your signed-in console session), so there
 * is nothing to click; you are asked only to sign in if the session has expired. The saved key
 * (output/aws-credentials.json, gitignored) is reused while AWS accepts it; otherwise the user's old
 * keys are deleted and a new one is made. AWS_NEW_KEY=true always makes a new key.
 */

test.skip(!awsCfg.needed, 'AWS credentials run only with the npm run aws:* commands (AWS=1)');
test.describe.configure({ mode: 'serial' });

const missingOf = (have: Set<string> | undefined) => awsCfg.policies.filter((p) => !have?.has(p));

test(`1. IAM user "${awsCfg.userName}" + PowerUserAccess + IAMFullAccess + access key (reused if it still works)`, async ({ browser }) => {
  test.setTimeout(20 * 60_000);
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
    who ? `The saved key works, but "${user}" is missing ${missingOf(await policiesOf(creds)).join(' + ')} - adding them.`
      : sameUser && creds.accessKeyId ? 'The saved access key no longer works - creating a new one.' : 'No saved access key - creating one.',
  );

  await test.step(`AWS CloudShell: user "${user}", policies${who ? '' : ', new access key'}`, async () => {
    const r = await withCloudShell(browser, (cs) =>
      cs.run<{ ok: boolean; userCreated?: boolean; deletedKeys?: string[]; accessKeyId?: string; secretAccessKey?: string; accountId?: string }>(
        deployerScript(user, awsCfg.policies, !who),
      ));
    console.log(r.userCreated ? `Created IAM user "${user}" with ${awsCfg.policies.join(' + ')}.` : `IAM user "${user}" exists - reused; policies ${awsCfg.policies.join(' + ')} attached.`);
    if (r.deletedKeys?.length) console.log(`  Deleted its old access key(s): ${r.deletedKeys.join(', ')}.`);
    if (r.accessKeyId && r.secretAccessKey) {
      creds = { ...creds, userName: user, accountId: r.accountId, accessKeyId: r.accessKeyId, secretAccessKey: r.secretAccessKey };
      saveCredentials(creds);
      console.log(`Saved the new access key ${r.accessKeyId} of "${user}" to ${awsCfg.credentialsFile}`);
    }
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
