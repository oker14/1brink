import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  signToken, verifyToken, readGateCookie, readGateCookies, checkCode, handleGate, gatePage, requireGate,
} from '../src/gate.js';

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function memoryKV() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    has(k) { return m.has(k); },
  };
}
async function makeEnv(extra = {}) {
  return { GATE_KEY: 'k'.repeat(44), CODES: JSON.stringify({ sam: await sha256hex('pear-42') }), KV: memoryKV(), ...extra };
}
const NOW = 1_800_000_000_000;
const DAY = 86400_000;

function login(code, next, ip = '1.2.3.4') {
  const body = new URLSearchParams({ code });
  if (next !== undefined) body.set('next', next);
  return new Request('https://notes.1brink.me/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': ip },
    body,
  });
}

test('sign then verify returns name', async () => {
  const env = await makeEnv();
  const t = await signToken('sam', NOW, env.GATE_KEY);
  assert.match(t, /^sam\.\d+\.[A-Za-z0-9_-]+$/);
  assert.equal(await verifyToken(t, env, NOW + 1000), 'sam');
});

test('tampered signature, name, or timestamp is rejected', async () => {
  const env = await makeEnv();
  const t = await signToken('sam', NOW, env.GATE_KEY);
  const [n, i, s] = t.split('.');
  const flipped = s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
  assert.equal(await verifyToken(`${n}.${i}.${flipped}`, env, NOW), null);
  assert.equal(await verifyToken(`${n}.${Number(i) + 1}.${s}`, env, NOW), null);
  assert.equal(await verifyToken(`bob.${i}.${s}`, env, NOW), null);
  assert.equal(await verifyToken(null, env, NOW), null);
  assert.equal(await verifyToken('garbage', env, NOW), null);
  assert.equal(await verifyToken('', env, NOW), null);
});

test('token wrong key rejected', async () => {
  const env = await makeEnv();
  const t = await signToken('sam', NOW, 'x'.repeat(44));
  assert.equal(await verifyToken(t, env, NOW), null);
});

test('expiry and future timestamps', async () => {
  const env = await makeEnv();
  const t = await signToken('sam', NOW, env.GATE_KEY);
  assert.equal(await verifyToken(t, env, NOW + 89 * DAY), 'sam');
  assert.equal(await verifyToken(t, env, NOW + 91 * DAY), null);
  assert.equal(await verifyToken(t, env, NOW - 10 * 60_000), null);
  assert.equal(await verifyToken(t, env, NOW - 60_000), 'sam');
});

test('revoked name is rejected; bad CODES JSON never throws', async () => {
  const env = await makeEnv();
  const t = await signToken('sam', NOW, env.GATE_KEY);
  assert.equal(await verifyToken(t, { ...env, CODES: '{}' }, NOW), null);
  assert.equal(await verifyToken(t, { ...env, CODES: 'not json' }, NOW), null);
  assert.equal(await checkCode('pear-42', { ...env, CODES: 'not json' }), null);
});

test('checkCode', async () => {
  const env = await makeEnv();
  assert.equal(await checkCode('pear-42', env), 'sam');
  assert.equal(await checkCode('nope', env), null);
  assert.equal(await checkCode('', env), null);
});

test('checkCode ignores entries with bad names or non-string hashes', async () => {
  const h = await sha256hex('x');
  const env = await makeEnv({ CODES: JSON.stringify({ 'Bad.Name': h, ok: 5 }) });
  assert.equal(await checkCode('x', env), null);
});

test('readGateCookie', () => {
  const r = new Request('https://x.1brink.me/', { headers: { cookie: 'a=1; __Secure-1b=tok.1.sig; b=2' } });
  assert.equal(readGateCookie(r), 'tok.1.sig');
  assert.equal(readGateCookie(new Request('https://x.1brink.me/')), null);
});

test('POST /login success sets cookie and redirects', async () => {
  const env = await makeEnv();
  const res = await handleGate(login('pear-42'), env, NOW);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/');
  const c = res.headers.get('set-cookie');
  for (const part of ['__Secure-1b=', 'Domain=1brink.me', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=7776000']) {
    assert.ok(c.includes(part), part);
  }
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  const tok = c.split(';')[0].split('=').slice(1).join('=');
  assert.equal(await verifyToken(tok, env, NOW), 'sam');
});

test('next param allow-list', async () => {
  const env = await makeEnv();
  const cases = [
    ['https://evil.com/', '/'],
    ['https://1brink.me/', '/'],
    ['https://notes.1brink.me.evil.com/', '/'],
    ['https://evil.com/.1brink.me', '/'],
    ['https://evil.com@gx.1brink.me.evil.com/', '/'],
    ['http://gx.1brink.me/', '/'],
    ['javascript:alert(1)', '/'],
    ['//gx.1brink.me/', '/'],
    ['not a url', '/'],
    ['https://gx.1brink.me/play/1', 'https://gx.1brink.me/play/1'],
  ];
  for (const [next, want] of cases) {
    const res = await handleGate(login('pear-42', next), env, NOW);
    assert.equal(res.status, 303, next);
    assert.equal(res.headers.get('location'), want, next);
  }
});

test('wrong code shows generic error and no cookie', async () => {
  const env = await makeEnv();
  const res = await handleGate(login('bad'), env, NOW);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.match(await res.text(), /Wrong code/);
});

test('10 wrong posts then right one -> 429; other IPs unaffected', async () => {
  const env = await makeEnv();
  for (let i = 0; i < 10; i++) await handleGate(login('bad' + i), env, NOW);
  const res = await handleGate(login('pear-42'), env, NOW);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('set-cookie'), null);
  const other = await handleGate(login('pear-42', undefined, '9.9.9.9'), env, NOW);
  assert.equal(other.status, 303);
});

test('next is HTML-escaped in the page', async () => {
  const env = await makeEnv();
  const res = await handleGate(
    new Request('https://notes.1brink.me/?next=' + encodeURIComponent('https://gx.1brink.me/"><script>x</script>')), env, NOW);
  const html = await res.text();
  assert.ok(!html.includes('"><script>x'));
  assert.ok(html.includes('&quot;&gt;&lt;script&gt;'));
});

test('failed login re-shows page with escaped next', async () => {
  const env = await makeEnv();
  const res = await handleGate(login('bad', 'https://gx.1brink.me/"onfocus="x'), env, NOW);
  const html = await res.text();
  assert.ok(!html.includes('"onfocus="x'));
});

test('gate page: no forbidden words, headers', async () => {
  const res = gatePage({ authed: false });
  const html = await res.text();
  assert.doesNotMatch(html, /galaxy|game|proxy|unblock/i);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-src https:\/\/\*\.1brink\.me/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /base-uri 'none'/);
});

test('error text is escaped', async () => {
  const html = await gatePage({ authed: false, error: '<b>x</b>' }).text();
  assert.ok(!html.includes('<b>x</b>'));
});

test('GET / with valid cookie shows launcher', async () => {
  const env = await makeEnv();
  const t = await signToken('sam', NOW, env.GATE_KEY);
  const res = await handleGate(new Request('https://notes.1brink.me/', { headers: { cookie: `__Secure-1b=${t}` } }), env, NOW);
  const html = await res.text();
  assert.match(html, /https:\/\/gx\.1brink\.me\//);
  assert.match(html, /window\.open/);
  assert.match(html, /Log out/);
  assert.match(html, /Google Docs/);
});

test('GET / with bad cookie shows gate', async () => {
  const env = await makeEnv();
  const res = await handleGate(new Request('https://notes.1brink.me/', { headers: { cookie: '__Secure-1b=x.1.y' } }), env, NOW);
  const html = await res.text();
  assert.doesNotMatch(html, /Log out/);
  assert.match(html, /type="password"/);
});

test('logout clears cookie and site data', async () => {
  const env = await makeEnv();
  const res = await handleGate(new Request('https://notes.1brink.me/logout', { method: 'POST' }), env, NOW);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), '__Secure-1b=; Domain=1brink.me; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
  assert.equal(res.headers.get('clear-site-data'), '"cookies", "storage"');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
});

test('other paths/methods on notes are 404', async () => {
  const env = await makeEnv();
  for (const [m, p] of [['GET', '/foo'], ['GET', '/login'], ['POST', '/'], ['GET', '/logout']]) {
    const res = await handleGate(new Request('https://notes.1brink.me' + p, { method: m }), env, NOW);
    assert.equal(res.status, 404, `${m} ${p}`);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  }
});

test('requireGate', async () => {
  const env = await makeEnv();
  const res = await requireGate(new Request('https://gx.1brink.me/x'), env, NOW);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://notes.1brink.me/?next=https%3A%2F%2Fgx.1brink.me%2Fx');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  const t = await signToken('sam', NOW, env.GATE_KEY);
  const ok = await requireGate(new Request('https://gx.1brink.me/x', { headers: { cookie: `__Secure-1b=${t}` } }), env, NOW);
  assert.equal(ok, null);
});

test('readGateCookies returns every gate cookie value', () => {
  const r = new Request('https://x.1brink.me/', { headers: { cookie: '__Secure-1b=a.1.b; x=1; __Secure-1b=c.2.d;__Secure-1b=' } });
  assert.deepEqual(readGateCookies(r), ['a.1.b', 'c.2.d']);
  assert.deepEqual(readGateCookies(new Request('https://x.1brink.me/')), []);
});

test('a junk gate cookie in front of the real one does not log the user out', async () => {
  const env = await makeEnv();
  const t = await signToken('sam', NOW, env.GATE_KEY);
  const cookie = `__Secure-1b=sam.${NOW}.AAAA; __Secure-1b=junk; __Secure-1b=${t}`;
  assert.equal(await requireGate(new Request('https://gx.1brink.me/x', { headers: { cookie } }), env, NOW), null);
  const page = await handleGate(new Request('https://notes.1brink.me/', { headers: { cookie } }), env, NOW);
  assert.match(await page.text(), /Log out/);
  const bad = await requireGate(new Request('https://gx.1brink.me/x', { headers: { cookie: '__Secure-1b=junk; __Secure-1b=x.1.y' } }), env, NOW);
  assert.equal(bad.status, 302);
});

test('login and logout POSTs from other sites are refused', async () => {
  const env = await makeEnv();
  for (const site of ['same-site', 'cross-site', 'none']) {
    const out = await handleGate(new Request('https://notes.1brink.me/logout', {
      method: 'POST', headers: { 'Sec-Fetch-Site': site },
    }), env, NOW);
    assert.equal(out.status, 403, site);
    assert.equal(out.headers.get('set-cookie'), null);
    assert.equal(out.headers.get('clear-site-data'), null);
    assert.equal(out.headers.get('x-robots-tag'), 'noindex, nofollow');
    const req = login('pear-42');
    req.headers.set('Sec-Fetch-Site', site);
    const inRes = await handleGate(req, env, NOW);
    assert.equal(inRes.status, 403, site);
    assert.equal(inRes.headers.get('set-cookie'), null);
  }
  const ok = await handleGate(new Request('https://notes.1brink.me/logout', {
    method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin' },
  }), env, NOW);
  assert.equal(ok.status, 200);
  const req = login('pear-42');
  req.headers.set('Sec-Fetch-Site', 'same-origin');
  assert.equal((await handleGate(req, env, NOW)).status, 303);
});

test('successful login resets the rate limit for that IP', async () => {
  const env = await makeEnv();
  for (let i = 0; i < 9; i++) await handleGate(login('bad' + i), env, NOW);
  assert.equal((await handleGate(login('pear-42'), env, NOW)).status, 303);
  assert.equal(env.KV.has('rl:1.2.3.4'), false);
  await handleGate(login('bad'), env, NOW);
  assert.equal((await handleGate(login('pear-42'), env, NOW)).status, 303);
});

test('login still works when the KV delete fails', async () => {
  const env = await makeEnv();
  env.KV.delete = async () => { throw new Error('kv down'); };
  assert.equal((await handleGate(login('pear-42'), env, NOW)).status, 303);
});

test('missing or short GATE_KEY: no token is valid and login fails generically', async () => {
  const short = 'k'.repeat(31);
  for (const key of [undefined, '', short]) {
    const env = await makeEnv({ GATE_KEY: key });
    const t = await signToken('sam', NOW, short);
    assert.equal(await verifyToken(t, env, NOW), null, String(key));
    const res = await handleGate(login('pear-42'), env, NOW);
    assert.equal(res.status, 500, String(key));
    assert.equal(res.headers.get('set-cookie'), null);
    const html = await res.text();
    assert.doesNotMatch(html, /GATE_KEY|key|secret|Error/i);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  }
  const ok = await makeEnv({ GATE_KEY: 'k'.repeat(32) });
  assert.equal((await handleGate(login('pear-42'), ok, NOW)).status, 303);
});

test('login with a large Content-Length is refused before the body is read', async () => {
  const env = await makeEnv();
  let read = false;
  const fake = {
    url: 'https://notes.1brink.me/login',
    method: 'POST',
    headers: new Headers({ 'Content-Length': '4097', 'CF-Connecting-IP': '1.2.3.4' }),
    async text() { read = true; return ''; },
  };
  const res = await handleGate(fake, env, NOW);
  assert.equal(res.status, 413);
  assert.equal(read, false);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
});
