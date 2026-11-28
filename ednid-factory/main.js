// Ednid Factory — processus principal Electron
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { spawn } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
// URL du catalogue en ligne (fichier catalog.json publié sur GitHub).
// Si elle est injoignable, le launcher utilise le catalog.json embarqué.
const CATALOG_URL =
  'https://raw.githubusercontent.com/Hiryonn/ednid-factory-catalog/main/catalog.json';

const USER_DIR = app.getPath('userData');
const STATE_FILE = path.join(USER_DIR, 'library.json');
const DEFAULT_INSTALL_DIR = path.join(app.getPath('documents'), 'Ednid Factory', 'Logiciels');
// Dossier où tes éditeurs (Fire Emblem, Pokémon…) exportent les jeux.
// Chaque jeu = un sous-dossier contenant un fichier ednid-game.json.
const DEFAULT_GAMES_DIR = path.join(app.getPath('documents'), 'Ednid Factory', 'Jeux');
const GAME_MANIFEST = 'ednid-game.json';

let mainWindow = null;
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
};
let exportedGames = []; // jeux détectés dans gamesDir

async function loadState() {
  try {
    const raw = await fsp.readFile(STATE_FILE, 'utf8');
    state = { ...state, ...JSON.parse(raw) };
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
    const raw = await fsp.readFile(path.join(__dirname, 'catalog.json'), 'utf8');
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
async function downloadFile(id, url, dest) {
  const controller = new AbortController();
  downloads.set(id, controller);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error('Téléchargement impossible (HTTP ' + res.status + ')');

    const total = Number(res.headers.get('content-length')) || 0;
    let received = 0;
    let lastTick = 0;

    const body = Readable.fromWeb(res.body);
    body.on('data', (chunk) => {
      received += chunk.length;
      const now = Date.now();
      if (now - lastTick > 150) {
        lastTick = now;
        send('install-progress', { id, phase: 'download', received, total });
      }
    });
    await pipeline(body, fs.createWriteStream(dest));
    send('install-progress', { id, phase: 'download', received, total: total || received });
  } finally {
    downloads.delete(id);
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

async function installApp(appInfo) {
  const { id, download, version } = appInfo;
  const appDir = path.join(state.installDir, id);
  const tmpZip = path.join(app.getPath('temp'), `ednid-${id}-${Date.now()}.zip`);

  try {
    send('install-progress', { id, phase: 'start' });
    await fsp.mkdir(path.dirname(tmpZip), { recursive: true });
    await downloadFile(id, download, tmpZip);

    send('install-progress', { id, phase: 'extract' });
    await fsp.rm(appDir, { recursive: true, force: true });
    await fsp.mkdir(appDir, { recursive: true });
    await extractZip(tmpZip, appDir);

    const prev = state.installed[id] || {};
    state.installed[id] = {
      version,
      path: appDir,
      executable: appInfo.executable,
      kind: appInfo.kind || 'software',
      installedAt: new Date().toISOString(),
      playtime: prev.playtime || 0,
      lastPlayed: prev.lastPlayed || null,
    };
    await saveState();
    send('install-progress', { id, phase: 'done' });
    return { ok: true };
  } catch (e) {
    const cancelled = e.name === 'AbortError';
    send('install-progress', { id, phase: 'error', message: cancelled ? 'Annulé' : e.message });
    return { ok: false, error: cancelled ? 'Annulé' : e.message };
  } finally {
    fsp.rm(tmpZip, { force: true }).catch(() => {});
  }
}

async function uninstallApp(id) {
  const info = state.installed[id];
  if (!info) return { ok: false, error: "Ce logiciel n'est pas installé" };
  if (running.has(id)) return { ok: false, error: 'Ferme le logiciel avant de le désinstaller' };
  await fsp.rm(info.path, { recursive: true, force: true });
  delete state.installed[id];
  await saveState();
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
  if (running.has(id)) return { ok: false, error: 'Déjà lancé' };
  const exe = resolveExecutable(id);
  if (!exe || !fs.existsSync(exe)) return { ok: false, error: 'Exécutable introuvable : ' + exe };

  const proc = spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
  const startedAt = Date.now();
  running.set(id, { proc, startedAt });
  send('app-status', { id, running: true });

  proc.on('error', (e) => {
    running.delete(id);
    send('app-status', { id, running: false, error: e.message });
  });
  proc.on('exit', async () => {
    running.delete(id);
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    const entry = statsEntry(id);
    if (entry) {
      entry.playtime = (entry.playtime || 0) + seconds;
      entry.lastPlayed = new Date().toISOString();
      await saveState();
    }
    send('app-status', { id, running: false });
  });
  return { ok: true };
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
  running: [...running.keys()],
  downloading: [...downloads.keys()],
}));
ipcMain.handle('choose-games-dir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return state.gamesDir;
  state.gamesDir = r.filePaths[0];
  await saveState();
  return state.gamesDir;
});
ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
ipcMain.handle('install', (_e, appInfo) => installApp(appInfo));
ipcMain.handle('cancel-install', (_e, id) => {
  downloads.get(id)?.abort();
  return { ok: true };
});
ipcMain.handle('uninstall', (_e, id) => uninstallApp(id));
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
  await saveState();
  return { ok: true };
});

app.whenReady().then(async () => {
  await loadState();
  await saveState(); // écrit gamesDir pour que les éditeurs le retrouvent (sdk/ednid-export.js)
  await scanExportedGames();
  createWindow();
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

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
