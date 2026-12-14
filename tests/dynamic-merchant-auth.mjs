import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Mint a fresh Keycloak service account in the lab realm; do not add it to Compose's allowlist.
// For negative tests, omit SQL registration and deliberately grant legacy/portal roles too.
const client = process.env.BANK_TEST_DYNAMIC_CLIENT_ID;
const secret = process.env.BANK_TEST_DYNAMIC_CLIENT_SECRET;
assert(client && secret,'Supply credentials for a freshly minted lab service account.');
const issuer = process.env.BANK_TEST_ISSUER ?? 'http://localhost:8191/realms/banking-lab';
const fetchSafe = (url, opts = {}) => fetch(url,{signal:AbortSignal.timeout(8000),redirect:'error',...opts});
const response = await fetchSafe(issuer+'/protocol/openid-connect/token',{
  method:'POST',body:new URLSearchParams({grant_type:'client_credentials',client_id:client,client_secret:secret}),
});
assert.equal(response.status,200);
const {access_token:access} = await response.json();
const claims = JSON.parse(Buffer.from(access.split('.')[1],'base64url'));
assert.equal(claims.iss,issuer);
assert.equal(claims.azp,client);
assert.equal(claims.preferred_username,'service-account-'+client);
assert(!Object.hasOwn(claims,'sid') && !Object.hasOwn(claims,'session_state'));
assert([claims.aud].flat().includes('bank-api'));
assert(claims.resource_access['bank-api'].roles.includes('intents:read'));
const intent = '/api/payment-intents/'+randomUUID();
const headers = {authorization:'Bearer '+access,'content-type':'application/json'};
const registered = process.env.BANK_TEST_DYNAMIC_MERCHANT_REGISTERED === 'true';
for (const base of [
  process.env.BANK_DOTNET_URL ?? 'http://localhost:8082',
  process.env.BANK_RUST_URL ?? 'http://localhost:8083',
]) {
  assert.equal((await fetchSafe(base+intent,{headers})).status,registered ? 404 : 403);
  assert.equal((await fetchSafe(base+'/api/accounts',{headers})).status,403);
  assert.equal((await fetchSafe(base+'/api/transfers',{method:'POST',headers,body:'{}'})).status,403);
  assert.equal((await fetchSafe(base+intent+'/authorize',{
    method:'POST',headers,body:'{"fromAccount":299999999771,"pin":"1111"}',
  })).status,403);
}
console.log('PASS: both APIs accept dynamic machine identity only for registered hosted checkout, never legacy or human endpoints.');
