import assert from 'node:assert/strict';
import {test} from 'node:test';
import {forgetPaymentRoute,resolveBankRoute} from '../src/entry/route.ts';

const id='5bd3cff4-7a73-4010-9e09-7cf8e20103e1';
const url=(path:string)=>new URL(path,'https://bank.example');
const fake=()=>{
  const values=new Map<string,string>();
  const get=()=>({
    getItem:(key:string)=>values.get(key)??null,
    setItem:(key:string,value:string)=>{values.set(key,value);},
    removeItem:(key:string)=>{values.delete(key);},
  });
  return {values,get};
};

test('a valid checkout id survives both OIDC return forms, then is cleared',()=>{
  const {get,values}=fake();
  assert.deepEqual(resolveBankRoute(url('/approve-payment?id='+id),get),{kind:'payment',id});
  assert.equal(values.size,1);
  assert.deepEqual(resolveBankRoute(url('/approve-payment?code=fixture'),get),{kind:'payment',id});
  assert.deepEqual(resolveBankRoute(url('/approve-payment#code=fixture'),get),{kind:'payment',id});
  forgetPaymentRoute(get);
  assert.deepEqual(resolveBankRoute(url('/approve-payment'),get),{kind:'payment',id:null});
  assert.equal(values.size,0);
});

test('operator/dev and customer routes never consume a stale payment id without callback',()=>{
  const {get,values}=fake();
  resolveBankRoute(url('/approve-payment?id='+id),get);
  assert.deepEqual(resolveBankRoute(url('/developers/?code=fixture'),get),{kind:'developer'});
  assert.equal(values.size,0);
  resolveBankRoute(url('/approve-payment?id='+id),get);
  assert.deepEqual(resolveBankRoute(url('/admin/simulation/'),get),{kind:'simulation'});
  assert.equal(values.size,0);
  assert.deepEqual(resolveBankRoute(url('/'),get),{kind:'customer'});
});

test('invalid IDs are not saved and blocking storage does not crash the explicit route',()=>{
  const {get,values}=fake();
  assert.deepEqual(resolveBankRoute(url('/approve-payment?id=not-a-payment'),get),{kind:'payment',id:null});
  assert.equal(values.size,0);
  const blocked=()=>{throw Error('Storage disabled');};
  assert.deepEqual(resolveBankRoute(url('/approve-payment?id='+id),blocked),{kind:'payment',id});
  assert.deepEqual(resolveBankRoute(url('/approve-payment?code=fixture'),blocked),{kind:'payment',id:null});
  assert.doesNotThrow(()=>forgetPaymentRoute(blocked));
});
