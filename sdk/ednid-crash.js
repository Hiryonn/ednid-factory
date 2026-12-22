// ednid-crash.js — rapports de plantage, à copier dans le processus principal de tes logiciels (Electron / Node).
// Intercepte les erreurs non gérées du processus principal et des pages, et les confie au launcher
// Ednid Factory, qui les envoie au serveur (table launcher_crashes) si la case
// « Envoyer les rapports de plantage » est cochée (Paramètres → Confidentialité, cochée par défaut).
//
//   // tout en haut de main.js, avant de créer les fenêtres :
//   require('./ednid-crash').install({ app: 'anirate', electron: require('electron') });
//
//   // une erreur attrapée qui mérite quand même d'être connue :
//   require('./ednid-crash').report(err);
//
// Envoyé : logiciel, version, type (main, page, renderer), message, pile d'appels, version de Windows.
// Jamais de donnée personnelle : le dossier utilisateur, le nom de session, le nom du PC, les
// adresses e-mail et les jetons sont effacés du message et de la pile avant d'écrire quoi que ce soit.
// Le rapport est écrit dans %APPDATA%\Ednid Factory\crashes (écriture immédiate, même si le logiciel
// s'arrête juste après) puis le launcher est prévenu ; s'il est fermé, il l'enverra à son prochain démarrage.
// Ne change pas le comportement du logiciel : une erreur fatale reste fatale (uncaughtExceptionMonitor).
// Sans launcher, ne lève jamais d'erreur.
// Source unique : ednid-factory/sdk. Ne modifie pas les copies dans les logiciels :
// corrige ici puis lance « npm run sdk » dans ednid-factory (voir sdk/README.md).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const MAX_PER_RUN = 20; // rapports au plus par lancement du logiciel
const MAX_QUEUE = 50; // fichiers en attente au plus (launcher fermé longtemps)
const MARK = '\u0001ednid-crash'; // préfixe des messages envoyés par le petit script des pages

const cfg = { app: '', version: '', dir: null, notify: null };
const seen = new Set();
let count = 0;
let installed = false;

/* ------------------------------ Anonymisation ------------------------------ */
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HOME = (() => {
  try {
    return os.homedir() || '';
  } catch {
    return '';
  }
})();
const USER = (() => {
  try {
    return os.userInfo().username || '';
  } catch {
    return process.env.USERNAME || '';
  }
})();
const HOST = (() => {
  try {
    return os.hostname() || '';
  } catch {
    return '';
  }
})();

function sanitize(value, max) {
  let t = String(value == null ? '' : value);
  if (HOME) {
    t = t.replace(new RegExp(escapeRe(HOME), 'gi'), '~');
    t = t.replace(new RegExp(escapeRe(HOME.replace(/\\/g, '/')), 'gi'), '~');
  }
  t = t.replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s'"`):]+/gi, '~'); // autre profil, chemin en file:///
  if (USER.length >= 3) t = t.replace(new RegExp(`(^|[^A-Za-z0-9])${escapeRe(USER)}(?=$|[^A-Za-z0-9])`, 'gi'), '$1<utilisateur>');
  if (HOST.length >= 3) t = t.replace(new RegExp(escapeRe(HOST), 'gi'), '<pc>');
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<e-mail>');
  t = t.replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '<jeton>');
  t = t.replace(/\b(sk|pk|ghp|gho|ghs|github_pat|xox[abp])_[A-Za-z0-9_]{12,}/g, '<jeton>');
  t = t.replace(/([?&#](?:access_token|refresh_token|token|key|apikey|code|password|secret)=)[^&\s]+/gi, '$1<masqué>');
  t = t.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  return t.slice(0, max);
}

/* ------------------------------ Contexte ------------------------------ */
function osLabel() {
  const r = os.release();
  if (process.platform !== 'win32') return `${os.type()} ${r} ${process.arch}`.slice(0, 80);
  const build = Number(r.split('.')[2]) || 0;
  const name = r.startsWith('10.') ? (build >= 22000 ? 'Windows 11' : 'Windows 10') : 'Windows';
  return `${name} (${r}) ${process.arch}`;
}

function appData() {
  return process.env.APPDATA || path.join(os.homedir(), ...(process.platform === 'darwin' ? ['Library', 'Application Support'] : ['AppData', 'Roaming']));
}

// Dossier du launcher (celui qui a presence.json), « Ednid Factory » par défaut
function queueDir() {
  if (cfg.dir) return cfg.dir;
  for (const folder of ['Ednid Factory', 'ednid-factory']) {
    if (fs.existsSync(path.join(appData(), folder, 'presence.json'))) return path.join(appData(), folder, 'crashes');
  }
  return path.join(appData(), 'Ednid Factory', 'crashes');
}

function readPort() {
  const env = Number(process.env.EDNID_API_PORT);
  if (Number.isInteger(env) && env > 0) return env;
  for (const folder of ['Ednid Factory', 'ednid-factory']) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(appData(), folder, 'presence.json'), 'utf8'));
      if (Number.isInteger(j.port)) return j.port;
    } catch {
      /* launcher jamais lancé */
    }
  }
  return 47615;
}

// Prévient le launcher qu'un rapport attend (il l'envoie s'il est ouvert)
function nudge() {
  if (cfg.notify) {
    try {
      cfg.notify();
    } catch {
      /* rien */
    }
    return;
  }
  try {
    const port = readPort();
    const data = Buffer.from(JSON.stringify({ exe: process.execPath, app: cfg.app }), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/v1/crashes/flush',
      method: 'POST',
      headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': data.length },
      timeout: 2000,
    });
    req.on('error', () => {});
    req.on('timeout', () => req.destroy());
    req.end(data);
  } catch {
    /* launcher absent : il lira le dossier à son prochain démarrage */
  }
}

/* ------------------------------ Rapport ------------------------------ */
function describe(error) {
  if (error instanceof Error || (error && typeof error === 'object' && 'message' in error)) {
    const name = error.name && error.name !== 'Error' ? `${error.name}: ` : '';
    const code = error.code && !String(error.message || '').includes(String(error.code)) ? ` (${error.code})` : '';
    return { message: `${name}${error.message || ''}${code}`, stack: typeof error.stack === 'string' ? error.stack : '' };
  }
  return { message: String(error), stack: '' };
}

// options : { kind: 'main' | 'page' | 'renderer' | 'launch' | 'exit', app, version, stack, prefix }
function report(error, options = {}) {
  try {
    const app = options.app || cfg.app || process.env.EDNID_GAME_ID || '';
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(app)) return false;
    const d = describe(error);
    let message = d.message.replace(/^Uncaught (\(in promise\) )?/, '').trim();
    if (options.prefix) message = `${options.prefix} : ${message}`;
    message = sanitize(message, 500).trim() || 'Erreur inconnue';
    const kind = ['main', 'page', 'renderer', 'launch', 'exit'].includes(options.kind) ? options.kind : 'main';
    const key = `${app}|${kind}|${message}`;
    if (seen.has(key) || count >= MAX_PER_RUN) return false; // la même erreur une seule fois par lancement
    seen.add(key);
    count++;
    const record = {
      v: 1,
      app,
      version: sanitize(options.version || cfg.version || '', 40),
      kind,
      message,
      stack: sanitize(options.stack || d.stack || '', 4000),
      os: osLabel(),
      at: new Date().toISOString(),
    };
    const dir = queueDir();
    fs.mkdirSync(dir, { recursive: true });
    if (fs.readdirSync(dir).length >= MAX_QUEUE) return false;
    const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`);
    fs.writeFileSync(file, JSON.stringify(record), 'utf8'); // synchrone : le processus peut s'arrêter juste après
    nudge();
    return true;
  } catch {
    return false; // un rapport ne doit jamais provoquer d'autre erreur
  }
}

/* ------------------------------ Pages (Electron) ------------------------------ */
// Petit script ajouté à chaque page : renvoie les erreurs non gérées, avec leur pile, par la console
const PAGE_HOOK = `(() => {
  if (window.__ednidCrash) return;
  window.__ednidCrash = 1;
  const send = (m, s) => { try { console.error(${JSON.stringify(MARK)} + JSON.stringify({ m: String(m || '').slice(0, 800), s: String(s || '').slice(0, 6000) })); } catch (e) {} };
  const text = (r) => (r && r.message !== undefined ? (r.name && r.name !== 'Error' ? r.name + ': ' : '') + r.message : String(r));
  window.addEventListener('error', (e) => { const r = e.error; send(r ? text(r) : e.message, r && r.stack); });
  window.addEventListener('unhandledrejection', (e) => { const r = e.reason; send('Promesse rejetée : ' + text(r), r && r.stack); });
})();`;

const watched = new WeakSet();
function watchContents(wc) {
  if (!wc || watched.has(wc)) return;
  watched.add(wc);
  try {
    if (typeof wc.getType === 'function' && wc.getType() === 'devtools') return;
  } catch {
    /* rien */
  }
  let hooked = false;
  wc.on('dom-ready', () => {
    hooked = false;
    wc.executeJavaScript(PAGE_HOOK, false).then(
      () => (hooked = true),
      () => {}
    );
  });
  wc.on('console-message', (...args) => {
    // Electron 33 : (event, level 0-3, message, line, sourceId) ; Electron 35+ : un objet event
    let level;
    let message;
    let line;
    let source;
    if (args[0] && typeof args[0].message === 'string') {
      ({ level, message, lineNumber: line, sourceId: source } = args[0]);
    } else [, level, message, line, source] = args;
    if (!(level === 3 || level === 'error') || typeof message !== 'string') return;
    if (message.startsWith(MARK)) {
      try {
        const j = JSON.parse(message.slice(MARK.length));
        report({ message: j.m, stack: j.s }, { kind: 'page' });
      } catch {
        /* message tronqué */
      }
      return;
    }
    // Avant que le script soit en place (erreur au chargement de la page) : message seul
    if (!hooked && /^Uncaught\b/.test(message)) {
      report({ message }, { kind: 'page', stack: source ? `${String(source).split(/[\\/]/).pop()}:${line}` : '' });
    }
  });
}

/* ------------------------------ Installation ------------------------------ */
// options : { app (identifiant du catalogue), version, electron (require('electron')),
//             dir (dossier d'attente, pour le launcher), notify (fonction, pour le launcher) }
function install(options = {}) {
  if (options.app) cfg.app = String(options.app);
  if (options.dir) cfg.dir = options.dir;
  if (typeof options.notify === 'function') cfg.notify = options.notify;
  const electron = options.electron;
  try {
    cfg.version = String(options.version || (electron && electron.app && electron.app.getVersion()) || cfg.version || '');
  } catch {
    /* rien */
  }
  if (installed) return module.exports;
  installed = true;

  // « Monitor » : on regarde sans attraper, l'erreur garde son effet habituel
  process.on('uncaughtExceptionMonitor', (err) => report(err, { kind: 'main' }));
  process.on('unhandledRejection', (reason) => {
    report(reason, { kind: 'main', prefix: 'Promesse rejetée' });
    console.error('Promesse rejetée non gérée :', reason);
  });

  if (electron && electron.app) {
    const { app } = electron;
    app.on('web-contents-created', (_e, wc) => watchContents(wc));
    try {
      for (const wc of (electron.webContents && electron.webContents.getAllWebContents()) || []) watchContents(wc);
    } catch {
      /* rien */
    }
    app.on('render-process-gone', (_e, _wc, d) => {
      if (d && !['clean-exit', 'killed'].includes(d.reason)) report({ message: `Page fermée brutalement : ${d.reason} (code ${d.exitCode})` }, { kind: 'renderer' });
    });
    app.on('child-process-gone', (_e, d) => {
      if (d && d.type === 'GPU' && ['crashed', 'oom', 'launch-failed', 'integrity-failure'].includes(d.reason)) {
        report({ message: `Processus graphique arrêté : ${d.reason} (code ${d.exitCode})` }, { kind: 'renderer' });
      }
    });
  }
  return module.exports;
}

module.exports = { install, report, sanitize, osLabel };
