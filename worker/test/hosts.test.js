import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeHost, decodeHost, toProxyUrl, fromProxyUrl } from '../src/hosts.js';
import { BASE, GALAXY_HOST, ALLOW_SUFFIXES } from '../src/config.js';

const B = '1brink.me';

test('config values', () => {
  assert.equal(BASE, B);
  assert.equal(GALAXY_HOST, 'galaxy.click');
  assert.ok(ALLOW_SUFFIXES.includes('github.io'));
});

test('encodeHost', () => {
  assert.equal(encodeHost('ordinal-gwa-tree.glitch.me', B), 'h-ordinal-0gwa-0tree-1glitch-1me.1brink.me');
  assert.equal(encodeHost('galaxy.click', B), 'gx.1brink.me');
  assert.equal(encodeHost('Host.COM', B), encodeHost('host.com', B));
  assert.notEqual(encodeHost('Host.COM', B), null);
});

test('encodeHost null cases', () => {
  assert.equal(encodeHost('a'.repeat(60) + '.github.io', B), null);
  assert.equal(encodeHost('127.0.0.1', B), null);
  assert.equal(encodeHost('xn--bcher-kva.example', B), null);
  assert.equal(encodeHost('host.com:8080', B), null);
});

test('round trip', () => {
  for (const h of ['a.github.io', 'x-y--z.netlify.app', 'cdn.jsdelivr.net', 'galaxy.click']) {
    assert.equal(decodeHost(encodeHost(h, B), B), h);
  }
});

test('decodeHost null cases', () => {
  assert.equal(decodeHost('notes.1brink.me', B), null);
  assert.equal(decodeHost('h-bad-2x.1brink.me', B), null);
  assert.equal(decodeHost('evil.com', B), null);
});

test('toProxyUrl', () => {
  assert.equal(toProxyUrl('https://galaxy.click/play/1?x=1#y', B), 'https://gx.1brink.me/play/1?x=1#y');
  assert.equal(toProxyUrl('https://galaxy.click', B), 'https://gx.1brink.me');
  assert.equal(toProxyUrl('http://a.github.io/s.js', B), 'https://h-a-1github-1io.1brink.me/s.js');
  assert.equal(toProxyUrl('//a.github.io/s.js', B), '//h-a-1github-1io.1brink.me/s.js');
  for (const u of ['/rel', 'data:,x', 'blob:abc', 'javascript:void(0)', 'https://gx.1brink.me/a']) {
    assert.equal(toProxyUrl(u, B), u);
  }
});

test('fromProxyUrl', () => {
  assert.equal(fromProxyUrl('https://gx.1brink.me/api?a=b', B), 'https://galaxy.click/api?a=b');
  assert.equal(fromProxyUrl('https://gx.1brink.me', B), 'https://galaxy.click');
  assert.equal(fromProxyUrl('https://other.com/x', B), 'https://other.com/x');
  assert.equal(fromProxyUrl('/rel', B), '/rel');
});
