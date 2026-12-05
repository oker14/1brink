import { toProxyUrl } from './hosts.js';

export const REWRITE_ATTRS = {
  a: ['href'],
  link: ['href'],
  script: ['src'],
  img: ['src', 'srcset'],
  source: ['src', 'srcset'],
  iframe: ['src'],
  frame: ['src'],
  form: ['action'],
  video: ['src', 'poster'],
  audio: ['src'],
  embed: ['src'],
  object: ['data'],
  base: ['href'],
  use: ['href', 'xlink:href'],
  input: ['src'],
};

export function rewriteSrcset(value, base) {
  if (/^\s*data:/i.test(value) || /(^|,\s*)data:/i.test(value)) return value;
  return value
    .split(/,(?=\s|$)/)
    .map((c) => c.trim())
    .filter((c) => c !== '')
    .map((c) => {
      const m = /^(\S+)([\s\S]*)$/.exec(c);
      return toProxyUrl(m[1], base) + m[2];
    })
    .join(', ');
}

export function rewriteAttr(name, value, base) {
  if (name === 'srcset') return rewriteSrcset(value, base);
  return toProxyUrl(value, base);
}

export function rewriteMetaRefresh(content, base) {
  return content.replace(/(url\s*=\s*['"]?)([^'"]*)/i, (_, pre, u) => pre + toProxyUrl(u.trim(), base));
}

export function rewriteCss(text, base) {
  return text
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s][^)]*?))\s*\)/gi, (all, dq, sq, bare) => {
      if (dq !== undefined) return 'url("' + toProxyUrl(dq, base) + '")';
      if (sq !== undefined) return "url('" + toProxyUrl(sq, base) + "')";
      return 'url(' + toProxyUrl(bare, base) + ')';
    })
    .replace(/(@import\s+)(?:"([^"]*)"|'([^']*)')/gi, (all, pre, dq, sq) => (
      dq !== undefined ? pre + '"' + toProxyUrl(dq, base) + '"' : pre + "'" + toProxyUrl(sq, base) + "'"
    ));
}

export const INLINE_SCRIPT_CAP = 1024 * 1024;

export function rewriteJsOrigin(text, base) {
  return text.replaceAll('https://galaxy.click', 'https://gx.' + base);
}

export function htmlRewriter(base, headHtml, RewriterClass = globalThis.HTMLRewriter, { galaxyPage = false } = {}) {
  const rw = new RewriterClass();
  let injected = false;
  let sawHead = false;
  const inject = (el) => {
    if (injected) return;
    injected = true;
    el.prepend(headHtml, { html: true });
  };
  for (const [tag, attrs] of Object.entries(REWRITE_ATTRS)) {
    rw.on(tag, {
      element(el) {
        for (const a of attrs) {
          const v = el.getAttribute(a);
          if (v !== null) el.setAttribute(a, rewriteAttr(a, v, base));
        }
      },
    });
  }
  if (!galaxyPage) {
    // On game pages galaxy is the gx host everywhere, inline scripts included.
    // Chunks are buffered so a literal split across chunks is still found.
    // Very large scripts are passed through unchanged once over the cap.
    let buf = '';
    let pass = false;
    rw.on('script', {
      text(t) {
        if (pass) {
          if (t.lastInTextNode) pass = false;
          return;
        }
        buf += t.text;
        if (t.lastInTextNode) {
          const out = rewriteJsOrigin(buf, base);
          buf = '';
          t.replace(out, { html: true });
        } else if (buf.length > INLINE_SCRIPT_CAP) {
          t.replace(buf, { html: true });
          buf = '';
          pass = true;
        } else {
          t.remove();
        }
      },
    });
  }
  rw.on('[integrity]', { element(el) { el.removeAttribute('integrity'); } });
  rw.on('[nonce]', { element(el) { el.removeAttribute('nonce'); } });
  rw.on('meta[http-equiv]', {
    element(el) {
      const he = (el.getAttribute('http-equiv') || '').trim().toLowerCase();
      if (he === 'content-security-policy') {
        el.remove();
      } else if (he === 'refresh') {
        const c = el.getAttribute('content');
        if (c !== null) el.setAttribute('content', rewriteMetaRefresh(c, base));
      }
    },
  });
  rw.on('head', { element(el) { sawHead = true; inject(el); } });
  rw.on('body', { element(el) { if (!sawHead) inject(el); } });
  return rw;
}
