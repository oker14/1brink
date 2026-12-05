import { BASE, ENTRY, GALAXY_HOST, PUBLIC_CDN_HOSTS } from './config.js';
import { decodeHost, fromProxyUrl } from './hosts.js';
import { handleGate, requireGate } from './gate.js';
import { decide } from './policy.js';
import { upstreamCookie, isCrossSiteSub } from './cookies.js';
import { upstreamHeaders, clientHeaders } from './headers.js';
import { htmlRewriter, rewriteCss, rewriteJsOrigin } from './rewrite.js';
import { shimTag } from './shim.js';

const ROBOTS = 'X-Robots-Tag';
const ROBOTS_VALUE = 'noindex, nofollow';
const GALAXY_CSP = `frame-ancestors 'self' https://${ENTRY}.${BASE}`;
const LIMITS = { css: 2 * 1024 * 1024, js: 1024 * 1024 };
const STATIC_DEST = new Set(['script', 'style', 'image', 'font', 'audio', 'video']);
const STATIC_EXT = /\.(js|css|png|jpe?g|gif|webp|svg|woff2?|ttf|mp3|ogg|wav|wasm)$/;
const NULL_BODY = new Set([101, 204, 205, 304]);
const CACHE_STATIC = {
  cacheEverything: true,
  cacheTtlByStatus: { '200-299': 86400, '404': 60, '500-599': 0 },
};
const NAV_DEST = new Set(['document', 'iframe', 'frame', 'embed', 'object']);

function page(status, title) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta name="robots" content="noindex,nofollow"><title>${title}</title></head>`
    + `<body><p>${title}</p></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'",
      'Cache-Control': 'no-store',
      [ROBOTS]: ROBOTS_VALUE,
    },
  });
}

function robots() {
  return new Response('User-agent: *\nDisallow: /', {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', [ROBOTS]: ROBOTS_VALUE },
  });
}

// CORS preflights never carry cookies, so they are answered here without the
// gate or an upstream fetch. Only our own https hosts get an allow-origin.
function preflight(request) {
  const h = {
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': request.headers.get('access-control-request-method'),
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
    'Cache-Control': 'no-store',
    [ROBOTS]: ROBOTS_VALUE,
  };
  try {
    const o = new URL(request.headers.get('origin'));
    if (o.protocol === 'https:' && o.hostname.endsWith('.' + BASE)) {
      h['Access-Control-Allow-Origin'] = o.origin;
      const reqHeaders = request.headers.get('access-control-request-headers');
      if (reqHeaders) h['Access-Control-Allow-Headers'] = reqHeaders;
    }
  } catch { /* no usable origin */ }
  return new Response(null, { status: 204, headers: h });
}

// Cookie-less subresource loads from a few public CDNs (crossorigin fonts and
// scripts) skip the gate. Navigations never do.
function isPublicCdn(request, upstreamHost) {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (!PUBLIC_CDN_HOSTS.includes(upstreamHost)) return false;
  const dest = (request.headers.get('sec-fetch-dest') || '').toLowerCase();
  if (NAV_DEST.has(dest)) return false;
  if (!dest && (request.headers.get('accept') || '').toLowerCase().includes('text/html')) return false;
  return true;
}

function isStatic(request, url, upstreamHost, cookie) {
  if (request.method !== 'GET' || cookie || request.headers.has('authorization')) return false;
  const dest = (request.headers.get('sec-fetch-dest') || '').toLowerCase();
  if (STATIC_DEST.has(dest)) return true;
  const path = url.pathname.toLowerCase();
  if (STATIC_EXT.test(path)) return true;
  return upstreamHost !== GALAXY_HOST && path.endsWith('.json');
}

// Body is decoded as UTF-8, so leave other charsets alone.
function isUtf8(contentType) {
  const cs = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType);
  return !cs || /^utf-?8$/i.test(cs[1]);
}

// Reads at most `limit` bytes. Returns the text when the whole body fits,
// otherwise a stream that replays what was read and then the untouched rest.
async function readBounded(body, limit) {
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total > limit) {
      return {
        stream: new ReadableStream({
          start(c) { for (const ch of chunks) c.enqueue(ch); },
          async pull(c) {
            const r = await reader.read();
            if (r.done) c.close();
            else c.enqueue(r.value);
          },
          cancel(reason) { return reader.cancel(reason); },
        }),
      };
    }
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) { all.set(ch, off); off += ch.byteLength; }
  return { text: new TextDecoder().decode(all) };
}

async function rewriteBounded(upstream, respInit, limit, fn, changed) {
  if (Number(upstream.headers.get('content-length')) > limit) return new Response(upstream.body, respInit);
  const r = await readBounded(upstream.body, limit);
  if (r.stream) return new Response(r.stream, respInit);
  changed();
  return new Response(fn(r.text, BASE), respInit);
}

async function proxy(request, env, deps, url, upstreamHost, publicCdn) {
  const upstreamUrl = fromProxyUrl('https://' + url.hostname + url.pathname + url.search, BASE);
  const cookie = upstreamCookie(request.headers.get('cookie'), {
    stripAll: publicCdn || (upstreamHost === GALAXY_HOST && isCrossSiteSub(request)),
  });
  const headers = upstreamHeaders(request, upstreamUrl, BASE, cookie);

  if ((request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
    return deps.fetch(upstreamUrl, { headers });
  }

  const method = request.method.toUpperCase();
  const cacheable = isStatic(request, url, upstreamHost, cookie);
  const init = { method, headers, redirect: 'manual' };
  if (cacheable) init.cf = CACHE_STATIC;
  else init.cache = 'no-store';
  if (method !== 'GET' && method !== 'HEAD') init.body = request.body;

  const upstream = await deps.fetch(upstreamUrl, init);
  // Cached assets are shared, so they must never carry per-user cookies.
  let source = upstream;
  if (cacheable || publicCdn) {
    const h = new Headers(upstream.headers);
    h.delete('set-cookie');
    source = { headers: h };
  }
  const out = clientHeaders(source, BASE);
  if (upstreamHost === GALAXY_HOST) out.set('content-security-policy', GALAXY_CSP);

  const status = upstream.status;
  const respInit = { status, statusText: upstream.statusText, headers: out };
  if (NULL_BODY.has(status) || !upstream.body || method === 'HEAD') {
    return new Response(NULL_BODY.has(status) ? null : upstream.body, respInit);
  }

  const type = (upstream.headers.get('content-type') || '').toLowerCase();
  const changed = () => {
    out.delete('content-length');
    out.delete('content-encoding');
  };

  if (type.includes('text/html')) {
    changed();
    const galaxyPage = upstreamHost === GALAXY_HOST;
    const rw = htmlRewriter(BASE, shimTag(BASE, { galaxyPage }), deps.HTMLRewriter, { galaxyPage });
    return rw.transform(new Response(upstream.body, respInit));
  }
  if (type.includes('text/css') && isUtf8(type)) {
    return rewriteBounded(upstream, respInit, deps.limits.css, rewriteCss, changed);
  }
  if (/javascript|ecmascript/.test(type) && upstreamHost !== GALAXY_HOST && isUtf8(type)) {
    return rewriteBounded(upstream, respInit, deps.limits.js, rewriteJsOrigin, changed);
  }
  return new Response(upstream.body, respInit);
}

export async function handle(request, env, deps = {}) {
  const d = {
    fetch: deps.fetch || ((...a) => globalThis.fetch(...a)),
    HTMLRewriter: deps.HTMLRewriter || globalThis.HTMLRewriter,
    now: deps.now || Date.now,
    limits: deps.limits || LIMITS,
  };
  try {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();
    if (host === 'www.' + BASE) {
      return new Response(null, { status: 301, headers: { Location: 'https://' + BASE + url.pathname + url.search } });
    }
    if (!host.endsWith('.' + BASE)) return page(404, 'Not found');
    if (url.pathname === '/robots.txt' && (request.method === 'GET' || request.method === 'HEAD')) {
      return robots();
    }
    if (host === ENTRY + '.' + BASE) return await handleGate(request, env, d.now());

    const upstreamHost = decodeHost(host, BASE);
    if (!upstreamHost) return page(404, 'Not found');

    if (request.method.toUpperCase() === 'OPTIONS' && request.headers.has('access-control-request-method')) {
      return preflight(request);
    }
    const publicCdn = isPublicCdn(request, upstreamHost);
    if (!publicCdn) {
      const blocked = await requireGate(request, env, d.now());
      if (blocked) return blocked;
    }

    const verdict = await decide(request, upstreamHost, env, d.now());
    if (verdict === 'deny') return page(403, 'Not available');
    if (verdict === 'direct') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return page(403, 'Not available');
      const target = fromProxyUrl('https://' + host + url.pathname + url.search, BASE);
      return new Response(null, {
        status: 307,
        headers: { Location: target, 'Cache-Control': 'no-store', [ROBOTS]: ROBOTS_VALUE },
      });
    }
    return await proxy(request, env, d, url, upstreamHost, publicCdn);
  } catch {
    return page(502, 'Not available right now');
  }
}

export default {
  fetch(request, env, ctx) {
    return handle(request, env, {});
  },
};
