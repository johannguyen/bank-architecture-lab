import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { humanSession, securedFetch } from './auth-session.mjs';

type Account = { accountNumber: number; posted: number; reserved: number; available: number };
type Transfer = { id: string; state: string; replayed?: boolean };
type Intent = { id: string; status: string; transferId: string };
type Request = ReturnType<typeof securedFetch>;

const env = process.env;
const endpoints = [
  env.BANK_DOTNET_URL ?? 'http://127.0.0.1:8082',
  env.BANK_RUST_URL ?? 'http://127.0.0.1:8083',
];
const identity = env.BANK_TEST_KC_URL ?? 'http://127.0.0.1:' + (env.BANK_KEYCLOAK_PORT ?? '8191');
assert([...endpoints, identity].every(url => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)),
  'This benchmark is only for a disposable local lab.');
const count = Number(env.LEDGER_TEST_TRANSFERS ?? 24);
const concurrency = Number(env.LEDGER_TEST_CONCURRENCY ?? 8);
assert(Number.isInteger(count) && count >= 3 && count <= 1000, 'LEDGER_TEST_TRANSFERS must be 3–1000.');
assert(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 64,
  'LEDGER_TEST_CONCURRENCY must be 1–64.');
const at = (index: number) => endpoints[index % endpoints.length];
const amount = 100;
const opening = 10000;
const runTag = randomUUID().slice(0, 8);

async function json<T>(response: Response, expected: number): Promise<T> {
  assert.equal(response.status, expected, `${response.url}: expected HTTP ${expected}`);
  return await response.json() as T;
}

function post(request: Request, url: string, value: object, key = randomUUID()) {
  return request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(value),
    signal: AbortSignal.timeout(15000),
  });
}

async function pool<T>(size: number, run: (index: number) => Promise<T>): Promise<T[]> {
  const values: T[] = [];
  let cursor = 0;
  let failure: unknown;
  const workers = Array.from({ length: Math.min(concurrency, size) }, async () => {
    while (failure === undefined) {
      const index = cursor++;
      if (index >= size) return;
      try { values[index] = await run(index); }
      catch (error) { failure = error ?? new Error('Worker failed'); }
    }
  });
  await Promise.all(workers);
  if (failure !== undefined) throw failure;
  return values;
}

async function settled<T>(size: number, read: (index: number) => Promise<T>, state: (item: T) => string) {
  const pending = new Set(Array.from({ length: size }, (_, i) => i));
  const result: T[] = [];
  const until = Date.now() + 120000;
  do {
    const indices = [...pending];
    await pool(indices.length, async i => {
      const key = indices[i];
      const item = await read(key);
      const status = state(item);
      if (status === 'Settled') {
        result[key] = item;
        pending.delete(key);
      } else {
        assert(!['Rejected', 'Returned', 'Expired', 'Declined', 'RestoredUnconfirmed'].includes(status),
          `Transfer ${key}: unexpected state ${status}`);
      }
    });
    if (pending.size) await sleep(250);
  } while (pending.size && Date.now() < until);
  assert.equal(pending.size, 0, 'Some transfers did not settle.');
  return result;
}

const account = async (request: Request, number: number, origin = at(0)) =>
  json<Account>(await request(`${origin}/api/accounts/${number}`, { signal: AbortSignal.timeout(15000) }), 200);
const customer = securedFetch((await humanSession(at(0))).access);
const merchantWallet = securedFetch((await humanSession(at(0), false, 'bookingapp')).access);
const payers = [];
for (let i = 0; i < 3; i++) {
  payers.push({
    request: securedFetch((await humanSession(at(i), false, `user${i + 1}`)).access),
    number: 299999999771 + i,
    pin: String(i + 1).repeat(4),
  });
}
assert(env.BOOKING_CHECKOUT_SECRET, 'Load the Bank demo environment before running this test.');
const token = await json<{ access_token: string }>(await fetch(
  identity + '/realms/banking-lab/protocol/openid-connect/token', {
    method: 'POST', signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'booking-checkout',
      client_secret: env.BOOKING_CHECKOUT_SECRET }),
  }), 200);
const checkout = securedFetch(token.access_token);

async function admit<T>(label: string, make: (index: number) => Promise<T>) {
  const start = performance.now();
  const durations: number[] = [];
  const results = await pool(count, async i => {
    const time = performance.now();
    const result = await make(i);
    durations.push(performance.now() - time);
    return result;
  });
  durations.sort((a, b) => a - b);
  const p = (n: number) => Math.round(durations[Math.ceil(count * n) - 1]);
  console.log(`${label}: ${count} accepted, ${Math.round(count * 1000 / (performance.now() - start))}/s admission, p50=${p(.5)}ms p95=${p(.95)}ms p99=${p(.99)}ms`);
  return results;
}

const accounts = await pool(count * 2, async i =>
  json<Account>(await post(customer, at(i) + '/api/accounts', {
    name: `Ledger ${runTag} ${i}`, bank: i % 2 ? 'B' : 'A', startingAmount: i % 2 ? 0 : opening,
  }), 201));
const keys = Array.from({ length: count }, () => randomUUID());
const payload = (i: number) => ({
  fromAccount: accounts[i * 2].accountNumber, toAccount: accounts[i * 2 + 1].accountNumber,
  amount, mode: 'normal',
});
const independent = await admit('Independent transfers', async i =>
  json<Transfer>(await post(customer, at(i) + '/api/transfers', payload(i), keys[i]), 202));
assert.equal(new Set(independent.map(t => t.id)).size, count);
const retry = await json<Transfer>(await post(customer, at(1) + '/api/transfers', payload(0), keys[0]), 202);
assert.equal(retry.id, independent[0].id);
assert.equal(retry.replayed, true);
await settled(count, async i => json<Transfer>(await customer(at(i + 1) + '/api/transfers/' + independent[i].id,
  { signal: AbortSignal.timeout(15000) }), 200), t => t.state);
await pool(count, async i => {
  const [sender, recipient] = await Promise.all([
    account(customer, payload(i).fromAccount, at(i)), account(customer, payload(i).toAccount, at(i + 1)),
  ]);
  assert.equal(sender.posted, opening - amount);
  assert.equal(sender.reserved, 0);
  assert.equal(recipient.posted, amount);
});

const merchantNumber = 299999999988;
const merchantBefore = await account(merchantWallet, merchantNumber);
const payerBefore = await Promise.all(payers.map(payer => account(payer.request, payer.number)));
const intents = await pool(count, async i =>
  json<Intent>(await post(checkout, at(i) + '/api/payment-intents', {
    amount, currency: 'EUR', bookingReference: 'ledger-' + runTag + '-' + i,
  }), 201));
await admit('Hosted payments to one merchant', async i => {
  const payer = payers[i % payers.length];
  const response = await post(payer.request, at(i + 1) + '/api/payment-intents/' + intents[i].id + '/authorize',
    { fromAccount: payer.number, pin: payer.pin });
  assert.equal(response.status, 200);
  await response.text();
});
const paid = await settled(count, async i => json<Intent>(await checkout(
  at(i) + '/api/payment-intents/' + intents[i].id, { signal: AbortSignal.timeout(15000) }), 200), i => i.status);
assert(paid.every(i => i.transferId), 'Each settled intent must have a transfer.');
assert.equal(new Set(paid.map(i => i.transferId)).size, count);
const payerAfter = await Promise.all(payers.map(payer => account(payer.request, payer.number)));
for (let i = 0; i < payers.length; i++) {
  assert.equal(payerAfter[i].posted, payerBefore[i].posted - Math.ceil((count - i) / payers.length) * amount);
  assert.equal(payerAfter[i].reserved, payerBefore[i].reserved);
}
assert.equal((await account(merchantWallet, merchantNumber, at(1))).posted, merchantBefore.posted + count * amount);
console.log('PASS: both runtimes, distinct transfers, cross-engine replay, settlement, released holds and exact payer/payee balances.');
