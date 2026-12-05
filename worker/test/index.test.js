import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { handle } from '../src/index.js';
import { signToken } from '../src/gate.js';
import { _resetLearnedCache } from '../src/policy.js';

const NOW = 1_800_000_000_000;
const CACHE_STATIC = { cacheEverything: true, cacheTtlByStatus: { '200-299': 86400, '404': 60, '500-599': 0 } };

function memoryKV() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, v); },
  };
}

async function makeEnv() {
  return { GATE_KEY: 'k'.repeat(44), CODES: JSON.stringify({ sam: '0'.repeat(64) }), KV: memoryKV() };
}

class FakeRewriter {
  on() { return this; }
  transform(resp) { return resp; }
}

function fakeFetch(respond) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    if (typeof respond === 'function') return respond(url, init);
    return respond || new Response('ok', { headers: { 'Content-Type': 'text/plain' } });
  };
  fn.calls = calls;
  return fn;
}

function deps(fetch) {
  return { fetch, HTMLRewriter: FakeRewriter, now: () => NOW };
}

async function authCookie(env) {
  return '__Secure-1b=' + (await signToken('sam', NOW, env.GATE_KEY));
}

beforeEach(() => _resetLearnedCache());

test('unauthed galaxy request redirects to notes without fetching', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const res = await handle(new Request('https://gx.1brink.me/'), env, deps(f));
  assert.equal(res.status, 302);
  assert.ok(res.headers.get('location').startsWith('https://notes.1brink.me/?next='));
  assert.equal(f.calls.length, 0);
});

test('authed galaxy request goes to galaxy.click with only renamed cookies', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const req = new Request('https://gx.1brink.me/play/1', {
    headers: { Cookie: (await authCookie(env)) + '; __Host-g_sid=abc; other=1', 'Sec-Fetch-Dest': 'document' },
  });
  const res = await handle(req, env, deps(f));
  assert.equal(res.status, 200);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://galaxy.click/play/1');
  assert.equal(f.calls[0].init.headers.get('cookie'), 'sid=abc');
  assert.equal(f.calls[0].init.redirect, 'manual');
  assert.equal(f.calls[0].init.body, undefined);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
});

test('galaxy responses may only be framed by notes', async () => {
  const env = await makeEnv();
  const f = fakeFetch(new Response('<p>x</p>', {
    headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "frame-ancestors 'none'" },
  }));
  const req = new Request('https://gx.1brink.me/', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, deps(f));
  assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'self' https://notes.1brink.me");
});

test('cross-site requests to galaxy carry no galaxy cookies', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const req = new Request('https://gx.1brink.me/api/save', {
    method: 'POST',
    body: 'a=1',
    headers: {
      Cookie: (await authCookie(env)) + '; __Host-g_sid=abc',
      'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Dest': 'empty',
    },
  });
  await handle(req, env, deps(f));
  assert.equal(f.calls[0].init.headers.get('cookie'), null);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.notEqual(f.calls[0].init.body, undefined);
});

test('unknown game host as a document is denied without fetching', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const req = new Request('https://h-evil-1com.1brink.me/', {
    headers: { Cookie: await authCookie(env), 'Sec-Fetch-Dest': 'document' },
  });
  const res = await handle(req, env, deps(f));
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(f.calls.length, 0);
});

test('unknown game host for a subresource redirects to the real url', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const req = new Request('https://h-evil-1com.1brink.me/a.png?x=1', {
    headers: { Cookie: await authCookie(env), 'Sec-Fetch-Dest': 'image' },
  });
  const res = await handle(req, env, deps(f));
  assert.equal(res.status, 307);
  assert.equal(res.headers.get('location'), 'https://evil.com/a.png?x=1');
  assert.equal(f.calls.length, 0);
});

test('undecodable host under the base is a 404', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const req = new Request('https://zz.1brink.me/', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, deps(f));
  assert.equal(res.status, 404);
  assert.equal(f.calls.length, 0);
});

test('upstream redirect location is mapped to the proxy host', async () => {
  const env = await makeEnv();
  const f = fakeFetch(new Response(null, { status: 302, headers: { Location: 'https://galaxy.click/login' } }));
  const req = new Request('https://gx.1brink.me/x', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, deps(f));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://gx.1brink.me/login');
});

test('robots.txt disallows everything on any host', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  for (const host of ['notes.1brink.me', 'gx.1brink.me']) {
    const res = await handle(new Request(`https://${host}/robots.txt`), env, deps(f));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'User-agent: *\nDisallow: /');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  }
  assert.equal(f.calls.length, 0);
});

test('notes host serves the gate page', async () => {
  const env = await makeEnv();
  const res = await handle(new Request('https://notes.1brink.me/'), env, deps(fakeFetch()));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<form method="post" action="\/login">/);
});

test('upstream failure gives a plain 502 without error text', async () => {
  const env = await makeEnv();
  const f = fakeFetch(() => { throw new Error('boom at fetch (index.js:1:1)'); });
  const req = new Request('https://gx.1brink.me/', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, deps(f));
  assert.equal(res.status, 502);
  const body = await res.text();
  assert.doesNotMatch(body, /Error|boom|index\.js|at /);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
});

test('hosts outside the base domain are a 404', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  for (const u of ['https://notes.1brink.me.evil.com/', 'https://1brink.me/']) {
    const res = await handle(new Request(u), env, deps(f));
    assert.equal(res.status, 404, u);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  }
  assert.equal(f.calls.length, 0);
});

test('www redirects to the main site without the gate or an upstream fetch', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const res = await handle(new Request('https://www.1brink.me/a/b?x=1'), env, deps(f));
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), 'https://1brink.me/a/b?x=1');
  const res2 = await handle(new Request('https://WWW.1brink.me/'), env, deps(f));
  assert.equal(res2.headers.get('location'), 'https://1brink.me/');
  assert.equal(f.calls.length, 0);
});

test('static requests without cookies are cached at the edge', async () => {
  const env = await makeEnv();
  const f = fakeFetch(new Response('x', { headers: { 'Content-Type': 'image/png' } }));
  const ck = await authCookie(env);
  await handle(new Request('https://h-a-1github-1io.1brink.me/img/a.png', { headers: { Cookie: ck } }), env, deps(f));
  assert.deepEqual(f.calls[0].init.cf, CACHE_STATIC);
  await handle(new Request('https://h-a-1github-1io.1brink.me/x', {
    headers: { Cookie: ck, 'Sec-Fetch-Dest': 'script' },
  }), env, deps(f));
  assert.deepEqual(f.calls[1].init.cf, CACHE_STATIC);
  await handle(new Request('https://h-a-1github-1io.1brink.me/data.json', { headers: { Cookie: ck } }), env, deps(f));
  assert.deepEqual(f.calls[2].init.cf, CACHE_STATIC);
});

test('non-static, cookie-carrying and galaxy json requests are not cached', async () => {
  const env = await makeEnv();
  const f = fakeFetch(new Response('x', { headers: { 'Content-Type': 'text/plain' } }));
  const ck = await authCookie(env);
  await handle(new Request('https://gx.1brink.me/play/1', { headers: { Cookie: ck } }), env, deps(f));
  await handle(new Request('https://gx.1brink.me/a.png', { headers: { Cookie: ck + '; __Host-g_sid=1' } }), env, deps(f));
  await handle(new Request('https://gx.1brink.me/api/list.json', { headers: { Cookie: ck } }), env, deps(f));
  await handle(new Request('https://h-a-1github-1io.1brink.me/a.png', { method: 'POST', body: 'x', headers: { Cookie: ck } }), env, deps(f));
  await handle(new Request('https://h-a-1github-1io.1brink.me/me.json', {
    headers: { Cookie: ck, Authorization: 'Bearer x' },
  }), env, deps(f));
  assert.equal(f.calls.length, 5);
  for (const c of f.calls) {
    assert.equal(c.init.cache, 'no-store');
    assert.equal('cf' in c.init, false);
  }
});

test('css is rewritten and content-length dropped', async () => {
  const env = await makeEnv();
  const css = "a{background:url('https://galaxy.click/b.png')}";
  const f = fakeFetch(new Response(css, {
    headers: { 'Content-Type': 'text/css; charset=utf-8', 'Content-Length': String(css.length) },
  }));
  const req = new Request('https://gx.1brink.me/s.css', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, deps(f));
  assert.equal(await res.text(), "a{background:url('https://gx.1brink.me/b.png')}");
  assert.equal(res.headers.get('content-length'), null);
  assert.equal(res.headers.get('content-type'), 'text/css; charset=utf-8');
});

test('js from game hosts gets the galaxy origin mapped, js from galaxy does not', async () => {
  const env = await makeEnv();
  const js = 'fetch("https://galaxy.click/api")';
  const ck = await authCookie(env);
  const mk = () => fakeFetch(new Response(js, {
    headers: { 'Content-Type': 'application/javascript', 'Content-Length': String(js.length) },
  }));
  let res = await handle(new Request('https://h-a-1github-1io.1brink.me/m.js', { headers: { Cookie: ck } }), env, deps(mk()));
  assert.equal(await res.text(), 'fetch("https://gx.1brink.me/api")');
  assert.equal(res.headers.get('content-length'), null);
  res = await handle(new Request('https://gx.1brink.me/m.js', { headers: { Cookie: ck } }), env, deps(mk()));
  assert.equal(await res.text(), js);
  assert.equal(res.headers.get('content-length'), String(js.length));
});

test('html goes through the rewriter with the shim tag', async () => {
  const env = await makeEnv();
  const seen = [];
  class SpyRewriter {
    constructor() { seen.push(this); this.handlers = []; }
    on(sel, h) { this.handlers.push([sel, h]); return this; }
    transform(resp) { this.transformed = true; return new Response('rewritten', resp); }
  }
  const f = fakeFetch(new Response('<html><head></head></html>', {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': '26' },
  }));
  const req = new Request('https://gx.1brink.me/', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, { ...deps(f), HTMLRewriter: SpyRewriter });
  assert.equal(seen.length, 1);
  assert.ok(seen[0].transformed);
  assert.ok(seen[0].handlers.some(([sel]) => sel === 'head'));
  assert.equal(await res.text(), 'rewritten');
  assert.equal(res.headers.get('content-length'), null);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
});

test('websocket upgrades are passed through unchanged', async () => {
  const env = await makeEnv();
  const upstream = new Response('ws');
  const f = fakeFetch(upstream);
  const req = new Request('https://gx.1brink.me/socket', {
    headers: { Cookie: (await authCookie(env)) + '; __Host-g_sid=abc', Upgrade: 'websocket' },
  });
  const res = await handle(req, env, deps(f));
  assert.equal(res, upstream);
  assert.equal(f.calls[0].url, 'https://galaxy.click/socket');
  assert.equal(f.calls[0].init.headers.get('upgrade'), 'websocket');
  assert.equal(f.calls[0].init.headers.get('cookie'), 'sid=abc');
});

test('default export delegates to handle', async () => {
  const env = await makeEnv();
  const res = await worker.fetch(new Request('https://notes.1brink.me/robots.txt'), env, {});
  assert.equal(await res.text(), 'User-agent: *\nDisallow: /');
});

test('static fetches use the edge cache and no fetch cache mode', async () => {
  const env = await makeEnv();
  const f = fakeFetch(new Response('x', { headers: { 'Content-Type': 'image/png' } }));
  await handle(new Request('https://h-a-1github-1io.1brink.me/a.png', { headers: { Cookie: await authCookie(env) } }), env, deps(f));
  assert.equal('cache' in f.calls[0].init, false);
});

test('static responses never pass upstream cookies on', async () => {
  const env = await makeEnv();
  const up = new Response('x', { headers: { 'Content-Type': 'image/png' } });
  up.headers.append('Set-Cookie', 'track=1; Path=/');
  const f = fakeFetch(up);
  const res = await handle(new Request('https://h-a-1github-1io.1brink.me/a.png', {
    headers: { Cookie: await authCookie(env) },
  }), env, deps(f));
  assert.equal(res.headers.get('set-cookie'), null);
});

test('non-static responses still pass renamed upstream cookies', async () => {
  const env = await makeEnv();
  const up = new Response('x', { headers: { 'Content-Type': 'text/plain' } });
  up.headers.append('Set-Cookie', 'sid=1; Path=/');
  const f = fakeFetch(up);
  const res = await handle(new Request('https://gx.1brink.me/api', { headers: { Cookie: await authCookie(env) } }), env, deps(f));
  assert.match(res.headers.get('set-cookie'), /^__Host-g_sid=1/);
});

test('direct verdict only redirects GET and HEAD', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const ck = await authCookie(env);
  const head = await handle(new Request('https://h-evil-1com.1brink.me/a.png', {
    method: 'HEAD', headers: { Cookie: ck, 'Sec-Fetch-Dest': 'empty' },
  }), env, deps(f));
  assert.equal(head.status, 307);
  const post = await handle(new Request('https://h-evil-1com.1brink.me/api', {
    method: 'POST', body: 'a=1', headers: { Cookie: ck, 'Sec-Fetch-Dest': 'empty' },
  }), env, deps(f));
  assert.equal(post.status, 403);
  assert.equal(post.headers.get('location'), null);
  assert.equal(f.calls.length, 0);
});

function chunkedBody(text, size) {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= bytes.length) { c.close(); return; }
      c.enqueue(bytes.slice(i, i + size));
      i += size;
    },
  });
}

test('css over the byte limit streams through unchanged', async () => {
  const env = await makeEnv();
  // 20 chars of two-byte text: 40 bytes, over a 30 byte cap but only 20 UTF-16 units
  const css = "a{b:url('https://galaxy.click/x')}" + 'é'.repeat(20);
  const f = fakeFetch(new Response(chunkedBody(css, 7), { headers: { 'Content-Type': 'text/css' } }));
  const req = new Request('https://gx.1brink.me/s.css', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, { ...deps(f), limits: { css: 30, js: 30 } });
  const got = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual(got, new TextEncoder().encode(css));
});

test('css under the byte limit read in chunks is rewritten', async () => {
  const env = await makeEnv();
  const css = "a{b:url('https://galaxy.click/x')}";
  const f = fakeFetch(new Response(chunkedBody(css, 5), { headers: { 'Content-Type': 'text/css' } }));
  const req = new Request('https://gx.1brink.me/s.css', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, { ...deps(f), limits: { css: 1000, js: 1000 } });
  assert.equal(await res.text(), "a{b:url('https://gx.1brink.me/x')}");
});

test('js over the byte limit keeps its content-length and body', async () => {
  const env = await makeEnv();
  const js = 'fetch("https://galaxy.click/api");'.repeat(4);
  const f = fakeFetch(new Response(chunkedBody(js, 9), {
    headers: { 'Content-Type': 'text/javascript', 'Content-Length': String(js.length) },
  }));
  const req = new Request('https://h-a-1github-1io.1brink.me/m.js', { headers: { Cookie: await authCookie(env) } });
  const res = await handle(req, env, { ...deps(f), limits: { css: 50, js: 50 } });
  assert.equal(res.headers.get('content-length'), String(js.length));
  assert.equal(await res.text(), js);
});

test('html rewriter is told whether the page is galaxy', async () => {
  const env = await makeEnv();
  const ck = await authCookie(env);
  const seen = [];
  class SpyRewriter {
    constructor() { seen.push(this); this.handlers = []; }
    on(sel, h) { this.handlers.push([sel, h]); return this; }
    transform(resp) { return resp; }
  }
  const html = () => fakeFetch(new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }));
  await handle(new Request('https://gx.1brink.me/', { headers: { Cookie: ck } }), env, { ...deps(html()), HTMLRewriter: SpyRewriter });
  await handle(new Request('https://h-a-1github-1io.1brink.me/', { headers: { Cookie: ck } }), env, { ...deps(html()), HTMLRewriter: SpyRewriter });
  const scriptText = (rw) => rw.handlers.some(([sel, h]) => sel === 'script' && typeof h.text === 'function');
  const headHtml = (rw) => {
    let got = '';
    rw.handlers.find(([sel]) => sel === 'head')[1].element({ prepend(h) { got = h; } });
    return got;
  };
  assert.equal(scriptText(seen[0]), false);
  assert.equal(scriptText(seen[1]), true);
  assert.match(headHtml(seen[0]), /galaxyPage:true/);
  assert.match(headHtml(seen[1]), /galaxyPage:false/);
});

test('CORS preflight is answered at the edge without the gate', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const res = await handle(new Request('https://h-a-1github-1io.1brink.me/api/save', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://gx.1brink.me',
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'content-type,x-k',
    },
  }), env, deps(f));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://gx.1brink.me');
  assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(res.headers.get('access-control-allow-methods'), 'PUT');
  assert.equal(res.headers.get('access-control-allow-headers'), 'content-type,x-k');
  assert.equal(res.headers.get('access-control-max-age'), '600');
  assert.equal(res.headers.get('vary'), 'Origin');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(await res.text(), '');
  assert.equal(f.calls.length, 0);
});

test('CORS preflight only allows https origins on the base domain', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const pre = (origin) => {
    const h = { 'Access-Control-Request-Method': 'GET' };
    if (origin) h.Origin = origin;
    return handle(new Request('https://gx.1brink.me/api', { method: 'OPTIONS', headers: h }), env, deps(f));
  };
  for (const o of ['https://evil.com', 'http://gx.1brink.me', 'https://1brink.me.evil.com', 'null', 'junk', null]) {
    const res = await pre(o);
    assert.equal(res.status, 204, String(o));
    assert.equal(res.headers.get('access-control-allow-origin'), null, String(o));
    assert.equal(res.headers.get('access-control-allow-headers'), null);
  }
  assert.equal(f.calls.length, 0);
});

test('OPTIONS without a preflight header still needs the gate; undecodable hosts are 404', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const plainOptions = await handle(new Request('https://gx.1brink.me/api', { method: 'OPTIONS' }), env, deps(f));
  assert.equal(plainOptions.status, 302);
  const bad = await handle(new Request('https://zz.1brink.me/api', {
    method: 'OPTIONS', headers: { Origin: 'https://gx.1brink.me', 'Access-Control-Request-Method': 'GET' },
  }), env, deps(f));
  assert.equal(bad.status, 404);
  assert.equal(f.calls.length, 0);
});

test('public CDN subresources load without the gate and without cookies', async () => {
  const env = await makeEnv();
  const cases = [
    ['https://h-fonts-1gstatic-1com.1brink.me/s/a.woff2', 'https://fonts.gstatic.com/s/a.woff2', { 'Sec-Fetch-Dest': 'font' }],
    ['https://h-fonts-1googleapis-1com.1brink.me/css2?family=A', 'https://fonts.googleapis.com/css2?family=A', { 'Sec-Fetch-Dest': 'style' }],
    ['https://h-cdn-1jsdelivr-1net.1brink.me/npm/x.js', 'https://cdn.jsdelivr.net/npm/x.js', { 'Sec-Fetch-Dest': 'script' }],
    ['https://h-unpkg-1com.1brink.me/x@1/x.js', 'https://unpkg.com/x@1/x.js', { 'Sec-Fetch-Dest': 'empty' }],
    ['https://h-cdnjs-1cloudflare-1com.1brink.me/a.js', 'https://cdnjs.cloudflare.com/a.js', { Accept: '*/*' }],
  ];
  for (const [u, real, h] of cases) {
    const f = fakeFetch(new Response('x', { headers: { 'Content-Type': 'text/plain' } }));
    const res = await handle(new Request(u, { headers: { ...h, Cookie: '__Host-g_sid=1' } }), env, deps(f));
    assert.equal(res.status, 200, u);
    assert.equal(f.calls.length, 1, u);
    assert.equal(f.calls[0].url, real);
    assert.equal(f.calls[0].init.headers.get('cookie'), null, u);
  }
  // also when logged in, nothing is forwarded and no cookies come back
  const up = new Response('x', { headers: { 'Content-Type': 'text/plain' } });
  up.headers.append('Set-Cookie', 'track=1');
  const f = fakeFetch(up);
  const res = await handle(new Request('https://h-unpkg-1com.1brink.me/x.js', {
    headers: { 'Sec-Fetch-Dest': 'empty', Cookie: (await authCookie(env)) + '; __Host-g_sid=1' },
  }), env, deps(f));
  assert.equal(f.calls[0].init.headers.get('cookie'), null);
  assert.equal(res.headers.get('set-cookie'), null);
});

test('public CDN navigations, other methods and other hosts still need the gate', async () => {
  const env = await makeEnv();
  const f = fakeFetch();
  const cases = [
    ['https://h-unpkg-1com.1brink.me/x', 'GET', { 'Sec-Fetch-Dest': 'document' }],
    ['https://h-unpkg-1com.1brink.me/x', 'GET', { 'Sec-Fetch-Dest': 'iframe' }],
    ['https://h-unpkg-1com.1brink.me/x', 'GET', { Accept: 'text/html,*/*' }],
    ['https://h-unpkg-1com.1brink.me/x', 'POST', { 'Sec-Fetch-Dest': 'empty' }],
    ['https://h-a-1unpkg-1com.1brink.me/x.js', 'GET', { 'Sec-Fetch-Dest': 'script' }],
    ['https://h-a-1github-1io.1brink.me/x.js', 'GET', { 'Sec-Fetch-Dest': 'script' }],
    ['https://gx.1brink.me/x.js', 'GET', { 'Sec-Fetch-Dest': 'script' }],
  ];
  for (const [u, method, h] of cases) {
    const init = { method, headers: h };
    if (method === 'POST') init.body = 'x';
    const res = await handle(new Request(u, init), env, deps(f));
    assert.equal(res.status, 302, `${method} ${u} ${JSON.stringify(h)}`);
  }
  assert.equal(f.calls.length, 0);
});

test('js larger than 1 MB is not rewritten by default', async () => {
  const env = await makeEnv();
  const js = 'x("https://galaxy.click");' + ' '.repeat(1024 * 1024);
  const f = fakeFetch(new Response(js, {
    headers: { 'Content-Type': 'text/javascript', 'Content-Length': String(js.length) },
  }));
  const res = await handle(new Request('https://h-a-1github-1io.1brink.me/m.js', {
    headers: { Cookie: await authCookie(env) },
  }), env, { fetch: f, HTMLRewriter: FakeRewriter, now: () => NOW });
  assert.equal(await res.text(), js);
  assert.equal(res.headers.get('content-length'), String(js.length));
});
