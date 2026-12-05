import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { installShim, shimTag } from '../src/shim.js';
import { toProxyUrl, fromProxyUrl } from '../src/hosts.js';
import { rewriteJsOrigin } from '../src/rewrite.js';

const B = '1brink.me';
const LIB = { toProxyUrl, fromProxyUrl };

function accessor(C, prop) {
  Object.defineProperty(C.prototype, prop, {
    get() { return this['_' + prop]; },
    set(v) { this['_' + prop] = String(v); },
    configurable: true,
    enumerable: true,
  });
}

function makeRemote() {
  const w = { posted: [], postMessage(...a) { this.posted.push(a); } };
  w.window = w;
  return w;
}

function makeWin(href = 'https://gx.1brink.me/play/1') {
  const calls = [];
  class XMLHttpRequest { open(...a) { this.args = a; } }
  class Element { setAttribute(n, v) { (this.attrs ||= {})[n] = String(v); } }
  class HTMLElement extends Element {}
  class HTMLIFrameElement extends HTMLElement {}
  accessor(HTMLIFrameElement, 'src');
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
    get() { return this._cw || null; }, configurable: true, enumerable: true,
  });
  class HTMLImageElement extends HTMLElement {}
  accessor(HTMLImageElement, 'src');
  class HTMLAnchorElement extends HTMLElement {}
  accessor(HTMLAnchorElement, 'href');
  class HTMLFormElement extends HTMLElement {}
  accessor(HTMLFormElement, 'action');
  class MessageEvent {
    constructor(type, init = {}) { this.type = type; this._o = init.origin; this._s = init.source; }
    get origin() { return this._o; }
    get source() { return this._s; }
  }
  class WebSocket { constructor(url, p) { this.url = url; this.p = p; } }
  WebSocket.OPEN = 1;
  class EventSource { constructor(url) { this.url = url; } }
  class Worker { constructor(url) { this.url = url; } }
  const win = {
    location: { href, origin: new URL(href).origin },
    fetch(...a) { calls.push(['fetch', ...a]); return 'resp'; },
    open(...a) { calls.push(['open', ...a]); return null; },
    postMessage(...a) { calls.push(['pm', ...a]); },
    navigator: { sendBeacon(...a) { calls.push(['beacon', ...a]); return true; } },
    Request, URL,
    XMLHttpRequest, Element, HTMLElement, HTMLIFrameElement, HTMLImageElement,
    HTMLAnchorElement, HTMLFormElement, MessageEvent, WebSocket, EventSource, Worker,
  };
  win.window = win;
  win.parent = win;
  return { win, calls };
}

test('fetch maps cross-origin URLs and leaves the rest alone', async () => {
  const { win, calls } = makeWin();
  installShim(win, { base: B }, LIB);
  assert.equal(win.fetch('https://galaxy.click/api/x'), 'resp');
  win.fetch('/api/x');
  win.fetch('blob:x');
  win.fetch('https://gx.1brink.me/same');
  win.fetch(new URL('https://a.github.io/s.json'));
  await win.fetch(new Request('https://galaxy.click/api/r', { method: 'POST' }));
  win.fetch('http://[bad');
  assert.equal(calls[0][1], 'https://gx.1brink.me/api/x');
  assert.equal(calls[1][1], '/api/x');
  assert.equal(calls[2][1], 'blob:x');
  assert.equal(calls[3][1], 'https://gx.1brink.me/same');
  assert.equal(calls[4][1], 'https://h-a-1github-1io.1brink.me/s.json');
  assert.ok(calls[5][1] instanceof Request);
  assert.equal(calls[5][1].url, 'https://gx.1brink.me/api/r');
  assert.equal(calls[5][1].method, 'POST');
  assert.equal(calls[6][1], 'http://[bad');
});

test('installing twice wraps once', () => {
  const { win, calls } = makeWin();
  installShim(win, { base: B }, LIB);
  const f = win.fetch;
  installShim(win, { base: B }, LIB);
  assert.equal(win.fetch, f);
  win.fetch('https://galaxy.click/a');
  assert.equal(calls.length, 1);
  assert.equal(Object.keys(win).includes('__1b'), false);
  assert.equal(win.__1b, true);
});

test('XHR, beacon, open, sockets and workers', () => {
  const { win, calls } = makeWin();
  installShim(win, { base: B }, LIB);
  const x = new win.XMLHttpRequest();
  x.open('GET', 'https://galaxy.click/x', true);
  assert.deepEqual(x.args, ['GET', 'https://gx.1brink.me/x', true]);
  x.open('GET', 'rel/x');
  assert.deepEqual(x.args, ['GET', 'rel/x']);
  win.navigator.sendBeacon('https://galaxy.click/b', 'd');
  win.open('https://a.github.io/', '_blank');
  assert.deepEqual(calls[0], ['beacon', 'https://gx.1brink.me/b', 'd']);
  assert.deepEqual(calls[1], ['open', 'https://h-a-1github-1io.1brink.me/', '_blank']);
  const ws = new win.WebSocket('wss://galaxy.click/ws', ['p']);
  assert.equal(ws.url, 'wss://gx.1brink.me/ws');
  assert.deepEqual(ws.p, ['p']);
  assert.equal(new win.WebSocket('ws://a.github.io/s').url, 'wss://h-a-1github-1io.1brink.me/s');
  assert.equal(new win.WebSocket('wss://gx.1brink.me/ws').url, 'wss://gx.1brink.me/ws');
  assert.ok(ws instanceof win.WebSocket);
  assert.equal(win.WebSocket.OPEN, 1);
  assert.equal(new win.EventSource('https://galaxy.click/e').url, 'https://gx.1brink.me/e');
  assert.equal(new win.Worker('/w.js').url, '/w.js');
});

test('property setters and setAttribute', () => {
  const { win } = makeWin();
  installShim(win, { base: B }, LIB);
  const f = new win.HTMLIFrameElement();
  f.src = 'https://a.github.io/';
  assert.equal(f.src, 'https://h-a-1github-1io.1brink.me/');
  f.src = 'about:blank';
  assert.equal(f.src, 'about:blank');
  const img = new win.HTMLImageElement();
  img.src = 'pic.png';
  assert.equal(img.src, 'pic.png');
  const a = new win.HTMLAnchorElement();
  a.href = 'https://galaxy.click/play/5';
  assert.equal(a.href, 'https://gx.1brink.me/play/5');
  const form = new win.HTMLFormElement();
  form.action = 'https://galaxy.click/login';
  assert.equal(form.action, 'https://gx.1brink.me/login');
  const el = new win.HTMLElement();
  el.setAttribute('SRC', 'https://a.github.io/x.js');
  el.setAttribute('title', 'https://a.github.io/x.js');
  assert.equal(el.attrs.SRC, 'https://h-a-1github-1io.1brink.me/x.js');
  assert.equal(el.attrs.title, 'https://a.github.io/x.js');
});

test('missing classes are skipped silently', () => {
  const win = { location: { href: 'https://gx.1brink.me/', origin: 'https://gx.1brink.me' } };
  win.window = win;
  win.parent = win;
  assert.doesNotThrow(() => installShim(win, { base: B }, LIB));
});

test('MessageEvent origin reports the real origin', () => {
  const { win } = makeWin('https://h-b-1github-1io.1brink.me/');
  installShim(win, { base: B }, LIB);
  const e = new win.MessageEvent('message', { origin: 'https://h-a-1github-1io.1brink.me' });
  assert.equal(e.origin, 'https://a.github.io');
  // on game pages galaxy is gx everywhere
  assert.equal(new win.MessageEvent('message', { origin: 'https://gx.1brink.me' }).origin, 'https://gx.1brink.me');
  assert.equal(new win.MessageEvent('message', { origin: 'null' }).origin, 'null');
});

test('MessageEvent origin on the galaxy page maps game hosts to real ones', () => {
  const { win } = makeWin('https://gx.1brink.me/play/1');
  installShim(win, { base: B, galaxyPage: true }, LIB);
  assert.equal(new win.MessageEvent('message', { origin: 'https://h-a-1github-1io.1brink.me' }).origin, 'https://a.github.io');
  assert.equal(new win.MessageEvent('message', { origin: 'https://gx.1brink.me' }).origin, 'https://gx.1brink.me');
});

test('shimTag passes the galaxyPage flag', () => {
  for (const [flag, want] of [[true, 'https://galaxy.click'], [false, 'https://gx.1brink.me']]) {
    const body = shimTag(B, { galaxyPage: flag }).replace(/^<script>|<\/script>$/g, '');
    // a game page that is not our own origin: only the flag decides how gx is reported
    const { win } = makeWin('https://h-a-1github-1io.1brink.me/');
    vm.runInNewContext(body, { window: win, URL });
    assert.equal(new win.MessageEvent('message', { origin: 'https://gx.1brink.me' }).origin, want, String(flag));
  }
});

test('game script talks to galaxy as gx: cloud save round trip', () => {
  const { win } = makeWin('https://h-a-1github-1io.1brink.me/game/');
  const realParent = makeRemote();
  win.parent = realParent;
  const listeners = [];
  win.addEventListener = (type, fn) => { if (type === 'message') listeners.push(fn); };
  const shimBody = shimTag(B, { galaxyPage: false }).replace(/^<script>|<\/script>$/g, '');
  vm.runInNewContext(shimBody, { window: win, URL });
  const src = "parent.postMessage(d,'https://galaxy.click');"
    + "addEventListener('message',e=>{if(e.origin==='https://galaxy.click')ok()})";
  const game = rewriteJsOrigin(src, B);
  let fired = 0;
  vm.runInNewContext(game, {
    parent: win.parent, addEventListener: win.addEventListener, d: { save: 1 }, ok: () => { fired++; },
  });
  assert.equal(realParent.posted.length, 1);
  assert.equal(realParent.posted[0][1], 'https://gx.1brink.me');
  for (const fn of listeners) fn(new win.MessageEvent('message', { origin: 'https://gx.1brink.me', source: realParent }));
  assert.equal(fired, 1);
});

test('iframe contentWindow postMessage and source identity', () => {
  const { win } = makeWin();
  installShim(win, { base: B }, LIB);
  const real = makeRemote();
  const f = new win.HTMLIFrameElement();
  f._cw = real;
  // source read before contentWindow is ever touched
  const early = new win.MessageEvent('message', { source: real });
  assert.equal(early.source === f.contentWindow, true);
  assert.equal(f.contentWindow, f.contentWindow);
  assert.notEqual(f.contentWindow, real);
  f.contentWindow.postMessage('m', 'https://a.github.io');
  f.contentWindow.postMessage('n', '*');
  f.contentWindow.postMessage('o', '/');
  f.contentWindow.postMessage('p', { targetOrigin: 'https://galaxy.click' });
  assert.deepEqual(real.posted[0], ['m', 'https://h-a-1github-1io.1brink.me']);
  assert.deepEqual(real.posted[1], ['n', '*']);
  assert.deepEqual(real.posted[2], ['o', '/']);
  assert.deepEqual(real.posted[3], ['p', { targetOrigin: 'https://gx.1brink.me' }]);
  assert.equal(f.contentWindow.postMessage, f.contentWindow.postMessage);
  const e = new win.MessageEvent('message', { source: real });
  assert.equal(e.source, f.contentWindow);
  const port = { port: true };
  assert.equal(new win.MessageEvent('message', { source: port }).source, port);
  assert.equal(new win.MessageEvent('message', { source: null }).source, null);
  assert.equal(new win.HTMLIFrameElement().contentWindow, null);
});

test('same-window postMessage and parent', () => {
  const { win, calls } = makeWin('https://h-a-1github-1io.1brink.me/game/');
  const realParent = makeRemote();
  win.parent = realParent;
  installShim(win, { base: B }, LIB);
  win.postMessage('x', 'https://a.github.io');
  assert.deepEqual(calls[0], ['pm', 'x', 'https://h-a-1github-1io.1brink.me']);
  assert.equal(win.parent, win.parent);
  win.parent.postMessage('save', 'https://galaxy.click');
  assert.deepEqual(realParent.posted[0], ['save', 'https://gx.1brink.me']);
  const e = new win.MessageEvent('message', { source: realParent, origin: 'https://gx.1brink.me' });
  assert.equal(e.source, win.parent);
  assert.equal(e.origin, 'https://gx.1brink.me');
});

test('top window keeps its own parent', () => {
  const { win } = makeWin();
  installShim(win, { base: B }, LIB);
  assert.equal(win.parent, win);
});

test('shimTag is one self-contained ASCII inline script', () => {
  const tag = shimTag(B);
  assert.match(tag, /^<script>[\s\S]*<\/script>$/);
  assert.equal(/[^\x00-\x7f]/.test(tag), false);
  const body = tag.replace(/^<script>|<\/script>$/g, '');
  assert.equal(/<\/script/i.test(body), false);
  assert.doesNotThrow(() => new Function(body));
  // runs in a bare context and wires up the page
  const { win, calls } = makeWin();
  vm.runInNewContext(body, { window: win, URL });
  win.fetch('https://galaxy.click/api/x');
  assert.equal(calls[0][1], 'https://gx.1brink.me/api/x');
  assert.equal(win.__1b, true);
  const leaked = Object.keys(win).filter((k) => /Host|ProxyUrl|installShim/.test(k));
  assert.deepEqual(leaked, []);
});

test('fetch keeps the body of a non-GET Request', async () => {
  const { win, calls } = makeWin();
  installShim(win, { base: B }, LIB);
  const req = new Request('https://galaxy.click/api/save', {
    method: 'POST', body: 'payload-123', headers: { 'content-type': 'text/plain', 'x-k': 'v' },
  });
  await win.fetch(req);
  const sent = calls[0][1];
  assert.ok(sent instanceof Request);
  assert.equal(sent.url, 'https://gx.1brink.me/api/save');
  assert.equal(sent.method, 'POST');
  assert.equal(sent.headers.get('x-k'), 'v');
  assert.equal(await sent.text(), 'payload-123');
  // GET stays synchronous and keeps the method
  win.fetch(new Request('https://galaxy.click/g', { method: 'HEAD' }));
  assert.equal(calls[1][1].url, 'https://gx.1brink.me/g');
  assert.equal(calls[1][1].method, 'HEAD');
});

test('fetch falls back to the original arguments when rebuilding fails', async () => {
  const { win, calls } = makeWin();
  installShim(win, { base: B }, LIB);
  const req = new Request('https://galaxy.click/api/save', { method: 'POST', body: 'x' });
  await req.text(); // body used: clone() now throws
  await win.fetch(req, { a: 1 });
  assert.equal(calls[0][1], req);
  assert.deepEqual(calls[0][2], { a: 1 });
});

test('MessageEvent origin equal to our own origin stays as is', () => {
  const { win } = makeWin('https://gx.1brink.me/play/1');
  installShim(win, { base: B }, LIB);
  assert.equal(new win.MessageEvent('message', { origin: 'https://gx.1brink.me' }).origin, 'https://gx.1brink.me');
  assert.equal(new win.MessageEvent('message', { origin: 'https://h-a-1github-1io.1brink.me' }).origin, 'https://a.github.io');
});

test('win.open result and opener are proxied windows', () => {
  const { win } = makeWin('https://h-a-1github-1io.1brink.me/');
  const popup = makeRemote();
  const realOpener = makeRemote();
  win.open = function () { return popup; };
  win.opener = realOpener;
  installShim(win, { base: B }, LIB);
  const w = win.open('https://galaxy.click/');
  w.postMessage('hi', 'https://galaxy.click');
  assert.deepEqual(popup.posted[0], ['hi', 'https://gx.1brink.me']);
  assert.equal(new win.MessageEvent('message', { source: popup }).source, w);
  assert.equal(win.opener, win.opener);
  win.opener.postMessage('o', 'https://a.github.io');
  assert.deepEqual(realOpener.posted[0], ['o', 'https://h-a-1github-1io.1brink.me']);
  const { win: w2 } = makeWin();
  w2.opener = null;
  installShim(w2, { base: B }, LIB);
  assert.equal(w2.opener, null);
});

test('proxy get respects non-configurable non-writable data properties', () => {
  const { win } = makeWin();
  installShim(win, { base: B }, LIB);
  const real = makeRemote();
  const fixed = () => 1; // no prototype: would normally be bound
  Object.defineProperty(real, 'fixed', { value: fixed, writable: false, configurable: false });
  const f = new win.HTMLIFrameElement();
  f._cw = real;
  assert.equal(f.contentWindow.fixed, fixed);
});

test('shimTag escapes <!-- and defines a local __name', () => {
  const tag = shimTag(B);
  assert.equal(tag.includes('<!--'), false);
  const body = tag.replace(/^<script>|<\/script>$/g, '');
  assert.match(body, /^\(function\(\)\{\s*var __name = function \(f\) \{ return f; \};/);
});

test('non-GET Request is rebuilt from a plain init with a buffered body', async () => {
  const { win, calls } = makeWin();
  const inits = [];
  win.Request = class extends Request {
    constructor(u, init) { super(u, init); inits.push(init); }
  };
  installShim(win, { base: B }, LIB);
  const req = new win.Request('https://galaxy.click/api/save', { method: 'PUT', body: 'abc' });
  inits.length = 0;
  await win.fetch(req);
  assert.equal(inits.length, 1);
  assert.equal(inits[0] instanceof Request, false);
  assert.equal(inits[0].method, 'PUT');
  assert.ok(inits[0].body instanceof ArrayBuffer);
  assert.equal(await calls[0][1].text(), 'abc');
});
