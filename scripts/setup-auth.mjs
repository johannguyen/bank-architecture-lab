import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';

const envFile = new URL('../.env', import.meta.url);
let env = '';
try { env = readFileSync(envFile, 'utf8'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

const sqlNames = ['BANK_SQL_PASSWORD', 'BANK_APP_PASSWORD', 'RAIL_APP_PASSWORD', 'BANK_MERCHANT_CONTROL_DB_PASSWORD'];
const names = [
  ...sqlNames, 'BANK_KEYCLOAK_ADMIN_PASSWORD', 'LAB_DEMO_PASSWORD',
  'BANK_DEMO_PASSWORD', 'BANK_OTHER_PASSWORD', 'BANK_SERVICE_SECRET',
  'BANK_READER_SECRET', 'BOOKING_CHECKOUT_SECRET', 'WEBSHOP_CHECKOUT_SECRET',
  'BANK_DEVELOPER_PASSWORD', 'BANK_MERCHANT_OPERATOR_PASSWORD', 'BANK_MERCHANT_PROVISIONER_SECRET',
];
const existing = new Set(env.split(/\r?\n/).flatMap(line => {
  const match = line.match(/^([A-Z][A-Z_0-9]*)=(.+)$/);
  return match && match[2].trim() ? [match[1]] : [];
}));
const added = names.filter(name => !existing.has(name));
if (added.length) {
  env = env.split(/\r?\n/).filter(line => !added.some(name => line.startsWith(name + '='))).join('\n').trimEnd();
  const next = added.map(name =>
    name + '=' + (sqlNames.includes(name) ? 'Lab_1!' : '') + randomBytes(24).toString('base64url'));
  writeFileSync(envFile, (env ? env + '\n' : '') + next.join('\n') + '\n', { mode: 0o600 });
}
chmodSync(envFile, 0o600);
console.log('Bank lab settings are ready in the ignored local .env. Existing values were preserved.');
