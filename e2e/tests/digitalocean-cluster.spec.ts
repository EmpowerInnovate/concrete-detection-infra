import { test, expect } from '@playwright/test';
import { clusterCfg, digitaloceanCfg, githubCfg, clusterWorkflowFile } from '../lib/config';
import { GitHubActions } from '../lib/github';
import { expectValidCredentials, loadCredentials, spacesKeyWorks, tokenWorks } from '../lib/digitalocean';

/**
 * Actions -> "Deploy DigitalOcean (DOKS) Cluster" (deploy-digitalocean-cluster.yaml) -> Run workflow with the API token
 * and the Spaces key from digitalocean-credentials.spec.ts. Then follows the run until the DOKS cluster is
 * created (or destroyed with CLUSTER_ACTION=destroy).
 *
 * By default (GITHUB_FORM=manual) the form is pre-filled and the test WAITS for you to check it and
 * click "Run workflow"; GITHUB_FORM=auto submits it. Runs only with DIGITALOCEAN_CLUSTER=1 (npm run digitalocean:*).
 */

test.skip(!digitaloceanCfg.clusterEnabled, 'DigitalOcean cluster pipeline runs only with DIGITALOCEAN_CLUSTER=1 (npm run digitalocean:all / digitalocean:cluster)');

test(`${digitaloceanCfg.action} DigitalOcean cluster "${digitaloceanCfg.clusterName}" with the deploy pipeline`, async ({ page }) => {
  test.setTimeout(digitaloceanCfg.timeoutMs + githubCfg.manualWaitMs + 10 * 60_000);

  const creds = loadCredentials();
  try {
    expectValidCredentials(creds);
  } catch {
    throw new Error(`${digitaloceanCfg.credentialsFile} is missing or incomplete. Create the credentials first: npm run digitalocean:all (or npm run digitalocean:credentials).`);
  }
  // Deleted with npm run digitalocean:credentials:destroy (or by hand)? Then the pipeline would fail - say so now.
  if (!(await tokenWorks(creds.token)) || !(await spacesKeyWorks(creds))) {
    throw new Error('The saved API token or Spaces key no longer works (deleted?). Create new ones first: npm run digitalocean:credentials (or npm run digitalocean:all).');
  }

  const gh = new GitHubActions(page, githubCfg.repo);
  let runUrl = '';

  await test.step(`Start ${clusterWorkflowFile('digitalocean')} in ${githubCfg.repo}`, async () => {
    // Input ids from .github/workflows/deploy-digitalocean-cluster.yaml
    const inputs: Record<string, string> = {
      action: digitaloceanCfg.action,
      cluster_name: digitaloceanCfg.clusterName,
      do_token: creds.token!,
      do_access_key: creds.spacesAccessKey!,
      do_secret_key: creds.spacesSecretKey!,
      do_cluster_region: digitaloceanCfg.region,
    };
    console.log(`Starting ${clusterWorkflowFile('digitalocean')}:`);
    runUrl = await gh.startWorkflow(clusterWorkflowFile('digitalocean'), inputs, ['do_token', 'do_access_key', 'do_secret_key'], {
      manual: githubCfg.manualForm,
      manualWaitMs: githubCfg.manualWaitMs,
      notes: [`Token and Spaces key are saved in ${digitaloceanCfg.credentialsFile}`],
    });
    console.log(`Run started: ${runUrl}`);
  });

  if (!digitaloceanCfg.waitForRun) return;

  await test.step('Wait for the run to finish', async () => {
    const status = await gh.waitForRun(runUrl, digitaloceanCfg.timeoutMs);
    expect(status, `pipeline run ${runUrl}`).toMatch(/^Success$/i);
  });

  if (digitaloceanCfg.action === 'apply') {
    console.log(
      `\nCluster ready. Connect with:\n  doctl auth init -t <token from ${digitaloceanCfg.credentialsFile}>\n` +
        `  doctl kubernetes cluster kubeconfig save ${digitaloceanCfg.clusterName}\n`,
    );
  }
});
