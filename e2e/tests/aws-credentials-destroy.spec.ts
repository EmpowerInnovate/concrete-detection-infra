import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { awsCfg } from '../lib/config';
import { AwsConsole, callerIdentity, eksClusters, loadCredentials, saveCredentials } from '../lib/aws';
import { AWS_AUTH_FILE } from '../lib/paths';

/**
 * npm run aws:credentials:destroy - deletes the AWS credentials in the IAM console, but NOT the state storage:
 *   IAM -> Users -> "crack-detection-eks-deployer" -> Delete (its access keys and policy attachments go with it).
 * The Terraform state (S3 bucket + DynamoDB lock table) is kept, so the next npm run aws:credentials /
 * aws:all makes the user and a new key again and uses the same bucket.
 *
 * Refuses while an EKS cluster still exists in AWS_REGION (delete it first with npm run aws:cluster:destroy),
 * unless FORCE_CREDENTIALS_DESTROY=true.
 */

test.skip(process.env.AWS_DESTROY !== '1', 'Runs only with npm run aws:credentials:destroy');

test(`delete IAM user "${awsCfg.userName}" and its access keys (the state bucket is kept)`, async ({ browser }) => {
  test.setTimeout(15 * 60_000);
  const saved = loadCredentials();
  const user = awsCfg.userName;
  // Keep only what describes the state storage.
  const keep = { accountId: saved.accountId, region: saved.region, stateBucket: saved.stateBucket };

  const clusters = await eksClusters(saved, awsCfg.region);
  if (clusters?.length && process.env.FORCE_CREDENTIALS_DESTROY !== 'true') {
    throw new Error(
      `EKS cluster(s) still exist in ${awsCfg.region}: ${clusters.join(', ')}. Delete them first (npm run aws:cluster:destroy) - the ` +
        'pipeline needs these credentials for that. To delete the credentials anyway: FORCE_CREDENTIALS_DESTROY=true npm run aws:credentials:destroy',
    );
  }

  const context = await browser.newContext({ storageState: fs.existsSync(AWS_AUTH_FILE) ? AWS_AUTH_FILE : undefined });
  const aws = new AwsConsole(await context.newPage());
  try {
    if (!(await aws.userExists(user))) {
      console.log(`IAM user "${user}" does not exist - nothing to delete.`);
    } else {
      await test.step(`IAM -> Users -> ${user} -> Delete`, async () => {
        await aws.deleteUser(user);
        // With a saved key, AWS itself confirms below (the key stops working); otherwise check the user's page.
        if (!saved.accessKeyId) {
          await aws.waitFor(async () => ((await aws.userExists(user)) ? undefined : true), `IAM user "${user}" was not deleted`);
        }
        console.log(`Deleted IAM user "${user}" with its access keys and policy attachments.`);
      });
      if (saved.accessKeyId) {
        // The saved key must stop working (AWS takes a few seconds).
        await expect.poll(async () => !!(await callerIdentity(saved)), { timeout: 120_000, intervals: [2_000] }).toBe(false);
      }
    }
  } finally {
    await context.close().catch(() => {});
  }
  saveCredentials(keep);
  console.log(`State bucket kept: ${keep.stateBucket ?? '(not created yet)'} (and the lock table).`);
});
