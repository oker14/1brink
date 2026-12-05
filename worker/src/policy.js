import { ALLOW_SUFFIXES, GALAXY_HOST, BASE, GALAXY_LABEL } from './config.js';

const GALAXY_PROXY_HOST = GALAXY_LABEL + '.' + BASE;
const learned = new Set();

export function _resetLearnedCache() {
  learned.clear();
}

function isAllowed(host) {
  if (host === GALAXY_HOST) return true;
  for (const s of ALLOW_SUFFIXES) {
    if (host === s || host.endsWith('.' + s)) return true;
  }
  return false;
}

async function isLearned(host, env) {
  if (learned.has(host)) return true;
  try {
    if (env && env.KV && (await env.KV.get('learn:' + host)) !== null) {
      learned.add(host);
      return true;
    }
  } catch {
    // KV unavailable: treat as not learned
  }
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

export async function decide(request, upstreamHost, env) {
  const host = String(upstreamHost || '').toLowerCase();
  if (isAllowed(host)) return 'proxy';
  if (await isLearned(host, env)) return 'proxy';

  const dest = (request.headers.get('Sec-Fetch-Dest') || '').toLowerCase();

  if (dest === 'iframe' && refererIsGalaxy(request)) {
    learned.add(host);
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
