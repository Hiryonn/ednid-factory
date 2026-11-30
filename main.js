// Ednid Factory — processus principal Electron
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
// Dans Electron, « fs » ouvre les archives .asar comme des dossiers. Les logiciels
// installés (Midcord, Ednid Music…) contiennent resources/app.asar : avec « fs »,
// supprimer leur dossier échouait (ENOENT « not found in …app.asar », puis
// ENOTEMPTY sur resources). « original-fs » voit les .asar comme de simples fichiers.
let fs;
try {
  fs = require('original-fs');
} catch {
  fs = require('fs'); // hors Electron (scripts/test-launcher.js)
}
const fsp = fs.promises;
// Seule lecture DANS l'archive du launcher lui-même (catalog.json embarqué)
const asarFsp = require('fs').promises;
const { spawn } = require('child_process');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { pathToFileURL } = require('url');
const media = require('./media');
const maintenance = require('./maintenance');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
// URL du catalogue en ligne (fichier catalog.json publié sur GitHub).
// Si elle est injoignable, le launcher utilise le catalog.json embarqué.
const CATALOG_URL =
  'https://raw.githubusercontent.com/Hiryonn/ednid-factory/main/catalog.json';

const USER_DIR = app.getPath('userData');
const STATE_FILE = path.join(USER_DIR, 'library.json');
const DEFAULT_INSTALL_DIR = path.join(app.getPath('documents'), 'Ednid Factory', 'Logiciels');
// Dossier où tes éditeurs (Fire Emblem, Pokémon…) exportent les jeux.
// Chaque jeu = un sous-dossier contenant un fichier ednid-game.json.
const DEFAULT_GAMES_DIR = path.join(app.getPath('documents'), 'Ednid Factory', 'Jeux');
const GAME_MANIFEST = 'ednid-game.json';

let mainWindow = null;

// Un seul launcher à la fois : un deuxième lancement réaffiche la fenêtre existante.
// Sans ça, deux copies se marchaient dessus (nettoyage d'une installation en cours,
// bibliothèque écrasée, session de compte inaccessible).
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}
const running = new Map(); // id -> { proc, startedAt }
const downloads = new Map(); // id -> AbortController

// ---------------------------------------------------------------------------
// État local (bibliothèque)
// ---------------------------------------------------------------------------
let state = {
  installDir: DEFAULT_INSTALL_DIR,
  gamesDir: DEFAULT_GAMES_DIR,
  installed: {},
  custom: [],
  stats: {}, // temps de jeu des jeux exportés : id -> { playtime, lastPlayed }
  media: {}, // images : id -> { icon, banner, v }
  settings: { showUninstalled: false }, // préférences d'affichage
};
let exportedGames = []; // jeux détectés dans gamesDir

async function loadState() {
  try {
    const raw = await fsp.readFile(STATE_FILE, 'utf8');
    const saved = JSON.parse(raw);
    state = { ...state, ...saved, settings: { ...state.settings, ...(saved.settings || {}) } };
  } catch {
    /* premier lancement */
  }
}

async function saveState() {
  await fsp.mkdir(USER_DIR, { recursive: true });
  await fsp.writeFile(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
async function getCatalog() {
  try {
    const res = await fetch(CATALOG_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return { source: 'online', apps: data.apps || [] };
  } catch {
    const raw = await asarFsp.readFile(path.join(__dirname, 'catalog.json'), 'utf8');
    return { source: 'local', apps: JSON.parse(raw).apps || [] };
  }
}

// ---------------------------------------------------------------------------
// Jeux exportés par les éditeurs
// ---------------------------------------------------------------------------
// Format de ednid-game.json (écrit par l'éditeur à l'export) :
// {
//   "name": "Mon fangame Pokémon",
//   "executable": "Game.exe",          // relatif au dossier du jeu
//   "madeWith": "ednid-pokemon-studio", // id du logiciel qui l'a créé
//   "version": "0.1.0",
//   "author": "Ednid",
//   "description": "…",
//   "cover": "cover.png",               // optionnel, relatif au dossier
//   "banner": "banner.png"              // optionnel
// }
async function scanExportedGames() {
  const found = [];
  await fsp.mkdir(state.gamesDir, { recursive: true }).catch(() => {});
  let entries = [];
  try {
    entries = await fsp.readdir(state.gamesDir, { withFileTypes: true });
  } catch {
    return (exportedGames = []);
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(state.gamesDir, ent.name);
    try {
      const m = JSON.parse(await fsp.readFile(path.join(dir, GAME_MANIFEST), 'utf8'));
      const id = 'game-' + ent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const fileUrl = (f) => (f ? 'file:///' + path.join(dir, f).replace(/\\/g, '/') : null);
      found.push({
        id,
        kind: 'game',
        source: 'exported',
        name: m.name || ent.name,
        executable: path.join(dir, m.executable || 'Game.exe'),
        folder: dir,
        madeWith: m.madeWith || null,
        version: m.version || '',
        author: m.author || '',
        description: m.description || '',
        cover: fileUrl(m.cover),
        banner: fileUrl(m.banner),
        ...(state.stats[id] || { playtime: 0, lastPlayed: null }),
      });
    } catch {
      /* dossier sans manifeste valide : ignoré */
    }
  }
  exportedGames = found;
  return found;
}

// ---------------------------------------------------------------------------
// Installation
// ---------------------------------------------------------------------------
/**
 * Télécharge url vers dest, morceau par morceau.
 * Chaque morceau est COPIÉ puis écrit avant de lire le suivant : le tampon renvoyé
 * par fetch peut être réutilisé, et l'écrire "en flux" abîmait les gros fichiers.
 * Renvoie { size, sha256 }.
 */
async function downloadFile(id, url, dest) {
  const controller = new AbortController();
  downloads.set(id, controller);
  let fh = null;
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error('Téléchargement impossible (HTTP ' + res.status + ')');

    const total = Number(res.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha256');
    let received = 0;
    let lastTick = 0;

    fh = await fsp.open(dest, 'w');
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value); // copie
      hash.update(chunk);
      await fh.write(chunk);
      received += chunk.length;
      const now = Date.now();
      if (now - lastTick > 150) {
        lastTick = now;
        send('install-progress', { id, phase: 'download', received, total });
      }
    }
    await fh.close();
    fh = null;
    if (total && received !== total) throw new Error('Téléchargement incomplet');
    send('install-progress', { id, phase: 'download', received, total: total || received });
    return { size: received, sha256: hash.digest('hex') };
  } finally {
    if (fh) await fh.close().catch(() => {});
    downloads.delete(id);
  }
}

/**
 * Empreinte SHA-256 attendue : champ "sha256" du catalogue, sinon celle que GitHub
 * publie pour les fichiers de Releases (…/releases/latest/download/… ou …/releases/download/<tag>/…).
 */
async function expectedSha256(appInfo) {
  if (appInfo.sha256) return String(appInfo.sha256).toLowerCase().replace(/^sha256:/, '');
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/(?:latest\/download|download\/([^/]+))\/([^/?#]+)/.exec(
    appInfo.download || ''
  );
  if (!m) return null;
  const [, owner, repo, tag, name] = m;
  const api = `https://api.github.com/repos/${owner}/${repo}/releases/${tag ? 'tags/' + tag : 'latest'}`;
  try {
    const r = await fetch(api, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Ednid-Factory' } });
    if (!r.ok) return null;
    const j = await r.json();
    const asset = (j.assets || []).find((a) => a.name === decodeURIComponent(name));
    const d = asset && asset.digest;
    return d && d.startsWith('sha256:') ? d.slice(7).toLowerCase() : null;
  } catch {
    return null;
  }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || 'Extraction échouée'))));
  });
}

async function extractZip(zipPath, destDir) {
  // tar (bsdtar) est fourni avec Windows 10/11 et sait décompresser les .zip.
  // Secours : PowerShell sous Windows, unzip ailleurs.
  const attempts = [['tar', ['-xf', zipPath, '-C', destDir]]];
  if (process.platform === 'win32') {
    attempts.push([
      'powershell.exe',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
    ]);
  } else {
    attempts.push(['unzip', ['-o', '-q', zipPath, '-d', destDir]]);
  }
  let lastErr;
  for (const [cmd, args] of attempts) {
    try {
      return await run(cmd, args);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Dossiers verrouillés et logiciels encore ouverts
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Suppression tolérante : Windows bloque parfois un fichier un court instant
// (antivirus, Explorateur, processus qui se ferme) -> EBUSY / ENOTEMPTY / EPERM.
function removeDir(dir) {
  return fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

async function renameWithRetry(from, to, tries = 12) {
  for (let i = 1; ; i++) {
    try {
      return await fsp.rename(from, to);
    } catch (e) {
      if (i >= tries || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(e.code)) throw e;
      await sleep(400);
    }
  }
}

// Processus dont l'exécutable se trouve dans dir (ex. Midcord caché dans la zone de notification)
function processesIn(dir) {
  if (process.platform !== 'win32' || !fs.existsSync(dir)) return Promise.resolve([]);
  const ps =
    "$d = $env:EDNID_DIR.TrimEnd('\\') + '\\'; " +
    'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ' +
    '$_.ExecutablePath.StartsWith($d, [System.StringComparison]::OrdinalIgnoreCase) } | ' +
    'Select-Object ProcessId, Name | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      env: { ...process.env, EDNID_DIR: path.resolve(dir) },
    });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => resolve([]));
    p.on('close', () => {
      try {
        const j = out.trim() ? JSON.parse(out) : [];
        resolve((Array.isArray(j) ? j : [j]).map((x) => ({ pid: x.ProcessId, name: x.Name })));
      } catch {
        resolve([]);
      }
    });
  });
}

async function stopProcesses(list) {
  for (const { pid } of list) {
    await new Promise((r) => {
      const p = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
      p.on('error', r);
      p.on('close', r);
    });
  }
  await sleep(800); // laisse Windows libérer les fichiers
}

// Avant de modifier le dossier d'un logiciel : s'il tourne, on demande (ou on ferme si autorisé)
async function ensureClosed(id, dir, closeRunning) {
  const procs = await processesIn(dir);
  if (!procs.length) return null;
  if (!closeRunning) {
    const names = [...new Set(procs.map((p) => p.name.replace(/\.exe$/i, '')))];
    return { ok: false, code: 'RUNNING', names };
  }
  await stopProcesses(procs);
  running.delete(id);
  return null;
}

function friendlyFsError(e, label) {
  if (['EBUSY', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(e && e.code)) {
    return `Des fichiers de ${label} sont encore utilisés. Ferme ${label} (y compris dans la zone de notification, près de l'horloge), puis réessaie.`;
  }
  return (e && e.message) || String(e);
}

// ---------------------------------------------------------------------------
// Version précédente (retour en arrière) et journal
// ---------------------------------------------------------------------------
const KEEP_PREVIOUS_DAYS = 7;
const previousRoot = () => path.join(state.installDir, '.precedent');
let journal = null; // créé au démarrage (maintenance.createJournal)

function logEvent(id, entry) {
  if (!journal) return;
  journal.add(id, entry);
  send('journal', { id });
}

// Restes d'une mise à jour interrompue, ancien dossier verrouillé, versions précédentes expirées
async function cleanupInstallDir() {
  try {
    const recent = Date.now() - 10 * 60 * 1000; // une installation peut être en cours
    for (const name of await fsp.readdir(state.installDir)) {
      if (!/\.(new|old-\d+)$/.test(name)) continue;
      const full = path.join(state.installDir, name);
      const st = await fsp.stat(full).catch(() => null);
      if (st && st.mtimeMs > recent) continue;
      removeDir(full).catch(() => {});
    }
  } catch {
    /* dossier pas encore créé */
  }
  const limit = Date.now() - KEEP_PREVIOUS_DAYS * 86400000;
  let dirty = false;
  const kept = new Set();
  for (const [id, inst] of Object.entries(state.installed)) {
    const p = inst.previous;
    if (!p) continue;
    if (Date.parse(p.keptAt) < limit || !fs.existsSync(p.path)) {
      removeDir(p.path).catch(() => {});
      delete inst.previous;
      dirty = true;
    } else kept.add(path.resolve(p.path).toLowerCase());
  }
  try {
    for (const name of await fsp.readdir(previousRoot())) {
      const full = path.join(previousRoot(), name);
      if (!kept.has(path.resolve(full).toLowerCase())) removeDir(full).catch(() => {});
    }
  } catch {
    /* pas de version précédente */
  }
  if (dirty) await saveState();
}

// Télécharge le zip et vérifie son empreinte (2 essais)
async function fetchPackage(id, info, tmpFile) {
  await fsp.mkdir(path.dirname(tmpFile), { recursive: true });
  const expected = await expectedSha256(info);
  let got = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    got = await downloadFile(id, info.download, tmpFile);
    if (!expected || got.sha256 === expected) break;
    if (attempt === 2) {
      throw new Error('Le fichier téléchargé est abîmé (empreinte différente de celle de GitHub). Réessaie plus tard.');
    }
  }
  return { sha256: got.sha256, verified: !!expected };
}

async function extractPackage(tmpFile, dir, executable, label) {
  await removeDir(dir);
  await fsp.mkdir(dir, { recursive: true });
  await extractZip(tmpFile, dir);
  if (executable && !fs.existsSync(path.join(dir, executable))) {
    await removeDir(dir).catch(() => {});
    throw new Error(`Le paquet de ${label} ne contient pas ${executable}. L'ancienne version est conservée.`);
  }
}

const isZipUrl = (u) => {
  try {
    return /\.zip$/i.test(new URL(u).pathname);
  } catch {
    return false;
  }
};

async function installApp(appInfo) {
  const { id, download, version } = appInfo;
  const appDir = path.join(state.installDir, id);
  // Un seul format : le zip du dossier complet du logiciel (modeles/release.yml).
  const label = appInfo.name || id;
  if (!isZipUrl(download)) {
    return { ok: false, error: `${label} n'est pas publié au bon format (un .zip est attendu). Il sera installable après sa prochaine mise à jour.` };
  }
  const tmpFile = path.join(app.getPath('temp'), `ednid-${id}-${Date.now()}.zip`);

  const blocked = await ensureClosed(id, appDir, appInfo.closeRunning);
  if (blocked) return blocked;

  const prev = state.installed[id] || {};
  const isUpdate = !!state.installed[id] && prev.version !== version;
  try {
    send('install-progress', { id, phase: 'start' });
    const got = await fetchPackage(id, appInfo, tmpFile);

    send('install-progress', { id, phase: 'extract' });
    // On prépare la nouvelle version à côté, puis on échange les dossiers :
    // si l'ancienne est verrouillée, rien n'est cassé.
    const newDir = appDir + '.new';
    await extractPackage(tmpFile, newDir, appInfo.executable, label);
    await maintenance.writeManifest(newDir, { id, version });

    // L'ancienne version est gardée de côté quelques jours (retour en arrière),
    // sauf si on réinstalle la même version.
    let previous = prev.previous || null;
    let trash = null;
    if (fs.existsSync(appDir)) {
      let moved = false;
      if (isUpdate) {
        const slot = path.join(previousRoot(), id);
        try {
          await fsp.mkdir(previousRoot(), { recursive: true });
          await removeDir(slot);
          await renameWithRetry(appDir, slot);
          previous = {
            version: prev.version,
            executable: prev.executable,
            sha256: prev.sha256 || null,
            download: prev.download || null,
            path: slot,
            keptAt: new Date().toISOString(),
          };
          moved = true;
        } catch {
          /* on retombe sur la suppression simple */
        }
      }
      if (!moved) {
        trash = `${appDir}.old-${Date.now()}`;
        try {
          await renameWithRetry(appDir, trash);
        } catch (e) {
          await removeDir(newDir).catch(() => {});
          throw new Error(friendlyFsError(e, label));
        }
      }
    }
    await renameWithRetry(newDir, appDir);
    if (trash) removeDir(trash).catch(() => {}); // sinon nettoyé au prochain démarrage

    state.installed[id] = {
      version,
      path: appDir,
      executable: appInfo.executable,
      kind: appInfo.kind || 'software',
      download,
      sha256: got.sha256,
      verified: got.verified,
      dl: 2, // téléchargement corrigé (les installations plus anciennes peuvent être abîmées)
      installedAt: new Date().toISOString(),
      playtime: prev.playtime || 0,
      lastPlayed: prev.lastPlayed || null,
      ...(previous ? { previous } : {}),
    };
    if (state.media[id]) {
      // nouvelle version : icône à jour, et fond recréé sauf s'il a été choisi à la main
      delete state.media[id].icon;
      if (state.media[id].banner && /-banner\.png$/.test(state.media[id].banner)) delete state.media[id].banner;
    }
    await saveState();
    logEvent(id, {
      type: isUpdate ? 'update' : 'install',
      version,
      message: isUpdate ? `Mis à jour de ${prev.version} vers ${version}` : `Installé (version ${version})`,
    });
    send('install-progress', { id, phase: 'done' });
    return { ok: true };
  } catch (e) {
    const cancelled = e.name === 'AbortError';
    if (!cancelled) logEvent(id, { level: 'error', type: isUpdate ? 'update' : 'install', version, message: e.message });
    send('install-progress', { id, phase: 'error', message: cancelled ? 'Annulé' : e.message });
    return { ok: false, error: cancelled ? 'Annulé' : e.message };
  } finally {
    fsp.rm(tmpFile, { force: true }).catch(() => {});
  }
}

// Revenir à la version gardée de côté
async function rollbackApp(id, opts = {}) {
  const cur = state.installed[id];
  const prev = cur && cur.previous;
  const label = opts.name || id;
  if (!prev || !fs.existsSync(prev.path)) return { ok: false, error: "Aucune version précédente n'est disponible." };
  const blocked = await ensureClosed(id, cur.path, opts.closeRunning);
  if (blocked) return blocked;
  const trash = `${cur.path}.old-${Date.now()}`;
  try {
    await renameWithRetry(cur.path, trash);
  } catch (e) {
    if (e.code !== 'ENOENT') return { ok: false, error: friendlyFsError(e, label) };
  }
  try {
    await renameWithRetry(prev.path, cur.path);
  } catch (e) {
    await renameWithRetry(trash, cur.path).catch(() => {}); // on remet la version actuelle
    return { ok: false, error: friendlyFsError(e, label) };
  }
  removeDir(trash).catch(() => {});
  const from = cur.version;
  state.installed[id] = {
    ...cur,
    version: prev.version,
    executable: prev.executable || cur.executable,
    sha256: prev.sha256,
    download: prev.download,
    installedAt: new Date().toISOString(),
    skippedVersion: from, // le launcher ne repropose pas cette version
  };
  delete state.installed[id].previous;
  if (state.media[id]) delete state.media[id].icon;
  await saveState();
  logEvent(id, { level: 'warn', type: 'rollback', version: prev.version, message: `Retour à la version ${prev.version} (la ${from} est mise de côté)` });
  return { ok: true, version: prev.version };
}

// Vérifie les fichiers livrés ; si certains manquent ou sont abîmés, les recopie
// depuis le paquet de la même version. Les données du logiciel ne sont pas touchées.
async function repairApp(appInfo, opts = {}) {
  const { id } = appInfo;
  const cur = state.installed[id];
  const label = appInfo.name || id;
  if (!cur) return { ok: false, error: "Ce logiciel n'est pas installé" };
  const blocked = await ensureClosed(id, cur.path, opts.closeRunning);
  if (blocked) return blocked;

  const manifest = await maintenance.readManifest(cur.path);
  if (!manifest || !cur.download || !isZipUrl(cur.download)) {
    // Installation faite par une ancienne version du launcher : réinstallation complète
    logEvent(id, { level: 'warn', type: 'repair', version: cur.version, message: 'Pas de liste de fichiers (installation ancienne) : réinstallation complète' });
    return installApp({ ...appInfo, closeRunning: true });
  }

  send('install-progress', { id, phase: 'verify' });
  const check = await maintenance.verifyDir(cur.path, manifest);
  if (check.ok) {
    send('install-progress', { id, phase: 'done' });
    logEvent(id, { type: 'repair', version: cur.version, message: `Vérification : les ${check.total} fichiers sont intacts` });
    return { ok: true, intact: true, total: check.total };
  }
  const broken = [...check.missing, ...check.changed];
  const tmpFile = path.join(app.getPath('temp'), `ednid-${id}-${Date.now()}.zip`);
  const work = path.join(state.installDir, `${id}.new`);
  try {
    send('install-progress', { id, phase: 'start' });
    await fetchPackage(id, { ...cur, id }, tmpFile);
    send('install-progress', { id, phase: 'extract' });
    await extractPackage(tmpFile, work, cur.executable, label);
    await maintenance.restoreFiles(work, cur.path, broken);
    const after = await maintenance.verifyDir(cur.path, manifest);
    if (!after.ok) throw new Error(`${after.missing.length + after.changed.length} fichier(s) n'ont pas pu être réparés (un antivirus les bloque peut-être).`);
    const detail = [
      check.missing.length ? `${check.missing.length} manquant(s)` : '',
      check.changed.length ? `${check.changed.length} abîmé(s)` : '',
    ].filter(Boolean).join(', ');
    logEvent(id, { level: 'warn', type: 'repair', version: cur.version, message: `Réparé : ${detail} sur ${check.total} — ${broken.slice(0, 5).join(', ')}${broken.length > 5 ? '…' : ''}` });
    send('install-progress', { id, phase: 'done' });
    return { ok: true, repaired: broken.length, total: check.total };
  } catch (e) {
    const cancelled = e.name === 'AbortError';
    if (!cancelled) logEvent(id, { level: 'error', type: 'repair', version: cur.version, message: e.message });
    send('install-progress', { id, phase: 'error', message: cancelled ? 'Annulé' : e.message });
    return { ok: false, error: cancelled ? 'Annulé' : friendlyFsError(e, label) };
  } finally {
    fsp.rm(tmpFile, { force: true }).catch(() => {});
    removeDir(work).catch(() => {});
  }
}

async function uninstallApp(id, opts = {}) {
  const info = state.installed[id];
  if (!info) return { ok: false, error: "Ce logiciel n'est pas installé" };
  const blocked = await ensureClosed(id, info.path, opts.closeRunning);
  if (blocked) return blocked;
  try {
    // Renommer d'abord : le logiciel disparaît tout de suite même si un fichier reste verrouillé
    const trash = `${info.path}.old-${Date.now()}`;
    await renameWithRetry(info.path, trash);
    removeDir(trash).catch(() => {});
  } catch (e) {
    if (e.code !== 'ENOENT') return { ok: false, error: friendlyFsError(e, opts.name || id) };
  }
  if (info.previous) removeDir(info.previous.path).catch(() => {});
  delete state.installed[id];
  await forgetMedia(id);
  await saveState();
  logEvent(id, { type: 'uninstall', version: info.version, message: 'Désinstallé' });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Lancement + temps d'utilisation
// ---------------------------------------------------------------------------
function resolveExecutable(id) {
  const installed = state.installed[id];
  if (installed) return path.join(installed.path, installed.executable);
  const custom = state.custom.find((c) => c.id === id);
  if (custom) return custom.executable;
  const game = exportedGames.find((g) => g.id === id);
  return game ? game.executable : null;
}

function statsEntry(id) {
  if (state.installed[id]) return state.installed[id];
  const custom = state.custom.find((c) => c.id === id);
  if (custom) return custom;
  if (exportedGames.some((g) => g.id === id)) {
    return (state.stats[id] = state.stats[id] || { playtime: 0, lastPlayed: null });
  }
  return null;
}

function launchApp(id) {
  const exe = resolveExecutable(id);
  if (!exe) {
    return { ok: false, error: "Ce logiciel n'est pas installé." };
  }
  if (!fs.existsSync(exe)) {
    const error = 'Exécutable introuvable : ' + exe + (state.installed[id] ? ' (essaie « Réparer »)' : '');
    logEvent(id, { level: 'error', type: 'launch', version: state.installed[id]?.version, message: error });
    return { ok: false, error };
  }
  if (running.has(id) || live.has(id)) {
    // Déjà lancé : on le relance quand même. Un logiciel à instance unique
    // (Midcord) réaffiche alors sa fenêtre cachée dans la zone de notification.
    const again = spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
    again.on('error', () => {});
    again.unref();
    return { ok: true, shown: true };
  }

  const proc = spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
  const startedAt = Date.now();
  running.set(id, { proc, startedAt });
  send('app-status', { id, running: true });

  proc.on('error', (e) => {
    running.delete(id);
    logEvent(id, { level: 'error', type: 'launch', version: state.installed[id]?.version, message: `Impossible de lancer le logiciel : ${e.message}` });
    send('app-status', { id, running: false, error: e.message });
  });
  proc.on('exit', async (code, signal) => {
    running.delete(id);
    if (code !== 0 && code !== null || signal) {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      const message = `Fermé avec une erreur après ${seconds < 60 ? seconds + ' s' : Math.round(seconds / 60) + ' min'} : ${maintenance.describeExitCode(code, signal)}`;
      logEvent(id, { level: 'error', type: 'crash', code: code ?? null, version: state.installed[id]?.version, message });
      send('app-crash', { id, message });
    }
    // Sous Windows, le temps est compté par le suivi des processus (voir plus bas).
    if (!TRACKER_ON) {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      const entry = statsEntry(id);
      if (entry) {
        entry.playtime = (entry.playtime || 0) + seconds;
        entry.lastPlayed = new Date().toISOString();
        await saveState();
      }
    }
    send('app-status', { id, running: live.has(id) });
  });
  setTimeout(trackTick, 4000); // détecte vite la nouvelle session
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Suivi du temps d'utilisation par les processus (Windows)
// ---------------------------------------------------------------------------
// Toutes les 20 s, on regarde quels programmes des dossiers du launcher tournent
// et on ajoute le temps écoulé. Ça marche même si le logiciel a été lancé hors du
// launcher, s'il reste dans la zone de notification, ou si le launcher redémarre.
const TRACKER_ON = process.platform === 'win32';
const TRACK_EVERY = 20 * 1000;
const live = new Set(); // ids des logiciels en cours d'utilisation
let lastTick = 0;
let ticking = false;

function listProcesses() {
  const ps =
    'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ' +
    'Select-Object -ExpandProperty ExecutablePath | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      try {
        const j = out.trim() ? JSON.parse(out) : [];
        resolve((Array.isArray(j) ? j : [j]).map((x) => String(x).toLowerCase()));
      } catch {
        resolve(null);
      }
    });
  });
}

// Ce qu'on surveille : le dossier de chaque logiciel installé ou jeu exporté,
// et l'exécutable exact des ajouts manuels (leur dossier peut être partagé).
function trackedTargets() {
  const sep = path.sep;
  const dir = (d) => path.resolve(d).toLowerCase().replace(/[\\/]+$/, '') + sep;
  const out = [];
  for (const [id, info] of Object.entries(state.installed)) if (info.path) out.push({ id, prefix: dir(info.path) });
  for (const g of exportedGames) if (g.folder) out.push({ id: g.id, prefix: dir(g.folder) });
  for (const c of state.custom) {
    if (c.executable) out.push({ id: c.id, exact: [path.resolve(c.executable).toLowerCase(), String(c.executable).toLowerCase()] });
  }
  return out;
}

async function trackTick() {
  if (!TRACKER_ON || ticking) return;
  ticking = true;
  try {
    const procs = await listProcesses();
    if (!procs) return;
    const now = Date.now();
    // Écart réel depuis le dernier passage, plafonné (veille du PC, launcher fermé…)
    const dt = lastTick ? Math.min(now - lastTick, TRACK_EVERY * 2) : 0;
    lastTick = now;
    const found = new Set();
    for (const t of trackedTargets()) {
      if (procs.some((p) => (t.exact ? t.exact.includes(p) : p.startsWith(t.prefix)))) found.add(t.id);
    }
    let dirty = false;
    for (const id of found) {
      const entry = statsEntry(id);
      if (!entry) continue;
      if (live.has(id) && dt > 0) entry.playtime = Math.round((entry.playtime || 0) + dt / 1000);
      entry.lastPlayed = new Date(now).toISOString();
      dirty = true;
    }
    const changed = [...found].filter((id) => !live.has(id)).concat([...live].filter((id) => !found.has(id)));
    live.clear();
    for (const id of found) live.add(id);
    if (dirty) await saveState();
    for (const id of changed) send('app-status', { id, running: live.has(id) });
    if (found.size) send('playtime', [...found]);
  } finally {
    ticking = false;
  }
}

function startTracker() {
  if (!TRACKER_ON) return;
  trackTick();
  setInterval(trackTick, TRACK_EVERY);
}

// ---------------------------------------------------------------------------
// Icônes et images de fond
// ---------------------------------------------------------------------------
function mediaUrls() {
  const out = {};
  for (const [id, m] of Object.entries(state.media || {})) {
    const url = (f) => (f && fs.existsSync(f) ? pathToFileURL(f).href + '?v=' + (m.v || 0) : null);
    out[id] = { icon: url(m.icon), banner: url(m.banner) };
  }
  return out;
}

/** Extrait l'icône si besoin. Renvoie l'icône en data: URL pour générer le fond. */
async function prepareMedia(id) {
  const m = (state.media[id] = state.media[id] || {});
  if (!m.icon || !fs.existsSync(m.icon)) {
    const icon = await media.extractIcon(id, resolveExecutable(id));
    if (icon) {
      m.icon = icon;
      m.v = Date.now();
      await saveState();
    }
  }
  return {
    icon: await media.toDataUrl(m.icon),
    needsBanner: !m.banner || !fs.existsSync(m.banner),
  };
}

async function forgetMedia(id) {
  await media.removeMedia(id);
  delete state.media[id];
}

// ---------------------------------------------------------------------------
// Mise à jour automatique du launcher (GitHub Releases via electron-updater)
// ---------------------------------------------------------------------------
let updater = null;
let updateState = { status: 'idle', version: null, percent: 0, error: null };

function setUpdate(patch) {
  updateState = { ...updateState, ...patch };
  send('updater', updateState);
}

function setupUpdater() {
  if (!app.isPackaged) {
    updateState.status = 'dev'; // pas de mise à jour avec "npm start"
    return;
  }
  try {
    updater = require('electron-updater').autoUpdater;
  } catch (e) {
    updateState = { ...updateState, status: 'error', error: 'electron-updater manquant' };
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => setUpdate({ status: 'checking', error: null }));
  updater.on('update-not-available', () => setUpdate({ status: 'uptodate' }));
  updater.on('update-available', (i) => setUpdate({ status: 'downloading', version: i.version, percent: 0 }));
  updater.on('download-progress', (p) => setUpdate({ status: 'downloading', percent: Math.round(p.percent) }));
  updater.on('update-downloaded', (i) => setUpdate({ status: 'ready', version: i.version, percent: 100 }));
  updater.on('error', (e) => setUpdate({ status: 'error', error: e?.message || String(e) }));

  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 3000);
  setInterval(check, 60 * 60 * 1000); // toutes les heures
}

// ---------------------------------------------------------------------------
// Fenêtre + IPC
// ---------------------------------------------------------------------------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0f1117',
    title: 'Ednid Factory',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
}

ipcMain.handle('get-catalog', () => getCatalog());
ipcMain.handle('get-state', async () => ({
  ...state,
  exportedGames: await scanExportedGames(),
  mediaUrls: mediaUrls(),
  appVersion: app.getVersion(),
  update: updateState,
  running: [...new Set([...running.keys(), ...live])],
  downloading: [...downloads.keys()],
  journal: journal ? journal.all() : {},
}));
ipcMain.handle('choose-games-dir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return state.gamesDir;
  state.gamesDir = r.filePaths[0];
  await saveState();
  return state.gamesDir;
});
ipcMain.handle('open-path', (_e, p) => shell.openPath(p));

// Préférences
const SETTINGS_KEYS = ['showUninstalled'];
ipcMain.handle('set-setting', async (_e, key, value) => {
  if (!SETTINGS_KEYS.includes(key)) return state.settings;
  state.settings[key] = value;
  await saveState();
  return state.settings;
});

// Images
ipcMain.handle('media-prepare', (_e, id) => prepareMedia(id));
ipcMain.handle('media-save-banner', async (_e, id, dataUrl) => {
  const m = (state.media[id] = state.media[id] || {});
  m.banner = await media.saveDataUrl(id, 'banner', dataUrl);
  m.v = Date.now();
  await saveState();
  return { ok: true };
});
ipcMain.handle('media-choose', async (_e, id, kind) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: kind === 'icon' ? "Choisir l'icône" : "Choisir l'image de fond",
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const m = (state.media[id] = state.media[id] || {});
  m[kind] = await media.copyImage(id, kind + '-perso', r.filePaths[0]);
  m.v = Date.now();
  await saveState();
  return { ok: true };
});
ipcMain.handle('media-reset', async (_e, id) => {
  await forgetMedia(id);
  await saveState();
  return { ok: true };
});

// Mise à jour du launcher
ipcMain.handle('updater-check', async () => {
  if (!updater) return updateState;
  try {
    await updater.checkForUpdates();
  } catch (e) {
    setUpdate({ status: 'error', error: e.message });
  }
  return updateState;
});
ipcMain.handle('updater-install', () => {
  if (updater && updateState.status === 'ready') updater.quitAndInstall(false, true);
});
// Une seule opération à la fois par logiciel : un double clic lançait deux
// désinstallations / installations en parallèle qui se marchaient dessus.
const busy = new Set();
async function exclusive(id, fn) {
  if (busy.has(id)) return { ok: false, error: 'Une opération est déjà en cours pour ce logiciel.' };
  busy.add(id);
  try {
    return await fn();
  } finally {
    busy.delete(id);
  }
}

ipcMain.handle('install', (_e, appInfo) => exclusive(appInfo && appInfo.id, () => installApp(appInfo)));
ipcMain.handle('cancel-install', (_e, id) => {
  downloads.get(id)?.abort();
  return { ok: true };
});
ipcMain.handle('uninstall', (_e, id, opts) => exclusive(id, () => uninstallApp(id, opts || {})));
ipcMain.handle('repair', (_e, appInfo, opts) => exclusive(appInfo && appInfo.id, () => repairApp(appInfo, opts || {})));
ipcMain.handle('rollback', (_e, id, opts) => exclusive(id, () => rollbackApp(id, opts || {})));
ipcMain.handle('journal-clear', (_e, id) => {
  if (journal) journal.clear(id);
  return { ok: true };
});
ipcMain.handle('launch', (_e, id) => launchApp(id));
ipcMain.handle('open-folder', (_e, id) => {
  const info = state.installed[id];
  if (info) shell.openPath(info.path);
});
ipcMain.handle('choose-install-dir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return state.installDir;
  state.installDir = r.filePaths[0];
  await saveState();
  return state.installDir;
});
ipcMain.handle('add-custom', async (_e, kind = 'game') => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: kind === 'game' ? 'Ajouter un jeu' : 'Ajouter un logiciel',
    properties: ['openFile'],
    filters: [{ name: 'Programmes', extensions: ['exe', 'bat', 'cmd'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const exe = r.filePaths[0];
  const entry = {
    id: 'custom-' + Date.now(),
    kind,
    name: path.basename(exe, path.extname(exe)),
    executable: exe,
    playtime: 0,
    lastPlayed: null,
  };
  state.custom.push(entry);
  await saveState();
  return entry;
});
ipcMain.handle('remove-custom', async (_e, id) => {
  state.custom = state.custom.filter((c) => c.id !== id);
  await forgetMedia(id);
  await saveState();
  return { ok: true };
});

app.whenReady().then(async () => {
  if (!gotLock) return;
  await loadState();
  journal = maintenance.createJournal(path.join(USER_DIR, 'journal.json'));
  await saveState(); // écrit gamesDir pour que les éditeurs le retrouvent (sdk/ednid-export.js)
  await scanExportedGames();
  cleanupInstallDir();
  createWindow();
  startTracker();
  setupUpdater();
  // Rafraîchit la bibliothèque quand un éditeur exporte un nouveau jeu.
  try {
    let t = null;
    fs.watch(state.gamesDir, { recursive: true }, () => {
      clearTimeout(t);
      t = setTimeout(async () => send('games-changed', await scanExportedGames()), 800);
    });
  } catch {
    /* surveillance indisponible : la liste se rafraîchit au retour sur la bibliothèque */
  }
});

app.on('will-quit', () => {
  if (journal) journal.flush();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
