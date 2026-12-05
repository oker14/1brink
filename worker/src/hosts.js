// Host mapping between real hosts and proxy hosts under the base domain.
// These functions may call each other but must not use imports or module-level
// constants: the page shim inlines them with Function.prototype.toString().

export function encodeHost(host, base) {
  if (typeof host !== 'string' || typeof base !== 'string') return null;
  host = host.toLowerCase();
  if (host === 'galaxy.click') return 'gx.' + base;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (/^[0-9.]+$/.test(host)) return null;
  if (host.indexOf('xn--') !== -1) return null;
  if (host.startsWith('.') || host.endsWith('.') || host.indexOf('..') !== -1) return null;
  const label = 'h-' + host.replace(/-/g, '-0').replace(/\./g, '-1');
  if (label.length > 63) return null;
  return label + '.' + base;
}

export function decodeHost(proxyHost, base) {
  if (typeof proxyHost !== 'string' || typeof base !== 'string') return null;
  proxyHost = proxyHost.toLowerCase();
  const suffix = '.' + base;
  if (proxyHost.length <= suffix.length || !proxyHost.endsWith(suffix)) return null;
  const label = proxyHost.slice(0, proxyHost.length - suffix.length);
  if (label === 'gx') return 'galaxy.click';
  if (!label.startsWith('h-') || label.indexOf('.') !== -1) return null;
  const body = label.slice(2);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '-') { out += c; continue; }
    const n = body[i + 1];
    if (n === '0') out += '-';
    else if (n === '1') out += '.';
    else return null;
    i++;
  }
  if (!out || encodeHost(out, base) !== proxyHost) return null;
  return out;
}

export function toProxyUrl(url, base) {
  if (typeof url !== 'string') return url;
  const m = /^(https?:)?\/\/([^/?#]*)([\s\S]*)$/i.exec(url);
  if (!m) return url;
  if (!m[1] && url.slice(0, 2) !== '//') return url;
  const host = m[2].toLowerCase();
  if (host === base || host.endsWith('.' + base)) return url;
  const enc = encodeHost(host, base);
  if (!enc) return url;
  return (m[1] ? 'https:' : '') + '//' + enc + m[3];
}

export function fromProxyUrl(url, base) {
  if (typeof url !== 'string') return url;
  const m = /^https:\/\/([^/?#]*)([\s\S]*)$/i.exec(url);
  if (!m) return url;
  const real = decodeHost(m[1], base);
  if (!real) return url;
  return 'https://' + real + m[2];
}
