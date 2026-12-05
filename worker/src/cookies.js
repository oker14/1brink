import { UP_COOKIE_PREFIX, BASE, ENTRY, GALAXY_LABEL } from './config.js';

// Only cookies we renamed ourselves (__Host-g_<name>) reach the upstream site.
// The gate cookie and anything else the browser holds are never forwarded.
export function upstreamCookie(cookieHeader, { stripAll } = {}) {
  if (stripAll || !cookieHeader) return null;
  const out = [];
  for (const part of cookieHeader.split(';')) {
    const pair = part.trim();
    const eq = pair.indexOf('=');
    if (eq < 1) continue;
    const name = pair.slice(0, eq);
    if (!name.startsWith(UP_COOKIE_PREFIX)) continue;
    const real = name.slice(UP_COOKIE_PREFIX.length);
    if (!real) continue;
    out.push(real + '=' + pair.slice(eq + 1));
  }
  return out.length ? out.join('; ') : null;
}

// True when this request must not carry the user's galaxy cookies.
export function isCrossSiteSub(request) {
  const site = request.headers.get('sec-fetch-site');
  if (!site) {
    const origin = request.headers.get('origin');
    return !!origin && origin !== 'https://' + GALAXY_LABEL + '.' + BASE;
  }
  if (site !== 'same-site' && site !== 'cross-site') return false;
  const dest = request.headers.get('sec-fetch-dest');
  const method = request.method.toUpperCase();
  if (dest === 'document' && (method === 'GET' || method === 'HEAD')) return false;
  if (dest === 'iframe') {
    try {
      const ref = new URL(request.headers.get('referer'));
      if (ref.hostname === ENTRY + '.' + BASE) return false;
    } catch { /* no usable referer: treat as cross-site */ }
  }
  return true;
}

// Turn an upstream Set-Cookie into a host-only cookie on our domain.
// Empty values are kept (they are deletions). Returns null only without a name.
export function rewriteSetCookie(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split(';');
  const first = parts[0];
  const eq = first.indexOf('=');
  if (eq < 1) return null;
  const name = first.slice(0, eq).trim();
  const val = first.slice(eq + 1).trim();
  if (!name) return null;
  const out = [UP_COOKIE_PREFIX + name + '=' + val, 'Path=/', 'Secure'];
  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i].trim();
    if (!attr) continue;
    const key = attr.split('=')[0].trim().toLowerCase();
    if (key === 'domain' || key === 'path' || key === 'secure') continue;
    out.push(attr);
  }
  return out.join('; ');
}
