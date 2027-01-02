import assert from 'node:assert/strict';
import test from 'node:test';
import {user1Password} from '../auth/local-demo-password.mjs';

const env = {LAB_DEMO_PASSWORD:'shared-lab-demo-password'};
test('fresh loopback demo can sign in as user1 with user1', () => {
  assert.equal(user1Password(env),'user1');
  assert.equal(user1Password({...env,BANK_BIND_ADDRESS:'127.0.0.1',BANK_WEB_ORIGINS:'http://localhost:8081'}),'user1');
});
test('non-loopback deployment does not inherit the short demo password', () => {
  for (const override of [
    {BANK_BIND_ADDRESS:'0.0.0.0'}, {BANK_WEB_ORIGINS:'https://bank.example.invalid'},
    {BANK_PUBLIC_IDENTITY_URL:'https://identity.example.invalid'},
  ]) assert.equal(user1Password({...env,...override}),env.LAB_DEMO_PASSWORD);
});
test('explicit override must be strong enough for the demo config', () => {
  assert.equal(user1Password({...env,BANK_USER1_PASSWORD:'separate-user1-lab-password'}),'separate-user1-lab-password');
  assert.throws(() => user1Password({...env,BANK_USER1_PASSWORD:'short'}),/at least 20 characters/);
});
