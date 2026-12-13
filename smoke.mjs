import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const base=process.env.BANK_URL||'http://127.0.0.1:8080';
const pause=(n)=>new Promise(r=>setTimeout(r,n));
async function get(path){const r=await fetch(base+path);assert.equal(r.status,200);return r.json();}
async function until(getter,predicate,timeout=30000){
  const end=Date.now()+timeout;
  do{try{const data=await getter();if(predicate(data))return data;}catch{}await pause(250);}while(Date.now()<end);
  throw Error('Timed out waiting for expected state.');
}
async function submit(amount,mode,key=randomUUID()){
  const r=await fetch(base+'/api/transfers',{method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':key},
    body:JSON.stringify({amount,mode})});
  return [r.status,await r.json()];
}
const dashboard=()=>get('/api/dashboard');
const waitState=(id,state)=>until(()=>get('/api/transfers/'+id),p=>p.state===state);
const account=(d,id)=>d.accounts.find(x=>x.id===id);
await until(()=>get('/health'),x=>x.status==='ok',120000);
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
console.log('PASS: React entry, idempotency, settlement, return, late confirmation, rejection and competing debits.');
