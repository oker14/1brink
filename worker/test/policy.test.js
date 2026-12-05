import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { decide, _resetLearnedCache } from '../src/policy.js';

function makeKV(initial = {}, opts = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(k) {
      if (opts.failGet) throw new Error('kv down');
      return store.has(k) ? store.get(k) : null;
    },
    async put(k, v, o) {
      if (opts.failPut) throw new Error('kv down');
      store.set(k, v);
      store.lastPutOpts = o;
    },
  };
}
const req = (headers = {}) => new Request('https://x.1brink.me/', { headers });
const GX = 'https://gx.1brink.me/play/5';

beforeEach(() => _resetLearnedCache());

test('galaxy.click proxies', async () => {
  assert.equal(await decide(req(), 'galaxy.click', { KV: makeKV() }), 'proxy');
});

test('allowed suffixes proxy on dot boundary only', async () => {
  const env = { KV: makeKV() };
  assert.equal(await decide(req(), 'a.github.io', env), 'proxy');
  assert.equal(await decide(req(), 'github.io', env), 'proxy');
  assert.equal(await decide(req({ 'Sec-Fetch-Dest': 'image' }), 'evilgithub.io', env), 'direct');
  assert.equal(await decide(req({ 'Sec-Fetch-Dest': 'document' }), 'evilgithub.io', env), 'deny');
});

test('iframe from galaxy page learns host', async () => {
  const kv = makeKV();
  const env = { KV: kv };
  const r = req({ 'Sec-Fetch-Dest': 'iframe', Referer: GX });
  assert.equal(await decide(r, 'x.example.org', env), 'proxy');
  assert.equal(kv.store.get('learn:x.example.org'), '1');
  assert.equal(kv.store.lastPutOpts, undefined);
});

test('learned host proxies afterwards (KV and memory)', async () => {
  const kv = makeKV({ 'learn:k.example.org': '1' });
  const env = { KV: kv };
  assert.equal(await decide(req({ 'Sec-Fetch-Dest': 'image' }), 'k.example.org', env), 'proxy');
  kv.store.clear();
  assert.equal(await decide(req({ 'Sec-Fetch-Dest': 'image' }), 'k.example.org', env), 'proxy');
});

test('document nav to unknown host is denied', async () => {
  const env = { KV: makeKV() };
  const r = req({ 'Sec-Fetch-Dest': 'document', Referer: 'https://h-a-1github-1io.1brink.me/' });
  assert.equal(await decide(r, 'x.example.org', env), 'deny');
});

test('iframe with wrong referer is denied and not learned', async () => {
  const kv = makeKV();
  const env = { KV: kv };
  for (const ref of ['https://evil.com/gx.1brink.me', 'https://gx.1brink.me.evil.com/', 'not a url', '']) {
    const h = { 'Sec-Fetch-Dest': 'iframe' };
    if (ref) h.Referer = ref;
    assert.equal(await decide(req(h), 'x.example.org', env), 'deny');
  }
  assert.equal(kv.store.size, 0);
});

test('missing dest with html accept is a navigation', async () => {
  const env = { KV: makeKV() };
  assert.equal(await decide(req({ Accept: 'text/html,*/*' }), 'y.example.org', env), 'deny');
  assert.equal(await decide(req({ Accept: 'image/png' }), 'y.example.org', env), 'direct');
});

test('sub-resources of unknown hosts go direct', async () => {
  const env = { KV: makeKV() };
  for (const d of ['image', 'script', 'style', 'font', 'empty']) {
    assert.equal(await decide(req({ 'Sec-Fetch-Dest': d }), 'y.example.org', env), 'direct');
  }
});

test('KV get failure is treated as not learned', async () => {
  const env = { KV: makeKV({}, { failGet: true }) };
  assert.equal(await decide(req({ 'Sec-Fetch-Dest': 'image' }), 'y.example.org', env), 'direct');
});
