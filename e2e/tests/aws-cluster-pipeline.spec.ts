import { test, expect } from '@playwright/test';
import { awsCfg, githubCfg } from '../lib/config';
import { GitHubActions } from '../lib/github';
import { expectValidCredentials, loadCredentials } from '../lib/aws';

/**
 * Actions -> "Deploy Kubernetes Cluster" -> Run workflow with provider = aws and the deployer access key
 * from aws-credentials.spec.ts. Then follows the run until the EKS cluster is created (or destroyed with
 * CLUSTER_ACTION=destroy). The pipeline creates the state bucket and lock table itself if missing.
 *
 * By default (GITHUB_FORM=manual) the form is pre-filled and the test WAITS for you to check it and
 * click "Run workflow"; GITHUB_FORM=auto submits it. Runs only with AWS_CLUSTER=1 (npm run aws:*).
 */

test.skip(!awsCfg.clusterEnabled, 'AWS cluster pipeline runs only with AWS_CLUSTER=1 (npm run aws:all / aws:cluster)');

test(`${awsCfg.action} EKS cluster "${awsCfg.clusterName}" with the deploy pipeline`, async ({ page }) => {
  test.setTimeout(awsCfg.timeoutMs + githubCfg.manualWaitMs + 10 * 60_000);

  const creds = loadCredentials();
  try {
    expectValidCredentials(creds);
  } catch {
    throw new Error(`${awsCfg.credentialsFile} is missing or incomplete. Create the credentials first: npm run aws:all (or npm run aws:credentials).`);
  }
  const region = awsCfg.region;

  const gh = new GitHubActions(page, githubCfg.repo);
  let runUrl = '';

  await test.step(`Start deploy-kubernetes-cluster.yaml (provider aws) in ${githubCfg.repo}`, async () => {
    // Input ids from .github/workflows/deploy-kubernetes-cluster.yaml
    const inputs: Record<string, string> = {
      provider: 'aws',
      action: awsCfg.action,
      cluster_name: awsCfg.clusterName,
      aws_access_key_id: creds.accessKeyId!,
      aws_secret_access_key: creds.secretAccessKey!,
      aws_region: region,
      aws_state_bucket: creds.stateBucket!,
    };
    console.log('Starting deploy-kubernetes-cluster.yaml:');
    runUrl = await gh.startWorkflow('deploy-kubernetes-cluster.yaml', inputs, ['aws_secret_access_key'], {
      manual: githubCfg.manualForm,
      manualWaitMs: githubCfg.manualWaitMs,
      notes: [`Access key of "${creds.userName}" is saved in ${awsCfg.credentialsFile}`],
    });
    console.log(`Run started: ${runUrl}`);
  });

  if (!awsCfg.waitForRun) return;

  await test.step('Wait for the run to finish', async () => {
    const status = await gh.waitForRun(runUrl, awsCfg.timeoutMs);
    expect(status, `pipeline run ${runUrl}`).toMatch(/^Success$/i);
  });

  if (awsCfg.action === 'apply') {
    console.log(`\nCluster ready. Connect with:\n  aws eks update-kubeconfig --region ${region} --name ${awsCfg.clusterName}\n  kubectl get nodes\n`);
  }
});
