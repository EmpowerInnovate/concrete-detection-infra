import { expect, type Page, type Request } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { azureCfg } from './config';
import { CLOUD_ENV_FILE } from './profile';
import { waitForAzureSignIn } from './signin';

// ---------------------------------------------------------------- saved credentials

export type AzureCredentials = {
  subscriptionId?: string;
  tenantId?: string;
  appName?: string;
  clientId?: string;
  clientSecret?: string;
  storageAccount?: string;
  /** Resource group that holds the Terraform state storage account. */
  stateResourceGroup?: string;
};

export const GUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** Client secret value as shown once by the Portal, e.g. "abc8Q~..." (40 characters). */
export const SECRET_RE = /(?<![A-Za-z0-9_.~-])[A-Za-z0-9_.-]{3}\dQ~[A-Za-z0-9_.~-]{34}(?![A-Za-z0-9_.~-])/;

/** Built-in role definition IDs (the same in every tenant). */
export const ROLES = {
  Contributor: 'b24988ac-6180-42a0-ab88-20f7382dd24c',
  'User Access Administrator': '18d7d88d-d35e-4fb5-a5c3-7773c20a72d9',
} as const;
export type RoleName = keyof typeof ROLES;

export function loadCredentials(): AzureCredentials {
  try {
    return JSON.parse(fs.readFileSync(azureCfg.credentialsFile, 'utf8'));
  } catch {
    return {};
  }
}

export function saveCredentials(c: AzureCredentials): void {
  fs.mkdirSync(path.dirname(azureCfg.credentialsFile), { recursive: true });
  fs.writeFileSync(azureCfg.credentialsFile, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(azureCfg.credentialsFile, 0o600);
}

// ---------------------------------------------------------------- Azure APIs (from this computer)

const ARM = 'https://management.azure.com';

/**
 * Tenant of a subscription without signing in: ARM answers an anonymous request with 401 and a
 * WWW-Authenticate header that names the tenant's authority (login.windows.net/<tenant-id>).
 */
export async function tenantOfSubscription(subscriptionId: string): Promise<string> {
  const r = await fetch(`${ARM}/subscriptions/${subscriptionId}?api-version=2022-12-01`);
  const header = r.headers.get('www-authenticate') ?? '';
  const tenant = header.match(/authorization_uri="https:\/\/login\.(?:windows\.net|microsoftonline\.com)\/([0-9a-f-]{36})"/i)?.[1];
  if (!tenant) throw new Error(`Could not find the tenant of subscription ${subscriptionId}. Check AZURE_SUBSCRIPTION_ID, or set AZURE_TENANT_ID.`);
  return tenant;
}

/** Service principal token for ARM (client credentials). Returns undefined if the secret is rejected. */
export async function armToken(c: AzureCredentials): Promise<{ token: string; objectId: string } | undefined> {
  if (!c.tenantId || !c.clientId || !c.clientSecret) return undefined;
  const r = await fetchRetry(`https://login.microsoftonline.com/${c.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.clientId,
      client_secret: c.clientSecret,
      grant_type: 'client_credentials',
      scope: `${ARM}/.default`,
    }),
  }).catch(() => undefined);
  if (!r?.ok) return undefined;
  const token = ((await r.json()) as { access_token: string }).access_token;
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  return { token, objectId: claims.oid };
}

/** fetch with a few retries on network errors (connect timeouts to management.azure.com happen). */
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

async function arm<T>(token: string, urlPath: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const r = await fetchRetry(`${ARM}${urlPath}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : {}) as T };
}

/** Subscription state ("Enabled", "Warned", "Disabled", ...) as the service principal sees it, or undefined if it can't read it. */
export async function subscriptionState(token: string, subscriptionId: string): Promise<string | undefined> {
  const r = await arm<{ state?: string }>(token, `/subscriptions/${subscriptionId}?api-version=2022-12-01`);
  return r.status === 200 ? r.body.state : undefined;
}

/** Which of the required roles the service principal has on the subscription. */
export async function rolesOf(c: AzureCredentials): Promise<Set<RoleName>> {
  const have = new Set<RoleName>();
  const t = await armToken(c);
  if (!t || !c.subscriptionId) return have;
  const r = await arm<{ value?: { properties: { roleDefinitionId: string; scope: string } }[] }>(
    t.token,
    `/subscriptions/${c.subscriptionId}/providers/Microsoft.Authorization/roleAssignments` +
      `?api-version=2022-04-01&$filter=${encodeURIComponent(`principalId eq '${t.objectId}'`)}`,
  );
  if (r.status !== 200) return have; // no read access yet = no Contributor yet
  for (const a of r.body.value ?? []) {
    const scopeOk = a.properties.scope.toLowerCase() === `/subscriptions/${c.subscriptionId}`.toLowerCase();
    for (const [name, id] of Object.entries(ROLES) as [RoleName, string][]) {
      if (scopeOk && a.properties.roleDefinitionId.toLowerCase().endsWith(id)) have.add(name);
    }
  }
  return have;
}

/**
 * Assigns a built-in role on the subscription to the service principal with the Azure API, using the
 * signed-in Portal user's token (the same call the Portal's "Add role assignment" makes).
 * Returns undefined on success (or if it already exists), else the error message.
 */
export async function assignRole(userToken: string, subscriptionId: string, role: RoleName, principalId: string): Promise<string | undefined> {
  const scope = `/subscriptions/${subscriptionId}`;
  const r = await arm<{ error?: { code?: string; message?: string } }>(
    userToken,
    `${scope}/providers/Microsoft.Authorization/roleAssignments/${crypto.randomUUID()}?api-version=2022-04-01`,
    {
      method: 'PUT',
      body: JSON.stringify({
        properties: {
          roleDefinitionId: `${scope}/providers/Microsoft.Authorization/roleDefinitions/${ROLES[role]}`,
          principalId,
          principalType: 'ServicePrincipal',
        },
      }),
    },
  );
  if (r.status === 200 || r.status === 201 || r.body.error?.code === 'RoleAssignmentExists') return undefined;
  return `${r.status} ${r.body.error?.code ?? ''}: ${r.body.error?.message ?? ''}`.trim();
}

/** Default storage account name: "cracktf" + the first 12 hex characters of the subscription ID. */
export function defaultStorageAccount(subscriptionId: string): string {
  return `cracktf${subscriptionId.replace(/-/g, '').slice(0, 12).toLowerCase()}`;
}

/** 'ours' if the storage account already exists in this subscription, 'free' if the name is available, else 'taken'. */
/**
 * 'ours' if the storage account already exists in this subscription, 'free' if the name is available,
 * 'taken' only when Azure says it already exists elsewhere, and 'unknown' when Azure won't answer yet
 * (a role assigned seconds ago, or the Storage provider not registered on a new subscription).
 */
export async function storageAccountStatus(token: string, subscriptionId: string, name: string): Promise<'ours' | 'free' | 'taken' | 'unknown'> {
  const list = await arm<{ value?: { name: string }[] }>(
    token, `/subscriptions/${subscriptionId}/providers/Microsoft.Storage/storageAccounts?api-version=2023-01-01`);
  if (list.status !== 200) return 'unknown';
  if ((list.body.value ?? []).some((a) => a.name === name)) return 'ours';
  const check = await arm<{ nameAvailable?: boolean; reason?: string }>(
    token, `/subscriptions/${subscriptionId}/providers/Microsoft.Storage/checkNameAvailability?api-version=2023-01-01`,
    { method: 'POST', body: JSON.stringify({ name, type: 'Microsoft.Storage/storageAccounts' }) });
  if (check.status !== 200) return 'unknown';
  if (check.body.nameAvailable) return 'free';
  return check.body.reason === 'AlreadyExists' ? 'taken' : 'unknown';
}

/** Registers the Microsoft.Storage provider on the subscription if needed (new subscriptions start without it). */
export async function registerStorageProvider(token: string, subscriptionId: string): Promise<void> {
  const sub = `/subscriptions/${subscriptionId}`;
  const prov = await arm<{ registrationState?: string }>(token, `${sub}/providers/Microsoft.Storage?api-version=2021-04-01`);
  if (prov.body.registrationState === 'Registered') return;
  await arm(token, `${sub}/providers/Microsoft.Storage/register?api-version=2021-04-01`, { method: 'POST' });
  for (let i = 0; i < 36; i++) {
    const p = await arm<{ registrationState?: string }>(token, `${sub}/providers/Microsoft.Storage?api-version=2021-04-01`);
    if (p.body.registrationState === 'Registered') return;
    await new Promise((r) => setTimeout(r, 5_000));
  }
}

/** Resource group of an existing storage account in this subscription (read from its ID). */
export async function storageAccountGroup(token: string, subscriptionId: string, name: string): Promise<string | undefined> {
  const list = await arm<{ value?: { name: string; id: string }[] }>(
    token, `/subscriptions/${subscriptionId}/providers/Microsoft.Storage/storageAccounts?api-version=2023-01-01`);
  const id = (list.body.value ?? []).find((a) => a.name === name)?.id;
  return id?.match(/\/resourceGroups\/([^/]+)\//i)?.[1];
}

const armError = (r: { status: number; body: unknown }) => {
  const e = (r.body as { error?: { code?: string; message?: string } }).error;
  return `${r.status} ${e?.code ?? ''}: ${e?.message ?? JSON.stringify(r.body).slice(0, 300)}`;
};

/**
 * Creates the Terraform state backend the way the pipeline does, as the service principal:
 * resource group -> storage account (Standard_LRS, StorageV2, TLS 1.2, no public blobs) -> "tfstate"
 * container. Steps that already exist are skipped. Returns the storage account's resource group.
 */
export async function ensureStateBackend(
  token: string, subscriptionId: string, account: string, group: string, location: string,
): Promise<{ group: string; created: string[] }> {
  const sub = `/subscriptions/${subscriptionId}`;
  const created: string[] = [];
  const existingGroup = await storageAccountGroup(token, subscriptionId, account);
  const rg = existingGroup ?? group;

  if (!existingGroup) {
    // A new subscription may not have the Storage provider registered yet.
    const prov = await arm<{ registrationState?: string }>(token, `${sub}/providers/Microsoft.Storage?api-version=2021-04-01`);
    if (prov.body.registrationState !== 'Registered') {
      await arm(token, `${sub}/providers/Microsoft.Storage/register?api-version=2021-04-01`, { method: 'POST' });
      for (let i = 0; i < 36; i++) {
        const p = await arm<{ registrationState?: string }>(token, `${sub}/providers/Microsoft.Storage?api-version=2021-04-01`);
        if (p.body.registrationState === 'Registered') break;
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }

    const g = await arm(token, `${sub}/resourcegroups/${rg}?api-version=2021-04-01`);
    if (g.status === 404) {
      const made = await arm(token, `${sub}/resourcegroups/${rg}?api-version=2021-04-01`, {
        method: 'PUT', body: JSON.stringify({ location, tags: { Environment: 'production', Project: 'crack-detection' } }),
      });
      if (made.status !== 200 && made.status !== 201) throw new Error(`Could not create resource group "${rg}": ${armError(made)}`);
      created.push(`resource group ${rg}`);
    }

    const sa = await arm(token, `${sub}/resourceGroups/${rg}/providers/Microsoft.Storage/storageAccounts/${account}?api-version=2023-01-01`, {
      method: 'PUT',
      body: JSON.stringify({
        location, kind: 'StorageV2', sku: { name: 'Standard_LRS' },
        properties: { minimumTlsVersion: 'TLS1_2', allowBlobPublicAccess: false, supportsHttpsTrafficOnly: true },
      }),
    });
    if (![200, 201, 202].includes(sa.status)) throw new Error(`Could not create storage account "${account}": ${armError(sa)}`);
    // Creation is asynchronous: wait until it reports Succeeded.
    for (let i = 0; i < 60; i++) {
      const s = await arm<{ properties?: { provisioningState?: string } }>(
        token, `${sub}/resourceGroups/${rg}/providers/Microsoft.Storage/storageAccounts/${account}?api-version=2023-01-01`);
      if (s.body.properties?.provisioningState === 'Succeeded') break;
      if (i === 59) throw new Error(`Storage account "${account}" was not ready after 5 minutes.`);
      await new Promise((r) => setTimeout(r, 5_000));
    }
    created.push(`storage account ${account}`);
  }

  const containerPath = `${sub}/resourceGroups/${rg}/providers/Microsoft.Storage/storageAccounts/${account}/blobServices/default/containers/tfstate?api-version=2023-01-01`;
  const c = await arm(token, containerPath);
  if (c.status === 404) {
    const made = await arm(token, containerPath, { method: 'PUT', body: JSON.stringify({ properties: { publicAccess: 'None' } }) });
    if (made.status !== 200 && made.status !== 201) throw new Error(`Could not create the "tfstate" container in "${account}": ${armError(made)}`);
    created.push('container tfstate');
  } else if (c.status !== 200) {
    throw new Error(`Could not read the "tfstate" container in "${account}": ${armError(c)}`);
  }
  return { group: rg, created };
}

// ---------------------------------------------------------------- Microsoft Graph (as you, the Portal user)

const GRAPH = 'https://graph.microsoft.com/v1.0';

async function graph<T>(token: string, urlPath: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const r = await fetchRetry(`${GRAPH}${urlPath}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : {}) as T };
}

const graphError = (r: { status: number; body: unknown }) => {
  const e = (r.body as { error?: { code?: string; message?: string } }).error;
  return `${r.status} ${e?.code ?? ''}: ${e?.message ?? ''}`.trim();
};

type GraphApp = { id: string; appId: string; displayName: string; passwordCredentials?: { keyId: string; displayName?: string }[] };

/** The app registration called `name`, or undefined. Throws if Graph refuses to answer. */
export async function findApp(token: string, name: string): Promise<GraphApp | undefined> {
  const r = await graph<{ value?: GraphApp[] }>(token, `/applications?$filter=${encodeURIComponent(`displayName eq '${name.replace(/'/g, "''")}'`)}`);
  if (r.status !== 200) throw new Error(`Could not list app registrations: ${graphError(r)}`);
  return r.body.value?.[0];
}

/**
 * App registration + its service principal, created if missing (single tenant). Returns the app and
 * the service principal's object ID (what role assignments point to).
 */
export async function ensureApp(token: string, name: string): Promise<{ app: GraphApp; spId: string; created: boolean }> {
  let app = await findApp(token, name);
  let created = false;
  if (!app) {
    const r = await graph<GraphApp>(token, '/applications', {
      method: 'POST', body: JSON.stringify({ displayName: name, signInAudience: 'AzureADMyOrg' }),
    });
    if (r.status !== 201) throw new Error(`Could not register the app "${name}": ${graphError(r)}`);
    app = r.body;
    created = true;
  }
  const filter = encodeURIComponent(`appId eq '${app.appId}'`);
  let spId = '';
  // A new app can take a few seconds before its service principal can be created.
  for (let i = 0; !spId && i < 12; i++) {
    const sp = await graph<{ value?: { id: string }[] }>(token, `/servicePrincipals?$filter=${filter}`);
    spId = sp.body.value?.[0]?.id ?? '';
    if (spId) break;
    const made = await graph<{ id: string }>(token, '/servicePrincipals', { method: 'POST', body: JSON.stringify({ appId: app.appId }) });
    if (made.status === 201) spId = made.body.id;
    else await new Promise((r) => setTimeout(r, 5_000));
  }
  if (!spId) throw new Error(`Could not create the service principal of "${name}".`);
  return { app, spId, created };
}

/** Object ID of the app's service principal, or undefined. */
export async function servicePrincipalId(token: string, appId: string): Promise<string | undefined> {
  const r = await graph<{ value?: { id: string }[] }>(token, `/servicePrincipals?$filter=${encodeURIComponent(`appId eq '${appId}'`)}`);
  return r.body.value?.[0]?.id;
}

/** Description of every client secret these tests make; older ones with this prefix are removed. */
export const SECRET_PREFIX = 'crack-detection-e2e';

/**
 * New client secret (valid `days`), then removes the older secrets these tests made (same prefix),
 * so only the new one is left. Returns the secret value (Graph returns it once).
 */
export async function newClientSecret(token: string, app: GraphApp, days: number): Promise<string> {
  const end = new Date(Date.now() + days * 86_400_000).toISOString();
  const r = await graph<{ secretText?: string; keyId?: string }>(token, `/applications/${app.id}/addPassword`, {
    method: 'POST',
    body: JSON.stringify({ passwordCredential: { displayName: `${SECRET_PREFIX}-${new Date().toISOString().slice(0, 10)}`, endDateTime: end } }),
  });
  if (r.status !== 200 || !r.body.secretText) throw new Error(`Could not create a client secret for "${app.displayName}": ${graphError(r)}`);
  const current = await graph<GraphApp>(token, `/applications/${app.id}?$select=passwordCredentials`);
  for (const old of current.body.passwordCredentials ?? []) {
    if (old.keyId === r.body.keyId || !old.displayName?.startsWith(SECRET_PREFIX)) continue;
    const del = await graph(token, `/applications/${app.id}/removePassword`, { method: 'POST', body: JSON.stringify({ keyId: old.keyId }) });
    if (del.status === 204) console.log(`  Removed an older client secret (${old.displayName}).`);
  }
  return r.body.secretText;
}

/** Deletes the app registration (and with it its service principal), then purges it from "Deleted applications". */
export async function deleteApp(token: string, app: GraphApp): Promise<void> {
  const r = await graph(token, `/applications/${app.id}`, { method: 'DELETE' });
  if (r.status !== 204 && r.status !== 404) throw new Error(`Could not delete the app "${app.displayName}": ${graphError(r)}`);
  // Best effort: otherwise it sits in the recycle bin for 30 days (harmless; the next run makes a new one).
  await graph(token, `/directory/deletedItems/${app.id}`, { method: 'DELETE' }).catch(() => undefined);
}

/** Removes every role assignment of `principalId` on the subscription (as you). Returns how many. */
export async function removeRoleAssignments(userToken: string, subscriptionId: string, principalId: string): Promise<number> {
  const r = await arm<{ value?: { id: string; properties: { scope: string } }[] }>(
    userToken,
    `/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/roleAssignments` +
      `?api-version=2022-04-01&$filter=${encodeURIComponent(`principalId eq '${principalId}'`)}`,
  );
  if (r.status !== 200) throw new Error(`Could not list the role assignments: ${armError(r)}`);
  let n = 0;
  for (const a of r.body.value ?? []) {
    const del = await arm(userToken, `${a.id}?api-version=2022-04-01`, { method: 'DELETE' });
    if (del.status === 200 || del.status === 204) n++;
    else throw new Error(`Could not remove role assignment ${a.id}: ${armError(del)}`);
  }
  return n;
}

/** AKS clusters in the subscription (names), read with any ARM token. */
export async function aksClusters(token: string, subscriptionId: string): Promise<string[]> {
  const r = await arm<{ value?: { name: string }[] }>(token, `/subscriptions/${subscriptionId}/providers/Microsoft.ContainerService/managedClusters?api-version=2024-02-01`);
  return r.status === 200 ? (r.body.value ?? []).map((c) => c.name) : [];
}

// ---------------------------------------------------------------- Azure Portal

const PORTAL = 'https://portal.azure.com';

/**
 * The Azure Portal is opened only to borrow your signed-in session (tokens for Microsoft Graph and
 * Azure Resource Manager); everything else is done with the APIs, so there is nothing to click.
 *
 * The Portal draws many blades inside iframes and changes them now and then, so every lookup checks
 * all frames, every click is "best effort", and the result is confirmed afterwards (value read from
 * the page, or verified with the Azure APIs). If a click doesn't land, the test tells you exactly what
 * to do by hand and continues as soon as the result is there.
 */
export class AzurePortal {
  constructor(readonly page: Page) {}

  async goto(hashPath: string): Promise<void> {
    const url = `${PORTAL}/${hashPath}`;
    // Same URL again (e.g. the IAM blade for the second role): a hash-only goto would not reload the blade.
    if (this.page.url() === url) await this.page.reload({ waitUntil: 'domcontentloaded' });
    else await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    if (await waitForAzureSignIn(this.page)) {
      await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    }
    // Blades load after the shell; give the content a moment.
    await this.page.waitForTimeout(5_000);
  }

  /**
   * Your (the signed-in Portal user's) token for `host`, taken from the Portal's own calls while it
   * opens `hashPath`. Only kept in memory. Undefined if the Portal made no such call.
   */
  private async userToken(host: string, hashPath: string, tenantId: string): Promise<string | undefined> {
    let token: string | undefined;
    const onRequest = async (req: Request) => {
      if (token || new URL(req.url()).hostname !== host) return;
      const auth = (await req.allHeaders().catch(() => ({}) as Record<string, string>))['authorization'];
      if (!auth?.startsWith('Bearer ')) return;
      try {
        const claims = JSON.parse(Buffer.from(auth.slice(7).split('.')[1], 'base64url').toString('utf8'));
        if (!tenantId || String(claims.tid).toLowerCase() === tenantId.toLowerCase()) token = auth.slice(7);
      } catch {
        /* not a JWT */
      }
    };
    const context = this.page.context();
    context.on('request', onRequest);
    try {
      // The Portal can sit on its loading screen for a minute or more: wait up to 90 s, then reload once.
      await this.goto(hashPath);
      for (let i = 0; !token && i < 90; i++) {
        await this.page.waitForTimeout(1_000);
        // The session may expire while the Portal loads: it then moves to the Microsoft sign-in page.
        if (!token && i % 10 === 9 && new URL(this.page.url()).hostname !== 'portal.azure.com') {
          if (await waitForAzureSignIn(this.page)) await this.goto(hashPath);
        }
      }
      if (!token) {
        console.log(`  The Azure Portal is slow to load - reloading it once (waiting for ${host}).`);
        await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
        for (let i = 0; !token && i < 90; i++) await this.page.waitForTimeout(1_000);
      }
    } finally {
      context.off('request', onRequest);
    }
    return token;
  }

  /** Your Azure Resource Manager token (role assignments), from the Portal's calls on the subscription's IAM blade. */
  async userArmToken(subscriptionId: string, tenantId: string): Promise<string | undefined> {
    return this.userToken('management.azure.com', `#@/resource/subscriptions/${subscriptionId}/users`, tenantId);
  }

  /**
   * The subscription to use when AZURE_SUBSCRIPTION_ID is not set: read from your Portal sign-in. Picks the
   * only Enabled subscription you can see, or the first Enabled one (by name) if there are several.
   */
  async discoverSubscription(): Promise<{ subscriptionId: string; tenantId: string; name: string; all: string[] }> {
    type Sub = { subscriptionId: string; tenantId: string; displayName: string; state: string };
    const blade = '#browse/Microsoft.Resources%2Fsubscriptions';
    const first = await this.userToken('management.azure.com', blade, '');
    if (!first) throw new Error(`Could not read your subscriptions from the Azure Portal. Run \`npm run azure:auth\` and sign in, or set AZURE_SUBSCRIPTION_ID in ${path.basename(CLOUD_ENV_FILE)}.`);
    const tidOf = (t: string) => {
      try { return String(JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')).tid); } catch { return ''; }
    };

    // An account can belong to several directories (tenants); a subscription is only listed with a
    // token for its own directory. So: list your directories, then each one's subscriptions, opening the
    // Portal in that directory to get its token (portal.azure.com/<tenant-id>/...).
    const tenantsR = await arm<{ value?: { tenantId: string; displayName?: string }[] }>(first, '/tenants?api-version=2022-12-01');
    const tenants = [...new Set([tidOf(first), ...(tenantsR.body.value ?? []).map((t) => t.tenantId)].filter(Boolean))];
    console.log(`  Your account is in ${tenants.length} Azure director${tenants.length === 1 ? 'y' : 'ies'}: ${tenants.join(', ')}`);

    const subs: Sub[] = [];
    for (const tid of tenants.slice(0, 6)) {
      const token = tid === tidOf(first) ? first : await this.userToken('management.azure.com', `${tid}/${blade}`, tid);
      if (!token) {
        console.log(`  Directory ${tid}: could not open the Portal there - skipped.`);
        continue;
      }
      const r = await arm<{ value?: Sub[] }>(token, '/subscriptions?api-version=2022-12-01');
      const found = r.status === 200 ? r.body.value ?? [] : [];
      console.log(`  Directory ${tid}: ${found.length ? found.map((x) => `${x.displayName} (${x.state})`).join(', ') : `no subscriptions${r.status === 200 ? '' : ` (HTTP ${r.status})`}`}`);
      for (const x of found) if (!subs.some((y) => y.subscriptionId === x.subscriptionId)) subs.push(x);
    }

    subs.sort((x, y) => x.displayName.localeCompare(y.displayName));
    const enabled = subs.filter((x) => x.state === 'Enabled');
    const pick = enabled[0];
    if (!pick) {
      throw new Error(
        subs.length
          ? `No Enabled subscription for your account (${subs.map((x) => `${x.displayName}: ${x.state}`).join(', ')}). Re-enable one in the Portal, or set AZURE_SUBSCRIPTION_ID in ${path.basename(CLOUD_ENV_FILE)}.`
          : `Azure lists no subscription for this account in any of its directories. If you just signed up, it can take a few minutes to appear - run again. ` +
            `Otherwise finish the sign-up (https://signup.azure.com) until the Portal's Subscriptions page shows one as Active.`,
      );
    }
    return { subscriptionId: pick.subscriptionId, tenantId: pick.tenantId, name: pick.displayName, all: enabled.map((x) => `${x.displayName} (${x.subscriptionId})`) };
  }

  /** Your Microsoft Graph token (app registrations), from the Portal's calls on the App registrations blade. */
  async userGraphToken(tenantId: string): Promise<string | undefined> {
    // App registrations first; the Entra ID overview and Enterprise applications call Graph too.
    for (const blade of [
      '#view/Microsoft_AAD_IAM/ActiveDirectoryMenuBlade/~/RegisteredApps',
      '#view/Microsoft_AAD_IAM/ActiveDirectoryMenuBlade/~/Overview',
      '#view/Microsoft_AAD_IAM/StartboardApplicationsMenuBlade/~/AppAppsPreview',
    ]) {
      const t = await this.userToken('graph.microsoft.com', blade, tenantId);
      if (t) return t;
    }
    return undefined;
  }
}

/** Sanity check used by the tests. */
export function expectValidCredentials(c: AzureCredentials) {
  expect(c.subscriptionId, 'subscription ID').toMatch(GUID_RE);
  expect(c.tenantId, 'tenant ID').toMatch(GUID_RE);
  expect(c.clientId, 'client ID').toMatch(GUID_RE);
  expect(c.clientSecret, 'client secret').toBeTruthy();
  expect(c.storageAccount, 'storage account').toMatch(/^[a-z0-9]{3,24}$/);
}
