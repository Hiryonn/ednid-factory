// Premier usage : ednid-link.js, qui parle au launcher Ednid Factory. Sur PC c'est une petite adresse
// locale ; ici, on interroge l'application du launcher (LienLogiciels.java, même signature exigée).
'use strict';
const EventEmitter = require('events');
const { natif, on } = require('./natif.js');

const appearance = async () => {
  const p = await natif('launcher', { demande: 'preferences' });
  if (p && p.ok) localStorage.setItem('ednid-apparence', JSON.stringify({ theme: p.theme, accent: p.accent }));
  return p;
};

function reply(res, body) {
  res.emit('data', body);
  res.emit('end');
}

async function answer(req, route, cb) {
  const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {}, setEncoding() {}, resume() {} });
  if (route === '/v1/preferences') {
    const p = await appearance();
    cb(res);
    return reply(res, JSON.stringify(p));
  }
  if (route === '/v1/account') {
    const a = await natif('launcher', { demande: 'compte' });
    cb(res);
    return reply(res, JSON.stringify(a));
  }
  if (route === '/v1/preferences/stream') {
    let last = '';
    const push = async () => {
      if (req.closed) return;
      const s = JSON.stringify(await appearance().catch(() => null));
      if (s === last || s === 'null') return;
      last = s;
      res.emit('data', `data: ${s}\n\n`);
    };
    cb(res);
    on('retour', push); // l'apparence n'a pu changer que pendant qu'on était dans le launcher
    return push();
  }
  // Activité, « Reprendre », compteurs : pas encore suivis sur Android
  cb(res);
  reply(res, '{"ok":false}');
}

function request(options, cb) {
  const req = Object.assign(new EventEmitter(), {
    closed: false,
    write() {},
    destroy() {
      req.closed = true;
    },
    end() {
      const local = options.host === '127.0.0.1';
      (local ? answer(req, options.path, cb) : Promise.reject(new Error('Adresse non prise en charge'))).catch((e) => req.emit('error', e));
    },
  });
  return req;
}
// Second usage : un logiciel qui sert sa page par une petite adresse locale (PokeBank). La page est
// déjà là ; ses demandes (config.json, « local ») sont données telles quelles à ce serveur, sans réseau.
const local = (window.__ednidConfig || {}).local || [];
let opened = () => {};
if (local.length) {
  const ready = new Promise((ok) => {
    opened = (handler, key) => ok({ handler, key });
  });
  const pageFetch = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'https://local');
    if (url.host !== 'local' || !local.some((p) => (p.endsWith('/') ? url.pathname.startsWith(p) : url.pathname === p))) return pageFetch(input, options);
    const { handler, key } = await ready;
    const headers = {};
    // La clé passe par l'adresse de la page (#clé), inconnue quand celle-ci a démarré : on la complète
    for (const [k, v] of new Headers(options.headers || {})) headers[k] = v || key;
    const req = Object.assign(new EventEmitter(), { url: url.pathname + url.search, method: (options.method || 'GET').toUpperCase(), headers, destroy() {} });
    return new Promise((ok) => {
      const res = {
        writeHead(status, h) {
          Object.assign(res, { status, h });
        },
        end(body) {
          ok(new Response(body && body.length ? body : null, { status: res.status, headers: res.h }));
        },
      };
      handler(req, res);
      setTimeout(() => {
        if (options.body != null) req.emit('data', Buffer.from(options.body));
        req.emit('end');
      }, 0);
    });
  };
}

function createServer(handler) {
  let port = 0;
  return Object.assign(new EventEmitter(), {
    listen(p, _host, cb) {
      port = p || 47840;
      setTimeout(cb, 0);
    },
    address: () => ({ port }),
    close() {},
    handler,
  });
}

module.exports = {
  request,
  createServer(handler) {
    module.exports.current = createServer(handler);
    return module.exports.current;
  },
  /** BrowserWindow.loadURL('http://127.0.0.1:…/#clé') : le serveur du logiciel est prêt. */
  open(url) {
    if (module.exports.current) opened(module.exports.current.handler, new URL(url).hash.slice(1));
  },
  get(options, cb) {
    const r = request(options, cb);
    setTimeout(() => r.end(), 0);
    return r;
  },
};
