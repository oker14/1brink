import { ALLOW_SUFFIXES, GALAXY_HOST, BASE, GALAXY_LABEL } from './config.js';

const GALAXY_PROXY_HOST = GALAXY_LABEL + '.' + BASE;
const NEGATIVE_TTL_MS = 60 * 1000;
const NEGATIVE_MAX = 1000;
const learned = new Set();
// host -> time until which the host is known not to be learned (per isolate)
const notLearned = new Map();

export function _resetLearnedCache() {
  learned.clear();
  notLearned.clear();
}

function isAllowed(host) {
  if (host === GALAXY_HOST) return true;
  for (const s of ALLOW_SUFFIXES) {
    if (host === s || host.endsWith('.' + s)) return true;
  }
  return false;
}

async function isLearned(host, env, now) {
  if (learned.has(host)) return true;
  const until = notLearned.get(host);
  if (until !== undefined) {
    if (until > now) return false;
    notLearned.delete(host);
  }
  try {
    if (env && env.KV && (await env.KV.get('learn:' + host)) !== null) {
      learned.add(host);
      return true;
    }
  } catch {
    // KV unavailable: treat as not learned, but do not remember it
    return false;
  }
  if (notLearned.size >= NEGATIVE_MAX) notLearned.clear();
  notLearned.set(host, now + NEGATIVE_TTL_MS);
  return false;
}

function refererIsGalaxy(request) {
  try {
    const ref = request.headers.get('Referer');
    return !!ref && new URL(ref).hostname === GALAXY_PROXY_HOST;
  } catch {
    return false;
  }
}

export async function decide(request, upstreamHost, env, now = Date.now()) {
  const host = String(upstreamHost || '').toLowerCase();
  if (isAllowed(host)) return 'proxy';
  if (await isLearned(host, env, now)) return 'proxy';

  const dest = (request.headers.get('Sec-Fetch-Dest') || '').toLowerCase();

  if (dest === 'iframe' && refererIsGalaxy(request)) {
    learned.add(host);
    notLearned.delete(host);
    try {
      await env.KV.put('learn:' + host, '1');
    } catch {
      // still allowed for this isolate
    }
    return 'proxy';
  }

  const accept = request.headers.get('Accept') || '';
  const isNav = dest === 'document' || dest === 'iframe' ||
    (dest === '' && accept.toLowerCase().includes('text/html'));
  return isNav ? 'deny' : 'direct';
}
