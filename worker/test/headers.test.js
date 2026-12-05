import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upstreamHeaders, clientHeaders } from '../src/headers.js';

const BASE = '1brink.me';

test('upstreamHeaders drops and maps', () => {
  const r = new Request('https://gx.1brink.me/x', { headers: {
    cookie: '__Secure-1b=t', host: 'gx.1brink.me', 'cf-connecting-ip': '1.2.3.4', 'cf-ray': 'z',
    'x-forwarded-for': '1.2.3.4', 'x-forwarded-proto': 'https', 'x-real-ip': '1.2.3.4', 'cdn-loop': 'cloudflare',
    origin: 'https://gx.1brink.me', referer: 'https://gx.1brink.me/page?q=1', accept: 'text/html',
  } });
  const h = upstreamHeaders(r, 'https://galaxy.click/x', BASE, 'sid=abc');
  assert.equal(h.get('cookie'), 'sid=abc');
  assert.equal(h.get('origin'), 'https://galaxy.click');
  assert.equal(h.get('referer'), 'https://galaxy.click/page?q=1');
  assert.equal(h.get('accept'), 'text/html');
  for (const n of ['host', 'cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'cdn-loop']) {
    assert.equal(h.has(n), false, n);
  }
});

test('upstreamHeaders with null cookie sends none', () => {
  const r = new Request('https://gx.1brink.me/', { headers: { cookie: '__Secure-1b=t' } });
  assert.equal(upstreamHeaders(r, 'https://galaxy.click/', BASE, null).has('cookie'), false);
});

test('clientHeaders', () => {
  const up = new Response('x', { headers: [
    ['location', 'https://galaxy.click/login'],
    ['content-security-policy', "default-src 'none'"],
    ['content-security-policy-report-only', "default-src 'none'"],
    ['x-frame-options', 'DENY'],
    ['strict-transport-security', 'max-age=1'],
    ['clear-site-data', '"cookies"'],
    ['set-cookie', 'a=1; Domain=galaxy.click; Path=/x; HttpOnly'],
    ['set-cookie', 'b=2; SameSite=None'],
    ['set-cookie', 'c=; Path=/'],
    ['content-type', 'text/html'],
  ] });
  const h = clientHeaders(up, BASE);
  assert.equal(h.get('location'), 'https://gx.1brink.me/login');
  for (const n of ['content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'strict-transport-security', 'clear-site-data']) {
    assert.equal(h.has(n), false, n);
  }
  assert.deepEqual(h.getSetCookie(), [
    '__Host-g_a=1; Path=/; Secure; HttpOnly',
    '__Host-g_b=2; Path=/; Secure; SameSite=None',
  ]);
  assert.equal(h.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(h.get('content-type'), 'text/html');
});

test('clientHeaders relative location unchanged; ACAO mapping', () => {
  let h = clientHeaders(new Response('', { headers: { location: '/next' } }), BASE);
  assert.equal(h.get('location'), '/next');
  h = clientHeaders(new Response('', { headers: { 'access-control-allow-origin': 'https://galaxy.click', 'access-control-allow-credentials': 'true' } }), BASE);
  assert.equal(h.get('access-control-allow-origin'), 'https://gx.1brink.me');
  assert.equal(h.get('access-control-allow-credentials'), 'true');
  h = clientHeaders(new Response('', { headers: { 'access-control-allow-origin': '*' } }), BASE);
  assert.equal(h.get('access-control-allow-origin'), '*');
});
