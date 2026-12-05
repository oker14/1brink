import { fromProxyUrl, toProxyUrl } from './hosts.js';
import { rewriteSetCookie } from './cookies.js';

const DROP_REQUEST = new Set(['cookie', 'host', 'x-real-ip', 'cdn-loop',
  'true-client-ip', 'forwarded', 'x-client-ip', 'client-ip']);

// Unchanged values that are unparseable or on our own domain must not go upstream.
function isExternal(value, base) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host !== base && !host.endsWith('.' + base);
  } catch { return false; }
}

export function upstreamHeaders(request, upstreamUrl, base, cookie) {
  const out = new Headers();
  for (const [name, value] of request.headers) {
    const n = name.toLowerCase();
    if (DROP_REQUEST.has(n) || n.startsWith('cf-') || n.startsWith('x-forwarded-')) continue;
    if (n === 'origin' || n === 'referer') {
      const mapped = fromProxyUrl(value, base);
      if (mapped === value && !isExternal(value, base)) continue;
      out.set(name, mapped);
    }
    else out.append(name, value);
  }
  if (cookie !== null && cookie !== undefined) out.set('cookie', cookie);
  return out;
}

const DROP_RESPONSE = [
  'x-frame-options', 'content-security-policy', 'content-security-policy-report-only',
  'strict-transport-security', 'clear-site-data', 'set-cookie', 'report-to', 'nel', 'reporting-endpoints',
];

export function clientHeaders(upstream, base) {
  const h = new Headers(upstream.headers);
  for (const n of DROP_RESPONSE) h.delete(n);
  for (const sc of upstream.headers.getSetCookie()) {
    const rewritten = rewriteSetCookie(sc);
    if (rewritten) h.append('set-cookie', rewritten);
  }
  const loc = h.get('location');
  if (loc) h.set('location', toProxyUrl(loc, base));
  const acao = h.get('access-control-allow-origin');
  if (acao && acao !== '*') h.set('access-control-allow-origin', toProxyUrl(acao, base));
  h.set('x-robots-tag', 'noindex, nofollow');
  return h;
}
