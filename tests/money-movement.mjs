import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {humanSession,securedFetch} from './auth-session.mjs';

const dotnet=process.env.BANK_DOTNET_URL??'http://127.0.0.1:8082';
const rust=process.env.BANK_RUST_URL??'http://127.0.0.1:8083';
const keycloak=process.env.BANK_TEST_KC_URL??`http://127.0.0.1:${process.env.BANK_KEYCLOAK_PORT??process.env.LAB_KEYCLOAK_PORT??'8191'}`;
assert(process.env.BOOKING_CHECKOUT_SECRET,'Load the generated Booking identity .env.');
const auth=await fetch(keycloak+'/realms/banking-lab/protocol/openid-connect/token',{
  method:'POST',body:new URLSearchParams({grant_type:'client_credentials',
    client_id:'booking-checkout',client_secret:process.env.BOOKING_CHECKOUT_SECRET})});
assert.equal(auth.status,200);
const checkout=securedFetch((await auth.json()).access_token);
const payer=securedFetch((await humanSession(dotnet,false,'user1')).access);
const host=securedFetch((await humanSession(rust,false,'host1')).access);
const merchant=securedFetch((await humanSession(dotnet,false,'bookingapp')).access);
const payerNumber=299999999771,hostNumber=299999999781,merchantNumber=299999999988;
const path='/api/payment-intents';
const post=(request,url,body,key=randomUUID())=>request(url,{method:'POST',
  headers:{'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body)});
async function poll(request,url,status){
  const limit=Date.now()+30000;
  do{
    const response=await request(url);
    if(response.ok){
      const payload=await response.json();
      if(payload.status===status) return payload;
      if(['Rejected','Returned','Expired'].includes(payload.status)&&status==='Settled')
        throw Error('Unexpected terminal status: '+payload.status);
    }
    await sleep(250);
  }while(Date.now()<limit);
  throw Error('Timed out waiting for '+status);
}
const account=async(request,number)=>{
  const response=await request(dotnet+'/api/accounts/'+number);
  assert.equal(response.status,200);
  return response.json();
};
const wallet0=await account(payer,payerNumber),host0=await account(host,hostNumber),merchant0=await account(merchant,merchantNumber);
assert(wallet0.posted>=0&&host0.posted>=0&&merchant0.posted>=0);
assert.equal((await post(merchant,dotnet+'/api/transfers',{
  fromAccount:merchantNumber,toAccount:payerNumber,amount:50,mode:'normal'})).status,409,'Merchant normal debit must be blocked.');

async function intend(amount){
  const created=await post(checkout,dotnet+path,{amount,currency:'EUR',bookingReference:randomUUID()});
  assert.equal(created.status,201);
  return path+'/'+(await created.json()).id;
}
async function approve(intent,pinChecks=false){
  if(pinChecks){
    const details=await payer(rust+intent);
    assert.equal((await details.json()).requiresPin,true);
    assert.equal((await post(payer,rust+intent+'/authorize',{fromAccount:payerNumber})).status,403);
    assert.equal((await post(payer,dotnet+intent+'/authorize',{fromAccount:payerNumber,pin:'9999'})).status,403);
    assert.equal((await checkout(rust+intent).then(r=>r.json())).status,'AwaitingApproval');
  }
  assert.equal((await post(payer,rust+intent+'/authorize',{fromAccount:payerNumber,pin:'1111'})).status,200);
  return poll(checkout,dotnet+intent,'Settled');
}

const refundIntent=await intend(250);
assert.equal((await post(checkout,rust+refundIntent+'/refund',{})).status,409);
const paid=await approve(refundIntent,true);
assert.equal((await post(payer,dotnet+'/api/transfers/'+paid.transferId+'/return',{})).status,409,'No direct reversal of hosted transfers.');
assert.equal((await post(payer,rust+refundIntent+'/refund',{})).status,403);
const refundKey=randomUUID();
const refunds=await Promise.all([dotnet,rust].map(origin=>post(checkout,origin+refundIntent+'/refund',{},refundKey)));
assert.deepEqual(refunds.map(r=>r.status).sort(),[200,202]);
const [r1,r2]=await Promise.all(refunds.map(r=>r.json()));
assert.equal(r1.id,r2.id);
assert.equal(r1.transferId,r2.transferId);
assert.equal(r1.amount,250);
assert.equal(r1.kind,'Refund');
assert.equal((await post(checkout,rust+refundIntent+'/payout',{hostAccount:hostNumber})).status,409);
assert.equal((await poll(checkout,rust+refundIntent+'/disposition','Settled')).id,r1.id);
assert.equal((await account(payer,payerNumber)).posted,wallet0.posted);
assert.equal((await account(merchant,merchantNumber)).posted,merchant0.posted);
assert.equal((await checkout(rust+refundIntent).then(r=>r.json())).status,'Settled','Original payment is separate.');

const payoutIntent=await intend(200);
await approve(payoutIntent);
assert.equal((await post(checkout,rust+payoutIntent+'/refund',{},refundKey)).status,409,'Request key cannot move another payment.');
assert.equal((await post(checkout,rust+payoutIntent+'/payout',{hostAccount:payerNumber})).status,409);
const payoutKey=randomUUID();
const accepted=await post(checkout,dotnet+payoutIntent+'/payout',{hostAccount:hostNumber},payoutKey);
assert.equal(accepted.status,202);
const p=await accepted.json();
assert.equal(p.kind,'Payout');
assert.equal(p.amount,200);
assert.equal((await post(checkout,rust+payoutIntent+'/payout',{hostAccount:299999999782},payoutKey)).status,409);
const replay=await post(checkout,rust+payoutIntent+'/payout',{hostAccount:hostNumber});
assert.equal(replay.status,200);
assert.equal((await replay.json()).transferId,p.transferId);
assert.equal((await poll(checkout,rust+payoutIntent+'/disposition','Settled')).id,p.id);
assert.equal((await account(host,hostNumber)).posted,host0.posted+200);
assert.equal((await account(merchant,merchantNumber)).posted,merchant0.posted);

const raceIntent=await intend(100);
await approve(raceIntent);
const race=await Promise.all([post(checkout,rust+raceIntent+'/refund',{}),
  post(checkout,dotnet+raceIntent+'/payout',{hostAccount:hostNumber})]);
assert.deepEqual(race.map(r=>r.status).sort(),[202,409]);
const result=await poll(checkout,rust+raceIntent+'/disposition','Settled');
assert(['Refund','Payout'].includes(result.kind));
console.log('PASS: demo PIN and account isolation, refund to original payer, known host payout, idempotency, ledger balances and cross-runtime one-winner disposition.');
