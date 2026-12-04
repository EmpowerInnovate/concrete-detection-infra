import { test, expect } from '@playwright/test';
import { awsCfg } from '../lib/config';
import { callerIdentity, deleteDeployerScript, loadCredentials, saveCredentials, withCloudShell } from '../lib/aws';

/**
 * npm run aws:credentials:destroy - deletes the AWS credentials, all automatic, but NOT the state storage:
 *   the IAM user "crack-detection-eks-deployer" with its access keys and policy attachments.
 * The Terraform state (S3 bucket + DynamoDB lock table) is kept, so the next npm run aws:credentials /
 * aws:all makes the user and a new key again and uses the same bucket.
 *
 * Runs a short script in AWS CloudShell as you (your console sign-in), nothing to click. Refuses while
 * an EKS cluster still exists in AWS_REGION (delete it first with npm run aws:cluster:destroy), unless
 * FORCE_CREDENTIALS_DESTROY=true.
 */

test.skip(process.env.AWS_DESTROY !== '1', 'Runs only with npm run aws:credentials:destroy');

test(`delete IAM user "${awsCfg.userName}" and its access keys (the state bucket is kept)`, async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  const saved = loadCredentials();
  const force = process.env.FORCE_CREDENTIALS_DESTROY === 'true';
  // Keep only what describes the state storage.
  const keep = { accountId: saved.accountId, region: saved.region, stateBucket: saved.stateBucket };

  const r = await withCloudShell(browser, (cs) =>
    cs.run<{ ok: boolean; deleted?: boolean; missing?: boolean; blockedBy?: string[] }>(deleteDeployerScript(awsCfg.userName, awsCfg.region, force)));

  if (r.blockedBy?.length) {
    throw new Error(
      `EKS cluster(s) still exist in ${awsCfg.region}: ${r.blockedBy.join(', ')}. Delete them first (npm run aws:cluster:destroy) - the ` +
        'pipeline needs these credentials for that. To delete the credentials anyway: FORCE_CREDENTIALS_DESTROY=true npm run aws:credentials:destroy',
    );
  }
  if (r.missing) {
    console.log(`IAM user "${awsCfg.userName}" does not exist - nothing to delete.`);
  } else {
    console.log(`Deleted IAM user "${awsCfg.userName}" with its access keys and policy attachments.`);
    if (saved.accessKeyId) {
      // The saved key must stop working (AWS takes a few seconds).
      await expect.poll(async () => !!(await callerIdentity(saved)), { timeout: 120_000, intervals: [5_000] }).toBe(false);
    }
  }
  saveCredentials(keep);
  console.log(`State bucket kept: ${keep.stateBucket ?? '(not created yet)'} (and the lock table).`);
});
