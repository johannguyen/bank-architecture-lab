import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium, type Page} from '../frontend/node_modules/playwright/index.mjs';

const origin=process.env.BANK_COMPARE_URL ?? 'http://localhost:8081';
const net=process.env.BANK_DOTNET_URL ?? 'http://localhost:8082';
const rust=process.env.BANK_RUST_URL ?? 'http://localhost:8083';
const issuer=process.env.BANK_TEST_ISSUER ?? 'http://localhost:8191/realms/banking-lab';
type Enrollment={id:string;clientId:string;name:string;status:string;credentialStatus:string;clientSecret?:string};
type Issued={clientId:string;clientSecret:string;apiUrl:string;tokenEndpoint:string;returnUrl:string;roles:string[]};
function take(key:string) {
  const value=process.env[key];
  assert(value,'Load Bank .env: '+key);
  return value;
}
async function login(page:Page,username:string,password:string) {
  await page.goto(origin+'/developers');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  const loaded=page.waitForResponse(r=>r.url()===issuer+'/protocol/openid-connect/token'&&r.request().method()==='POST');
  await page.locator('#kc-login').click();
  const response=await loaded;
  assert.equal(response.status(),200);
  const {access_token}=await response.json();
  await page.getByRole('heading',{name:'Developer portal'}).waitFor();
  await page.getByRole('navigation',{name:'Developer navigation'}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Bank home'}).getAttribute('href'),'/');
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);
  return access_token as string;
}
function request(base:string,path:string,token:string,body?:object) {
  return fetch(base+path,{
    method:body===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json','Idempotency-Key':randomUUID()})},
    body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12_000),
  });
}
async function read<T>(r:Response):Promise<T> {
  if (!r.ok) {
    const problem=await r.json().catch(()=>({})) as {error?:unknown;title?:unknown};
    const message = typeof problem.error==="string"?problem.error:typeof problem.title==="string"?problem.title:"";
    assert.fail(`Unexpected HTTP ${r.status} at ${new URL(r.url).pathname}${message ? ": "+message.slice(0,200) : ""}`);
  }
  return r.json();
}
function forbid(r:Response) {
  assert([401,403,404,409].includes(r.status),`Expected denial at ${new URL(r.url).pathname}, got ${r.status}`);
}
function machine(clientId:string,clientSecret:string) {
  return fetch(issuer+'/protocol/openid-connect/token',{
    method:'POST',body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,grant_type:'client_credentials'}),
    redirect:'error',signal:AbortSignal.timeout(12_000),
  });
}
const deadline=Date.now()+90_000;
for (;;) {
  try {
    const ready=await fetch(origin+'/api/developer/me',{signal:AbortSignal.timeout(2500)});
    if(ready.status===401) break;
  } catch {}
  if(Date.now()>deadline) throw Error('Bank developer control API did not become available.');
  await new Promise(resolve=>setTimeout(resolve,700));
}
const browser=await chromium.launch();
try {
  const developerPage=await browser.newPage({viewport:{width:393,height:852}});
  const reviewerPage=await browser.newPage({viewport:{width:1280,height:800}});
  const [developer,reviewer]=await Promise.all([
    login(developerPage,'developer-demo',take('BANK_DEVELOPER_PASSWORD')),
    login(reviewerPage,'merchant-operator',take('BANK_MERCHANT_OPERATOR_PASSWORD')),
  ]);
  const [dev,admin]=await Promise.all([developer,reviewer].map(t=>request(origin,'/api/developer/me',t).then(read<{developer:boolean;operator:boolean}>)));
  assert(dev.developer&&!dev.operator);
  assert(admin.operator&&!admin.developer);
  // This sandbox wallet is owned by developer-demo, not by the operator.
  const receivingAccount='299999999784';
  const clientId='portal-'+randomUUID().slice(0,8)+'-checkout';
  const returnUrl='https://portal-integration.example.invalid/payment-return';
  const foreign=await request(origin,'/api/developer/apps',developer,{
    name:'Wrong recipient test',clientId:'foreign-'+randomUUID().slice(0,8)+'-checkout',returnUrl,receivingAccount:'299999999988',
  });
  assert([400,403,404,409,422].includes(foreign.status),'A developer cannot enroll someone else’s receiving account.');
  await developerPage.setViewportSize({width:320,height:852});
  await developerPage.waitForFunction(()=>innerWidth===320&&document.documentElement.scrollWidth<=innerWidth);
  await developerPage.getByLabel('Application name').fill('Portal integration');
  await developerPage.getByLabel('Client ID').fill(clientId);
  await developerPage.getByLabel('Receiving account number').fill(receivingAccount);
  await developerPage.getByLabel('Exact return URL').fill(returnUrl);
  await developerPage.getByRole('button',{name:'Submit for review'}).click();
  await developerPage.getByText('Application submitted for review.').waitFor();
  const listing=await read<{apps:Enrollment[]}>(await request(origin,'/api/developer/apps',developer));
  const app=listing.apps.find(a=>a.clientId===clientId);
  assert(app && app.status==='Pending' && app.credentialStatus==='NotIssued');
  const appPath='/api/developer/apps/'+app.id;
  forbid(await request(origin,appPath+'/approve',developer,{}));
  forbid(await request(origin,appPath+'/credentials',developer,{action:'issue'}));
  assert((await request(origin,appPath+'/approve',reviewer,{})).ok);
  forbid(await request(origin,appPath+'/credentials',reviewer,{action:'issue'}));

  const response=await request(origin,appPath+'/credentials',developer,{action:'issue'});
  assert.match(response.headers.get('cache-control')??'',/no-store/i);
  const issued=await read<Issued>(response);
  assert.equal(issued.clientId,clientId);
  assert.equal(issued.returnUrl,returnUrl);
  assert.deepEqual([...issued.roles].sort(),['intents:create','intents:read','intents:refund']);
  forbid(await request(origin,appPath+'/credentials',developer,{action:'issue'}));
  const after=await read<{apps:Enrollment[]}>(await request(origin,'/api/developer/apps',developer));
  assert.equal(after.apps.find(a=>a.id===app.id)?.credentialStatus,'Active');
  assert(after.apps.every(a=>a.clientSecret===undefined),'Plaintext must not appear in list responses.');

  const first=await read<{access_token:string}>(await machine(clientId,issued.clientSecret));
  const intent=await read<{returnUrl:string;payee:string}>(await request(rust,'/api/payment-intents',first.access_token,{
    amount:250,currency:'EUR',bookingReference:randomUUID(),returnUrl,
  }));
  assert.equal(intent.returnUrl,returnUrl);
  assert(intent.payee,'Bank must supply the recipient label.');
  forbid(await request(net,'/api/accounts',first.access_token));

  const rotated=await read<Issued>(await request(origin,appPath+'/credentials',developer,{action:'rotate'}));
  assert.notEqual(rotated.clientSecret,issued.clientSecret);
  assert(!(await machine(clientId,issued.clientSecret)).ok,'Old client secret must stop issuing tokens.');
  const second=await read<{access_token:string}>(await machine(clientId,rotated.clientSecret));
  assert((await request(origin,appPath+'/credentials',developer,{action:'revoke'})).ok);
  assert(!(await machine(clientId,rotated.clientSecret)).ok,'Revoked client cannot obtain new access tokens.');
  forbid(await request(rust,'/api/payment-intents',second.access_token,{amount:300,currency:'EUR',bookingReference:randomUUID(),returnUrl}));
  const closed=await read<{apps:Enrollment[]}>(await request(origin,'/api/developer/apps',reviewer));
  assert.equal(closed.apps.find(a=>a.id===app.id)?.credentialStatus,'Revoked');
  console.log('PASS: real Bank developer portal, owner/reviewer separation, approval, one-time secret, dynamic OAuth checkout, rotation, and revocation.');
} finally { await browser.close(); }
