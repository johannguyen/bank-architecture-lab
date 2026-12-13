import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const bank=process.env.BANK_INTERNAL_URL??'http://bank:8080';
const rail=process.env.RAIL_INTERNAL_URL??'http://rail:8080';
const id=randomUUID();
const path='/instructions/'+id;
const payload={amount:100,mode:'normal',fromBank:'A',toBank:'B'};
const send=(order)=>fetch(rail+path,{method:'POST',
  headers:{'content-type':'application/json'},body:JSON.stringify(order)});

assert.equal((await fetch(bank+path)).status,404,'Bank must not expose rail controllers.');
assert.equal((await fetch(rail+'/api/dashboard')).status,404,'Rail must not expose bank controllers.');
assert.equal((await fetch(rail+'/health/ready')).status,200);
assert.equal((await send({...payload,amount:0})).status,400);
const results=await Promise.all([send(payload),send(payload)]);
assert.deepEqual(results.map(r=>r.status),[200,200]);
const reports=await Promise.all(results.map(r=>r.json()));
assert.deepEqual(reports[0],reports[1]);
assert.equal(reports[0].state,'Settled');
assert.equal((await send({...payload,amount:101})).status,409);
const returns=await Promise.all([1,2].map(()=>fetch(rail+path+'/return',{method:'POST'})));
assert.deepEqual(returns.map(r=>r.status),[200,200]);
for (const response of returns) assert.equal((await response.json()).state,'Returned');
const settled=await fetch(rail+path);
assert.equal((await settled.json()).state,'Returned');
console.log('PASS: role isolation, rail validation, concurrent reference replay, conflict, and idempotent return.');
