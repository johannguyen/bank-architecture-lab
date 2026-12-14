import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {humanSession,securedFetch} from './auth-session.mjs';
const base=process.env.BANK_URL||'http://127.0.0.1:8082';
const session=await humanSession(base);
const fetch=securedFetch(session.access);
const pause=(n)=>new Promise(r=>setTimeout(r,n));
async function get(path){const r=await fetch(base+path);assert.equal(r.status,200);return r.json();}
async function until(getter,predicate,timeout=30000){
  const end=Date.now()+timeout;
  do{try{const data=await getter();if(predicate(data))return data;}catch{}await pause(250);}while(Date.now()<end);
  throw Error('Timed out waiting for expected state.');
}
async function submit(amount,mode,key=randomUUID(),extras={}){
  const r=await fetch(base+'/api/transfers',{method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':key,...(extras.loseReply?{'X-Lab-Fault':'lose-reply'}:{})},
    body:JSON.stringify({amount,mode,fromAccount:extras.from??100000000001,toAccount:extras.to??200000000001})});
  return [r.status,await r.json()];
}
const dashboard=()=>get('/api/admin/simulation');
const waitState=(id,state)=>until(()=>get('/api/transfers/'+id),p=>p.state===state);
const account=(d,id)=>d.accounts.find(x=>x.id===id);
await until(()=>get('/health/ready'),x=>x.status==='ok',120000);
assert.match(await (await fetch(base+'/')).text(), /Bank Architecture Lab/);
const initial=await dashboard();
assert.equal(account(initial,'alice').available,50000,'Run against a fresh demo database.');
const key=randomUUID();
const requests=await Promise.all([submit(10000,'normal',key),submit(10000,'normal',key)]);
assert.equal(requests[0][0],202);assert.equal(requests[1][0],202);
const id=requests[0][1].id;
assert.equal(id,requests[1][1].id);
assert.equal((await submit(10001,'normal',key))[0],409);
await waitState(id,'Settled');
let d=await dashboard();
assert.equal(account(d,'alice').available,40000);
assert.equal(account(d,'bob').available,30000);
assert.equal(d.journal.filter(x=>x.transferId===id).length,2);
assert.equal((await fetch(base+'/api/transfers/'+id+'/return',{method:'POST'})).status,200);
await waitState(id,'Returned');
assert.equal((await fetch(base+'/api/transfers/'+id+'/return',{method:'POST'})).status,200);
d=await dashboard();
assert.equal(account(d,'alice').available,50000);
assert.equal(account(d,'bob').available,20000);
assert.equal(d.journal.filter(x=>x.transferId===id).length,4);
const [lateCode,late]=await submit(10000,'late');
assert.equal(lateCode,202);
await waitState(late.id,'RestoredUnconfirmed');
assert.equal(account(await dashboard(),'alice').available,50000);
await waitState(late.id,'Settled');
d=await dashboard();
assert.equal(account(d,'alice').available,50000);
assert(d.journal.some(x=>x.transferId===late.id&&x.debit==='LateSettlementReview'));
const [rejectedCode,rejected]=await submit(10000,'reject');
assert.equal(rejectedCode,202);
await waitState(rejected.id,'Rejected');
assert.equal(account(await dashboard(),'alice').available,50000);
const competing=await Promise.all([submit(30000,'normal'),submit(30000,'normal')]);
assert.deepEqual(competing.map(x=>x[0]).sort(),[202,409]);
const newAccount=async (name,bank,startingAmount)=>{
  const response=await fetch(base+'/api/accounts',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({name,bank,startingAmount})});
  assert.equal(response.status,201);
  return response.json();
};
const charlie=await newAccount('Charlie Å','B',25000);
const dana=await newAccount('Dana','A',0);
assert.notEqual(charlie.accountNumber,dana.accountNumber);
assert.equal((await get('/api/accounts/'+charlie.accountNumber)).name,'Charlie Å');
const rc=randomUUID();
const route={from:charlie.accountNumber,to:dana.accountNumber};
assert.equal((await submit(5000,'normal',rc,{...route,loseReply:true}))[0],503);
const [retryCode,retry]=await submit(5000,'normal',rc,route);
assert.equal(retryCode,202);
assert.equal(retry.replayed,true);
await waitState(retry.id,'Settled');
assert.equal((await get('/api/accounts/'+charlie.accountNumber)).available,20000);
assert.equal((await get('/api/accounts/'+dana.accountNumber)).available,5000);
assert.equal((await dashboard()).journal.filter(x=>x.transferId===retry.id).length,2);
console.log('PASS: React entry, test account creation, reverse bank route, lost reply retry, idempotency, settlement, return, late confirmation, rejection and competing debits.');

const page = await get('/api/accounts?limit=1');
assert.equal(page.accounts.length,1);
assert.equal(page.nextCursor,page.accounts[0].accountNumber);
const next = await get('/api/accounts?limit=1&after='+page.nextCursor);
assert(next.accounts[0].accountNumber>page.nextCursor);
assert.equal((await fetch(base+'/api/accounts?limit=101')).status,400);

// Opposite-direction reservations and settlement must not deadlock or double-post.
const source = await newAccount('Concurrent source','A',30000);
const target = await newAccount('Concurrent target','B',30000);
const opposite = await Promise.all([
  submit(1000,'normal',randomUUID(),{from:source.accountNumber,to:target.accountNumber}),
  submit(500,'normal',randomUUID(),{from:target.accountNumber,to:source.accountNumber})
]);
assert.deepEqual(opposite.map(x=>x[0]),[202,202]);
await Promise.all(opposite.map(([,p])=>waitState(p.id,'Settled')));
assert.equal((await get('/api/accounts/'+source.accountNumber)).available,29500);
assert.equal((await get('/api/accounts/'+target.accountNumber)).available,30500);
for (const [,p] of opposite)
  assert.equal((await dashboard()).journal.filter(x=>x.transferId===p.id).length,2);
console.log('PASS: paging and exactly-once posting for opposite-direction transfers.');

if (!process.env.BANK_URL) await (await import('./dual-backend.mjs')).runDualBackendChecks(session);
