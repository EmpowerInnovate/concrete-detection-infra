import path from 'node:path';
import { CLOUD_ENV_FILE } from '../lib/profile';
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { cfg, choiceInputs, clusterCfg, emailOf, githubCfg, keyFiles } from '../lib/config';
import { GitHubActions } from '../lib/github';
import { keyWorks } from '../lib/gcs';

/**
 * By default (GITHUB_FORM=manual) the test opens the form, pre-fills it, puts the key on your
 * clipboard and WAITS for you to check the inputs and click "Run workflow"; GITHUB_FORM=auto submits it.
 *
 * Replaces the manual GitHub step: Actions → "Deploy GCP (GKE) Cluster" (deploy-gcp-cluster.yaml) → Run workflow with
 * the project, and the single-line base64 key from the earlier tests.
 * Then follows the run until the GKE cluster is created (or destroyed with CLUSTER_ACTION=destroy).
 * Only creates the cluster - deploying the app is a separate step.
 *
 * The key is the one npm run gcp:credentials just created for the cluster service account (GCP_SERVICE_ACCOUNT_ID) - checked to
 * belong to that account and project, and to be accepted by Google - and it is filled into
 * gcp_sa_key_base64 by the test, never by hand.
 *
 * Runs only with GCP_CLUSTER=1 (npm run gcp:all / npm run gcp:cluster / npm run gcp:cluster:destroy).
 */

test.skip(!clusterCfg.enabled, 'Cluster pipeline runs only with GCP_CLUSTER=1 (npm run gcp:all / npm run gcp:cluster)');

test(`${clusterCfg.action} GKE cluster "${clusterCfg.clusterName}" with the deploy pipeline`, async ({ page }) => {
  test.setTimeout(clusterCfg.timeoutMs + githubCfg.manualWaitMs + 10 * 60_000);

  const accountId = cfg.serviceAccountId;
  if (!cfg.isRealAccount) throw new Error(`Set GCP_SERVICE_ACCOUNT_ID in ${path.basename(CLOUD_ENV_FILE)} to the cluster service account (made by npm run gcp:credentials).`);
  const b64File = keyFiles(accountId).b64;
  if (!fs.existsSync(b64File)) throw new Error(`${b64File} not found. Create the account and its key first: npm run gcp:credentials (or npm run gcp:all).`);
  const keyBase64 = fs.readFileSync(b64File, 'utf8').trim();
  const key = JSON.parse(Buffer.from(keyBase64, 'base64').toString('utf8'));
  expect(key.client_email, `${b64File} belongs to another account`).toBe(emailOf(accountId));
  expect(key.project_id, `${b64File} is for another project`).toBe(cfg.projectId);
  const json = keyFiles(accountId).json;
  if (fs.existsSync(json) && !(await keyWorks(json, 2))) {
    throw new Error(
      `Google rejects the key of ${key.client_email} (deleted, disabled or expired) - the pipeline would fail with "Invalid JWT Signature". ` +
        'Run `npm run gcp:credentials` again: it creates a new key.',
    );
  }
  console.log(`Using the key of ${key.client_email}`);

  const gh = new GitHubActions(page, githubCfg.repo);
  let runUrl = '';

  await test.step(`Start ${clusterCfg.workflowFile} in ${githubCfg.repo}`, async () => {
    // Input ids from .github/workflows/deploy-gcp-cluster.yaml
    const inputs: Record<string, string> = {
      action: clusterCfg.action,
      cluster_name: clusterCfg.clusterName,
      ...choiceInputs(),
      gcp_project_id: cfg.projectId,
      gcp_sa_key_base64: keyBase64,
      gcp_cluster_zone: clusterCfg.zone,
    };
    console.log(`Starting ${clusterCfg.workflowFile}:`);
    runUrl = await gh.startWorkflow(clusterCfg.workflowFile, inputs, ['gcp_sa_key_base64'], {
      manual: githubCfg.manualForm,
      manualWaitMs: githubCfg.manualWaitMs,
      notes: [`Key file (gcp_sa_key_base64): ${b64File}`, `  copy it:  xclip -selection clipboard < ${b64File}`],
    });
    console.log(`Run started: ${runUrl}`);
  });

  if (!clusterCfg.waitForRun) return;

  await test.step('Wait for the run to finish', async () => {
    const status = await gh.waitForRun(runUrl, clusterCfg.timeoutMs);
    expect(status, `pipeline run ${runUrl}`).toMatch(/^Success$/i);
  });

  if (clusterCfg.action === 'apply') {
    console.log(
      `\nCluster ready. Connect with:\n  gcloud container clusters get-credentials ${clusterCfg.clusterName} ` +
        `--zone ${clusterCfg.zone} --project ${cfg.projectId}\n`,
    );
  }
});
