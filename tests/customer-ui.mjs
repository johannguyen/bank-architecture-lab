import assert from 'node:assert/strict';
import {chromium} from '../frontend/node_modules/playwright/index.mjs';

const origin=process.env.BANK_COMPARE_URL??'http://localhost:8081';
assert.equal(new URL(origin).hostname,'localhost','Run with the local Bank origin used by Keycloak.');
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto(origin);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.locator('#username').fill('bank-demo');
  await page.locator('#password').fill(process.env.BANK_DEMO_PASSWORD);
  await page.locator('#kc-login').click();
  await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
  await page.getByText('Available balance',{exact:true}).waitFor();
  assert.equal(await page.getByText('Create a test customer',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Simulate rejection',exact:true}).count(),0);
  await page.getByRole('button',{name:'New transfer',exact:true}).click();
  await page.getByRole('textbox',{name:'Recipient account number'}).fill('200000000001');
  await page.getByRole('textbox',{name:'Amount (EUR)'}).fill('1.00');
  let writes=0;
  page.on('request',req=>{
    if(req.method()==='POST'&&new URL(req.url()).pathname==='/api/transfers') writes++;
  });
  await page.getByRole('button',{name:'Review transfer',exact:true}).click();
  await page.getByRole('heading',{name:'Review transfer',exact:true}).waitFor();
  assert.equal(writes,0,'Reviewing a transfer must not submit it.');
  const submitted=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/transfers');
  await page.getByRole('button',{name:'Send transfer',exact:true}).click();
  assert.equal((await submitted).status(),202);
  await page.getByText(/Transfer queued/).waitFor();
  assert.equal(writes,1);
  assert.equal(await page.getByRole('heading',{name:'Double-entry journal',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Simulation',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Simulate rejection',exact:true}).count(),0);
  for(const width of [320,390]){
    await page.setViewportSize({width,height:844});
    await page.waitForFunction(
      width => innerWidth === width && document.documentElement.scrollWidth <= width,
      width, {timeout:3000},
    );
  }
  await page.getByRole('button',{name:'Activity',exact:true}).click();
  await page.getByRole('heading',{name:'Activity',exact:true}).waitFor();
  await page.getByRole('searchbox',{name:'Search transfers'}).fill('missing-reference');
  await page.getByText('No transfers match.').waitFor();
  await page.getByRole('button',{name:'New transfer',exact:true}).click();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  const admin=await browser.newPage();
  const simulation=origin+'/admin/simulation';
  await admin.goto(simulation);
  await admin.getByRole('button',{name:'Sign in',exact:true}).click();
  await admin.locator('#username').fill('bank-demo');
  await admin.locator('#password').fill(process.env.BANK_DEMO_PASSWORD);
  await admin.locator('#kc-login').click();
  await admin.getByRole('heading',{name:'Double-entry journal',exact:true}).waitFor();
  await admin.getByRole('button',{name:'Simulate rejection',exact:true}).waitFor();
  const customer=await browser.newPage();
  await customer.goto(simulation);
  await customer.getByRole('button',{name:'Sign in',exact:true}).click();
  await customer.locator('#username').fill('bank-other');
  await customer.locator('#password').fill(process.env.BANK_OTHER_PASSWORD);
  const credentials=customer.waitForResponse(r=>r.url().endsWith('/protocol/openid-connect/token')&&r.request().method()==='POST');
  await customer.locator('#kc-login').click();
  const bearer=(await (await credentials).json()).access_token;
  await customer.getByText('You don’t have access to this page.',{exact:true}).waitFor();
  assert.equal(await customer.getByRole('heading',{name:'Double-entry journal',exact:true}).count(),0);
  for(const endpoint of ['http://127.0.0.1:8082','http://127.0.0.1:8083']){
    const headers={authorization:'Bearer '+bearer};
    const denied=await fetch(endpoint+'/api/admin/simulation',{headers});
    assert.equal(denied.status,403);
    const dashboard=await fetch(endpoint+'/api/dashboard',{headers});
    assert.equal(dashboard.status,200);
    assert.equal('journal' in await dashboard.json(),false);
    assert.equal((await fetch(endpoint+'/api/accounts',{method:'POST',
      headers:{...headers,'content-type':'application/json'},
      body:JSON.stringify({name:'Not allowed',bank:'A',startingAmount:0})})).status,403);
    assert.equal((await fetch(endpoint+'/api/transfers',{method:'POST',
      headers:{...headers,'content-type':'application/json','idempotency-key':'8d776ba0-6e2b-4acd-820d-e2a0385fe414'},
      body:JSON.stringify({fromAccount:100000000001,toAccount:200000000001,amount:100,mode:'reject'})})).status,403);
  }
  console.log('PASS: desktop/mobile bank dashboard, normal transfer review and submission, activity search, separate simulator and keyboard close.');
} finally {
  await browser.close();
}
