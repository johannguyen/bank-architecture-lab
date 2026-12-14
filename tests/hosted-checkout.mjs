import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from '../frontend/node_modules/playwright/index.mjs';
import {securedFetch,humanSession} from './auth-session.mjs';

const dotnet=process.env.BANK_DOTNET_URL??'http://127.0.0.1:8082';
const rust=process.env.BANK_RUST_URL??'http://127.0.0.1:8083';
const bank=process.env.BANK_COMPARE_URL??'http://localhost:8081';
const keycloak=process.env.BANK_TEST_KC_URL??`http://127.0.0.1:${process.env.LAB_KEYCLOAK_PORT??'8190'}`;
const secret=process.env.BOOKING_CHECKOUT_SECRET;
assert(secret,'Load BOOKING_CHECKOUT_SECRET from the split-realm identity environment.');
const clientToken=await fetch(keycloak+'/realms/banking-lab/protocol/openid-connect/token',{
  method:'POST',body:new URLSearchParams({grant_type:'client_credentials',
    client_id:'booking-checkout',client_secret:secret})});
assert.equal(clientToken.status,200);
const checkout=securedFetch((await clientToken.json()).access_token);
const post=(request,url,body,key)=>request(url,{method:'POST',
  headers:{'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:JSON.stringify(body)});
const base='/api/payment-intents';
const data={amount:250,currency:'EUR',bookingReference:randomUUID()};
const key=randomUUID();
const created=await post(checkout,dotnet+base,data,key);
assert.equal(created.status,201);
const intent=await created.json();
assert.equal(intent.payee,'Booking Architecture Lab');
assert.equal(intent.amount,250);
assert.equal(intent.status,'AwaitingApproval');
assert.equal((await post(checkout,rust+base,{...data,amount:251},key)).status,409);
const same=await post(checkout,rust+base,data,key);
assert.equal(same.status,200);
assert.equal((await same.json()).id,intent.id);
const path=base+'/'+intent.id;
assert.equal((await post(checkout,rust+path+'/authorize',{fromAccount:100000000001})).status,403);
assert.equal((await post(checkout,dotnet+'/api/transfers',{
  amount:250,mode:'normal',fromAccount:100000000001,toAccount:299999999988},randomUUID())).status,403);
assert.equal((await fetch(rust+path)).status,401);

const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  await page.goto(bank+'/approve-payment?id='+intent.id+'&returnTo=https://not-allowed.test/',
    {waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.locator('#username').fill('bank-demo');
  await page.locator('#password').fill(process.env.BANK_DEMO_PASSWORD);
  await page.locator('#kc-login').click();
  await page.getByText('Payee: Booking Architecture Lab').waitFor();
  assert.equal(await page.getByRole('link',{name:'Return to Booking'}).getAttribute('href'),
    'http://localhost:8090/payment-return');
  await page.getByRole('combobox',{name:'From account'}).selectOption('100000000001');
  await page.getByRole('button',{name:/Approve/}).click();
  await page.getByText('Payment complete',{exact:true}).waitFor({timeout:30000});
} finally { await browser.close(); }

const paid=await checkout(dotnet+path);
assert.equal(paid.status,200);
const row=await paid.json();
assert.equal(row.status,'Settled');
assert.equal(row.amount,250);
const payer=securedFetch((await humanSession(dotnet)).access);
const other=securedFetch((await humanSession(rust,true)).access);
assert.equal((await other(rust+path)).status,404);
const reapproved=await post(payer,rust+path+'/authorize',{fromAccount:100000000001});
assert.equal(reapproved.status,200);
assert.equal((await reapproved.json()).transferId,row.transferId);
assert.equal((await post(payer,dotnet+path+'/authorize',{fromAccount:200000000001})).status,409);
const rejectedIntent=await (await post(checkout,rust+base,{...data,bookingReference:randomUUID()},randomUUID())).json();
const rejected=await post(payer,dotnet+base+'/'+rejectedIntent.id+'/decline',{});
assert.equal(rejected.status,200);
assert.equal((await rejected.json()).status,'Rejected');
await sleep(100);
assert.equal((await (await checkout(rust+base+'/'+rejectedIntent.id)).json()).status,'Rejected');
console.log('PASS: real browser bank-hosted approval, scoped machine token, idempotency, exact payee and amount, one settlement, fixed return, and decline.');
