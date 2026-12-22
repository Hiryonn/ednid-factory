// ednid-link.js — à copier dans le processus principal de tes logiciels (Electron / Node).
// Relie un logiciel au launcher Ednid Factory :
//   - compte : l'utilisateur connecté au launcher (Midcord), sans nouvelle connexion
//   - préférences : thème clair/sombre, couleur d'accent, langue, appliqués en direct
//   - présence : « Écoute … », « Regarde … » (visible par les amis)
//   - Reprendre : le dernier élément ouvert, affiché sur l'accueil du launcher
//   - compteurs et succès : « 100 h de musique », « 10 animés terminés »…
//
//   const link = require('./ednid-link');
//   const prefs = await link.getPreferences();           // { theme: 'dark' | 'light', accent: '#8f6bff' | '', language: 'fr' }
//   link.onPreferences((p) => …);                         // à chaque changement dans le launcher
//   const acc = await link.getAccount();                  // { signedIn, user: { id, username, displayName, avatarUrl }, supabase: { url, anonKey, accessToken, expiresAt } } ou null
//   link.setActivity({ details: 'Écoute Shadow is the Light', state: 'Ednid', startedAt: Date.now() });
//   link.setResume({ title: 'Ma playlist', subtitle: 'Playlist · 12 titres', image: 'data:image/jpeg;base64,…', resume: 'playlist:42' });
//   link.addStat('music_seconds', 30);
//   const token = link.resumeToken(process.argv);         // 'playlist:42' quand on clique sur « Reprendre » dans le launcher
//
// Electron : link.bindElectron({ ipcMain, getWindow }) branche tout cela sur des canaux
// « ednid:* » ; côté preload, expose-les avec le petit bloc décrit dans le README du launcher.
//
// Le compte n'est donné qu'aux logiciels lancés par le launcher (variable EDNID_LAUNCHER_KEY).
// Ne garde jamais le jeton : redemande getAccount() quand il expire (il est renouvelé par le launcher).
// Sans launcher, tout renvoie null / ne fait rien, sans jamais lever d'erreur.
// Source unique : ednid-factory/sdk. Ne modifie pas les copies dans les logiciels :
// corrige ici puis lance « npm run sdk » dans ednid-factory (voir sdk/README.md).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const DEFAULT_PORT = 47615;
const HEARTBEAT = 30 * 1000;

function readPort() {
  const env = Number(process.env.EDNID_API_PORT);
  if (Number.isInteger(env) && env > 0) return env;
  const appData = process.env.APPDATA || path.join(os.homedir(), ...(process.platform === 'darwin' ? ['Library', 'Application Support'] : ['AppData', 'Roaming']));
  for (const folder of ['Ednid Factory', 'ednid-factory']) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(appData, folder, 'presence.json'), 'utf8'));
      if (Number.isInteger(j.port)) return j.port;
    } catch {
      /* launcher jamais lancé */
    }
  }
  return DEFAULT_PORT;
}

function request(method, route, body, headers = {}) {
  return new Promise((resolve) => {
    const port = readPort();
    const data = body ? Buffer.from(JSON.stringify({ exe: process.execPath, ...body }), 'utf8') : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: route,
        method,
        headers: {
          Host: `127.0.0.1:${port}`,
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
          ...headers,
        },
        timeout: 3000,
      },
      (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (out += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(out));
          } catch {
            resolve({ ok: false });
          }
        });
      }
    );
    req.on('error', () => resolve({ ok: false, error: 'launcher-absent' }));
    req.on('timeout', () => req.destroy());
    req.end(data || undefined);
  });
}
const post = (route, body) => request('POST', route, body || {});

/* ---------------------------- Préférences ---------------------------- */
// Valeurs données au lancement (immédiates, même si l'API ne répond pas encore)
function envPreferences() {
  const theme = process.env.EDNID_THEME === 'light' ? 'light' : process.env.EDNID_THEME === 'dark' ? 'dark' : null;
  if (!theme) return null;
  const accent = /^#[0-9a-fA-F]{6}$/.test(process.env.EDNID_ACCENT || '') ? process.env.EDNID_ACCENT : '';
  return { theme, accent, language: process.env.EDNID_LANG || 'fr' };
}

async function getPreferences() {
  const r = await request('GET', '/v1/preferences');
  if (r && r.ok) return { theme: r.theme, accent: r.accent || '', language: r.language || 'fr' };
  return envPreferences();
}

// Écoute les changements (le launcher pousse les nouvelles valeurs). Se reconnecte tout seul.
function onPreferences(cb) {
  let stopped = false;
  let req = null;
  let retry = null;
  const connect = () => {
    if (stopped) return;
    const port = readPort();
    req = http.get({ host: '127.0.0.1', port, path: '/v1/preferences/stream', headers: { Host: `127.0.0.1:${port}` } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return again();
      }
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = block.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          try {
            const p = JSON.parse(line.slice(6));
            cb({ theme: p.theme, accent: p.accent || '', language: p.language || 'fr' });
          } catch {
            /* message incomplet */
          }
        }
      });
      res.on('end', again);
      res.on('error', again);
    });
    req.on('error', again);
  };
  const again = () => {
    if (stopped || retry) return;
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, 10 * 1000); // launcher fermé : on réessaie de temps en temps
    if (retry.unref) retry.unref();
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    if (req) req.destroy();
  };
}

/* ------------------------------- Compte ------------------------------- */
async function getAccount() {
  const key = process.env.EDNID_LAUNCHER_KEY;
  if (!key) return null; // pas lancé par le launcher
  const r = await request('GET', '/v1/account', null, { 'X-Ednid-Key': key });
  if (!r || !r.ok) return null;
  delete r.ok;
  return r;
}

/* ------------------------------ Présence ------------------------------ */
let current = null;
let timer = null;
function setActivity(activity, options = {}) {
  current = { ...(activity || {}), ...(options.app ? { app: options.app } : {}) };
  clearInterval(timer);
  timer = setInterval(() => current && post('/v1/activity', current), HEARTBEAT);
  if (timer.unref) timer.unref();
  return post('/v1/activity', current);
}
function clearActivity(options = {}) {
  current = null;
  clearInterval(timer);
  timer = null;
  return post('/v1/activity/clear', options.app ? { app: options.app } : {});
}
function unlockAchievement(achievement, options = {}) {
  return post('/v1/achievement', { ...(achievement || {}), ...(options.app ? { app: options.app } : {}) });
}
function joinSecret(argv = process.argv) {
  const a = (argv || []).find((x) => String(x).startsWith('--ednid-join='));
  return a ? String(a).slice('--ednid-join='.length) : null;
}

/* ------------------------------ Reprendre ------------------------------ */
// item : { title, subtitle, image (data:image/jpeg;base64,… de 300 Ko max), resume (jeton) }
function setResume(item, options = {}) {
  return post('/v1/resume', { ...(item || {}), ...(options.app ? { app: options.app } : {}) });
}
function clearResume(options = {}) {
  return post('/v1/resume/clear', options.app ? { app: options.app } : {});
}
function resumeToken(argv = process.argv) {
  const a = (argv || []).find((x) => String(x).startsWith('--ednid-resume='));
  return a ? String(a).slice('--ednid-resume='.length) : null;
}

/* ------------------------------ Compteurs ------------------------------ */
// Les compteurs alimentent les succès Ednid, les défis de la saison et le récap « Ednid Wrapped »
// (voir le README du launcher pour les noms connus). options.item : ce qui est compté
// (« Titre — Artiste », « Frieren »…) pour les tops de l'année du Wrapped.
function addStat(key, amount, options = {}) {
  return post('/v1/stat', { key, add: amount, ...(options.item ? { item: String(options.item) } : {}), ...(options.app ? { app: options.app } : {}) });
}
function setStat(key, value, options = {}) {
  return post('/v1/stat', { key, set: value, ...(options.item ? { item: String(options.item) } : {}), ...(options.app ? { app: options.app } : {}) });
}

/* ------------------------------ Electron ------------------------------ */
// Branche tout sur ipcMain. getWindow() : la fenêtre principale (pour pousser les changements).
// nativeImage (facultatif) : permet d'envoyer une image de « Reprendre » par son chemin (imagePath),
// réduite à 256 px en JPEG.
// Renvoie { handleArgv(argv) } : à appeler dans app.on('second-instance', (_e, argv) => …).
// « Rejoindre » chez un ami : au démarrage invoke('ednid:take-join'), déjà ouvert : événement 'ednid:join'.
function imageFromPath(nativeImage, file) {
  try {
    if (!nativeImage || !file || !fs.existsSync(file)) return '';
    let img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return '';
    const { width, height } = img.getSize();
    if (width > 256 || height > 256) img = width >= height ? img.resize({ width: 256 }) : img.resize({ height: 256 });
    const url = 'data:image/jpeg;base64,' + img.toJPEG(80).toString('base64');
    return url.length < 300 * 1024 ? url : '';
  } catch {
    return '';
  }
}

function bindElectron({ ipcMain, getWindow, nativeImage, app: appId }) {
  const opt = appId ? { app: appId } : {};
  let pendingResume = resumeToken(process.argv);
  let pendingJoin = joinSecret(process.argv); // « Rejoindre », « Écouter avec », « Regarder avec »… cliqué chez un ami
  const send = (ch, data) => {
    const w = getWindow && getWindow();
    if (w && !w.isDestroyed()) w.webContents.send(ch, data);
  };
  ipcMain.handle('ednid:prefs', () => getPreferences());
  ipcMain.handle('ednid:account', () => getAccount());
  ipcMain.handle('ednid:presence', (_e, a) => (a ? setActivity(a, opt) : clearActivity(opt)));
  ipcMain.handle('ednid:resume', (_e, item) => {
    if (!item) return clearResume(opt);
    const { imagePath, ...rest } = item;
    if (!rest.image && imagePath) rest.image = imageFromPath(nativeImage, imagePath);
    return setResume(rest, opt);
  });
  ipcMain.handle('ednid:stat', (_e, key, amount, item) => addStat(key, amount, item ? { ...opt, item } : opt));
  ipcMain.handle('ednid:achievement', (_e, a) => unlockAchievement(a, opt));
  ipcMain.handle('ednid:take-join', () => {
    const s = pendingJoin;
    pendingJoin = null;
    return s;
  });
  ipcMain.handle('ednid:take-resume', () => {
    const t = pendingResume;
    pendingResume = null;
    return t;
  });
  onPreferences((p) => send('ednid:prefs', p));
  // Le compte change rarement (connexion, déconnexion) : on regarde toutes les 5 min
  let lastUser = null;
  const checkAccount = async () => {
    const a = await getAccount();
    const id = (a && a.signedIn && a.user && a.user.id) || null;
    if (id !== lastUser) {
      lastUser = id;
      send('ednid:account', a);
    }
  };
  const t = setInterval(checkAccount, 5 * 60 * 1000);
  if (t.unref) t.unref();
  return {
    handleArgv(argv) {
      const tok = resumeToken(argv);
      if (tok) send('ednid:resume-open', tok);
      const join = joinSecret(argv);
      if (join) send('ednid:join', join);
    },
  };
}

module.exports = {
  getPreferences,
  onPreferences,
  envPreferences,
  getAccount,
  setActivity,
  clearActivity,
  unlockAchievement,
  joinSecret,
  setResume,
  clearResume,
  resumeToken,
  addStat,
  setStat,
  bindElectron,
  get launchedByLauncher() {
    return !!process.env.EDNID_LAUNCHER_KEY;
  },
};
