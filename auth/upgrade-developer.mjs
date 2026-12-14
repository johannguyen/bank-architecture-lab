import { readFileSync } from 'node:fs';

const origin = new URL(process.env.BANK_IDENTITY_UPGRADE_URL || 'http://keycloak:8080').origin;
const adminPassword = process.env.BANK_KEYCLOAK_ADMIN_PASSWORD;
if (!adminPassword) throw new Error('Run node scripts/setup-auth.mjs before starting Bank.');
const desired = JSON.parse(readFileSync(process.argv[2] || '/realm/banking-lab-realm.json', 'utf8'));
const realm = 'banking-lab';
if (desired.realm !== realm) throw new Error('Wrong realm for Bank Developer migration.');
const developerNames = new Set(['developer-demo','merchant-operator']);
const portalRoles = ['developer','merchant-operator','simulation-admin'];
const provisionerId = 'merchant-provisioner';
const renderedPortal = desired.users.filter(user => developerNames.has(user.username));
if (renderedPortal.length !== 2) throw new Error('Incomplete Developer migration manifest.');

async function adminToken() {
  const end = Date.now() + 180_000;
  do {
    try {
      const response = await fetch(origin + '/realms/master/protocol/openid-connect/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6_000),
        body: new URLSearchParams({
          grant_type: 'password', client_id: 'admin-cli',
          username: 'bank-lab-admin', password: adminPassword,
        }),
      });
      if (response.ok) return (await response.json()).access_token;
      if (response.status === 401 || response.status === 400)
        throw new Error('Keycloak rejected the Bank administrator credentials in .env.');
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 2_000));
  } while (Date.now() < end);
  throw new Error('Timed out waiting for the local Bank Keycloak.');
}

const token = await adminToken();
if (!token) throw new Error('Keycloak did not return a Bank administrator access token.');
async function admin(path, { method = 'GET', body, allow = [] } = {}) {
  const result = await fetch(origin + '/admin/realms/' + realm + path, {
    method,
    headers: {
      authorization: 'Bearer ' + token,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!result.ok) {
    if (allow.includes(result.status)) return null;
    // Keep responses/tokens/passwords out of logs.
    throw new Error(`Merchant identity migration: ${method} ${path.split('?')[0]} returned HTTP ${result.status}.`);
  }
  return result.headers.get('content-type')?.includes('application/json') ? result.json() : null;
}

async function client(name) {
  const found = await admin('/clients?clientId=' + encodeURIComponent(name));
  return found.find(candidate => candidate.clientId === name);
}
async function requiredClient(name) {
  const found = await client(name);
  if (!found?.id) throw new Error('Missing Bank identity client ' + name);
  return found;
}
async function role(clientId, name) {
  const path = `/clients/${clientId}/roles/${encodeURIComponent(name)}`;
  if (!(await admin(path, { allow: [404] }))) {
    await admin(`/clients/${clientId}/roles`, { method: 'POST', body: { name }, allow: [409] });
  }
  return admin(path);
}
async function ensureRoles(path, roles) {
  const existing = await admin(path);
  const missing = roles.filter(role => !existing.some(found => found.id === role.id));
  if (missing.length) await admin(path, { method: 'POST', body: missing });
}

const [bankApi, bankWeb, management] = await Promise.all(['bank-api','bank-web','realm-management'].map(requiredClient));
const renderedWeb = desired.clients.find(item => item.clientId === 'bank-web');
const [customerRole, developerRole, operatorRole, simulationAdminRole, manageClients] = await Promise.all([
  ...['customer',...portalRoles].map(name => role(bankApi.id,name)), role(management.id,'manage-clients'),
]);
await ensureRoles(`/clients/${bankWeb.id}/scope-mappings/clients/${bankApi.id}`, [developerRole,operatorRole,simulationAdminRole]);

const requiredRedirects = renderedWeb.redirectUris.filter(url => url.endsWith('/developers') || url.endsWith('/admin/simulation'));
const currentWeb = await admin('/clients/' + bankWeb.id);
const redirects = new Set([...(currentWeb.redirectUris ?? []), ...requiredRedirects]);
const currentLogout = currentWeb.attributes?.['post.logout.redirect.uris']?.split('##').filter(Boolean) || [];
const logout = new Set([...currentLogout, ...requiredRedirects]);
if (redirects.size !== currentWeb.redirectUris?.length || logout.size !== currentLogout.length) {
  await admin('/clients/' + bankWeb.id,{method:'PUT',body:{
    ...currentWeb,redirectUris:[...redirects],
    attributes:{...currentWeb.attributes,'post.logout.redirect.uris':[...logout].join('##')},
  }});
}

const simulationUser = await admin('/users/33333333-3333-4333-8333-333333333333',{allow:[404]});
if (simulationUser?.username === 'bank-demo')
  await ensureRoles(`/users/${simulationUser.id}/role-mappings/clients/${bankApi.id}`,[simulationAdminRole]);

for (const user of renderedPortal) {
  const matched = await admin('/users?username='+encodeURIComponent(user.username)+'&exact=true');
  if (matched.some(entry => entry.id !== user.id))
    throw new Error('Reserved Developer demo name exists with another identity: ' + user.username);
}
await admin('/partialImport',{method:'POST',body:{ifResourceExists:'SKIP',users:renderedPortal}});
for (const user of renderedPortal) {
  const imported = await admin('/users/'+user.id,{allow:[404]});
  if (imported?.username !== user.username) throw new Error('Could not confirm fixed seed identity '+user.username);
  const portalRole = user.username === 'developer-demo' ? developerRole : operatorRole;
  await ensureRoles(`/users/${user.id}/role-mappings/clients/${bankApi.id}`,[customerRole,portalRole]);
}

if (!(await client(provisionerId))) {
  const representation = desired.clients.find(item => item.clientId === provisionerId);
  if (!representation?.secret) throw new Error('Missing merchant provisioner in the migration manifest.');
  await admin('/clients',{method:'POST',body:representation,allow:[409]});
}
const provisioner = await requiredClient(provisionerId);
const shape = await admin('/clients/' + provisioner.id);
if (!shape.enabled || shape.publicClient || !shape.serviceAccountsEnabled || shape.fullScopeAllowed !== false ||
    shape.standardFlowEnabled || shape.implicitFlowEnabled || shape.directAccessGrantsEnabled) {
  throw new Error('The existing merchant-provisioner is not a restricted confidential service account.');
}
// Keycloak 26.8's built-in scope emits the exact Admin REST audience and is
// assigned exclusively to this confidential provisioning client.
// Add this approved template after base import. Providing realm clientScopes in
// the import would replace built-in Keycloak scopes such as roles/basic. Only the
// bootstrap administrator may author this template; the provisioner attaches it.
const allowedCheckout = 'bank-merchant-checkout';
const expectedCheckout = {
  name: allowedCheckout,
  description: 'Fixed Bank payment-intent permissions for a portal-registered merchant',
  protocol: 'openid-connect',
  attributes: { 'include.in.token.scope': 'true', 'display.on.consent.screen': 'false' },
  protocolMappers: [
    { name: 'bank API audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
      config: { 'included.client.audience':'bank-api', 'access.token.claim':'true', 'id.token.claim':'false' } },
    ...['intents:create','intents:read','intents:refund'].map(role => ({
      name: role, protocol: 'openid-connect', protocolMapper: 'oidc-hardcoded-role-mapper',
      config: { role: 'bank-api.' + role },
    })),
  ],
};
if (!(await admin('/client-scopes')).some(scope => scope.name === allowedCheckout)) {
  await admin('/client-scopes',{method:'POST',body:expectedCheckout,allow:[409]});
}
const actualCheckout = (await admin('/client-scopes')).find(scope => scope.name === allowedCheckout);
const actualMappers = await admin(`/client-scopes/${actualCheckout?.id}/protocol-mappers/models`);
if (actualMappers.length !== expectedCheckout.protocolMappers.length ||
    expectedCheckout.protocolMappers.some(expected => !actualMappers.some(actual =>
      actual.name === expected.name && actual.protocol === expected.protocol &&
      actual.protocolMapper === expected.protocolMapper &&
      Object.entries(expected.config).every(([key,value]) => actual.config[key] === value)))) {
  throw new Error('The existing merchant checkout scope differs from the approved Bank template.');
}
const adminScope = (await admin('/client-scopes')).find(scope => scope.name === 'kc-admin-api');
if (!adminScope?.id) throw new Error('Keycloak 26.8+ with kc-admin-api is required for Merchant provisioning.');
const linked = await admin(`/clients/${provisioner.id}/default-client-scopes`);
if (!linked.some(scope => scope.id === adminScope.id))
  await admin(`/clients/${provisioner.id}/default-client-scopes/${adminScope.id}`,{method:'PUT'});
await ensureRoles(`/clients/${provisioner.id}/scope-mappings/clients/${management.id}`, [manageClients]);
const service = await admin(`/clients/${provisioner.id}/service-account-user`);
await ensureRoles(`/users/${service.id}/role-mappings/clients/${management.id}`,[manageClients]);

console.log('Bank Developer roles, local demo users and merchant provisioner are ready.');
