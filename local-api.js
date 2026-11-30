// Ednid Factory — API locale pour les logiciels (présence détaillée et succès).
//
// Les logiciels envoient ce qu'ils font au launcher par HTTP sur 127.0.0.1 :
//   POST /v1/activity        { exe | app, details, state, startedAt, join: { secret, label } }
//   POST /v1/activity/clear  { exe | app }
//   POST /v1/achievement     { exe | app, id, name, description }
//   GET  /v1/ping
// Le port est écrit dans %APPDATA%\Ednid Factory\presence.json (47615 par défaut).
// Voir sdk/ednid-presence.js.
//
// Sécurité : écoute seulement sur 127.0.0.1, refuse les requêtes envoyées par un
// navigateur (en-tête Origin, Host inattendu, pas de JSON), corps limité à 8 Ko.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const DEFAULT_PORT = 47615;
const MAX_BODY = 8 * 1024;

// Texte affichable : sans caractères de contrôle, longueur limitée
function clean(v, max = 128) {
  if (v == null) return '';
  return String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

// Secret de « Rejoindre » : transmis tel quel au jeu en argument, donc très restreint
function cleanSecret(v) {
  const s = String(v || '');
  return /^[A-Za-z0-9._:~-]{1,200}$/.test(s) ? s : null;
}

function cleanActivity(body) {
  const out = {
    details: clean(body.details),
    state: clean(body.state),
  };
  const started = Number(body.startedAt);
  if (Number.isFinite(started) && started > 0) {
    // secondes ou millisecondes acceptées
    out.startedAt = started < 1e12 ? Math.round(started * 1000) : Math.round(started);
  }
  if (body.join && typeof body.join === 'object') {
    const secret = cleanSecret(body.join.secret);
    if (secret) out.join = { secret, label: clean(body.join.label, 40) || 'Rejoindre' };
  }
  return out;
}

function cleanAchievement(body) {
  const id = String(body.id || '');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) return null;
  const name = clean(body.name, 80);
  if (!name) return null;
  return { id, name, description: clean(body.description, 160) };
}

/**
 * opts :
 *   resolveApp(body) -> id | null   (trouve le logiciel par son exécutable ou son id)
 *   onActivity(id, activity), onClear(id), onAchievement(id, achievement) -> bool (nouveau ?)
 *   version : version du launcher
 *   portFile : fichier où écrire le port choisi
 *   port : port souhaité (défaut 47615 ; essaie les 4 suivants s'il est pris)
 */
function createLocalApi(opts) {
  const base = opts.port || DEFAULT_PORT;
  let server = null;
  let port = null;

  function reply(res, code, obj) {
    const json = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(json);
  }

  function handler(req, res) {
    // Une page web ne doit pas pouvoir écrire la présence de l'utilisateur
    if (req.headers.origin) return reply(res, 403, { ok: false, error: 'origin' });
    const host = String(req.headers.host || '');
    if (host && host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return reply(res, 403, { ok: false, error: 'host' });

    const url = (req.url || '').split('?')[0];
    if (req.method === 'GET' && url === '/v1/ping') return reply(res, 200, { ok: true, launcher: 'ednid-factory', version: opts.version || '' });
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method' });
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return reply(res, 415, { ok: false, error: 'json' });

    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reply(res, 413, { ok: false, error: 'too-large' });
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        return reply(res, 400, { ok: false, error: 'bad-json' });
      }
      if (!body || typeof body !== 'object') return reply(res, 400, { ok: false, error: 'bad-json' });
      const id = opts.resolveApp(body);
      if (!id) return reply(res, 404, { ok: false, error: 'unknown-app' });
      try {
        if (url === '/v1/activity') {
          opts.onActivity(id, cleanActivity(body));
          return reply(res, 200, { ok: true, app: id });
        }
        if (url === '/v1/activity/clear') {
          opts.onClear(id);
          return reply(res, 200, { ok: true, app: id });
        }
        if (url === '/v1/achievement') {
          const a = cleanAchievement(body);
          if (!a) return reply(res, 400, { ok: false, error: 'bad-achievement' });
          const isNew = opts.onAchievement(id, a);
          return reply(res, 200, { ok: true, app: id, new: !!isNew });
        }
      } catch (e) {
        return reply(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
      return reply(res, 404, { ok: false, error: 'not-found' });
    });
  }

  function listenOn(p) {
    return new Promise((resolve, reject) => {
      const s = http.createServer(handler);
      s.once('error', reject);
      s.listen(p, '127.0.0.1', () => resolve(s));
    });
  }

  async function start() {
    for (let p = base; p < base + 5; p++) {
      try {
        port = p;
        server = await listenOn(p);
        if (opts.portFile) {
          await fs.promises.mkdir(path.dirname(opts.portFile), { recursive: true });
          await fs.promises.writeFile(opts.portFile, JSON.stringify({ port: p, pid: process.pid }), 'utf8');
        }
        return p;
      } catch {
        server = null;
      }
    }
    port = null;
    return null;
  }

  function stop() {
    if (server) server.close();
    server = null;
    if (opts.portFile) {
      try {
        fs.unlinkSync(opts.portFile);
      } catch {
        /* déjà absent */
      }
    }
  }

  return { start, stop, get port() { return port; } };
}

module.exports = { createLocalApi, cleanActivity, cleanAchievement, cleanSecret, DEFAULT_PORT };
