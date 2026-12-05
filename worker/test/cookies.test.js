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
  const R = (h, method = 'GET') => new Request('https://gx.1brink.me/', { method, headers: h });
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors' })), true);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' })), true);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' })), false);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }, 'POST')), true);
  // iframe navigations behave like document navigations (galaxy sets frame-ancestors)
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Dest': 'iframe', Referer: 'https://h-a-1github-1io.1brink.me/' })), false);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Dest': 'iframe', Referer: 'https://notes.1brink.me/' })), false);
  // cloak tab: about:blank sends no Referer
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' })), false);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe' }, 'HEAD')), false);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Dest': 'iframe' }, 'POST')), true);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Dest': 'iframe', Referer: 'https://notes.1brink.me/' }, 'POST')), true);
  assert.equal(isCrossSiteSub(R({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' })), false);
  assert.equal(isCrossSiteSub(R({ Origin: 'https://h-x.1brink.me' })), true);
  assert.equal(isCrossSiteSub(R({ Origin: 'https://gx.1brink.me' })), false);
  assert.equal(isCrossSiteSub(R({})), false);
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

test('rewriteSetCookie keeps deletions, isolates names', () => {
  assert.equal(rewriteSetCookie('sid=; Max-Age=0'), '__Host-g_sid=; Path=/; Secure; Max-Age=0');
  assert.equal(rewriteSetCookie('a=1; Domain=1brink.me'), '__Host-g_a=1; Path=/; Secure');
  assert.equal(rewriteSetCookie('__Secure-1b=zzz'), '__Host-g___Secure-1b=zzz; Path=/; Secure');
  assert.equal(upstreamCookie('__Host-g_x=1; __host-g_y=2', { stripAll: false }), 'x=1');
});

test('rewriteSetCookie rejects missing name', () => {
  assert.equal(rewriteSetCookie('=abc'), null);
  assert.equal(rewriteSetCookie('noequals'), null);
  assert.equal(rewriteSetCookie(''), null);
});
