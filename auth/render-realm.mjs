import { readFileSync, writeFileSync } from 'node:fs';
import { user1Password } from './local-demo-password.mjs';

function secret(name) {
  const value = process.env[name];
  if (!value || value.length < 20) throw new Error('Load the Bank lab .env; missing local ' + name);
  return value;
}
function port(name, fallback) {
  const value = process.env[name] || fallback;
  if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535)
    throw new Error('Invalid local ' + name);
  return Number(value);
}
const ports = [port('BANK_COMPARE_PORT', '8081'), port('BANK_DOTNET_PORT', '8082'), port('BANK_RUST_PORT', '8083')];
const configuredOrigins = (process.env.BANK_WEB_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
const origins = new Set(configuredOrigins.length ? [] : ports.flatMap(port => ['localhost', '127.0.0.1'].map(host => `http://${host}:${port}`)));
for (const value of configuredOrigins) {
  const url = new URL(value);
  if (value !== url.origin ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))))
    throw new Error('BANK_WEB_ORIGINS must contain exact HTTPS origins or local loopback HTTP origins.');
  origins.add(url.origin);
}
const webOrigins = [...origins];
const webRedirects = webOrigins.flatMap(origin => [origin + '/', origin + '/approve-payment', origin + '/developers', origin + '/admin/simulation']);
const values = {
  BANK_COMPARE_PORT: ports[0], BANK_DOTNET_PORT: ports[1], BANK_RUST_PORT: ports[2],
  BANK_DEMO_PASSWORD: secret('BANK_DEMO_PASSWORD'), BANK_OTHER_PASSWORD: secret('BANK_OTHER_PASSWORD'),
  BANK_SERVICE_SECRET: secret('BANK_SERVICE_SECRET'), BANK_READER_SECRET: secret('BANK_READER_SECRET'),
};
const expand = value => typeof value === 'string' ? value.replace(/\$\{([A-Z_]+)\}/g, (_, key) => {
  if (!(key in values)) throw new Error('Unknown realm placeholder ' + key);
  return String(values[key]);
}) : Array.isArray(value) ? value.map(expand) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).map(([key,v]) => [key,expand(v)])) : value;
const base = expand(JSON.parse(readFileSync(new URL('./bank-lab-realm.json', import.meta.url), 'utf8')));
const api = 'bank-api';
const portalRoles = ['developer','merchant-operator','simulation-admin'];
const management = 'realm-management';
const provisionerId = 'merchant-provisioner';
const provisionerSecret = secret('BANK_MERCHANT_PROVISIONER_SECRET');
const provisioner = {
  clientId: provisionerId, secret: provisionerSecret,
  enabled: true, protocol: 'openid-connect', clientAuthenticatorType: 'client-secret',
  publicClient: false, standardFlowEnabled: false, directAccessGrantsEnabled: false,
  implicitFlowEnabled: false, serviceAccountsEnabled: true, fullScopeAllowed: false,
  // Keycloak 26.8 requires a scoped Admin REST audience, not a payment API token.
  defaultClientScopes: ['basic','roles','kc-admin-api'],
};
const all = ['intents:create','intents:read','intents:refund','intents:payout'];
const merchants = [
  ['booking-checkout',secret('BOOKING_CHECKOUT_SECRET'),all],
  ['webshop-checkout',secret('WEBSHOP_CHECKOUT_SECRET'),all.slice(0,3)],
];
if (merchants[0][1] === merchants[1][1]) throw new Error('Assign distinct secrets to the two merchant clients.');
if ([...merchants.map(([,value]) => value), values.BANK_SERVICE_SECRET, values.BANK_READER_SECRET].includes(provisionerSecret))
  throw new Error('Use a distinct secret for the Bank merchant provisioner.');
const audience = {
  name: 'bank API audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
  config: { 'included.client.audience': api, 'access.token.claim': 'true', 'id.token.claim': 'false' },
};
const demoPassword = secret('LAB_DEMO_PASSWORD');
const firstGuestPassword = user1Password(process.env);
const demoUser = (username, id, firstName, lastName, password = demoPassword, roles = ['customer']) => ({
  id, username, enabled: true, firstName, lastName, email: username + '@example.invalid',
  emailVerified: true, requiredActions: [],
  credentials: [{ type: 'password', value: password, temporary: false }],
  clientRoles: { [api]: roles },
});
const users = ['user', 'host'].flatMap((prefix, p) => [1,2,3].map(index =>
    demoUser(prefix + index, '3' + (p + 1) + '000000-0000-4000-8000-00000000000' + index, 'Demo ' + prefix, String(index), prefix === 'user' && index === 1 ? firstGuestPassword : demoPassword)));
users.push(demoUser('bookingapp','33000000-0000-4000-8000-000000000001','Booking','Platform'));
users.push(demoUser('webshopapp','34000000-0000-4000-8000-000000000001','Webshop','Demo'));
const developerPassword = secret('BANK_DEVELOPER_PASSWORD');
const operatorPassword = secret('BANK_MERCHANT_OPERATOR_PASSWORD');
if (developerPassword === operatorPassword ||
    [demoPassword,firstGuestPassword,values.BANK_DEMO_PASSWORD,values.BANK_OTHER_PASSWORD].some(value =>
      value === developerPassword || value === operatorPassword))
  throw new Error('Assign distinct passwords to Bank portal demos.');
users.push(demoUser('developer-demo','35000000-0000-4000-8000-000000000001','Demo','Developer',
  developerPassword,['customer','developer']));
users.push(demoUser('merchant-operator','35000000-0000-4000-8000-000000000002','Merchant','Operator',
  operatorPassword,['customer','merchant-operator']));


const final = {
  ...base, realm: 'banking-lab',
  displayName: 'Bank Architecture Lab',
  roles: { client: { [api]: [...base.roles.client[api], ...[...all,...portalRoles].map(name => ({ name }))] } },
  clientScopeMappings: { [management]: [{ client: provisionerId, roles: ['manage-clients'] }], [api]: [
    { client: 'bank-web', roles: ['customer', ...portalRoles] },
    { client: 'bank-integration', roles: ['dashboard:read','accounts:read','accounts:write',
                                          'transfers:create','transfers:read','transfers:return'] },
    { client: 'bank-readonly', roles: ['accounts:read'] },
    ...merchants.map(([client,,roles]) => ({ client, roles })),
  ] },
  clients: [
    ...base.clients.map(client => ({
      ...client,
      fullScopeAllowed: false,
      ...(client.clientId === 'bank-web' ? {
        redirectUris: webRedirects, webOrigins,
        attributes: { ...client.attributes, 'post.logout.redirect.uris': webRedirects.join('##') },
      } : {}),
    })),
    provisioner,
    ...merchants.map(([clientId, secret]) => ({
      clientId, secret, enabled: true, protocol: 'openid-connect', clientAuthenticatorType: 'client-secret',
      publicClient: false, standardFlowEnabled: false, directAccessGrantsEnabled: false,
      implicitFlowEnabled: false, serviceAccountsEnabled: true, fullScopeAllowed: false,
      protocolMappers: [audience],
    })),
  ],
  users: [
    ...base.users.map(user => user.username === 'bank-demo' ? {...user,id:'33333333-3333-4333-8333-333333333333',clientRoles:{[api]:['customer','simulation-admin']}}
      : user.username === 'bank-other' ? {...user,id:'44444444-4444-4444-8444-444444444444'} : user),
    ...users,
    {username:'service-account-'+provisionerId,enabled:true,serviceAccountClientId:provisionerId,
      clientRoles:{[management]:['manage-clients']}},
    ...merchants.map(([clientId,,roles]) => ({
      username: 'service-account-' + clientId, enabled: true, serviceAccountClientId: clientId,
      clientRoles: { [api]: roles },
    })),
  ],
};
const target = process.argv[2] || '/realm/banking-lab-realm.json';
writeFileSync(target, JSON.stringify(final, null, 2), { mode: 0o644 });
