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
  await page.getByRole('button',{name:'Simulation',exact:true}).click();
  await page.getByRole('button',{name:'Simulate rejection',exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Double-entry journal',exact:true}).count(),0);
  await page.getByRole('button',{name:'Overview',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Simulate rejection',exact:true}).count(),0);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Mobile layout overflows.');
  await page.getByRole('button',{name:'Activity',exact:true}).click();
  await page.getByRole('heading',{name:'Activity',exact:true}).waitFor();
  await page.getByRole('searchbox',{name:'Search transfers'}).fill('missing-reference');
  await page.getByText('No transfers match.').waitFor();
  await page.getByRole('button',{name:'New transfer',exact:true}).click();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  console.log('PASS: desktop/mobile bank dashboard, normal transfer review and submission, activity search, separate simulator and keyboard close.');
} finally {
  await browser.close();
}
