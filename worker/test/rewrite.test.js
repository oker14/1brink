import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REWRITE_ATTRS, rewriteAttr, rewriteSrcset, rewriteMetaRefresh, rewriteCss, rewriteJsOrigin, htmlRewriter, INLINE_SCRIPT_CAP,
} from '../src/rewrite.js';

const B = '1brink.me';

test('REWRITE_ATTRS lists the expected attributes', () => {
  assert.deepEqual(REWRITE_ATTRS.a, ['href']);
  assert.deepEqual(REWRITE_ATTRS.img, ['src', 'srcset']);
  assert.deepEqual(REWRITE_ATTRS.use, ['href', 'xlink:href']);
});

test('rewriteSrcset maps absolute urls and keeps descriptors', () => {
  assert.equal(
    rewriteSrcset('https://a.github.io/1.png 1x, /2.png 2x', B),
    'https://h-a-1github-1io.1brink.me/1.png 1x, /2.png 2x',
  );
});

test('rewriteSrcset leaves data urls alone', () => {
  const v = 'data:image/png;base64,xx 1x, https://a.github.io/2.png 2x';
  assert.equal(rewriteSrcset(v, B), v);
});

test('rewriteCss maps url() forms and @import strings', () => {
  assert.equal(
    rewriteCss("a{background:url('https://galaxy.click/b.png')} @import \"https://fonts.googleapis.com/css\";", B),
    "a{background:url('https://gx.1brink.me/b.png')} @import \"https://h-fonts-1googleapis-1com.1brink.me/css\";",
  );
  assert.equal(rewriteCss('a{b:url( https://galaxy.click/x )}', B), 'a{b:url(https://gx.1brink.me/x)}');
  assert.equal(rewriteCss('a{b:url("//galaxy.click/x")}', B), 'a{b:url("//gx.1brink.me/x")}');
  assert.equal(rewriteCss("@import 'https://galaxy.click/c.css';", B), "@import 'https://gx.1brink.me/c.css';");
});

test('rewriteCss leaves data and relative urls', () => {
  assert.equal(rewriteCss('url(data:image/png;base64,xx)', B), 'url(data:image/png;base64,xx)');
  assert.equal(rewriteCss('url(/a.png)', B), 'url(/a.png)');
});

test('rewriteMetaRefresh', () => {
  assert.equal(rewriteMetaRefresh('0;URL=https://galaxy.click/', B), '0;URL=https://gx.1brink.me/');
  assert.equal(rewriteMetaRefresh("5; url='https://galaxy.click/x'", B), "5; url='https://gx.1brink.me/x'");
  assert.equal(rewriteMetaRefresh('5', B), '5');
  assert.equal(rewriteMetaRefresh('0; url=/x', B), '0; url=/x');
});

test('rewriteJsOrigin', () => {
  assert.equal(
    rewriteJsOrigin("p.postMessage(d,'https://galaxy.click')", B),
    "p.postMessage(d,'https://gx.1brink.me')",
  );
});

test('rewriteAttr', () => {
  assert.equal(rewriteAttr('href', 'javascript:void 0', B), 'javascript:void 0');
  assert.equal(rewriteAttr('href', 'https://galaxy.click/a', B), 'https://gx.1brink.me/a');
  assert.equal(rewriteAttr('srcset', 'https://galaxy.click/a.png 1x', B), 'https://gx.1brink.me/a.png 1x');
});

class SpyRewriter {
  constructor() { this.handlers = []; }
  on(sel, h) { this.handlers.push([sel, h]); return this; }
}

function chunk(text, last) {
  return {
    text, lastInTextNode: last, removed: false, out: null,
    remove() { this.removed = true; },
    replace(c, o) { this.out = [c, o]; },
  };
}

// Feeds text chunks to every script text handler and returns the resulting text.
function runScriptText(rw, pieces) {
  const hs = rw.handlers.filter(([sel, h]) => sel === 'script' && typeof h.text === 'function');
  const chunks = pieces.map((t, i) => chunk(t, i === pieces.length - 1));
  for (const c of chunks) for (const [, h] of hs) h.text(c);
  return {
    count: hs.length,
    chunks,
    text: chunks.map((c) => (c.out ? c.out[0] : c.removed ? '' : c.text)).join(''),
  };
}

test('inline scripts on game pages get the galaxy origin, even split across chunks', () => {
  const rw = htmlRewriter(B, '<script></script>', SpyRewriter, { galaxyPage: false });
  const r = runScriptText(rw, ["parent.postMessage(d,'https://gal", "axy.click');if(o==='https://galaxy.click')x()", '']);
  assert.equal(r.count, 1);
  assert.equal(r.text, "parent.postMessage(d,'https://gx.1brink.me');if(o==='https://gx.1brink.me')x()");
  assert.deepEqual(r.chunks[2].out[1], { html: true });
  // the next script starts with an empty buffer
  assert.equal(runScriptText(rw, ['a<b&&"https://galaxy.click"']).text, 'a<b&&"https://gx.1brink.me"');
});

test('inline scripts on the galaxy page are left alone', () => {
  const rw = htmlRewriter(B, '<script></script>', SpyRewriter, { galaxyPage: true });
  assert.equal(runScriptText(rw, ["x('https://galaxy.click')"]).count, 0);
});

test('inline scripts over the cap pass through unchanged', () => {
  const rw = htmlRewriter(B, '<script></script>', SpyRewriter, { galaxyPage: false });
  const big = 'x'.repeat(INLINE_SCRIPT_CAP);
  const pieces = ["'https://galaxy.click';", big, "'https://galaxy.click'", ''];
  assert.equal(runScriptText(rw, pieces).text, pieces.join(''));
  // the following script is rewritten again
  assert.equal(runScriptText(rw, ["'https://galaxy.click'"]).text, "'https://gx.1brink.me'");
});
