import { test, expect } from '@playwright/test';
import { azureCfg, clusterCfg, githubCfg, clusterWorkflowFile } from '../lib/config';
import { GitHubActions } from '../lib/github';
import { expectValidCredentials, loadCredentials } from '../lib/azure';

/**
 * Actions -> "Deploy Azure (AKS) Cluster" (deploy-azure-cluster.yaml) -> Run workflow with the service principal
 * from azure-credentials.spec.ts. Then follows the run until the AKS cluster is created (or destroyed with
 * CLUSTER_ACTION=destroy). The cluster gets its own resource group "<cluster_name>-rg".
 *
 * By default (GITHUB_FORM=manual) the form is pre-filled and the test WAITS for you to check it and
 * click "Run workflow"; GITHUB_FORM=auto submits it. Runs only with AZURE_CLUSTER=1 (npm run azure:*).
 */

test.skip(!azureCfg.clusterEnabled, 'Azure cluster pipeline runs only with AZURE_CLUSTER=1 (npm run azure:all / azure:cluster)');

test(`${azureCfg.action} AKS cluster "${azureCfg.clusterName}" with the deploy pipeline`, async ({ page }) => {
  test.setTimeout(azureCfg.timeoutMs + githubCfg.manualWaitMs + 10 * 60_000);

  const creds = loadCredentials();
  try {
    expectValidCredentials(creds);
  } catch {
    throw new Error(`${azureCfg.credentialsFile} is missing or incomplete. Create the credentials first: npm run azure:all (or npm run azure:credentials).`);
  }

  const gh = new GitHubActions(page, githubCfg.repo);
  let runUrl = '';

  await test.step(`Start ${clusterWorkflowFile('azure')} in ${githubCfg.repo}`, async () => {
    // Input ids from .github/workflows/deploy-azure-cluster.yaml. AZURE_RESOURCE_GROUP empty = the
    // pipeline creates "<cluster_name>-rg".
    const inputs: Record<string, string> = {
      action: azureCfg.action,
      cluster_name: azureCfg.clusterName,
      azure_subscription_id: creds.subscriptionId!,
      azure_tenant_id: creds.tenantId!,
      azure_client_id: creds.clientId!,
      azure_client_secret: creds.clientSecret!,
      azure_storage_account: creds.storageAccount!,
      azure_location: azureCfg.location,
      ...(azureCfg.resourceGroup ? { azure_resource_group: azureCfg.resourceGroup } : {}),
    };
    console.log(`Starting ${clusterWorkflowFile('azure')}:`);
    runUrl = await gh.startWorkflow(clusterWorkflowFile('azure'), inputs, ['azure_client_secret'], {
      manual: githubCfg.manualForm,
      manualWaitMs: githubCfg.manualWaitMs,
      notes: [`Service principal and secret are saved in ${azureCfg.credentialsFile}`],
    });
    console.log(`Run started: ${runUrl}`);
  });

  if (!azureCfg.waitForRun) return;

  await test.step('Wait for the run to finish', async () => {
    const status = await gh.waitForRun(runUrl, azureCfg.timeoutMs);
    expect(status, `pipeline run ${runUrl}`).toMatch(/^Success$/i);
  });

  if (azureCfg.action === 'apply') {
    console.log(
      `\nCluster ready. Connect with:\n  az aks get-credentials --resource-group ${azureCfg.resourceGroup || `${azureCfg.clusterName}-rg`} --name ${azureCfg.clusterName} --overwrite-existing\n  kubectl get nodes\n`,
    );
  }
});
