import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upstreamCookie, isCrossSiteSub, rewriteSetCookie } from '../src/cookies.js';

test('upstreamCookie keeps only prefixed cookies, renamed', () => {
  assert.equal(upstreamCookie('__Secure-1b=t; __Host-g_sid=abc; other=1', { stripAll: false }), 'sid=abc');
  assert.equal(upstreamCookie('__Secure-1b=t; __Host-g_sid=abc; other=1', { stripAll: true }), null);
});

test('upstreamCookie joins several, tolerates spaces, drops bad pairs', () => {
  assert.equal(upstreamCookie('__Host-g_a=1;   __Host-g_b=2;__Host-g_noeq; __Host-g_=x', { stripAll: false }), 'a=1; b=2');
  assert.equal(upstreamCookie('__Secure-1b=t; x=1', { stripAll: false }), null);
  assert.equal(upstreamCookie(null, { stripAll: false }), null);
  assert.equal(upstreamCookie('', { stripAll: false }), null);
});

function req(h) { return new Request('https://gx.1brink.me/', { headers: h }); }

test('isCrossSiteSub', () => {
  assert.equal(isCrossSiteSub(req({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors' })), true);
  assert.equal(isCrossSiteSub(req({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' })), true);
  assert.equal(isCrossSiteSub(req({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' })), false);
  assert.equal(isCrossSiteSub(req({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate' })), false);
  assert.equal(isCrossSiteSub(req({})), false);
});

test('rewriteSetCookie', () => {
  assert.equal(
    rewriteSetCookie('sid=abc; Domain=galaxy.click; Path=/api; HttpOnly; SameSite=Lax'),
    '__Host-g_sid=abc; Path=/; Secure; HttpOnly; SameSite=Lax');
  assert.equal(
    rewriteSetCookie('sid=abc; domain=x; PATH=/a; secure; Max-Age=5; Expires=Wed, 01 Jan 2031 00:00:00 GMT; SameSite=None'),
    '__Host-g_sid=abc; Path=/; Secure; Max-Age=5; Expires=Wed, 01 Jan 2031 00:00:00 GMT; SameSite=None');
  assert.equal(rewriteSetCookie('a=b=c'), '__Host-g_a=b=c; Path=/; Secure');
});

test('rewriteSetCookie rejects empty value or missing name', () => {
  assert.equal(rewriteSetCookie('sid=; Path=/'), null);
  assert.equal(rewriteSetCookie('=abc'), null);
  assert.equal(rewriteSetCookie('noequals'), null);
  assert.equal(rewriteSetCookie(''), null);
});
