// Seul usage : ednid-link.js, qui parle au launcher Ednid Factory. Sur PC c'est une petite adresse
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
module.exports = {
  request,
  get(options, cb) {
    const r = request(options, cb);
    setTimeout(() => r.end(), 0);
    return r;
  },
};
