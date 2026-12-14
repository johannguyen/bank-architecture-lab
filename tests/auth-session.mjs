import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from '../frontend/node_modules/playwright/index.mjs';
import {user1Password} from '../auth/local-demo-password.mjs';

const keycloak=process.env.BANK_TEST_KC_URL??`http://127.0.0.1:${process.env.BANK_KEYCLOAK_PORT??process.env.LAB_KEYCLOAK_PORT??'8191'}`;
const realm='/realms/banking-lab';
function required(name){
  const value=process.env[name];
  if(!value) throw new Error('Load the Bank lab .env: missing '+name);
  return value;
}

async function waitForProvider(){
  const until=Date.now()+120000;
  do{
    try{
      const discovery=await fetch(keycloak+realm+'/.well-known/openid-configuration',{signal:AbortSignal.timeout(2000)});
      if(discovery.ok) return;
    } catch{}
    await sleep(500);
  }while(Date.now()<until);
  throw Error('Keycloak did not become ready.');
}

export async function humanSession(origin,other=false,demoUsername){
  await waitForProvider();
  const browser=await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {
    executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  }:{});
  try {
    const page=await browser.newPage();
    await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    await page.locator('#username').fill(demoUsername??(other?'bank-other':'bank-demo'));
    await page.locator('#password').fill(demoUsername==='user1' ? user1Password(process.env) : required(demoUsername?'LAB_DEMO_PASSWORD':other?'BANK_OTHER_PASSWORD':'BANK_DEMO_PASSWORD'));
    const token=page.waitForResponse(r=>r.url().endsWith(realm+'/protocol/openid-connect/token')&&r.request().method()==='POST');
    await page.locator('#kc-login').click();
    const response=await token;
    assert.equal(response.status(),200);
    const payload=await response.json();
    assert.match(payload.access_token,/^[\w-]+\.[\w-]+\.[\w-]+$/);
    await page.getByRole('heading',{name:'Bank transfer console'}).waitFor();
    return {access:payload.access_token,id:payload.id_token};
  } finally { await browser.close(); }
}

export async function serviceSession(readonly=false){
  await waitForProvider();
  const response=await fetch(keycloak+realm+'/protocol/openid-connect/token',{
    method:'POST',
    body:new URLSearchParams({
      grant_type:'client_credentials',
      client_id:readonly?'bank-readonly':'bank-integration',
      client_secret:required(readonly?'BANK_READER_SECRET':'BANK_SERVICE_SECRET'),
    }),
  });
  assert.equal(response.status,200);
  return (await response.json()).access_token;
}

export function securedFetch(token){
  return (url,options={})=>{
    const headers=new Headers(options.headers);
    if(token) headers.set('Authorization','Bearer '+token);
    return fetch(url,{...options,headers});
  };
}
