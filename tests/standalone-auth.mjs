import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';

const bankBase = process.env.BANK_COMPARE_URL ?? 'http://localhost:8081';
const issuer = process.env.BANK_TEST_ISSUER ?? `http://localhost:${process.env.BANK_KEYCLOAK_PORT ?? '8191'}/realms/banking-lab`;
const endpoints = [process.env.BANK_DOTNET_URL ?? 'http://localhost:8082', process.env.BANK_RUST_URL ?? 'http://localhost:8083'];
const discoveryUrl = issuer + '/.well-known/openid-configuration';
const send = (url, opts = {}) => fetch(url, {redirect:'error', signal:AbortSignal.timeout(8_000), ...opts});

async function waitReady(url) {
  const end = Date.now() + 180_000;
  do {
    try {
      const result = await send(url, {signal:AbortSignal.timeout(2_000)});
      if (result.ok) return result.json();
    } catch {}
    await sleep(500);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for standalone Bank readiness.');
}
function env(name) {
  const value = process.env[name];
  assert(value, 'Load Bank .env via --env-file before running: ' + name);
  return value;
}
const discovery = await waitReady(discoveryUrl);
assert.equal(discovery.issuer, issuer);
assert.equal(discovery.token_endpoint, issuer + '/protocol/openid-connect/token');
await Promise.all([bankBase, ...endpoints].map(url => waitReady(url+'/health/ready')));
async function token(client, secret) {
  return send(discovery.token_endpoint, {
    method:'POST',
    body:new URLSearchParams({grant_type:'client_credentials',client_id:client,client_secret:secret}),
  });
}
async function actor(client, secret, roles) {
  const response = await token(client, secret);
  assert.equal(response.status, 200);
  const {access_token: access} = await response.json();
  const claims = JSON.parse(Buffer.from(access.split('.')[1], 'base64url'));
  assert.equal(claims.iss, issuer);
  assert.equal(claims.azp, client);
  assert([claims.aud].flat().includes('bank-api'));
  assert.deepEqual(claims.resource_access['bank-api'].roles.toSorted(), roles.toSorted());
  return access;
}
const [booking, webshop, readonly] = await Promise.all([
  actor('booking-checkout',env('BOOKING_CHECKOUT_SECRET'),['intents:create','intents:read','intents:refund','intents:payout']),
  actor('webshop-checkout',env('WEBSHOP_CHECKOUT_SECRET'),['intents:create','intents:read','intents:refund']),
  actor('bank-readonly',env('BANK_READER_SECRET'),['accounts:read']),
]);
assert((await token('webshop-checkout',env('BOOKING_CHECKOUT_SECRET'))).status >= 400,
  'a different merchant secret cannot authenticate as Webshop');
const path = '/api/payment-intents';
const headers = access => ({authorization:'Bearer '+access});
const absent = path+'/'+randomUUID();
for (const base of endpoints) {
  assert.equal((await send(base+absent)).status,401,'private intent requires OAuth');
  assert.equal((await send(base+absent,{headers:headers(readonly)})).status,403,'read-only Bank client has no intent scope');
  assert.equal((await send(base+absent,{headers:headers(webshop)})).status,404,'Webshop access token is recognized');
  assert.equal((await send(base+absent,{headers:headers(booking)})).status,404,'Booking access token is recognized');
}
console.log('PASS: standalone issuer, separate merchant service credentials and scope isolation, dual API access.');
