import { BASE, ENTRY, GALAXY_HOST } from './config.js';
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
const CSS_LIMIT = 2 * 1024 * 1024;
const JS_LIMIT = 5 * 1024 * 1024;
const STATIC_DEST = new Set(['script', 'style', 'image', 'font', 'audio', 'video']);
const STATIC_EXT = /\.(js|css|png|jpe?g|gif|webp|svg|woff2?|ttf|mp3|ogg|wav|wasm)$/;
const NULL_BODY = new Set([101, 204, 205, 304]);
const CACHE_STATIC = { cacheEverything: true, cacheTtl: 86400 };
const CACHE_NONE = { cacheTtl: 0 };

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

function isStatic(request, url, upstreamHost, cookie) {
  if (request.method !== 'GET' || cookie || request.headers.has('authorization')) return false;
  const dest = (request.headers.get('sec-fetch-dest') || '').toLowerCase();
  if (STATIC_DEST.has(dest)) return true;
  const path = url.pathname.toLowerCase();
  if (STATIC_EXT.test(path)) return true;
  return upstreamHost !== GALAXY_HOST && path.endsWith('.json');
}

// Body is decoded as UTF-8, so leave other charsets and oversized bodies alone.
function canRewriteText(headers, contentType, limit) {
  const len = Number(headers.get('content-length'));
  if (len > limit) return false;
  const cs = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType);
  return !cs || /^utf-?8$/i.test(cs[1]);
}

async function proxy(request, env, deps, url, upstreamHost) {
  const upstreamUrl = fromProxyUrl('https://' + url.hostname + url.pathname + url.search, BASE);
  const cookie = upstreamCookie(request.headers.get('cookie'), {
    stripAll: upstreamHost === GALAXY_HOST && isCrossSiteSub(request),
  });
  const headers = upstreamHeaders(request, upstreamUrl, BASE, cookie);

  if ((request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
    return deps.fetch(upstreamUrl, { headers });
  }

  const method = request.method.toUpperCase();
  const init = {
    method,
    headers,
    redirect: 'manual',
    cf: isStatic(request, url, upstreamHost, cookie) ? CACHE_STATIC : CACHE_NONE,
  };
  if (method !== 'GET' && method !== 'HEAD') init.body = request.body;

  const upstream = await deps.fetch(upstreamUrl, init);
  const out = clientHeaders(upstream, BASE);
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
    const rw = htmlRewriter(BASE, shimTag(BASE), deps.HTMLRewriter);
    return rw.transform(new Response(upstream.body, respInit));
  }
  if (type.includes('text/css') && canRewriteText(upstream.headers, type, CSS_LIMIT)) {
    const text = await upstream.text();
    changed();
    return new Response(text.length > CSS_LIMIT ? text : rewriteCss(text, BASE), respInit);
  }
  if (/javascript|ecmascript/.test(type) && upstreamHost !== GALAXY_HOST
    && canRewriteText(upstream.headers, type, JS_LIMIT)) {
    const text = await upstream.text();
    changed();
    return new Response(text.length > JS_LIMIT ? text : rewriteJsOrigin(text, BASE), respInit);
  }
  return new Response(upstream.body, respInit);
}

export async function handle(request, env, deps = {}) {
  const d = {
    fetch: deps.fetch || ((...a) => globalThis.fetch(...a)),
    HTMLRewriter: deps.HTMLRewriter || globalThis.HTMLRewriter,
    now: deps.now || Date.now,
  };
  try {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();
    if (!host.endsWith('.' + BASE) || host === 'www.' + BASE) return page(404, 'Not found');
    if (url.pathname === '/robots.txt' && (request.method === 'GET' || request.method === 'HEAD')) {
      return robots();
    }
    if (host === ENTRY + '.' + BASE) return await handleGate(request, env, d.now());

    const blocked = await requireGate(request, env, d.now());
    if (blocked) return blocked;

    const upstreamHost = decodeHost(host, BASE);
    if (!upstreamHost) return page(404, 'Not found');

    const verdict = await decide(request, upstreamHost, env);
    if (verdict === 'deny') return page(403, 'Not available');
    if (verdict === 'direct') {
      const target = fromProxyUrl('https://' + host + url.pathname + url.search, BASE);
      return new Response(null, {
        status: 307,
        headers: { Location: target, 'Cache-Control': 'no-store', [ROBOTS]: ROBOTS_VALUE },
      });
    }
    return await proxy(request, env, d, url, upstreamHost);
  } catch {
    return page(502, 'Not available right now');
  }
}

export default {
  fetch(request, env, ctx) {
    return handle(request, env, {});
  },
};
