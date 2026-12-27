import assert from 'node:assert/strict';
import test from 'node:test';
import {canApprove,merchantReturn} from '../src/hosted-payment/presentation.ts';

test('approval requires an account and a four-digit demo PIN only when requested', () => {
  assert.equal(canApprove('',true,'1234'),false);
  assert.equal(canApprove('299999999771',undefined,''),true);
  assert.equal(canApprove('299999999771',false,'not required'),true);
  assert.equal(canApprove('299999999771',true,'0000'),true);
  for (const pin of ['','123','12345','１２３４','12x4','1234 ']) {
    assert.equal(canApprove('299999999771',true,pin),false);
  }
});

test('return link accepts the exact Bank-supplied HTTPS or demo loopback URL', () => {
  for (const url of [
    'https://store.example/payment-return?mode=demo',
    'http://localhost:8090/payment-return',
    'http://127.0.0.1:8095/payment-return',
  ]) assert.equal(merchantReturn(url),url);
});

test('invalid return links leave the Bank fallback available', () => {
  for (const url of [
    undefined,'','/payment-return','https://store.example/payment-return#details',
    'https://user:password@store.example/payment-return',
    'http://store.example/payment-return',
  ]) assert.equal(merchantReturn(url),null);
});
