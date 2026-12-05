import { BASE, ENTRY, GALAXY_LABEL, COOKIE_NAME, COOKIE_MAX_AGE } from './config.js';

const NAME_RE = /^[a-z0-9_-]{1,32}$/;
const TIME_RE = /^[0-9]{1,15}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const MAX_FUTURE_MS = 5 * 60 * 1000;
const RL_LIMIT = 10;
const RL_TTL = 600;
const MAX_BODY = 4096;
const MIN_KEY_LEN = 32;
const enc = new TextEncoder();

function b64urlEncode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  if (!B64URL_RE.test(str)) return null;
  try {
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// A missing or short signing key makes every token invalid.
function keyOk(env) {
  return !!env && typeof env.GATE_KEY === 'string' && env.GATE_KEY.length >= MIN_KEY_LEN;
}

function hmacKey(key, usages) {
  return crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, usages);
}

export async function signToken(name, issuedAt, key) {
  const payload = `${name}.${issuedAt}`;
  const k = await hmacKey(key, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(payload));
  return `${payload}.${b64urlEncode(new Uint8Array(sig))}`;
}

function parseCodes(env) {
  try {
    const obj = JSON.parse(env.CODES);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

export async function verifyToken(token, env, now) {
  if (!keyOk(env)) return null;
  if (typeof token !== 'string' || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [name, issued, sigStr] = parts;
  if (!NAME_RE.test(name) || !TIME_RE.test(issued)) return null;
  const sig = b64urlDecode(sigStr);
  if (!sig) return null;
  let ok = false;
  try {
    const k = await hmacKey(env.GATE_KEY, ['verify']);
    ok = await crypto.subtle.verify('HMAC', k, sig, enc.encode(`${name}.${issued}`));
  } catch {
    return null;
  }
  if (!ok) return null;
  const issuedAt = Number(issued);
  if (now - issuedAt > COOKIE_MAX_AGE * 1000) return null;
  if (issuedAt - now > MAX_FUTURE_MS) return null;
  const codes = parseCodes(env);
  if (!Object.prototype.hasOwnProperty.call(codes, name)) return null;
  return name;
}

export function readGateCookie(request) {
  const all = readGateCookies(request);
  return all.length ? all[0] : null;
}

// Every non-empty gate cookie value, in header order. A page on a sibling host
// can set a same-named cookie with a longer path, which browsers send first.
export function readGateCookies(request) {
  const header = request.headers.get('cookie');
  const out = [];
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== COOKIE_NAME) continue;
    const v = part.slice(i + 1).trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function checkCode(code, env) {
  if (typeof code !== 'string' || code.length > 256) return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(code)));
  const codes = parseCodes(env);
  let found = null;
  for (const name of Object.keys(codes)) {
    const want = hexToBytes(codes[name]);
    if (!want || !NAME_RE.test(name)) continue;
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= digest[i] ^ want[i];
    if (diff === 0) found = name;
  }
  return found;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const CSP = "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
  + `frame-src https://*.${BASE}; img-src https: data:; form-action 'self'; base-uri 'none'`;

function baseHeaders(extra) {
  return {
    'Content-Security-Policy': CSP,
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    ...extra,
  };
}

const STYLE = 'body{font:16px system-ui,sans-serif;background:#f6f6f4;color:#222;margin:0;display:flex;'
  + 'min-height:100vh;align-items:center;justify-content:center}'
  + 'main{background:#fff;padding:28px 32px;border:1px solid #ddd;border-radius:8px;width:300px}'
  + 'h1{font-size:20px;margin:0 0 16px}'
  + 'input,button,a.btn{box-sizing:border-box;width:100%;padding:9px;margin:6px 0;font:inherit;border:1px solid #bbb;'
  + 'border-radius:5px;background:#fff;color:#222;text-align:center;display:block;text-decoration:none;cursor:pointer}'
  + 'p.err{color:#a00;margin:8px 0}';

const CLOAK_URL = `https://${GALAXY_LABEL}.${BASE}/`;
const CLOAK_SCRIPT = `
document.getElementById('cloak').addEventListener('click',function(){
  var url=${JSON.stringify(CLOAK_URL)};
  var w=window.open('about:blank');
  if(!w){location.href=url;return;}
  var d=w.document;
  d.title='Google Docs';
  var l=d.createElement('link');
  l.rel='icon';
  l.href='https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico';
  d.head.appendChild(l);
  d.body.style.margin='0';
  var f=d.createElement('iframe');
  f.src=url;
  f.style.cssText='border:0;width:100vw;height:100vh';
  d.body.appendChild(f);
});`;

export function gatePage(opts = {}) {
  const { error, authed, next } = opts;
  let body;
  if (authed) {
    body = `<h1>Notes</h1>
<a class="btn" href="${CLOAK_URL}">Open</a>
<button type="button" id="cloak">Open in a clean tab</button>
<form method="post" action="/logout"><button type="submit">Log out</button></form>
<script>${CLOAK_SCRIPT}</script>`;
  } else {
    body = `<h1>Notes</h1>
${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}<form method="post" action="/login">
<input type="password" name="code" placeholder="Code" autocomplete="off" autofocus required maxlength="256">
<input type="hidden" name="next" value="${escapeHtml(next || '')}">
<button type="submit">Continue</button>
</form>`;
  }
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Notes</title><style>${STYLE}</style></head>
<body><main>${body}</main></body></html>`;
  return new Response(html, {
    status: opts.status || 200,
    headers: baseHeaders({ 'Content-Type': 'text/html; charset=utf-8' }),
  });
}

function safeNext(next) {
  if (typeof next !== 'string' || next.length > 2048) return '/';
  let u;
  try {
    u = new URL(next);
  } catch {
    return '/';
  }
  if (u.protocol !== 'https:' || u.username || u.password) return '/';
  if (!u.hostname.endsWith(`.${BASE}`) || u.hostname.length <= BASE.length + 1) return '/';
  return u.href;
}

function cookieHeader(value, maxAge) {
  return `${COOKIE_NAME}=${value}; Domain=${BASE}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function plain(status, text) {
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}

async function readForm(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) return new URLSearchParams();
  return new URLSearchParams(text);
}

async function authedName(request, env, now) {
  for (const token of readGateCookies(request)) {
    const name = await verifyToken(token, env, now);
    if (name) return name;
  }
  return null;
}

// Gate forms are only ever posted from the entry page itself.
function fromOwnPage(request) {
  const site = request.headers.get('sec-fetch-site');
  return !site || site === 'same-origin';
}

async function handleLogin(request, env, now) {
  const len = request.headers.get('content-length');
  if (len !== null && !(Number(len) <= MAX_BODY)) return plain(413, 'Too large');
  if (!keyOk(env)) {
    return gatePage({ authed: false, error: 'Something went wrong. Try again later.', status: 500 });
  }
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = `rl:${ip}`;
  const count = parseInt((await env.KV.get(key)) || '0', 10) || 0;
  if (count >= RL_LIMIT) {
    return gatePage({ authed: false, error: 'Too many tries. Try again later.', status: 429 });
  }
  const form = await readForm(request);
  const next = form.get('next') || '';
  const name = await checkCode(form.get('code') || '', env);
  if (!name) {
    await env.KV.put(key, String(count + 1), { expirationTtl: RL_TTL });
    return gatePage({ authed: false, error: 'Wrong code', next });
  }
  try {
    await env.KV.delete(key);
  } catch {
    // the counter expires on its own
  }
  const token = await signToken(name, now, env.GATE_KEY);
  return new Response(null, {
    status: 303,
    headers: baseHeaders({
      Location: safeNext(next),
      'Set-Cookie': cookieHeader(token, COOKIE_MAX_AGE),
    }),
  });
}

export async function handleGate(request, env, now) {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;
  if (method === 'GET' && pathname === '/') {
    const name = await authedName(request, env, now);
    return gatePage({ authed: !!name, next: url.searchParams.get('next') || '' });
  }
  if (method === 'POST' && (pathname === '/login' || pathname === '/logout') && !fromOwnPage(request)) {
    return plain(403, 'Forbidden');
  }
  if (method === 'POST' && pathname === '/login') return handleLogin(request, env, now);
  if (method === 'POST' && pathname === '/logout') {
    const res = gatePage({ authed: false });
    res.headers.set('Set-Cookie', cookieHeader('', 0));
    res.headers.set('Clear-Site-Data', '"cookies", "storage"');
    return res;
  }
  return plain(404, 'Not found');
}

export async function requireGate(request, env, now) {
  if (await authedName(request, env, now)) return null;
  const target = `https://${ENTRY}.${BASE}/?next=${encodeURIComponent(request.url)}`;
  return new Response(null, {
    status: 302,
    headers: { Location: target, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}
