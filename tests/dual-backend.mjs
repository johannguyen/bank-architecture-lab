import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {humanSession,serviceSession,securedFetch} from './auth-session.mjs';

const compare=process.env.BANK_COMPARE_URL??'http://127.0.0.1:8081';
const dotnet=process.env.BANK_DOTNET_URL??'http://127.0.0.1:8082';
const rust=process.env.BANK_RUST_URL??'http://127.0.0.1:8083';
export async function runDualBackendChecks(session) {
const fetch=securedFetch(session.access);
const anonymous=securedFetch();
const idTokenFetch=securedFetch(session.id);
const otherFetch=securedFetch((await humanSession(rust,true)).access);
const serviceFetch=securedFetch(await serviceSession());
const readerFetch=securedFetch(await serviceSession(true));
const request=(origin,path,body,key,extra={})=>fetch(origin+path,{
  method: 'POST',
  headers:{ ...(body&&{'content-type':'application/json'}),...(key&&{'idempotency-key':key}),...extra},
  body: body ? JSON.stringify(body):undefined,
  signal: AbortSignal.timeout(12000),
});
async function read(origin,path,engine){
  const res=await fetch(origin+path,{signal:AbortSignal.timeout(6000)});
  assert.equal(res.status,200,path);
  if(engine) assert.equal(res.headers.get('x-bank-engine'),engine,path);
  return res.json();
}
async function waitFor(fn, timeout=60000){
  const end=Date.now()+timeout;
  do {
    try { const result=await fn(); if(result) return result; } catch {}
    await sleep(250);
  } while(Date.now()<end);
  throw new Error('Timed out waiting for expected bank state');
}
await Promise.all([
  waitFor(()=>read(dotnet,'/health/ready','dotnet')),
  waitFor(()=>read(rust,'/health/ready','rust')),
  waitFor(()=>read(compare,'/health/ready'))
]);
assert.match(await (await fetch(rust+'/')).text(), /Bank Architecture Lab/);
for (const origin of [rust, dotnet]) {
  assert.equal((await anonymous(origin+'/api/accounts')).status,401,'Missing token must fail');
  assert.equal((await idTokenFetch(origin+'/api/accounts')).status,401,'OIDC ID token must not authorize API');
  assert.equal((await otherFetch(origin+'/api/accounts/100000000001')).status,404,'Other user must not see seeded account');
  const second=await otherFetch(origin+'/api/dashboard');
  assert.equal(second.status,200);
  assert.deepEqual((await second.json()).accounts,[]);
  assert.equal((await readerFetch(origin+'/api/dashboard')).status,403,'Limited service must not access dashboard');
  assert.equal((await readerFetch(origin+'/api/accounts')).status,200,'Limited service can list only its accounts');
  assert.equal((await readerFetch(origin+'/api/accounts',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({name:'No',bank:'A',startingAmount:0})})).status,403);
  assert.equal((await serviceFetch(origin+'/api/accounts/100000000001')).status,404,'Service cannot access human wallet');
  const page=await read(origin,'/api/accounts?limit=1');
  assert.equal(page.accounts.length,1);
  assert.equal(page.nextCursor,page.accounts[0].accountNumber);
  assert.equal((await fetch(origin+'/api/accounts?limit=101')).status,400);
}
async function newAccount(origin,name,bank,startingAmount){
  const r=await request(origin,'/api/accounts',{name,bank,startingAmount});
  assert.equal(r.status,201);
  return r.json();
}
const source=await newAccount(rust,'Cross-backend source Å','A',30000);
const target=await newAccount(dotnet,'Cross-backend target','B',0);
const route={fromAccount:source.accountNumber,toAccount:target.accountNumber,mode:'normal'};
const key=randomUUID();
assert.equal((await read(dotnet,'/api/accounts/'+source.accountNumber)).name,source.name);

const path='/api/transfers';
const race=await Promise.all([dotnet,rust].map(origin=>request(origin,path,{...route,amount:1500},key)));
assert.deepEqual(race.map(r=>r.status),[202,202]);
const [a,b]=await Promise.all(race.map(r=>r.json()));
assert.equal(a.id,b.id);
assert.deepEqual([a.replayed,b.replayed].sort(),[false,true]);
assert.equal((await request(rust,path,{...route,amount:1501},key)).status,409);

const transferPath=path+'/'+a.id;
for(const origin of [rust,dotnet]){
  assert.equal((await otherFetch(origin+transferPath)).status,404,'Unrelated customer must not see transfer');
  assert.equal((await otherFetch(origin+transferPath+'/return',{method:'POST'})).status,403);
  assert.equal((await serviceFetch(origin+transferPath)).status,404);
  assert.equal((await otherFetch(origin+path,{
    method:'POST',headers:{'content-type':'application/json','idempotency-key':key},
    body:JSON.stringify({...route,amount:1500})
  })).status,409,'Other owner cannot use the reservation or replay key');
}
await waitFor(async ()=>(await read(rust,transferPath)).state==='Settled');
assert.equal((await read(compare,transferPath)).id,a.id);
const returns=await Promise.all([rust,dotnet].map(origin=>request(origin,transferPath+'/return')));
assert.deepEqual(returns.map(r=>r.status),[200,200]);
assert.equal((await read(dotnet,transferPath)).state,'Returned');
const ledger=await read(rust,'/api/admin/simulation');
assert.equal(ledger.journal.filter(x=>x.transferId===a.id).length,4);
assert.equal((await read(rust,'/api/accounts/'+source.accountNumber)).available,30000);
assert.equal((await read(rust,'/api/accounts/'+target.accountNumber)).available,0);

const lostKey=randomUUID(), lost={...route,amount:500};
assert.equal((await request(rust,path,lost,lostKey,{'x-lab-fault':'lose-reply'})).status,503);
const retry=await request(dotnet,path,lost,lostKey);
assert.equal(retry.status,202);
const transfer=await retry.json();
assert.equal(transfer.replayed,true);
await waitFor(async ()=>(await read(rust,path+'/'+transfer.id)).state==='Settled');
assert.equal((await read(rust,'/api/admin/simulation')).journal.filter(x=>x.transferId===transfer.id).length,2);

const competing=await Promise.all([rust,dotnet].map(origin=>request(origin,path,{...route,amount:20000},randomUUID())));
assert.deepEqual(competing.map(r=>r.status).sort(),[202,409]);
console.log('PASS: pinned backends, shared accounts, cross-engine idempotency, ledger, returns, response-loss recovery, and balance competition.');


// The same client-supplied UUID is independent for a human and service principal.
const createServiceWallet=async(bank,startingAmount)=>{
  const response=await serviceFetch(rust+'/api/accounts',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({name:'Integration wallet',bank,startingAmount}),
  });
  assert.equal(response.status,201);
  return (await response.json()).accountNumber;
};
const serviceSource=await createServiceWallet('A',1000), serviceTarget=await createServiceWallet('B',0);
const own=await serviceFetch(dotnet+path,{
  method:'POST',headers:{'content-type':'application/json','idempotency-key':key},
  body:JSON.stringify({fromAccount:serviceSource,toAccount:serviceTarget,amount:100,mode:'normal'})
});
assert.equal(own.status,202);
const serviceId=(await own.json()).id;
assert.notEqual(serviceId,a.id);
assert.equal((await fetch(rust+path+'/'+serviceId)).status,404);
await waitFor(async()=>{
  const result=await serviceFetch(rust+path+'/'+serviceId);
  return result.ok&&(await result.json()).state==='Settled';
});
console.log('PASS: authenticated Keycloak browser sessions and service credentials, scoped resources, client permissions and per-owner idempotency.');
}
