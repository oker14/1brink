// In-page script. The Worker rewrites static HTML; this catches URLs that page
// scripts build at runtime and keeps postMessage origins working between the
// proxied galaxy host and proxied game hosts.
//
// installShim is serialized with Function.prototype.toString(), so it must only
// use its arguments and standard browser globals.

import { encodeHost, decodeHost, toProxyUrl, fromProxyUrl } from './hosts.js';

export function installShim(win, cfg, lib) {
  if (!win || win.__1b) return;
  try {
    Object.defineProperty(win, '__1b', { value: true, enumerable: false, configurable: false, writable: false });
  } catch (e) {
    return;
  }
  var base = cfg.base;
  var toP = lib.toProxyUrl;
  var fromP = lib.fromProxyUrl;
  var U = win.URL || URL;
  var slice = Array.prototype.slice;

  // Map a URL-ish argument. Returns the original argument when nothing changes.
  function map(u, ws) {
    try {
      if (u == null) return u;
      var r = new U(String(u), win.location.href);
      var p = r.protocol;
      var h;
      if (p === 'http:' || p === 'https:') h = r.href;
      else if (ws && (p === 'ws:' || p === 'wss:')) h = 'https:' + r.href.slice(p.length);
      else return u;
      if (new U(h).origin === win.location.origin) return u;
      var m = toP(h, base);
      if (typeof m !== 'string' || m === h) return u;
      return ws ? 'wss:' + m.slice(m.indexOf(':') + 1) : m;
    } catch (e) {
      return u;
    }
  }

  function mapOrigin(t) {
    try {
      if (typeof t !== 'string' || t === '*' || t === '/') return t;
      var m = toP(t, base);
      return typeof m === 'string' ? m : t;
    } catch (e) {
      return t;
    }
  }

  function mapPostArgs(args) {
    var a = slice.call(args);
    if (typeof a[1] === 'string') a[1] = mapOrigin(a[1]);
    else if (a[1] && typeof a[1] === 'object' && typeof a[1].targetOrigin === 'string') {
      var o = {};
      for (var k in a[1]) o[k] = a[1][k];
      o.targetOrigin = mapOrigin(o.targetOrigin);
      a[1] = o;
    }
    return a;
  }

  function wrapMethod(obj, name, argIndex, ws) {
    try {
      var orig = obj && obj[name];
      if (typeof orig !== 'function') return;
      obj[name] = function () {
        var a = slice.call(arguments);
        if (a.length > argIndex) a[argIndex] = map(a[argIndex], ws);
        return orig.apply(this, a);
      };
    } catch (e) {}
  }

  function wrapCtor(name, ws) {
    try {
      var Orig = win[name];
      if (typeof Orig !== 'function') return;
      var W = function () {
        var a = slice.call(arguments);
        if (a.length > 0) a[0] = map(a[0], ws);
        var nt = new.target;
        return Reflect.construct(Orig, a, !nt || nt === W ? Orig : nt);
      };
      W.prototype = Orig.prototype;
      Object.setPrototypeOf(W, Orig);
      Object.defineProperty(W, 'name', { value: name, configurable: true });
      win[name] = W;
    } catch (e) {}
  }

  function patchSetter(cls, prop) {
    try {
      var C = win[cls];
      if (!C || !C.prototype) return;
      var d = Object.getOwnPropertyDescriptor(C.prototype, prop);
      if (!d || !d.set || !d.configurable) return;
      var set = d.set;
      Object.defineProperty(C.prototype, prop, {
        get: d.get,
        set: function (v) { set.call(this, map(v)); },
        enumerable: d.enumerable,
        configurable: true,
      });
    } catch (e) {}
  }

  function patchGetter(cls, prop, fn) {
    try {
      var C = win[cls];
      if (!C || !C.prototype) return;
      var d = Object.getOwnPropertyDescriptor(C.prototype, prop);
      if (!d || !d.get || !d.configurable) return;
      var get = d.get;
      Object.defineProperty(C.prototype, prop, {
        get: function () { return fn(get.call(this)); },
        set: d.set,
        enumerable: d.enumerable,
        configurable: true,
      });
    } catch (e) {}
  }

  // fetch: string, URL or Request.
  try {
    var oFetch = win.fetch;
    if (typeof oFetch === 'function') {
      win.fetch = function () {
        var orig = slice.call(arguments);
        var a = slice.call(arguments);
        try {
          var R = win.Request;
          if (R && a[0] instanceof R) {
            var req = a[0];
            var m = map(req.url);
            if (m !== req.url) {
              var method = String(req.method || 'GET').toUpperCase();
              if (method === 'GET' || method === 'HEAD') {
                a[0] = new R(m, req);
              } else {
                return req.clone().arrayBuffer().then(function (buf) {
                  var init = { method: req.method, body: buf };
                  var keys = ['headers', 'credentials', 'mode', 'cache', 'redirect', 'referrer',
                    'referrerPolicy', 'integrity', 'keepalive', 'signal'];
                  for (var k = 0; k < keys.length; k++) {
                    if (keys[k] in req && req[keys[k]] !== undefined) init[keys[k]] = req[keys[k]];
                  }
                  // navigate mode cannot be used to build a Request
                  if (init.mode === 'navigate') delete init.mode;
                  a[0] = new R(m, init);
                  return a;
                }).then(function (args) {
                  return oFetch.apply(win, args);
                }, function () {
                  return oFetch.apply(win, orig);
                });
              }
            }
          } else if (a.length > 0) {
            a[0] = map(a[0]);
          }
        } catch (e) {
          return oFetch.apply(win, orig);
        }
        return oFetch.apply(win, a);
      };
    }
  } catch (e) {}

  if (win.XMLHttpRequest) wrapMethod(win.XMLHttpRequest.prototype, 'open', 1, false);
  wrapCtor('WebSocket', true);
  wrapCtor('EventSource', false);
  wrapCtor('Worker', false);
  wrapCtor('SharedWorker', false);
  try {
    var nav = win.navigator;
    if (nav && typeof nav.sendBeacon === 'function') {
      var oBeacon = nav.sendBeacon;
      nav.sendBeacon = function () {
        var a = slice.call(arguments);
        if (a.length > 0) a[0] = map(a[0]);
        return oBeacon.apply(nav, a);
      };
    }
  } catch (e) {}
  try {
    var oOpen = win.open;
    if (typeof oOpen === 'function') {
      win.open = function () {
        var a = slice.call(arguments);
        if (a.length > 0) a[0] = map(a[0]);
        return proxyFor(oOpen.apply(win, a));
      };
    }
  } catch (e) {}

  var srcClasses = ['HTMLIFrameElement', 'HTMLImageElement', 'HTMLScriptElement', 'HTMLSourceElement', 'HTMLMediaElement', 'HTMLEmbedElement'];
  for (var i = 0; i < srcClasses.length; i++) patchSetter(srcClasses[i], 'src');
  patchSetter('HTMLLinkElement', 'href');
  patchSetter('HTMLAnchorElement', 'href');
  patchSetter('HTMLFormElement', 'action');

  try {
    var EP = win.Element && win.Element.prototype;
    var oSetAttr = EP && EP.setAttribute;
    if (typeof oSetAttr === 'function') {
      EP.setAttribute = function (name, value) {
        var a = slice.call(arguments);
        try {
          var n = String(name).toLowerCase();
          if (n === 'src' || n === 'href' || n === 'action') a[1] = map(value);
        } catch (e) {}
        return oSetAttr.apply(this, a);
      };
    }
  } catch (e) {}

  // postMessage: other windows are handed out as cached proxies so that their
  // postMessage maps targetOrigin, while identity checks keep working.
  var proxies = new WeakMap();

  function isForeignWindow(w) {
    try {
      return !!w && typeof w === 'object' && w !== win && w.window === w;
    } catch (e) {
      return false;
    }
  }

  function proxyFor(real) {
    if (!real || typeof real !== 'object' || real === win) return real;
    var p = proxies.get(real);
    if (p) return p;
    var bound = new Map();
    var post = function () {
      return real.postMessage.apply(real, mapPostArgs(arguments));
    };
    p = new Proxy(real, {
      get: function (t, prop) {
        if (prop === 'postMessage') return post;
        var v = Reflect.get(real, prop);
        try {
          var od = Reflect.getOwnPropertyDescriptor(real, prop);
          if (od && !od.configurable && 'value' in od && !od.writable) return v;
        } catch (e) {}
        // Native methods need the real window as `this`. Constructors and
        // page functions (which have a prototype) are returned as they are.
        if (typeof v === 'function' && !Object.prototype.hasOwnProperty.call(v, 'prototype')) {
          var b = bound.get(prop);
          if (!b || b.f !== v) {
            b = { f: v, w: v.bind(real) };
            bound.set(prop, b);
          }
          return b.w;
        }
        return v;
      },
      set: function (t, prop, value) {
        return Reflect.set(real, prop, value);
      },
    });
    proxies.set(real, p);
    return p;
  }

  patchGetter('HTMLIFrameElement', 'contentWindow', function (w) { return w ? proxyFor(w) : w; });
  patchGetter('MessageEvent', 'source', function (s) {
    var p = s && typeof s === 'object' ? proxies.get(s) : null;
    if (p) return p;
    return isForeignWindow(s) ? proxyFor(s) : s;
  });
  // On game pages galaxy is known by its proxy origin everywhere (game scripts
  // are rewritten to match), so only the galaxy page maps it back.
  var gxOrigin = toP('https://galaxy.click', base);
  var galaxyPage = !!cfg.galaxyPage;
  patchGetter('MessageEvent', 'origin', function (o) {
    try {
      if (o === win.location.origin) return o;
      if (!galaxyPage && o === gxOrigin) return o;
      return fromP(o, base);
    } catch (e) {
      return o;
    }
  });

  try {
    var oPost = win.postMessage;
    if (typeof oPost === 'function') {
      win.postMessage = function () {
        return oPost.apply(win, mapPostArgs(arguments));
      };
    }
  } catch (e) {}

  try {
    var realParent = win.parent;
    if (realParent && realParent !== win) {
      var parentProxy = proxyFor(realParent);
      Object.defineProperty(win, 'parent', {
        get: function () { return parentProxy; },
        configurable: true,
        enumerable: true,
      });
    }
  } catch (e) {}

  try {
    var realOpener = win.opener;
    if (realOpener && realOpener !== win) {
      var openerProxy = proxyFor(realOpener);
      Object.defineProperty(win, 'opener', {
        get: function () { return openerProxy; },
        set: function (v) {
          // assigning opener (usually null) replaces it, as in browsers
          Object.defineProperty(win, 'opener', { value: v, writable: true, configurable: true, enumerable: true });
        },
        configurable: true,
        enumerable: true,
      });
    }
  } catch (e) {}
}

// One inline <script> that defines the host helpers and installShim inside an
// IIFE and runs it against the page window. The local __name covers helper
// calls a bundler may have added to the serialized functions.
export function shimTag(base, { galaxyPage = false } = {}) {
  const fns = [encodeHost, decodeHost, toProxyUrl, fromProxyUrl, installShim];
  const body =
    fns.map(String).join('\n') +
    '\n' + installShim.name + '(window,{base:' + JSON.stringify(String(base)) +
    ',galaxyPage:' + (galaxyPage ? 'true' : 'false') + '},' +
    '{toProxyUrl:' + toProxyUrl.name + ',fromProxyUrl:' + fromProxyUrl.name + '});';
  const js = ('(function(){\nvar __name = function (f) { return f; };\n' + body + '\n})();')
    .replace(/<\/(script)/gi, '<\\/$1')
    .replace(/<!--/g, '<\\!--')
    .replace(/[\u0080-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return '<script>' + js + '</script>';
}
