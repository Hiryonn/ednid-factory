// Ednid Factory — API locale pour les logiciels.
//
// Les logiciels parlent au launcher par HTTP sur 127.0.0.1 (port dans
// %APPDATA%\Ednid Factory\presence.json, 47615 par défaut) :
//   GET  /v1/ping
//   GET  /v1/preferences              thème, couleur d'accent, langue
//   GET  /v1/preferences/stream       les mêmes, en direct (text/event-stream)
//   GET  /v1/account                  compte Ednid connecté au launcher (en-tête X-Ednid-Key obligatoire)
//   POST /v1/activity                 { exe | app, details, state, startedAt, join: { secret, label } }
//   POST /v1/activity/clear           { exe | app }
//   POST /v1/achievement              { exe | app, id, name, description, tier? }  (tier : bronze, argent, or, platine)
//   POST /v1/resume                   { exe | app, title, subtitle, image, resume }   (widget « Reprendre »)
//   POST /v1/resume/clear             { exe | app }
//   POST /v1/stat                     { exe | app, key, add | set, item? }              (succès Ednid, défis, Wrapped)
//                                     item : ce qui est compté (« Titre — Artiste ») pour le top de l'année
//   POST /v1/crashes/flush            un rapport de plantage attend dans <userData>/crashes (sdk/ednid-crash.js)
// Voir sdk/ednid-link.js.
//
// Sécurité : écoute seulement sur 127.0.0.1, refuse les requêtes envoyées par un
// navigateur (en-tête Origin, Host inattendu, pas de JSON). Le compte (jeton de
// connexion) n'est donné qu'avec la clé secrète que le launcher passe aux
// logiciels qu'il lance (variable d'environnement EDNID_LAUNCHER_KEY).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_PORT = 47615;
const MAX_BODY = 8 * 1024;
const MAX_RESUME_BODY = 400 * 1024; // une petite image comprise
const MAX_IMAGE = 300 * 1024; // data:image/... encodée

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

// Jeton « Reprendre » : rendu au logiciel en --ednid-resume=<jeton>. Chemins de fichier
// acceptés (PhotoDraw), mais pas de guillemets ni de caractères de contrôle.
function cleanResumeToken(v) {
  const s = String(v || '');
  if (!s || s.length > 1000) return null;
  if (/[\u0000-\u001f\u007f"]/.test(s)) return null;
  return s;
}

function cleanImage(v) {
  const s = String(v || '');
  if (!s) return '';
  if (s.length > MAX_IMAGE) return '';
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s) ? s : '';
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
  const tier = ['bronze', 'argent', 'or', 'platine'].includes(body.tier) ? body.tier : undefined; // rang du trophée
  return { id, name, description: clean(body.description, 160), ...(tier ? { tier } : {}) };
}

function cleanResume(body) {
  const resume = cleanResumeToken(body.resume);
  const title = clean(body.title, 100);
  if (!resume || !title) return null;
  return { title, subtitle: clean(body.subtitle, 140), image: cleanImage(body.image), resume };
}

// Compteur : { key, add } ajoute, { key, set } remplace. Valeurs bornées.
function cleanStat(body) {
  const key = String(body.key || '');
  if (!/^[a-z0-9_]{1,40}$/.test(key)) return null;
  const item = clean(body.item, 120);
  if (body.set != null) {
    const v = Number(body.set);
    if (!Number.isFinite(v) || v < 0 || v > 1e9) return null;
    return { key, mode: 'set', value: Math.round(v), ...(item ? { item } : {}) };
  }
  const v = Number(body.add);
  if (!Number.isFinite(v) || v <= 0 || v > 1e6) return null;
  return { key, mode: 'add', value: v, ...(item ? { item } : {}) };
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/**
 * opts :
 *   resolveApp(body) -> id | null   (trouve le logiciel par son exécutable ou son id)
 *   onActivity(id, activity), onClear(id), onAchievement(id, achievement) -> bool (nouveau ?)
 *   onResume(id, item | null), onStat(id, stat)
 *   getPreferences() -> { theme, accent, language }
 *   getAccount() -> objet du compte (ou { signedIn: false })
 *   key : clé secrète exigée pour /v1/account
 *   version : version du launcher
 *   portFile : fichier où écrire le port choisi
 *   port : port souhaité (défaut 47615 ; essaie les 4 suivants s'il est pris)
 */
function createLocalApi(opts) {
  const base = opts.port || DEFAULT_PORT;
  let server = null;
  let port = null;
  const streams = new Set(); // réponses /v1/preferences/stream ouvertes
  let keepAlive = null;

  function reply(res, code, obj) {
    const json = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(json);
  }

  function preferences() {
    return (opts.getPreferences && opts.getPreferences()) || { theme: 'dark', accent: '', language: 'fr' };
  }

  function openStream(res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`event: preferences\ndata: ${JSON.stringify(preferences())}\n\n`);
    streams.add(res);
    res.on('close', () => streams.delete(res));
    if (!keepAlive) {
      keepAlive = setInterval(() => {
        for (const s of streams) s.write(': ok\n\n');
      }, 25 * 1000);
      if (keepAlive.unref) keepAlive.unref();
    }
  }

  // À appeler quand le thème, l'accent ou la langue changent
  function broadcastPreferences() {
    const msg = `event: preferences\ndata: ${JSON.stringify(preferences())}\n\n`;
    for (const s of streams) s.write(msg);
  }

  function handler(req, res) {
    // Une page web ne doit pas pouvoir parler à l'API
    if (req.headers.origin) return reply(res, 403, { ok: false, error: 'origin' });
    const host = String(req.headers.host || '');
    if (host && host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return reply(res, 403, { ok: false, error: 'host' });

    const url = (req.url || '').split('?')[0];
    if (req.method === 'GET') {
      if (url === '/v1/ping') return reply(res, 200, { ok: true, launcher: 'ednid-factory', version: opts.version || '' });
      if (url === '/v1/preferences') return reply(res, 200, { ok: true, ...preferences() });
      if (url === '/v1/preferences/stream') return openStream(res);
      if (url === '/v1/account') {
        if (!opts.key || !sameSecret(req.headers['x-ednid-key'], opts.key)) return reply(res, 401, { ok: false, error: 'key' });
        const acc = (opts.getAccount && opts.getAccount()) || { signedIn: false };
        return reply(res, 200, { ok: true, ...acc });
      }
      return reply(res, 404, { ok: false, error: 'not-found' });
    }
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method' });
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return reply(res, 415, { ok: false, error: 'json' });

    const limit = url === '/v1/resume' ? MAX_RESUME_BODY : MAX_BODY;
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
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
      // Un rapport de plantage vient d'être écrit (le logiciel peut ne pas être connu du launcher)
      if (url === '/v1/crashes/flush') {
        if (opts.onCrashFlush) opts.onCrashFlush();
        return reply(res, 200, { ok: true });
      }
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
        if (url === '/v1/resume') {
          const r = cleanResume(body);
          if (!r) return reply(res, 400, { ok: false, error: 'bad-resume' });
          if (opts.onResume) opts.onResume(id, r);
          return reply(res, 200, { ok: true, app: id });
        }
        if (url === '/v1/resume/clear') {
          if (opts.onResume) opts.onResume(id, null);
          return reply(res, 200, { ok: true, app: id });
        }
        if (url === '/v1/stat') {
          const st = cleanStat(body);
          if (!st) return reply(res, 400, { ok: false, error: 'bad-stat' });
          const value = opts.onStat ? opts.onStat(id, st) : null;
          return reply(res, 200, { ok: true, app: id, value });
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
    for (const s of streams) s.end();
    streams.clear();
    clearInterval(keepAlive);
    keepAlive = null;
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

  return {
    start,
    stop,
    broadcastPreferences,
    get port() {
      return port;
    },
  };
}

module.exports = { createLocalApi, cleanActivity, cleanAchievement, cleanSecret, cleanResume, cleanStat, cleanResumeToken, DEFAULT_PORT };
