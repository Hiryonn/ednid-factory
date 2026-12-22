// Ednid Factory — processus principal Electron
const electron = require('electron');
const { app, BrowserWindow, ipcMain, dialog, shell } = electron;
const { Notification } = electron;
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
const P = require('./plateforme');
const maintenance = require('./maintenance');
const { createLocalApi } = require('./local-api');
const V = require('./src/version');
const partage = require('./partage');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
// URL du catalogue en ligne (fichier catalog.json publié sur GitHub).
// Si elle est injoignable, le launcher utilise le catalog.json embarqué.
const CATALOG_URL =
  process.env.EDNID_CATALOG_URL || 'https://raw.githubusercontent.com/Hiryonn/ednid-factory/main/catalog.json';
// Fil d'actualités affiché en haut de la Boutique (news.json du dépôt, même principe)
const NEWS_URL = process.env.EDNID_NEWS_URL || 'https://raw.githubusercontent.com/Hiryonn/ednid-factory/main/news.json';
// Défis de la saison (challenges.json du dépôt, même principe)
const CHALLENGES_URL = process.env.EDNID_CHALLENGES_URL || 'https://raw.githubusercontent.com/Hiryonn/ednid-factory/main/challenges.json';

const USER_DIR = app.getPath('userData');
// Rapports de plantage (sdk/ednid-crash.js) : erreurs non gérées du launcher et des logiciels,
// envoyées par crash-reports.js si la case « Rapports de plantage » est cochée (Paramètres).
const crash = require('./sdk/ednid-crash');
const { createCrashReporter } = require('./crash-reports');
const CRASH_DIR = path.join(USER_DIR, 'crashes');
let crashReporter = null;
crash.install({ app: 'ednid-factory', electron, dir: CRASH_DIR, notify: () => crashReporter && crashReporter.flushSoon() });
const STATE_FILE = path.join(USER_DIR, 'library.json');
const IS_MAC = process.platform === 'darwin';
const DEFAULT_DIRS = P.defaultDirs({ home: app.getPath('home'), documents: app.getPath('documents') });
const DEFAULT_INSTALL_DIR = DEFAULT_DIRS.install;
// Processeur du Mac (même si le launcher Intel tourne par Rosetta sur Apple Silicon)
const MAC_ARCH = app.runningUnderARM64Translation ? 'arm64' : process.arch;
// Dossier où tes éditeurs (Fire Emblem, Pokémon…) exportent les jeux.
// Chaque jeu = un sous-dossier contenant un fichier ednid-game.json.
const DEFAULT_GAMES_DIR = DEFAULT_DIRS.games;
const GAME_MANIFEST = 'ednid-game.json';
// Application OAuth GitHub d'Ednid Factory (connexion « device flow », sans secret).
// Créée sur github.com > Settings > Developer settings > OAuth Apps (« Enable Device Flow » coché).
const GITHUB_CLIENT_ID = process.env.EDNID_GITHUB_CLIENT_ID || 'Ov23lityI4MGcU1zHK8H'; // public : pas un secret

let mainWindow = null;

// Liens ednid-factory://join/<ami>, ednid-factory://profile/<ami>, ednid-factory://app/<id>
// (ouverts depuis Midcord ou une notification).
const PROTOCOL = 'ednid-factory';
const PRESENCE_FILE = path.join(USER_DIR, 'presence.json');
// Nécessaire pour que Windows affiche les notifications sous le nom « Ednid Factory »
if (process.platform === 'win32') app.setAppUserModelId('com.ednidfactory.launcher');

// Un seul launcher à la fois : un deuxième lancement réaffiche la fenêtre existante.
// Sans ça, deux copies se marchaient dessus (nettoyage d'une installation en cours,
// bibliothèque écrasée, session de compte inaccessible).
// Ligne de commande : --lancer=<id> (raccourci bureau) et --demarrage (démarrage de Windows)
function argValue(argv, name) {
  const prefix = `--${name}=`;
  const a = (argv || []).find((x) => typeof x === 'string' && x.startsWith(prefix));
  return a ? a.slice(prefix.length) : null;
}
const startup = {
  launch: argValue(process.argv, 'lancer'),
  boot: process.argv.includes('--demarrage'),
  share: partage.shareFromArgv(process.argv),
};
let ready = false; // état chargé
let quitting = false; // Mac : fermer la fenêtre la cache, sauf quand on quitte vraiment

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
} else {
  app.on('second-instance', (_e, argv) => {
    // Raccourci bureau pendant que le launcher tourne : on lance sans afficher la fenêtre
    const id = argValue(argv, 'lancer');
    if (id && ready) return launchFromShortcut(id);
    const link = partage.shareFromArgv(argv); // lien ednidfactory://jeu/… cliqué
    if (link && ready) return openShareLink(link);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    handleLink(linkInArgs(argv)); // lien ednid-factory:// (Midcord, notification)
  });
}
// Mac : les liens n'arrivent pas dans la ligne de commande mais par cet événement (parfois avant « ready »)
app.on('open-url', (ev, url) => {
  ev.preventDefault();
  const link = partage.shareFromArgv([url]);
  if (!link) return handleLink(url);
  if (ready) openShareLink(link);
  else startup.share = link;
});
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
  appPrefs: {}, // par logiciel : id -> { autoUpdate: true | false | absent (réglage général), beta, args, startup, shortcut }
  favorites: [], // ids des favoris
  shared: [], // jeux reçus par lien ou installés depuis l'Atelier : [{ id, origin: link|atelier, name, version, download, sha256, … }]
  published: {}, // jeux exportés partagés : id -> { version, download, sha256, link, at, atelierId }
  achievements: {}, // succès débloqués : id du jeu -> { id du succès: date }
  cloudSaves: {}, // sauvegardes cloud : clé -> { remoteAt, syncedAt }
  collections: [], // collections perso : [{ id, name, items: [ids] }]
  pendingUpdates: {}, // mises à jour téléchargées en avance : id -> infos + localZip
  settings: {
    showUninstalled: false, // préférences d'affichage
    autoUpdate: true, // mises à jour automatiques des logiciels (réglage général)
    throttleWhilePlaying: true, // limiter le débit quand un logiciel ou un jeu tourne
    throttleMBps: 2, // limite en Mo/s
    newsSeenAt: null, // date de la dernière actualité vue
    wishlist: [], // liste de souhaits : logiciels et jeux « à venir » (ids)
    devMode: false, // mode développeur : affiche l'onglet Atelier
    librarySort: 'name', // tri de la bibliothèque : name | lastPlayed | playtime
    libraryView: 'list', // list | grid
    launchAtStartup: false, // lancer Ednid Factory au démarrage de Windows
    cloudSaves: true, // synchroniser les sauvegardes des jeux qui le permettent
    theme: 'dark', // thème commun à tous les logiciels : dark | light
    accent: '', // couleur d'accent commune (#rrggbb), vide = couleur propre à chaque logiciel
    language: 'fr', // langue commune (seul le français existe pour l'instant)
    crashReports: true, // envoyer les rapports de plantage anonymes (Paramètres → Confidentialité)
    onboardingDone: false, // écran de premier lancement terminé ou passé (src/accueil.js)
  },
  installId: null, // identifiant tiré au hasard, seulement pour compter les PC touchés par une erreur
  resume: {}, // widgets « Reprendre » : id -> { title, subtitle, image, resume, at }
  appStats: {}, // compteurs envoyés par les logiciels (succès Ednid) : id -> { clé -> nombre }
  appAchievements: {}, // succès envoyés par les logiciels (sdk/ednid-presence.js) : id -> { succès -> { name, description, at } }
  knownGames: null, // jeux exportés déjà vus (pour annoncer les nouveaux dans le fil)
  lastRunVersion: null, // version du launcher au dernier démarrage (bandeau « Mise à jour installée »)
  // Défis de la saison et « Ednid Wrapped » : compteurs jour par jour (400 jours gardés)
  daily: {}, // 'AAAA-MM-JJ' -> { t: { id du logiciel: secondes }, s: { compteur: nombre } }
  tops: {}, // 'AAAA' -> { compteur: { « Titre — Artiste »: nombre } } (morceaux les plus écoutés…)
  challengesDone: {}, // défis réussis : id -> { title, description, icon, season, at }
};
// Launcher mis à jour depuis le dernier démarrage : { from, to } (notes affichées une fois)
let launcherUpdated = null;
let exportedGames = []; // jeux détectés dans gamesDir

async function loadState() {
  try {
    const raw = await fsp.readFile(STATE_FILE, 'utf8');
    const saved = JSON.parse(raw);
    state = { ...state, ...saved, settings: { ...state.settings, ...(saved.settings || {}) } };
    // Launcher déjà utilisé avant l'arrivée de l'écran de premier lancement : on ne l'affiche pas
    if (typeof (saved.settings || {}).onboardingDone !== 'boolean') state.settings.onboardingDone = true;
    state.appPrefs = state.appPrefs || {};
    state.pendingUpdates = state.pendingUpdates || {};
    state.favorites = Array.isArray(state.favorites) ? state.favorites : [];
    state.shared = Array.isArray(state.shared) ? state.shared : [];
    for (const k of ['published', 'achievements', 'appAchievements', 'cloudSaves', 'resume', 'appStats', 'daily', 'tops', 'challengesDone']) state[k] = state[k] && typeof state[k] === 'object' ? state[k] : {};
    pruneDaily();
    state.collections = Array.isArray(state.collections) ? state.collections : [];
  } catch {
    /* premier lancement */
  }
}

// ---------------------------------------------------------------------------
// Compteurs du jour (défis de la saison, Ednid Wrapped)
// ---------------------------------------------------------------------------
const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const DAILY_KEEP_DAYS = 400;
const TOP_KEEP = 300; // éléments gardés par compteur et par an

function pruneDaily() {
  const limit = dayKey(new Date(Date.now() - DAILY_KEEP_DAYS * 86400000));
  for (const k of Object.keys(state.daily)) if (k < limit) delete state.daily[k];
  const minYear = new Date().getFullYear() - 2;
  for (const y of Object.keys(state.tops)) if (Number(y) < minYear) delete state.tops[y];
}

/** kind : 't' (temps d'utilisation d'un logiciel, en secondes) ou 's' (compteur envoyé par un logiciel) */
function addDaily(kind, key, n, at = new Date()) {
  if (!(n > 0) || !key) return;
  const day = (state.daily[dayKey(at)] = state.daily[dayKey(at)] || { t: {}, s: {} });
  const b = (day[kind] = day[kind] || {});
  b[key] = Math.round(((b[key] || 0) + n) * 100) / 100;
}

function addTop(key, item, n, at = new Date()) {
  if (!(n > 0) || !item) return;
  const y = String(at.getFullYear());
  const year = (state.tops[y] = state.tops[y] || {});
  const list = (year[key] = year[key] || {});
  list[item] = Math.round(((list[item] || 0) + n) * 100) / 100;
  const names = Object.keys(list);
  if (names.length > TOP_KEEP + 100) {
    names.sort((a, b) => list[b] - list[a]);
    for (const x of names.slice(TOP_KEEP)) delete list[x];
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
// « À venir » : logiciels et jeux annoncés, sans téléchargement. Rangés à part dans catalog.json
// (clé "upcoming") pour que les anciennes versions du launcher les ignorent.
function upcomingOf(data, apps) {
  const released = new Set(apps.map((a) => a && a.id));
  return (Array.isArray(data.upcoming) ? data.upcoming : [])
    .filter((u) => u && typeof u.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(u.id) && typeof u.name === 'string' && !released.has(u.id))
    .map((u) => ({ ...u, kind: u.kind === 'game' ? 'game' : 'software', upcoming: true }));
}

// ---------------------------------------------------------------------------
// Hors ligne : le dernier catalogue (et les actualités) reçus sont gardés sur le PC,
// avec leur date. Sans réseau, on les affiche tout de suite au lieu d'attendre.
// ---------------------------------------------------------------------------
const NET_TIMEOUT = 8000; // au-delà, le réseau est considéré comme absent
const cacheFile = (name) => path.join(USER_DIR, `${name}-cache.json`);

async function fetchJson(url) {
  // ?t= : contourne le cache de raw.githubusercontent.com (sinon une nouvelle version met jusqu'à 5 min à apparaître)
  const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(NET_TIMEOUT) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
async function readCache(name) {
  try {
    const c = JSON.parse(await fsp.readFile(cacheFile(name), 'utf8'));
    return c && c.data && c.at ? c : null;
  } catch {
    return null;
  }
}
function writeCache(name, data) {
  const at = new Date().toISOString();
  fsp.mkdir(USER_DIR, { recursive: true })
    .then(() => fsp.writeFile(cacheFile(name), JSON.stringify({ at, data }), 'utf8'))
    .catch(() => {});
  return at;
}
// Pas de réseau du tout (câble débranché, Wi-Fi coupé) : inutile d'attendre la requête
const netDown = () => {
  try {
    return typeof electron.net?.isOnline === 'function' && !electron.net.isOnline();
  } catch {
    return false;
  }
};
// Date du catalogue intégré au launcher : la version la plus récente qu'il contient
function embeddedDate(data) {
  const dates = (data.apps || []).map((a) => a && a.date).filter((d) => d && !Number.isNaN(Date.parse(d)));
  return dates.sort((x, y) => Date.parse(y) - Date.parse(x))[0] || null;
}

let catalogOnline = null; // dernier résultat : true (en ligne) / false (hors ligne) / null (pas encore essayé)

/**
 * source : 'online' (GitHub), 'cache' (dernier catalogue reçu, daté de « at »),
 * 'local' (catalogue intégré au launcher). opts.cachedOnly : sans réseau (démarrage).
 */
async function getCatalog(opts = {}) {
  const pack = (source, data, at, extra = {}) => {
    const apps = P.forPlatform(data.apps || [], process.platform, MAC_ARCH); // Mac : paquets « mac » du catalogue
    return { source, apps, upcoming: upcomingOf(data, apps), at, ...extra };
  };
  let error = null;
  if (!opts.cachedOnly && !netDown()) {
    try {
      const data = await fetchJson(CATALOG_URL);
      if (!Array.isArray(data.apps)) throw new Error('catalogue illisible');
      catalogOnline = true;
      return pack('online', data, writeCache('catalog', data));
    } catch (e) {
      error = e.name === 'TimeoutError' ? 'délai dépassé' : e.message;
    }
  } else if (!opts.cachedOnly) error = 'pas de connexion';
  if (!opts.cachedOnly) catalogOnline = false;
  const cached = await readCache('catalog');
  const data = JSON.parse(await asarFsp.readFile(path.join(__dirname, 'catalog.json'), 'utf8'));
  const builtIn = embeddedDate(data);
  // Le catalogue intégré peut être plus récent (launcher mis à jour depuis la dernière connexion)
  if (cached && !(builtIn && Date.parse(builtIn) > Date.parse(cached.at))) return pack('cache', cached.data, cached.at, { error, offline: !opts.cachedOnly });
  return pack('local', data, builtIn, { error, offline: !opts.cachedOnly });
}

// Défis : { season: { id, name, start, end }, challenges: [ { id, title, description, icon, metric, goal, unit, start?, end?, repeat? } ] }
async function getChallenges(opts = {}) {
  let data = null;
  let source = 'online';
  try {
    if (opts.cachedOnly || netDown()) throw new Error('hors ligne');
    data = await fetchJson(CHALLENGES_URL);
    if (!data || !Array.isArray(data.challenges)) throw new Error('défis illisibles');
    writeCache('challenges', data);
  } catch {
    const cached = await readCache('challenges');
    source = cached ? 'cache' : 'local';
    try {
      data = cached ? cached.data : JSON.parse(await asarFsp.readFile(path.join(__dirname, 'challenges.json'), 'utf8'));
    } catch {
      data = { season: null, challenges: [] };
    }
  }
  return { source, season: data.season || null, challenges: Array.isArray(data.challenges) ? data.challenges : [] };
}

// Actualités : { "items": [ { date, type: update|new|announce|beta, title, text, app?, link? } ] }
async function getNews(opts = {}) {
  let items = null;
  let source = 'online';
  try {
    if (opts.cachedOnly || netDown()) throw new Error('hors ligne');
    const data = await fetchJson(NEWS_URL);
    items = data.items;
    writeCache('news', data);
  } catch {
    source = 'local';
    const cached = await readCache('news');
    if (cached) {
      items = cached.data.items;
      source = 'cache';
    } else {
      try {
        items = JSON.parse(await asarFsp.readFile(path.join(__dirname, 'news.json'), 'utf8')).items;
      } catch {
        items = [];
      }
    }
  }
  const valid = (Array.isArray(items) ? items : [])
    .filter((n) => n && typeof n.title === 'string' && n.title.trim() && !Number.isNaN(Date.parse(n.date)))
    .map((n) => ({
      date: n.date,
      type: ['update', 'new', 'announce', 'beta'].includes(n.type) ? n.type : 'announce',
      title: String(n.title),
      text: typeof n.text === 'string' ? n.text : '',
      app: typeof n.app === 'string' ? n.app : null, // id du catalogue, ou "launcher" pour Ednid Factory
      version: typeof n.version === 'string' && /^\d+\.\d+\.\d+/.test(n.version) ? n.version : null,
      link: typeof n.link === 'string' && /^https:\/\//.test(n.link) ? n.link : null,
      media: Array.isArray(n.media) ? n.media.filter((m) => /^https:\/\//.test(typeof m === 'string' ? m : (m && m.src) || '')).slice(0, 12) : [],
    }))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  return { source, items: valid };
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
//   "banner": "banner.png",             // optionnel
//   "kind": "software"                  // optionnel : un logiciel plutôt qu'un jeu
// }
// Succès déclarés dans ednid-game.json : [{ id, name, description, hidden?, tier? }]
function cleanAchievements(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((a) => a && typeof a.id === 'string' && /^[\w.-]{1,64}$/.test(a.id))
    .slice(0, 200)
    .map((a) => ({
      id: a.id,
      name: String(a.name || a.id).slice(0, 80),
      description: typeof a.description === 'string' ? a.description.slice(0, 200) : '',
      hidden: !!a.hidden, // secret tant qu'il n'est pas débloqué
      // rang du trophée : bronze (défaut), argent, or, platine
      ...(['bronze', 'argent', 'or', 'platine'].includes(a.tier) ? { tier: a.tier } : {}),
    }));
}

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
        kind: m.kind === 'software' ? 'software' : 'game',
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
        coverFile: m.cover ? path.join(dir, m.cover) : null,
        relExecutable: m.executable || 'Game.exe',
        achievements: cleanAchievements(m.achievements),
        saves: typeof m.saves === 'string' ? m.saves : null,
        atelierRequest: !!m.atelier, // l'éditeur propose de publier ce jeu dans l'Atelier
        ...(state.stats[id] || { playtime: 0, lastPlayed: null }),
      });
    } catch {
      /* dossier sans manifeste valide : ignoré */
    }
  }
  exportedGames = found;
  noticeNewGames(found);
  return found;
}

// Un jeu exporté qui n'avait jamais été vu = un jeu que tu viens de créer
function noticeNewGames(found) {
  const ids = found.map((g) => g.id);
  if (!Array.isArray(state.knownGames)) {
    state.knownGames = ids; // premier passage : on ne rejoue pas l'historique
    saveState().catch(() => {});
    return;
  }
  const known = new Set(state.knownGames);
  const fresh = found.filter((g) => !known.has(g.id));
  if (!fresh.length) return;
  state.knownGames = [...known, ...fresh.map((g) => g.id)];
  saveState().catch(() => {});
  for (const g of fresh) {
    emitEvent({ type: 'game_created', id: g.id, name: g.name, kind: g.kind || 'game', data: { madeWith: g.madeWith || null, version: g.version || '' } });
  }
}

// ---------------------------------------------------------------------------
// Installation
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Téléchargement : reprise après coupure, débit limité pendant qu'on joue
// ---------------------------------------------------------------------------
const RETRY_DELAYS = [2000, 5000, 10000, 20000, 30000]; // reprises automatiques après une coupure

// Un logiciel ou un jeu suivi par le launcher est-il en cours d'utilisation ?
const somethingRunning = () => running.size > 0 || live.size > 0;

/** Débit maximum en octets/s (0 = illimité). */
function throttleRate() {
  if (!state.settings.throttleWhilePlaying || !somethingRunning()) return 0;
  const mbps = Number(state.settings.throttleMBps) || 2;
  return Math.max(0.25, mbps) * 1048576;
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Object.assign(new Error('Annulé'), { name: 'AbortError' }));
    const t = setTimeout(done, ms);
    function done() {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }
    function onAbort() {
      clearTimeout(t);
      reject(Object.assign(new Error('Annulé'), { name: 'AbortError' }));
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function hashInto(file, hash) {
  await pipeline(fs.createReadStream(file), async function* (src) {
    for await (const chunk of src) hash.update(chunk);
  });
}

/**
 * Un essai de téléchargement de url vers dest. Si dest existe déjà (téléchargement
 * coupé), on demande la suite au serveur (en-tête Range) au lieu de tout recommencer.
 * Chaque morceau est COPIÉ puis écrit avant de lire le suivant : le tampon renvoyé
 * par fetch peut être réutilisé, et l'écrire "en flux" abîmait les gros fichiers.
 */
async function downloadOnce(id, url, dest, signal, meta) {
  let start = 0;
  let hash = crypto.createHash('sha256');
  const st = await fsp.stat(dest).catch(() => null);
  if (st && st.size > 0) {
    start = st.size;
    await hashInto(dest, hash);
  }
  const res = await fetch(url, { signal, redirect: 'follow', headers: start ? { Range: `bytes=${start}-` } : {} });
  if (start && res.status === 416) {
    // morceau gardé plus long que le fichier (il a changé) : on repart de zéro
    if (res.body) await res.body.cancel().catch(() => {});
    await fsp.rm(dest, { force: true });
    throw new Error('Téléchargement à reprendre depuis le début');
  }
  if (!res.ok || !res.body) {
    const e = new Error('Téléchargement impossible (HTTP ' + res.status + ')');
    e.fatal = res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status);
    throw e;
  }
  let total;
  if (start && res.status === 206) {
    const m = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
    total = m ? Number(m[1]) : start + (Number(res.headers.get('content-length')) || 0);
  } else {
    start = 0; // le serveur ne sait pas reprendre : il renvoie tout le fichier
    hash = crypto.createHash('sha256');
    total = Number(res.headers.get('content-length')) || 0;
  }
  const resumed = start > 0;

  let fh = await fsp.open(dest, start ? 'a' : 'w');
  try {
    const reader = res.body.getReader();
    let received = start;
    let lastTick = 0;
    let winStart = Date.now();
    let winBytes = 0;
    let winRate = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value); // copie
      hash.update(chunk);
      await fh.write(chunk);
      received += chunk.length;

      // Limite de débit : on attend le temps qu'aurait pris ce morceau au débit permis
      const rate = throttleRate();
      if (rate !== winRate || Date.now() - winStart > 3000) {
        winRate = rate;
        winStart = Date.now();
        winBytes = 0;
      }
      if (rate) {
        winBytes += chunk.length;
        const wait = (winBytes / rate) * 1000 - (Date.now() - winStart);
        if (wait > 5) await abortableSleep(wait, signal);
      }

      const now = Date.now();
      if (now - lastTick > 150) {
        lastTick = now;
        send('install-progress', { id, phase: 'download', received, total, throttled: !!rate, resumed, ...meta });
      }
    }
    await fh.close();
    fh = null;
    if (total && received < total) throw new Error('Téléchargement incomplet');
    send('install-progress', { id, phase: 'download', received, total: total || received, ...meta });
    return { size: received, sha256: hash.digest('hex') };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

/**
 * Télécharge url vers dest. En cas de coupure (Wi-Fi, mise en veille…), reprend
 * automatiquement là où il s'était arrêté, plusieurs fois. Renvoie { size, sha256 }.
 */
async function downloadFile(id, url, dest, meta = {}) {
  const controller = new AbortController();
  downloads.set(id, controller);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await downloadOnce(id, url, dest, controller.signal, meta);
      } catch (e) {
        // e.syscall : erreur du disque (plein, accès refusé…), inutile de réessayer
        if (controller.signal.aborted || e.fatal || e.syscall || attempt >= RETRY_DELAYS.length) throw e;
        send('install-progress', { id, phase: 'download', retrying: attempt + 1, message: 'Connexion perdue, reprise…', ...meta });
        await abortableSleep(RETRY_DELAYS[attempt], controller.signal);
      }
    }
  } finally {
    downloads.delete(id);
  }
}

// Morceau gardé d'un téléchargement coupé (repris au prochain essai, même après redémarrage)
const partDir = () => path.join(app.getPath('temp'), 'ednid-telechargements');
function partFileFor(info) {
  const key = crypto.createHash('sha1').update(String(info.download)).digest('hex').slice(0, 12);
  return path.join(partDir(), `${info.id}-${key}.part`);
}

// « 350 Mo », « 1,2 Go », « 800 MB » -> octets (null si illisible)
function parseSize(txt) {
  const m = /([\d.,]+)\s*(k|m|g|t)?(?:o|b)?/i.exec(String(txt || ''));
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  const mult = { k: 1024, m: 1048576, g: 1073741824, t: 1099511627776 }[(m[2] || 'm').toLowerCase()];
  return Math.round(n * mult);
}
const fmtSize = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1).replace('.', ',') + ' Go' : Math.round(b / 1048576) + ' Mo');

/** Place libre sur le disque qui contient dir (null si inconnue). */
async function freeSpace(dir) {
  if (!fsp.statfs) return null;
  let d = path.resolve(dir);
  for (;;) {
    try {
      const st = await fsp.statfs(d);
      return st.bavail * st.bsize;
    } catch {
      const up = path.dirname(d);
      if (up === d) return null;
      d = up;
    }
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
  // Secours : PowerShell sous Windows, unzip ailleurs. Mac : ditto garde les liens et les droits des .app.
  const attempts = [['tar', ['-xf', zipPath, '-C', destDir]]];
  if (IS_MAC) attempts.unshift(['/usr/bin/ditto', ['-x', '-k', zipPath, destDir]]);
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
// Sous Windows, la suppression se fait dans un processus à part (« rd /s /q ») :
// dans Electron, fs.rm passe par le fs qui ouvre les .asar comme des dossiers et pouvait
// échouer (EPERM sur des .txt) ou ne jamais rendre la main (installation bloquée).
function removeDirWin(dir) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(dir)) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!fs.existsSync(dir)) return resolve();
      const e = new Error(`EBUSY: impossible de supprimer ${dir}`);
      e.code = 'EBUSY';
      reject(e);
    };
    const p = spawn('cmd.exe', ['/d', '/s', '/c', `rd /s /q "${dir}"`], { windowsHide: true, windowsVerbatimArguments: true });
    const timer = setTimeout(() => {
      try {
        p.kill();
      } catch {
        /* déjà fini */
      }
      finish();
    }, 120000);
    p.on('error', finish);
    p.on('close', finish);
  });
}

async function removeDir(dir) {
  if (process.platform === 'win32') {
    for (let i = 1; ; i++) {
      try {
        return await removeDirWin(dir);
      } catch (e) {
        if (i >= 4) throw e;
        await sleep(500 * i); // antivirus ou indexation : on laisse Windows libérer les fichiers
      }
    }
  }
  // Mac : même raison que « rd » sous Windows, Electron ne doit pas ouvrir les .asar à supprimer
  if (IS_MAC) return run('/bin/rm', ['-rf', path.resolve(dir)]);
  return fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

// Reste d'une installation précédente (ancien nom fixe « .new ») : on le supprime,
// et s'il est encore verrouillé on le renomme pour qu'il soit nettoyé au prochain démarrage.
async function setAsideLeftover(dir) {
  if (!fs.existsSync(dir)) return;
  try {
    await removeDir(dir);
  } catch {
    await fsp.rename(dir, `${dir}-${Date.now()}`).catch(() => {});
  }
}

// Le dossier des logiciels est souvent dans Documents, indexé par Windows Search :
// l'indexation garde les .txt / .html ouverts juste après l'extraction, ce qui bloquait
// leur suppression (EPERM / ENOTEMPTY). Les fichiers créés dans un dossier marqué
// « non indexé » héritent de ce réglage.
let notIndexedDone = false;
function markNotIndexed(dir) {
  if (notIndexedDone || process.platform !== 'win32' || !fs.existsSync(dir)) return;
  notIndexedDone = true;
  try {
    const p = spawn('attrib', ['+I', dir], { windowsHide: true });
    p.on('error', () => {});
  } catch {
    /* sans importance */
  }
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
  if (IS_MAC) return P.listMacProcesses().then((list) => P.processesUnder(list, path.resolve(dir)));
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
  if (IS_MAC) return P.stopMacProcesses(list);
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
    if (IS_MAC) return `macOS empêche de modifier les fichiers de ${label}. Ferme ${label}, vérifie que tu as le droit d'écrire dans le dossier d'installation, puis réessaie. (${e.code})`;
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
    const names = await fsp.readdir(state.installDir);
    markNotIndexed(state.installDir);
    for (const name of names) {
      if (!/\.(new(-\d+)?(\.patch)?|old-\d+)$/.test(name)) continue;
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
  // Morceaux de téléchargements coupés abandonnés depuis plus de 7 jours
  try {
    for (const name of await fsp.readdir(partDir())) {
      const full = path.join(partDir(), name);
      const st = await fsp.stat(full).catch(() => null);
      if (st && st.mtimeMs < limit) fsp.rm(full, { force: true }).catch(() => {});
    }
  } catch {
    /* aucun */
  }
  // Mises à jour téléchargées en avance qui ne correspondent plus à rien
  try {
    const keep = new Set(Object.values(state.pendingUpdates).map((p) => path.resolve(p.localZip).toLowerCase()));
    for (const name of await fsp.readdir(stagedDir())) {
      const full = path.join(stagedDir(), name);
      if (!keep.has(path.resolve(full).toLowerCase())) fsp.rm(full, { force: true }).catch(() => {});
    }
  } catch {
    /* aucune */
  }
  if (dirty) await saveState();
}

// Télécharge le zip (avec reprise) et vérifie son empreinte (2 essais).
// Renvoie { file, sha256, verified } : file est à supprimer après usage.
async function fetchPackage(info, meta = {}) {
  const file = partFileFor(info);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const expected = await expectedSha256(info);
  let got = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    got = await downloadFile(info.id, info.download, file, meta);
    if (!expected || got.sha256 === expected) break;
    await fsp.rm(file, { force: true }); // morceau repris abîmé, ou fichier changé : on recommence
    if (attempt === 2) {
      throw new Error('Le fichier téléchargé est abîmé (empreinte différente de celle de GitHub). Réessaie plus tard.');
    }
  }
  return { file, sha256: got.sha256, verified: !!expected };
}

// Zip déjà présent (mise à jour téléchargée en avance) : on vérifie juste son empreinte
async function useLocalPackage(info, zip) {
  const expected = await expectedSha256(info);
  const sha256 = await maintenance.hashFile(zip);
  if (expected && sha256 !== expected) return null;
  return { file: zip, sha256, verified: !!expected, local: true };
}

// Assez de place pour télécharger et installer ? (si le catalogue indique les tailles)
async function checkDiskSpace(info, label) {
  const need = (parseSize(info.diskSpace) || 0) + (parseSize(info.size) || 0);
  if (!need) return;
  const free = await freeSpace(state.installDir);
  if (free != null && free < need) {
    throw new Error(`Pas assez de place sur le disque : ${label} a besoin d'environ ${fmtSize(need)}, il reste ${fmtSize(free)}.`);
  }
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

// ---------------------------------------------------------------------------
// Mises à jour légères : seulement les fichiers modifiés (champ « patch » du catalogue,
// publié par modeles/release.yml). Midcord : quelques Mo au lieu de 113.
// ---------------------------------------------------------------------------
/** Le paquet léger s'applique-t-il à la version installée ? */
function canPatch(info, inst, appDir) {
  const p = info && info.patch;
  return !!(
    p && inst && inst.version && p.from === inst.version && p.download && /^[a-f0-9]{64}$/.test(String(p.sha256 || '')) &&
    isZipUrl(p.download) && fs.existsSync(path.join(appDir, maintenance.MANIFEST))
  );
}
const patchInfo = (info) => ({ id: info.id, download: info.patch.download, sha256: info.patch.sha256, size: info.patch.size });

/** newDir = version installée + fichiers du paquet léger (vérifiés un par un). */
async function buildFromPatch(appDir, zip, newDir, info) {
  const work = newDir + '.patch';
  await removeDir(work);
  await removeDir(newDir);
  await fsp.mkdir(work, { recursive: true });
  try {
    await extractZip(zip, work);
    const res = await maintenance.applyPatch(appDir, work, newDir, { from: info.patch.from });
    if (info.executable && !fs.existsSync(path.join(newDir, info.executable))) throw new Error(`${info.executable} absent après la mise à jour légère`);
    return res;
  } catch (e) {
    await removeDir(newDir).catch(() => {});
    throw e;
  } finally {
    removeDir(work).catch(() => {});
  }
}

async function installApp(appInfo) {
  const { id, download, version } = appInfo;
  const appDir = path.join(state.installDir, id);
  // Un seul format : le zip du dossier complet du logiciel (modeles/release.yml).
  const label = appInfo.name || id;
  if (!isZipUrl(download)) {
    return { ok: false, error: `${label} n'est pas publié au bon format (un .zip est attendu). Il sera installable après sa prochaine mise à jour.` };
  }
  const blocked = await ensureClosed(id, appDir, appInfo.closeRunning);
  if (blocked) return blocked;

  const prev = state.installed[id] || {};
  const isUpdate = !!state.installed[id] && prev.version !== version;
  // Mise à jour déjà téléchargée en arrière-plan pour cette version : pas besoin de retélécharger
  const staged = state.pendingUpdates[id];
  const stagedHere = staged && staged.version === version && staged.download === download;
  const localZip = appInfo.localZip || (stagedHere ? staged.localZip : null);
  const localIsPatch = appInfo.localZip ? !!appInfo.localIsPatch : !!(stagedHere && staged.localIsPatch);
  let got = null;
  let patched = null; // résultat de la mise à jour légère
  // On prépare la nouvelle version à côté, puis on échange les dossiers :
  // si l'ancienne est verrouillée, rien n'est cassé. Nom unique à chaque essai : les restes
  // d'un essai précédent (fichiers .txt encore ouverts par l'indexation Windows, launcher
  // redémarré en pleine installation…) ne bloquent jamais la suivante ; ils sont nettoyés au démarrage.
  const newDir = `${appDir}.new-${Date.now()}`;
  await setAsideLeftover(appDir + '.new');
  try {
    send('install-progress', { id, phase: 'start' });
    // 1. Mise à jour légère si possible (sinon, ou en cas de souci : paquet complet)
    if (isUpdate && canPatch(appInfo, prev, appDir)) {
      let pz = null;
      try {
        if (localZip && localIsPatch && fs.existsSync(localZip)) pz = await useLocalPackage(patchInfo(appInfo), localZip);
        if (!pz) pz = await fetchPackage(patchInfo(appInfo));
        send('install-progress', { id, phase: 'extract' });
        patched = await buildFromPatch(appDir, pz.file, newDir, appInfo);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        patched = null;
        logEvent(id, { level: 'warn', type: 'update', version, message: `Mise à jour légère impossible (${e.message}) : téléchargement complet` });
      } finally {
        if (pz && pz.file && !pz.local) fsp.rm(pz.file, { force: true }).catch(() => {});
      }
    }
    if (patched) {
      got = { file: null, sha256: String(appInfo.sha256 || '').toLowerCase(), verified: true };
    } else {
      if (localZip && !localIsPatch && fs.existsSync(localZip)) got = await useLocalPackage(appInfo, localZip);
      if (!got) {
        await checkDiskSpace(appInfo, label);
        got = await fetchPackage(appInfo);
      }
      send('install-progress', { id, phase: 'extract' });
      await extractPackage(got.file, newDir, appInfo.executable, label);
    }
    const manifest = await maintenance.writeManifest(newDir, { id, version }, patched ? patched.files : null);
    const installedSize = Object.values(manifest.files).reduce((n, f) => n + f.size, 0);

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
      installedSize,
      playtime: prev.playtime || 0,
      lastPlayed: prev.lastPlayed || null,
      ...(previous ? { previous } : {}),
      // « Mise à jour installée » : notes de version montrées sur la page du logiciel jusqu'à « Vu »
      ...(isUpdate && V.compare(version, prev.version) > 0
        ? { notesFrom: prev.notesUnseen && prev.notesFrom ? prev.notesFrom : prev.version, notesUnseen: true, updatedAt: new Date().toISOString() }
        : {}),
    };
    if (state.media[id]) {
      // nouvelle version : icône à jour, et fond recréé sauf s'il a été choisi à la main
      delete state.media[id].icon;
      if (state.media[id].banner && /-banner\.png$/.test(state.media[id].banner)) delete state.media[id].banner;
    }
    // mise à jour en attente rendue inutile par cette installation
    if (staged && V.compare(staged.version, version) <= 0) dropPending(id);
    await saveState();
    if (!prev.version) emitEvent({ type: 'install', id, name: label, kind: appInfo.kind || 'software', data: { version } });
    logEvent(id, {
      type: isUpdate ? 'update' : 'install',
      version,
      message: isUpdate
        ? `Mis à jour de ${prev.version} vers ${version}${appInfo.auto ? ' (automatiquement)' : ''}${
            patched ? ` · mise à jour légère (${patched.fromPatch} fichier${patched.fromPatch > 1 ? 's' : ''} sur ${patched.total}${appInfo.patch.size ? `, ${appInfo.patch.size}` : ''})` : ''
          }`
        : `Installé (version ${version})`,
    });
    send('install-progress', { id, phase: 'done' });
    return { ok: true };
  } catch (e) {
    const cancelled = e.name === 'AbortError';
    if (!cancelled) logEvent(id, { level: 'error', type: isUpdate ? 'update' : 'install', version, message: e.message });
    removeDir(newDir).catch(() => {}); // sinon nettoyé au prochain démarrage
    const msg = cancelled ? 'Annulé' : friendlyFsError(e, label);
    send('install-progress', { id, phase: 'error', message: msg });
    return { ok: false, error: msg };
  } finally {
    // le morceau d'un téléchargement annulé ou coupé est gardé pour reprendre plus tard
    if (got && got.file) fsp.rm(got.file, { force: true }).catch(() => {});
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
  delete state.installed[id].notesUnseen;
  if (state.media[id]) delete state.media[id].icon;
  dropPending(id); // la version écartée ne doit pas se réinstaller toute seule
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
  if (IS_MAC && P.isBundle(cur.executable)) {
    // Un .app est signé en bloc : remplacer un fichier sur place le rendrait impossible à ouvrir
    logEvent(id, { level: 'warn', type: 'repair', version: cur.version, message: `${broken.length} fichier(s) manquant(s) ou abîmé(s) : réinstallation complète` });
    const r = await installApp({ ...appInfo, download: cur.download, sha256: cur.sha256, version: cur.version, executable: cur.executable, patch: null, closeRunning: true });
    return r.ok ? { ok: true, repaired: broken.length, total: check.total } : r;
  }
  const work = path.join(state.installDir, `${id}.new-${Date.now()}`);
  let got = null;
  try {
    send('install-progress', { id, phase: 'start' });
    got = await fetchPackage({ ...cur, id });
    send('install-progress', { id, phase: 'extract' });
    await extractPackage(got.file, work, cur.executable, label);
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
    if (got && got.file) fsp.rm(got.file, { force: true }).catch(() => {});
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
  dropPending(id);
  await removeShortcut(id); // il ne mènerait plus nulle part
  if (state.appPrefs[id]) {
    delete state.appPrefs[id].startup;
    if (!Object.keys(state.appPrefs[id]).length) delete state.appPrefs[id];
    syncLoginItem();
  }
  delete state.installed[id];
  await forgetMedia(id);
  await saveState();
  logEvent(id, { type: 'uninstall', version: info.version, message: 'Désinstallé' });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// File de téléchargements : un seul téléchargement à la fois, les demandes de
// l'utilisateur passent avant les mises à jour automatiques en arrière-plan.
// ---------------------------------------------------------------------------
const queue = []; // { id, name, background, run, resolve, promise }
let activeJob = null;

function queueSnapshot() {
  return [activeJob, ...queue].filter(Boolean).map((j) => ({ id: j.id, name: j.name, background: j.background, active: j === activeJob }));
}
function publishQueue() {
  send('queue', queueSnapshot());
  queue.forEach((j, i) => send('install-progress', { id: j.id, phase: 'queued', position: i + 1 + (activeJob ? 1 : 0), background: j.background }));
}

function enqueue(job) {
  const same = (j) => j && j.id === job.id;
  if (same(activeJob) || queue.some(same)) {
    const existing = same(activeJob) ? activeJob : queue.find(same);
    if (!existing.background || job.background) return existing.promise;
    // Demande de l'utilisateur pendant une mise à jour automatique du même logiciel
    if (existing !== activeJob) {
      queue.splice(queue.indexOf(existing), 1);
      existing.resolve({ ok: false, error: 'Remplacé' });
    } else {
      return existing.promise.then(() => enqueue(job)); // utilisera le zip déjà téléchargé
    }
  }
  job.promise = new Promise((r) => (job.resolve = r));
  if (job.background) queue.push(job);
  else {
    const firstBg = queue.findIndex((j) => j.background);
    queue.splice(firstBg < 0 ? queue.length : firstBg, 0, job);
  }
  publishQueue();
  pump();
  return job.promise;
}

async function pump() {
  if (activeJob) return;
  const job = queue.shift();
  if (!job) return publishQueue();
  activeJob = job;
  publishQueue();
  let result;
  try {
    result = await job.run();
  } catch (e) {
    result = { ok: false, error: e.message };
  }
  activeJob = null;
  job.resolve(result);
  pump();
}

// Annule un téléchargement en cours ou retire un logiciel de la file
function cancelJob(id) {
  const i = queue.findIndex((j) => j.id === id);
  if (i >= 0) {
    const [job] = queue.splice(i, 1);
    if (job.background) autoSkip.set(id, job.version);
    job.resolve({ ok: false, error: 'Annulé' });
    send('install-progress', { id, phase: 'done' });
    publishQueue();
  }
  if (activeJob && activeJob.id === id && activeJob.background) autoSkip.set(id, activeJob.version);
  downloads.get(id)?.abort();
}

// ---------------------------------------------------------------------------
// Mises à jour automatiques des logiciels
// ---------------------------------------------------------------------------
// Téléchargées en arrière-plan, puis installées tout de suite si le logiciel est
// fermé, sinon dès qu'il se ferme (ou au prochain lancement depuis le launcher).
const AUTO_CHECK_EVERY = 60 * 60 * 1000;
const stagedDir = () => path.join(USER_DIR, 'mises-a-jour');
const autoSkip = new Map(); // id -> version annulée à la main (pas reproposée avant redémarrage)
let lastCatalog = null;

const prefsOf = (id) => state.appPrefs[id] || {};
function autoUpdateOn(id) {
  const p = prefsOf(id).autoUpdate;
  return typeof p === 'boolean' ? p : state.settings.autoUpdate !== false;
}
const betaOn = (id) => !!prefsOf(id).beta;

function dropPending(id) {
  const p = state.pendingUpdates[id];
  if (!p) return;
  delete state.pendingUpdates[id];
  if (p.localZip) fsp.rm(p.localZip, { force: true }).catch(() => {});
}

async function isAppRunning(id) {
  const inst = state.installed[id];
  if (running.has(id) || live.has(id)) return true;
  return !!inst && (await processesIn(inst.path)).length > 0;
}

/** Installe la mise à jour téléchargée en avance si le logiciel est fermé. */
async function applyPending(id) {
  const p = state.pendingUpdates[id];
  if (!p || busy.has(id) || !state.installed[id]) return null;
  if (!autoUpdateOn(id)) return null; // désactivées entre-temps : on attend que l'utilisateur clique « Mettre à jour »
  if (!fs.existsSync(p.localZip)) {
    dropPending(id);
    await saveState();
    return null;
  }
  if (await isAppRunning(id)) return { pending: true };
  const r = await exclusive(id, () => installApp({ ...p, closeRunning: false, auto: true }));
  if (r.ok) send('auto-updated', { id, name: p.name, version: p.version });
  else if (r.code !== 'RUNNING') {
    dropPending(id); // zip abîmé ou refusé : il sera retéléchargé au prochain passage
    await saveState();
  }
  send('library-changed', {});
  return r;
}

// Tâche de la file : télécharge la mise à jour, la garde de côté, l'installe si possible
async function stageUpdate(info) {
  const { id } = info;
  const meta = { background: true };
  let got = null;
  let isPatch = false;
  try {
    send('install-progress', { id, phase: 'start', ...meta });
    // Mise à jour légère : seulement les fichiers modifiés (repli sur le paquet complet)
    const inst = state.installed[id];
    if (inst && canPatch(info, inst, inst.path)) {
      try {
        got = await fetchPackage(patchInfo(info), meta);
        isPatch = true;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        logEvent(id, { level: 'warn', type: 'update', version: info.version, message: `Mise à jour légère indisponible (${e.message}) : téléchargement complet` });
      }
    }
    if (!got) {
      await checkDiskSpace(info, info.name || id);
      got = await fetchPackage(info, meta);
    }
    await fsp.mkdir(stagedDir(), { recursive: true });
    const zip = path.join(stagedDir(), `${id}-${info.version}${isPatch ? '-leger' : ''}.zip`);
    if (state.pendingUpdates[id]) {
      delete state.pendingUpdates[id].localZip; // même chemin possible : ne pas effacer le nouveau
      dropPending(id);
    }
    await fsp.rm(zip, { force: true });
    try {
      await fsp.rename(got.file, zip);
    } catch {
      await fsp.copyFile(got.file, zip); // dossier temporaire sur un autre disque
    }
    got = null;
    state.pendingUpdates[id] = { ...info, localZip: zip, localIsPatch: isPatch, stagedAt: new Date().toISOString() };
    await saveState();
    send('install-progress', { id, phase: 'done' });
    const r = await applyPending(id);
    if (r && r.pending) {
      logEvent(id, { type: 'update', version: info.version, message: `Version ${info.version} téléchargée : elle s'installera à la fermeture du logiciel` });
    }
    send('library-changed', {});
    return { ok: true, pending: !!(r && r.pending) };
  } catch (e) {
    const cancelled = e.name === 'AbortError';
    send('install-progress', { id, phase: 'done' });
    if (!cancelled) logEvent(id, { level: 'warn', type: 'update', version: info.version, message: `Mise à jour automatique impossible : ${e.message}` });
    return { ok: false, error: cancelled ? 'Annulé' : e.message };
  } finally {
    if (got && got.file) fsp.rm(got.file, { force: true }).catch(() => {});
  }
}

/** Compare le catalogue aux logiciels installés et lance les mises à jour automatiques. */
async function checkAutoUpdates() {
  let cat;
  try {
    cat = await getCatalog();
  } catch {
    return;
  }
  if (cat.source !== 'online') return; // hors ligne : on réessaiera au prochain passage
  lastCatalog = cat.apps;
  let dirty = false;
  for (const a of cat.apps) {
    const inst = state.installed[a.id];
    if (!inst) continue;
    const target = V.updateTarget(a, inst, betaOn(a.id));
    const pend = state.pendingUpdates[a.id];
    if (pend && (!target || pend.version !== target.version || pend.download !== target.download)) {
      dropPending(a.id); // version retirée, remplacée, ou canal bêta coupé
      dirty = true;
    }
    if (!target || !autoUpdateOn(a.id) || autoSkip.get(a.id) === target.version || !isZipUrl(target.download)) continue;
    if (state.pendingUpdates[a.id]) {
      applyPending(a.id);
      continue;
    }
    if (busy.has(a.id)) continue;
    const info = {
      id: a.id,
      name: a.name || a.id,
      kind: a.kind || 'software',
      diskSpace: a.diskSpace,
      size: a.size,
      ...target,
    };
    enqueue({ id: a.id, name: info.name, version: info.version, background: true, run: () => stageUpdate(info) });
  }
  if (dirty) await saveState();
  send('library-changed', {});
}

let autoTimer = null;
function scheduleAutoCheck(ms = 1500) {
  clearTimeout(autoTimer);
  autoTimer = setTimeout(checkAutoUpdates, ms);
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

// « --projet "C:\Mes jeux\a.pforge" -v » -> ['--projet', 'C:\Mes jeux\a.pforge', '-v']
function parseArgs(str) {
  const out = [];
  let cur = '';
  let started = false;
  let quoted = false;
  for (const ch of String(str || '')) {
    if (ch === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && /\s/.test(ch)) {
      if (started) out.push(cur);
      cur = '';
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (started) out.push(cur);
  return out;
}

// Démarre le .exe et attend que Windows l'ait vraiment créé (événement 'spawn').
// Windows peut refuser : spawn lève alors « spawn UNKNOWN » (antivirus, Smart App
// Control…), EFTYPE (fichier abîmé) ou émet EACCES/EPERM (droits, élévation).
function spawnDetached(exe, args, env) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(exe, args, { cwd: path.dirname(exe), detached: true, stdio: 'ignore', env });
    } catch (e) {
      return resolve({ error: e });
    }
    p.once('spawn', () => resolve({ proc: p }));
    p.once('error', (e) => resolve({ error: e }));
  });
}

// Second essai par l'Explorateur (ShellExecute) : gère la demande d'élévation (UAC)
// et laisse Windows afficher sa propre fenêtre de blocage s'il en a une.
function startViaShell(exe, args, env) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || [exe, ...args].some((a) => /["%^\r\n]/.test(a))) return resolve(false);
    const line = `start "" /D "${path.dirname(exe)}" "${exe}"${args.map((a) => ` "${a}"`).join('')}`;
    let p;
    try {
      p = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { windowsHide: true, windowsVerbatimArguments: true, env });
    } catch {
      return resolve(false);
    }
    const timer = setTimeout(() => resolve(false), 15000);
    p.on('error', () => { clearTimeout(timer); resolve(false); });
    p.on('exit', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

function readCommand(cmd, args, timeout = 5000) {
  return new Promise((resolve) => {
    let out = '';
    let p;
    try {
      p = spawn(cmd, args, { windowsHide: true });
    } catch {
      return resolve('');
    }
    const timer = setTimeout(() => { try { p.kill(); } catch {} resolve(out); }, timeout);
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => { clearTimeout(timer); resolve(''); });
    p.on('exit', () => { clearTimeout(timer); resolve(out); });
  });
}

// Message clair (en français) sur la raison probable du refus de Windows
async function explainLaunchFailure(id, exe, err) {
  if (IS_MAC) return P.explainMacFailure(exe, err, { repairable: !!state.installed[id] });
  const code = (err && err.code) || 'UNKNOWN';
  const name = path.basename(exe);
  const repair = state.installed[id] ? ' puis clique sur « 🔧 Réparer »' : '';
  if (!fs.existsSync(exe)) {
    return `${name} a disparu au moment du lancement : l'antivirus l'a sans doute mis en quarantaine. Restaure-le dans Sécurité Windows > Protection contre les virus et menaces > Historique de protection (« Autoriser sur l'appareil »)${repair}.`;
  }
  let header = '';
  try {
    const fd = fs.openSync(exe, 'r');
    const buf = Buffer.alloc(2);
    fs.readSync(fd, buf, 0, 2, 0);
    fs.closeSync(fd);
    header = buf.toString('latin1');
  } catch (e) {
    if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
      return `Windows empêche d'ouvrir ${name} : l'antivirus est probablement en train de l'analyser ou l'a bloqué. Attends quelques secondes et réessaie ; si ça recommence, autorise-le dans Sécurité Windows > Protection contre les virus et menaces > Historique de protection.`;
    }
  }
  if (header !== 'MZ' || code === 'EFTYPE') {
    return `${name} est abîmé ou incomplet (téléchargement ou extraction interrompu)${repair ? ' : clique sur « 🔧 Réparer » pour le réinstaller' : ''}.`;
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return `Windows refuse d'ouvrir ${name} faute de droits. Choisis un dossier d'installation dans ton dossier utilisateur (Paramètres > Dossier d'installation > Changer), puis réinstalle le logiciel.`;
  }
  if (process.platform === 'win32') {
    // Contrôle intelligent des applications (Windows 11) : 1 = activé, 2 = évaluation
    const sac = await readCommand('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState']);
    if (/VerifiedAndReputablePolicyState\s+REG_DWORD\s+0x1\b/i.test(sac)) {
      return `Le « Contrôle intelligent des applications » de Windows bloque ${name} parce que ce logiciel n'a pas de signature numérique. Il se désactive dans Sécurité Windows > Contrôle des applications et du navigateur > Paramètres du Contrôle intelligent des applications (il peut être réactivé ensuite). Il n'existe pas d'exception pour un seul logiciel.`;
    }
  }
  return `Windows a bloqué le lancement de ${name}, très probablement l'antivirus (Windows Defender ou un autre). Ouvre Sécurité Windows > Protection contre les virus et menaces > Historique de protection et choisis « Autoriser sur l'appareil », ou ajoute le dossier « ${path.dirname(exe)} » aux exclusions, puis réessaie. (Détail technique : ${err ? err.message : code})`;
}

// Lance le .exe ; si Windows refuse, réessaie par l'Explorateur puis explique pourquoi
async function startExecutable(id, exe, args, env) {
  const first = IS_MAC && P.isBundle(exe) ? await P.openBundle(exe, args, env) : await spawnDetached(exe, args, env);
  if (first.proc) return first;
  if (first.done) return { viaShell: true }; // déjà refermé (instance déjà ouverte réaffichée)
  const version = state.installed[id]?.version;
  logEvent(id, { level: 'warn', type: 'launch', version, message: `Lancement direct refusé : ${first.error.message}` });
  if (await startViaShell(exe, args, env)) return { viaShell: true };
  const error = await explainLaunchFailure(id, exe, first.error);
  logEvent(id, { level: 'error', type: 'launch', version, message: error });
  // Rapport de plantage : le code (« spawn UNKNOWN ») sert à regrouper, l'explication sans les dossiers
  crash.report(
    { message: `Lancement refusé par ${IS_MAC ? 'macOS' : 'Windows'} : ${first.error.code ? `${first.error.syscall || 'spawn'} ${first.error.code}` : first.error.message}` },
    { app: id, version: version || '', kind: 'launch', stack: error.replace(/[A-Za-z]:\\[^«»"]*?(?=[»"]|\s*\)|,|$)/g, '<dossier>') }
  );
  return { error };
}

async function launchApp(id, extraArgs = []) {
  // Mise à jour prête et logiciel fermé : on l'installe avant de le lancer
  if (state.pendingUpdates[id]) await applyPending(id);
  const exe = resolveExecutable(id);
  // Options de lancement enregistrées pour ce logiciel, puis celles de ce lancement (fichier à ouvrir…)
  const args = [...parseArgs(prefsOf(id).args), ...extraArgs.filter((a) => typeof a === 'string')];
  // Jeux avec sauvegarde cloud : on récupère celle d'un autre PC si elle est plus récente.
  // Hors ligne, on n'attend pas le réseau : le jeu se lance tout de suite avec la sauvegarde du PC.
  const saveWait = netDown() ? 0 : catalogOnline === false ? 5000 : 20000;
  if (!running.has(id) && !live.has(id) && saveDirOf(id) && saveWait) {
    try {
      await Promise.race([syncSavesDown(id), sleep(saveWait)]);
    } catch (e) {
      logEvent(id, { level: 'warn', type: 'save', message: `Sauvegarde en ligne non récupérée : ${e.message}` });
    }
  }
  // Pour le SDK (sdk/ednid-game.js) : où écrire les succès et la présence
  const dataDir = gameDataDir(id);
  await fsp.mkdir(dataDir, { recursive: true }).catch(() => {});
  const saveDir = saveDirOf(id);
  // Mac : APPDATA n'existe pas, mais le SDK des logiciels s'en sert pour trouver le dossier du launcher
  const env = { ...process.env, ...(IS_MAC ? { APPDATA: app.getPath('appData') } : {}), EDNID_GAME_ID: id, EDNID_DATA_DIR: dataDir, ...(saveDir ? { EDNID_SAVE_DIR: saveDir } : {}), ...linkEnv(id) };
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
    const again = await startExecutable(id, exe, args, env);
    if (again.error) return { ok: false, error: again.error };
    if (again.proc) {
      again.proc.on('error', () => {});
      again.proc.unref();
    }
    return { ok: true, shown: true };
  }

  const started = await startExecutable(id, exe, args, env);
  if (started.error) return { ok: false, error: started.error };
  if (started.viaShell) {
    // Lancé par l'Explorateur : le suivi des processus compte quand même le temps
    setTimeout(trackTick, 4000);
    return { ok: true, queue: queueSnapshot() };
  }
  const proc = started.proc;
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
      crash.report({ message: `Fermé avec une erreur : ${maintenance.describeExitCode(code, signal)}` }, { app: id, version: state.installed[id]?.version || '', kind: 'exit' });
    }
    // Sous Windows et Mac, le temps est compté par le suivi des processus (voir plus bas).
    if (!TRACKER_ON) {
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      const entry = statsEntry(id);
      if (entry) {
        entry.playtime = (entry.playtime || 0) + seconds;
        entry.lastPlayed = new Date().toISOString();
        addDaily('t', id, seconds);
        await saveState();
      }
      endSession(id, seconds);
      activities.delete(id);
      sendActivities();
    }
    send('app-status', { id, running: live.has(id) });
    // Fermé : installe la mise à jour qui attendait (s'il ne reste pas dans la zone de notification)
    if (state.pendingUpdates[id]) setTimeout(() => applyPending(id), 1500);
    if (!live.has(id)) onGameStopped(id);
  });
  setTimeout(trackTick, 4000); // détecte vite la nouvelle session
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Suivi du temps d'utilisation par les processus (Windows et Mac)
// ---------------------------------------------------------------------------
// Toutes les 20 s, on regarde quels programmes des dossiers du launcher tournent
// et on ajoute le temps écoulé. Ça marche même si le logiciel a été lancé hors du
// launcher, s'il reste dans la zone de notification, ou si le launcher redémarre.
const TRACKER_ON = process.platform === 'win32' || IS_MAC;
const TRACK_EVERY = 20 * 1000;
const live = new Set(); // ids des logiciels en cours d'utilisation
let lastTick = 0;
let ticking = false;

function listProcesses() {
  if (IS_MAC) return P.listMacProcesses().then((l) => l && l.map((p) => p.path.toLowerCase()));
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
    if (c.executable && P.isBundle(c.executable)) out.push({ id: c.id, prefix: dir(c.executable) });
    else if (c.executable) out.push({ id: c.id, exact: [path.resolve(c.executable).toLowerCase(), String(c.executable).toLowerCase()] });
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
      if (live.has(id) && dt > 0) {
        entry.playtime = Math.round((entry.playtime || 0) + dt / 1000);
        addDaily('t', id, dt / 1000);
      }
      entry.lastPlayed = new Date(now).toISOString();
      dirty = true;
    }
    const changed = [...found].filter((id) => !live.has(id)).concat([...live].filter((id) => !found.has(id)));
    const wasLive = new Set(live);
    for (const id of found) if (!sessions.has(id)) sessions.set(id, now);
    for (const id of live) {
      if (found.has(id)) continue;
      const start = sessions.get(id);
      sessions.delete(id);
      if (start) endSession(id, Math.round((now - start) / 1000));
    }
    live.clear();
    for (const id of found) live.add(id);
    // Activité d'un logiciel fermé (ou qui ne donne plus de nouvelles) : effacée
    let actChanged = false;
    for (const [id, a] of activities) {
      if (!found.has(id) && (wasLive.has(id) || now - a.at > 45 * 1000)) {
        activities.delete(id);
        actChanged = true;
      }
    }
    if (actChanged || changed.length) sendActivities();
    if (dirty) await saveState();
    for (const id of changed) send('app-status', { id, running: live.has(id) });
    for (const id of changed) if (!live.has(id) && state.pendingUpdates[id]) applyPending(id);
    for (const id of changed) if (!live.has(id) && !running.has(id)) onGameStopped(id);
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
// Communauté : sessions, fil d'activité, présence détaillée, succès
// ---------------------------------------------------------------------------
// Le processus principal détecte les événements ; l'interface (src/social.js)
// les publie dans le fil des amis si le compte est connecté et si c'est autorisé.
const sessions = new Map(); // id -> début de la session en cours (ms)
const activities = new Map(); // id -> { details, state, startedAt, join, at } envoyé par le logiciel
const MIN_SESSION = 5 * 60; // une session de moins de 5 min n'apparaît pas dans le fil

function emitEvent(ev) {
  send('launcher-event', { ...ev, at: new Date().toISOString() });
}

function endSession(id, seconds) {
  if (!(seconds >= MIN_SESSION)) return;
  const e = statsEntry(id) || {};
  const kind = e.kind || exportedGames.find((g) => g.id === id)?.kind || 'software';
  emitEvent({ type: 'session', id, name: e.name || null, kind, data: { seconds } });
}

function activitiesList() {
  const out = {};
  for (const id of new Set([...live, ...running.keys(), ...activities.keys()])) {
    const a = activities.get(id) || {};
    out[id] = {
      details: a.details || '',
      state: a.state || '',
      startedAt: a.startedAt || sessions.get(id) || running.get(id)?.startedAt || null,
      join: a.join || null,
    };
  }
  return out;
}
function sendActivities() {
  send('activity', activitiesList());
}

// Quel logiciel parle ? D'abord par le chemin de son exécutable, sinon par son id.
function resolveAppFromBody(body) {
  if (body.exe) {
    const p = path.resolve(String(body.exe)).toLowerCase();
    for (const t of trackedTargets()) {
      if (t.exact ? t.exact.includes(p) : p.startsWith(t.prefix)) return t.id;
    }
  }
  const id = String(body.app || '');
  if (!id) return null;
  if (state.installed[id] || exportedGames.some((g) => g.id === id) || state.custom.some((c) => c.id === id)) return id;
  return null;
}

// ---------------------------------------------------------------------------
// Relier les logiciels au launcher : compte, apparence, « Reprendre », compteurs
// ---------------------------------------------------------------------------
// Clé secrète de cette session du launcher : seuls les logiciels qu'il lance la reçoivent
// (variable EDNID_LAUNCHER_KEY), et elle est exigée pour lire le compte (/v1/account).
const LAUNCHER_KEY = crypto.randomBytes(24).toString('hex');
let accountProfile = null; // { id, username, displayName, avatarUrl } envoyé par l'interface

function appearance() {
  const s = state.settings || {};
  return {
    theme: s.theme === 'light' ? 'light' : 'dark',
    accent: /^#[0-9a-fA-F]{6}$/.test(s.accent || '') ? s.accent : '',
    language: s.language || 'fr',
  };
}

// Le compte n'est confié qu'aux logiciels officiels du catalogue : jamais aux jeux
// reçus par lien ou de l'Atelier, ni aux jeux exportés ou ajoutés à la main.
function trustedApp(id) {
  if (!state.installed[id]) return false;
  if ((state.shared || []).some((g) => g.id === id)) return false;
  if ((state.custom || []).some((c) => c.id === id)) return false;
  return !String(id).startsWith('game-') && !String(id).startsWith('atelier-');
}

function linkEnv(id) {
  const a = appearance();
  const env = {
    EDNID_THEME: a.theme,
    EDNID_ACCENT: a.accent,
    EDNID_LANG: a.language,
    ...(localApi && localApi.port ? { EDNID_API_PORT: String(localApi.port) } : {}),
  };
  if (trustedApp(id)) env.EDNID_LAUNCHER_KEY = LAUNCHER_KEY;
  return env;
}

function jwtExpiry(token) {
  try {
    const p = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return Number.isFinite(p.exp) ? p.exp * 1000 : null;
  } catch {
    return null;
  }
}

function accountForApps() {
  if (!cloud) return { signedIn: false };
  const prof = accountProfile && accountProfile.id === cloud.userId ? accountProfile : { id: cloud.userId };
  return {
    signedIn: true,
    user: prof,
    supabase: { url: cloud.url, anonKey: cloud.anonKey, accessToken: cloud.token, expiresAt: jwtExpiry(cloud.token) },
  };
}

let saveSoonTimer = null;
function saveStateSoon() {
  clearTimeout(saveSoonTimer);
  saveSoonTimer = setTimeout(() => saveState().catch(() => {}), 3000);
}

let localApi = null;
function startLocalApi() {
  localApi = createLocalApi({
    version: app.getVersion(),
    portFile: PRESENCE_FILE,
    key: LAUNCHER_KEY,
    resolveApp: resolveAppFromBody,
    getPreferences: appearance,
    getAccount: accountForApps,
    onCrashFlush: () => crashReporter && crashReporter.flushSoon(),
    onResume(id, item) {
      if (item) state.resume[id] = { ...item, at: new Date().toISOString() };
      else delete state.resume[id];
      saveStateSoon();
      send('resume', state.resume);
    },
    onStat(id, st) {
      const list = (state.appStats[id] = state.appStats[id] || {});
      const before = list[st.key] || 0;
      list[st.key] = st.mode === 'set' ? st.value : Math.round(((list[st.key] || 0) + st.value) * 100) / 100;
      // Ce qui a été ajouté aujourd'hui (défis, Wrapped) ; un total qui baisse ne compte pas
      const delta = st.mode === 'set' ? Math.max(0, st.value - before) : st.value;
      addDaily('s', st.key, delta);
      if (st.item) addTop(st.key, st.item, st.mode === 'set' ? delta || 1 : st.value);
      send('season-data', seasonData());
      saveStateSoon();
      send('app-stats', state.appStats);
      return list[st.key];
    },
    onActivity(id, a) {
      if (!sessions.has(id)) sessions.set(id, Date.now());
      activities.set(id, { ...a, at: Date.now() });
      sendActivities();
    },
    onClear(id) {
      activities.delete(id);
      sendActivities();
    },
    onAchievement(id, a) {
      const list = (state.appAchievements[id] = state.appAchievements[id] || {});
      if (list[a.id]) return false;
      list[a.id] = { name: a.name, description: a.description, ...(a.tier ? { tier: a.tier } : {}), at: new Date().toISOString() };
      saveState().catch(() => {});
      const e = statsEntry(id) || {};
      emitEvent({ type: 'achievement', id, name: e.name || null, kind: e.kind || 'software', data: { key: a.id, title: a.name, description: a.description, tier: a.tier || 'bronze' } });
      send('app-achievements', state.appAchievements);
      return true;
    },
  });
  localApi.start().then((port) => {
    if (!port) console.warn('API locale indisponible : ports 47615 à 47619 occupés');
  });
}

// ---------------------------------------------------------------------------
// Notifications Windows
// ---------------------------------------------------------------------------
const shownNotifications = new Set(); // garde une référence, sinon le clic est perdu

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function notify({ title, body, nav }) {
  if (!Notification.isSupported()) return false;
  const n = new Notification({
    title: String(title || 'Ednid Factory').slice(0, 120),
    body: String(body || '').slice(0, 300),
    icon: path.join(__dirname, 'build', 'icon.png'),
    silent: false,
  });
  shownNotifications.add(n);
  const forget = () => shownNotifications.delete(n);
  n.on('click', () => {
    showWindow();
    if (nav) send('notify-click', nav);
    forget();
  });
  n.on('close', forget);
  n.on('failed', forget);
  n.show();
  return true;
}

// ---------------------------------------------------------------------------
// Liens ednid-factory://
// ---------------------------------------------------------------------------
let pendingLink = null;

// ednid-factory://join/<ami>/<logiciel> : rejoindre un logiciel précis (« Écouter avec » Spot-On
// quand l'ami regarde aussi un animé). Sans logiciel : le premier qu'on peut rejoindre.
function parseLink(url) {
  const m = /^ednid-factory:\/\/(join|profile|app)\/([A-Za-z0-9_-]{1,100})(?:\/([a-z0-9-]{1,64}))?\/?$/i.exec(String(url || '').trim());
  if (!m) return null;
  const link = { action: m[1].toLowerCase(), target: m[2] };
  if (m[3] && link.action === 'join') link.app = m[3].toLowerCase();
  return link;
}

function handleLink(url) {
  const link = parseLink(url);
  if (!link) return;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    showWindow();
    send('open-link', link);
  } else pendingLink = link;
}

const linkInArgs = (argv) => (argv || []).find((a) => String(a).toLowerCase().startsWith(PROTOCOL + '://'));

function registerProtocol() {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
    } else app.setAsDefaultProtocolClient(PROTOCOL);
  } catch (e) {
    console.warn('Lien ednid-factory:// non enregistré :', e);
  }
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
      m.direct = true; // lue dans le .exe, pas dans le cache de Windows
      m.v = Date.now();
      await saveState();
    }
  }
  return {
    icon: await media.toDataUrl(m.icon),
    needsBanner: !m.banner || !fs.existsSync(m.banner),
  };
}

/** Icônes extraites avant la 1.12.1 : Windows a pu rendre celle d'une ancienne version. On les relit une fois. */
function forgetStaleIcons() {
  for (const m of Object.values(state.media || {})) {
    if (!m || m.direct || !m.icon || !/-icon\.png$/.test(m.icon)) continue; // une image choisie à la main reste
    delete m.icon;
    if (m.banner && /-banner\.png$/.test(m.banner)) delete m.banner;
  }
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

// Mac sans compte développeur Apple : macOS refuse d'installer la mise à jour tout seul.
// On regarde si une version plus récente existe, et le bouton ouvre son téléchargement.
const REPO_URL = 'https://github.com/Hiryonn/ednid-factory';
async function checkManualUpdate() {
  setUpdate({ status: 'checking', error: null });
  try {
    const res = await fetch(`${REPO_URL}/releases/latest/download/latest-mac.yml`, { cache: 'no-store', signal: AbortSignal.timeout(NET_TIMEOUT) });
    if (res.status === 404) return setUpdate({ status: 'uptodate' }); // dernière version publiée sans paquet Mac
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const version = P.versionFromYml(await res.text());
    if (!version) throw new Error('version illisible');
    if (V.compare(version, app.getVersion()) > 0) setUpdate({ status: 'manual', version, url: P.launcherDmg(REPO_URL, version, MAC_ARCH) });
    else setUpdate({ status: 'uptodate' });
  } catch (e) {
    setUpdate({ status: 'error', error: e.message });
  }
}

async function setupUpdater() {
  if (!app.isPackaged) {
    updateState.status = 'dev'; // pas de mise à jour avec "npm start"
    return;
  }
  if (IS_MAC && !(await P.signedByTeam(process.execPath))) {
    updater = { checkForUpdates: checkManualUpdate };
    setTimeout(checkManualUpdate, 3000);
    setInterval(checkManualUpdate, 60 * 60 * 1000);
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
// Compte GitHub (pour partager ses jeux) : jeton chiffré par Windows (safeStorage)
// ---------------------------------------------------------------------------
const GITHUB_FILE = () => path.join(USER_DIR, 'github.json');
let github = null; // { login, token }
let githubFlow = null; // connexion en cours : AbortController

function loadGithub() {
  try {
    const j = JSON.parse(fs.readFileSync(GITHUB_FILE(), 'utf8'));
    const ss = electron.safeStorage;
    const token = j.enc && ss && ss.isEncryptionAvailable() ? ss.decryptString(Buffer.from(j.enc, 'base64')) : j.token;
    if (token && j.login) github = { login: j.login, token };
  } catch {
    github = null;
  }
}
async function saveGithub() {
  if (!github) return fsp.rm(GITHUB_FILE(), { force: true });
  const ss = electron.safeStorage;
  const data = ss && ss.isEncryptionAvailable()
    ? { login: github.login, enc: ss.encryptString(github.token).toString('base64') }
    : { login: github.login, token: github.token };
  await fsp.mkdir(USER_DIR, { recursive: true });
  await fsp.writeFile(GITHUB_FILE(), JSON.stringify(data), 'utf8');
}
const githubStatus = () => ({ configured: !!GITHUB_CLIENT_ID, login: github ? github.login : null, connecting: !!githubFlow });

async function githubConnect() {
  if (!GITHUB_CLIENT_ID) return { ok: false, error: "La connexion à GitHub n'est pas encore configurée dans cette version d'Ednid Factory." };
  if (githubFlow) githubFlow.abort();
  const start = await partage.deviceStart(GITHUB_CLIENT_ID);
  const ctl = new AbortController();
  githubFlow = ctl;
  (async () => {
    try {
      const token = await partage.devicePoll(GITHUB_CLIENT_ID, start, { signal: ctl.signal });
      const user = await partage.githubUser(token);
      github = { login: user.login, token };
      await saveGithub();
      send('github', { ...githubStatus(), connected: true });
    } catch (e) {
      if (!ctl.signal.aborted) send('github', { ...githubStatus(), error: e.message });
    } finally {
      if (githubFlow === ctl) githubFlow = null;
      send('github', githubStatus());
    }
  })();
  shell.openExternal(start.url);
  return { ok: true, userCode: start.userCode, url: start.url };
}

// ---------------------------------------------------------------------------
// Partager un jeu exporté : zip -> Release GitHub -> lien
// ---------------------------------------------------------------------------
async function shareGame(id) {
  const g = exportedGames.find((x) => x.id === id);
  if (!g) return { ok: false, error: 'Seuls les jeux exportés par tes éditeurs peuvent être partagés.' };
  if (!github) return { ok: false, code: 'GITHUB', error: 'Connecte d\'abord ton compte GitHub.' };
  const progress = (p) => send('share-progress', { id, ...p });
  try {
    const info = await partage.publishGame(
      github.token,
      {
        folder: g.folder,
        name: g.name,
        version: g.version || '1.0.0',
        executable: g.relExecutable,
        author: g.author,
        description: g.description,
        madeWith: g.madeWith,
        kind: g.kind,
        cover: g.coverFile,
      },
      { tmpDir: path.join(app.getPath('temp'), 'ednid-partage'), onProgress: progress }
    );
    const links = partage.encodeShare(info);
    state.published[id] = { ...(state.published[id] || {}), ...info, link: links.link, direct: links.direct, at: new Date().toISOString() };
    await saveState();
    logEvent(id, { type: 'share', version: info.version, message: `Partagé (version ${info.version}) : ${links.link}` });
    progress({ step: 'done' });
    return { ok: true, info, ...links };
  } catch (e) {
    progress({ step: 'error', message: e.message });
    if (e.code === 'GITHUB_AUTH') {
      github = null;
      await saveGithub();
      send('github', githubStatus());
    }
    return { ok: false, error: e.message };
  }
}

// Jeu reçu par lien (ou fiche de l'Atelier) : ajouté à la bibliothèque, prêt à installer
async function addShared(info, origin = 'link', forcedId = null) {
  const entry = partage.decodeShare(partage.encodeShare(info).data); // mêmes vérifications qu'un lien
  if (forcedId) entry.id = forcedId;
  entry.origin = origin;
  if (origin === 'atelier' && forcedId) entry.atelierId = forcedId.replace(/^atelier-/, '');
  entry.addedAt = new Date().toISOString();
  const i = state.shared.findIndex((x) => x.id === entry.id);
  if (i >= 0) state.shared[i] = { ...state.shared[i], ...entry, addedAt: state.shared[i].addedAt };
  else state.shared.push(entry);
  await saveState();
  return entry;
}

async function openShareLink(link) {
  try {
    const entry = await addShared(partage.decodeShare(link), 'link');
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    send('open-entry', { id: entry.id, shared: true });
    return { ok: true, id: entry.id, name: entry.name };
  } catch (e) {
    send('notice', { message: e.message, error: true });
    return { ok: false, error: e.message };
  }
}

// ---------------------------------------------------------------------------
// SDK des jeux : succès, présence, sauvegardes cloud
// ---------------------------------------------------------------------------
// Au lancement, le jeu reçoit EDNID_GAME_ID, EDNID_DATA_DIR et EDNID_SAVE_DIR.
// sdk/ednid-game.js y écrit succes.json et presence.json ; le launcher les lit.
const gameDataDir = (id) => path.join(USER_DIR, 'donnees-jeux', id.replace(/[^\w.-]/g, '_'));
const manifestCache = new Map(); // dossier -> { mtime, data }

function gameFolder(id) {
  if (state.installed[id]) return state.installed[id].path;
  const g = exportedGames.find((x) => x.id === id);
  return g ? g.folder : null;
}
function gameManifest(id) {
  const dir = gameFolder(id);
  if (!dir) return null;
  const file = path.join(dir, GAME_MANIFEST);
  try {
    const mtime = fs.statSync(file).mtimeMs;
    const c = manifestCache.get(file);
    if (c && c.mtime === mtime) return c.data;
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    const data = { name: m.name, author: m.author || '', achievements: cleanAchievements(m.achievements), saves: typeof m.saves === 'string' ? m.saves : null };
    manifestCache.set(file, { mtime, data });
    return data;
  } catch {
    return null;
  }
}
function saveDirOf(id) {
  const m = gameManifest(id);
  return m && m.saves ? partage.resolveSaveDir(m.saves, gameFolder(id), process.env, app.getPath('documents')) : null;
}
// Même clé pour un jeu, quel que soit l'endroit d'où il est installé (exporté, lien, Atelier)
const cloudKey = (id) => {
  const m = gameManifest(id) || {};
  return `${partage.slug(m.author || 'ednid')}-${partage.slug(m.name || id)}`.slice(0, 100);
};

let cloud = null; // { url, anonKey, token, userId } : session du compte, envoyée par l'interface
const presence = new Map(); // id -> texte (« Chapitre 3 », « Route 12 »…)

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Lit les succès et la présence écrits par les jeux en cours
async function pollGameData(ids) {
  let dirty = false;
  for (const id of ids) {
    const dir = gameDataDir(id);
    const s = readJson(path.join(dir, 'succes.json'));
    const unlocked = s && (Array.isArray(s.unlocked) ? Object.fromEntries(s.unlocked.map((k) => [k, new Date().toISOString()])) : s.unlocked);
    if (unlocked && typeof unlocked === 'object') {
      const mine = (state.achievements[id] = state.achievements[id] || {});
      const defs = (gameManifest(id) || {}).achievements || [];
      for (const [k, at] of Object.entries(unlocked)) {
        if (!/^[\w.-]{1,64}$/.test(k) || mine[k]) continue;
        mine[k] = typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : new Date().toISOString();
        dirty = true;
        const def = defs.find((d) => d.id === k);
        send('achievement', { id, achievement: k, name: def ? def.name : k });
        const e = statsEntry(id) || {};
        emitEvent({ type: 'achievement', id, name: e.name || null, kind: 'game', data: { key: k, title: def ? def.name : k, description: (def && def.description) || '', tier: (def && def.tier) || 'bronze' } });
        logEvent(id, { type: 'achievement', message: `Succès débloqué : ${def ? def.name : k}` });
      }
    }
    const p = readJson(path.join(dir, 'presence.json'));
    const text = p && typeof p.text === 'string' ? p.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80) : '';
    if ((presence.get(id) || '') !== text) {
      if (text) presence.set(id, text);
      else presence.delete(id);
      send('presence', Object.fromEntries(presence));
    }
  }
  if (dirty) await saveState();
}
setInterval(() => {
  const ids = [...new Set([...running.keys(), ...live])];
  if (ids.length) pollGameData(ids).catch(() => {});
}, 5000);

// Sauvegarde la plus récente : celle d'un autre PC est récupérée avant de jouer
async function syncSavesDown(id) {
  const dir = saveDirOf(id);
  if (!dir || !cloud || !state.settings.cloudSaves) return null;
  const key = cloudKey(id);
  const known = state.cloudSaves[key] || {};
  const remote = await partage.cloudInfo(cloud, key);
  if (!remote || remote.updatedAt <= (known.remoteAt || 0) + 1000) return null; // rien de neuf en ligne
  const local = await partage.newestMtime(dir);
  if (local > remote.updatedAt) return null; // la sauvegarde de ce PC est plus récente : elle sera envoyée en fin de partie
  const tmp = path.join(app.getPath('temp'), `ednid-save-${Date.now()}.zip`);
  await partage.cloudDownload(cloud, key, tmp);
  try {
    if (local) await backupSaves(key, dir); // on garde la version de ce PC, au cas où
    await removeDir(dir);
    await fsp.mkdir(dir, { recursive: true });
    await extractZip(tmp, dir);
  } finally {
    fsp.rm(tmp, { force: true }).catch(() => {});
  }
  state.cloudSaves[key] = { remoteAt: remote.updatedAt, syncedAt: Date.now() };
  await saveState();
  logEvent(id, { type: 'save', message: 'Sauvegarde récupérée en ligne (partie jouée sur un autre PC)' });
  return { downloaded: true };
}

async function syncSavesUp(id) {
  const dir = saveDirOf(id);
  if (!dir || !cloud || !state.settings.cloudSaves || !fs.existsSync(dir)) return null;
  const key = cloudKey(id);
  const known = state.cloudSaves[key] || {};
  const local = await partage.newestMtime(dir);
  if (!local || local <= (known.syncedAt || 0)) return null; // rien n'a changé
  const tmp = path.join(app.getPath('temp'), `ednid-save-${Date.now()}.zip`);
  try {
    await partage.zipDir(dir, tmp);
    await partage.cloudUpload(cloud, key, tmp);
  } finally {
    fsp.rm(tmp, { force: true }).catch(() => {});
  }
  const info = await partage.cloudInfo(cloud, key).catch(() => null);
  state.cloudSaves[key] = { remoteAt: info ? info.updatedAt : Date.now(), syncedAt: Date.now() };
  await saveState();
  send('notice', { message: 'Sauvegarde envoyée en ligne.' });
  return { uploaded: true };
}

async function backupSaves(key, dir) {
  const root = path.join(USER_DIR, 'sauvegardes');
  await fsp.mkdir(root, { recursive: true });
  await partage.zipDir(dir, path.join(root, `${key}-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`));
  const mine = (await fsp.readdir(root)).filter((f) => f.startsWith(key + '-')).sort();
  for (const f of mine.slice(0, -5)) fsp.rm(path.join(root, f), { force: true }).catch(() => {}); // 5 copies gardées
}

// Jeu fermé : dernière lecture des succès, envoi de la sauvegarde
const stopping = new Map(); // un seul envoi à la fois par jeu (fin de processus + suivi Windows)
function onGameStopped(id) {
  if (!stopping.has(id)) stopping.set(id, gameStopped(id).finally(() => stopping.delete(id)));
  return stopping.get(id);
}
async function gameStopped(id) {
  await pollGameData([id]).catch(() => {});
  if (presence.delete(id)) send('presence', Object.fromEntries(presence));
  try {
    await syncSavesUp(id);
  } catch (e) {
    logEvent(id, { level: 'warn', type: 'save', message: `Sauvegarde non envoyée : ${e.message}` });
  }
}

// ---------------------------------------------------------------------------
// Raccourcis bureau et démarrage de Windows
// ---------------------------------------------------------------------------
// Le raccourci lance le logiciel PAR le launcher (--lancer=<id>) : le temps d'utilisation
// est compté, les options de lancement et les mises à jour en attente sont appliquées.
function launcherCommand(extra) {
  const args = app.isPackaged ? [] : [app.getAppPath()]; // « npm start » : electron.exe <dossier>
  return { target: process.execPath, args: [...args, ...extra] };
}
const quoteArg = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const shortcutFileName = (name) => (String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim() || 'Logiciel') + '.lnk';

function createShortcut(id, name) {
  if (process.platform !== 'win32' || !shell.writeShortcutLink) {
    return { ok: false, error: 'Les raccourcis bureau ne sont disponibles que sous Windows.' };
  }
  const exe = resolveExecutable(id);
  if (!exe || !fs.existsSync(exe)) return { ok: false, error: "Ce logiciel n'est pas installé." };
  const file = path.join(app.getPath('desktop'), shortcutFileName(name));
  const { target, args } = launcherCommand([`--lancer=${id}`]);
  const ok = shell.writeShortcutLink(file, fs.existsSync(file) ? 'replace' : 'create', {
    target,
    args: args.map(quoteArg).join(' '),
    cwd: path.dirname(target),
    icon: exe, // l'icône du logiciel, pas celle du launcher
    iconIndex: 0,
    description: `${name} (Ednid Factory)`,
  });
  if (!ok) return { ok: false, error: "Windows n'a pas pu créer le raccourci." };
  state.appPrefs[id] = { ...prefsOf(id), shortcut: file };
  return { ok: true, path: file };
}

async function removeShortcut(id) {
  const p = state.appPrefs[id];
  if (!p || !p.shortcut) return { ok: true };
  await fsp.rm(p.shortcut, { force: true }).catch(() => {});
  delete p.shortcut;
  if (!Object.keys(p).length) delete state.appPrefs[id];
  return { ok: true };
}

// Ednid Factory démarre avec Windows si on l'a demandé, ou si un logiciel doit être lancé au démarrage
function syncLoginItem() {
  if (!app.isPackaged || !(process.platform === 'win32' || IS_MAC) || !app.setLoginItemSettings) return;
  const anyApp = Object.values(state.appPrefs).some((p) => p && p.startup);
  if (IS_MAC) {
    // Seulement si ça change : macOS affiche une notification à chaque ajout
    const openAtLogin = !!state.settings.launchAtStartup || anyApp;
    if (app.getLoginItemSettings().openAtLogin !== openAtLogin) app.setLoginItemSettings({ openAtLogin });
    return;
  }
  app.setLoginItemSettings({
    openAtLogin: !!state.settings.launchAtStartup || anyApp,
    path: process.execPath,
    args: ['--demarrage'],
  });
}

async function launchFromShortcut(id) {
  const r = await launchApp(id);
  if (!r.ok) {
    // le logiciel a été désinstallé, l'exécutable a disparu… : on montre le launcher avec l'erreur
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    send('app-status', { id, running: false, error: r.error });
  }
  return r;
}

async function launchStartupApps() {
  for (const [id, p] of Object.entries(state.appPrefs)) {
    if (!p || !p.startup) continue;
    const exe = resolveExecutable(id);
    if (!exe || !fs.existsSync(exe)) continue;
    await launchApp(id).catch(() => {});
    await sleep(1500); // pas tout en même temps
  }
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
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Lancé par un raccourci ou au démarrage de Windows : réduit dans la barre des tâches
  const quiet = !!(startup.launch || startup.boot);
  mainWindow.on('ready-to-show', () => {
    if (quiet) {
      mainWindow.showInactive();
      mainWindow.minimize();
    } else mainWindow.show();
  });
  // Mac : la pastille rouge cache la fenêtre, le launcher reste dans le Dock (Cmd+Q pour quitter)
  if (IS_MAC) {
    mainWindow.on('close', (ev) => {
      if (quitting) return;
      ev.preventDefault();
      mainWindow.hide();
    });
  }
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
}

// Mac : sans ce menu, copier, coller et Cmd+Q ne marcheraient pas (ou seraient en anglais)
function setupMacMenu() {
  if (!electron.Menu) return; // bancs d'essai hors Electron
  const sep = { type: 'separator' };
  electron.Menu.setApplicationMenu(
    electron.Menu.buildFromTemplate([
      {
        label: 'Ednid Factory',
        submenu: [
          { role: 'about', label: 'À propos d\'Ednid Factory' }, sep,
          { role: 'hide', label: 'Masquer Ednid Factory' }, { role: 'hideOthers', label: 'Masquer les autres' }, { role: 'unhide', label: 'Tout afficher' }, sep,
          { role: 'quit', label: 'Quitter Ednid Factory' },
        ],
      },
      {
        label: 'Édition',
        submenu: [
          { role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, sep,
          { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' }, { role: 'selectAll', label: 'Tout sélectionner' },
        ],
      },
      { label: 'Présentation', submenu: [{ role: 'reload', label: 'Recharger' }, { role: 'toggleDevTools', label: 'Outils de développement' }, sep, { role: 'togglefullscreen', label: 'Plein écran' }] },
      { role: 'windowMenu', label: 'Fenêtre', submenu: [{ role: 'minimize', label: 'Réduire' }, { role: 'zoom', label: 'Agrandir' }, { role: 'close', label: 'Fermer' }] },
    ])
  );
}

// Mac : ouvert depuis le .dmg ou Téléchargements, le launcher ne pourrait pas être mis à jour
// ni démarrer avec le Mac. Renvoie true si l'app se relance depuis Applications.
async function offerApplicationsFolder() {
  if (!app.isPackaged || app.isInApplicationsFolder()) return false;
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Installer Ednid Factory dans Applications ?',
    detail: 'Le launcher sera déplacé dans ton dossier Applications, puis rouvert.',
    buttons: ['Installer', 'Pas maintenant'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return false;
  try {
    return app.moveToApplicationsFolder();
  } catch (e) {
    dialog.showErrorBox('Déplacement impossible', `Glisse Ednid Factory dans le dossier Applications à la main. (${e.message})`);
    return false;
  }
}

ipcMain.handle('get-catalog', async (_e, opts) => {
  const cat = await getCatalog(opts || {});
  if (cat.source === 'online' || !lastCatalog) lastCatalog = cat.apps;
  return cat;
});
ipcMain.handle('get-news', (_e, opts) => getNews(opts || {}));
ipcMain.handle('get-state', async () => ({
  ...state,
  exportedGames: await scanExportedGames(),
  mediaUrls: mediaUrls(),
  appVersion: app.getVersion(),
  update: updateState,
  running: [...new Set([...running.keys(), ...live])],
  downloading: [...downloads.keys()],
  queue: queueSnapshot(),
  github: githubStatus(),
  presence: Object.fromEntries(presence),
  cloudConnected: !!cloud,
  // succès et sauvegarde des jeux installés depuis un lien ou l'Atelier (lus dans leur ednid-game.json)
  manifests: Object.fromEntries(
    [...Object.keys(state.installed), ...exportedGames.map((g) => g.id)]
      .map((id) => [id, gameManifest(id)])
      .filter(([, m]) => m && (m.achievements.length || m.saves))
      .map(([id, m]) => [id, { achievements: m.achievements, saves: !!m.saves }])
  ),
  shortcuts: Object.entries(state.appPrefs)
    .filter(([, p]) => p && p.shortcut && fs.existsSync(p.shortcut))
    .map(([id]) => id),
  platform: process.platform,
  journal: journal ? journal.all() : {},
  launcherUpdated,
  activities: activitiesList(),
  appAchievements: state.appAchievements || {},
}));
ipcMain.handle('notify', (_e, n) => notify(n || {}));
ipcMain.handle('take-link', () => {
  const l = pendingLink;
  pendingLink = null;
  return l;
});
ipcMain.handle('choose-games-dir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return state.gamesDir;
  state.gamesDir = r.filePaths[0];
  await saveState();
  return state.gamesDir;
});
ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
// Liens des actualités et des pages boutique : seulement des adresses https
ipcMain.handle('open-external', (_e, url) => {
  if (typeof url === 'string' && /^https:\/\//.test(url)) shell.openExternal(url);
});

// Préférences
const SETTINGS_KEYS = ['showUninstalled', 'autoUpdate', 'throttleWhilePlaying', 'throttleMBps', 'newsSeenAt', 'librarySort', 'libraryView', 'launchAtStartup', 'cloudSaves', 'wishlist', 'devMode', 'crashReports', 'onboardingDone'];
ipcMain.handle('set-setting', async (_e, key, value) => {
  if (!SETTINGS_KEYS.includes(key)) return state.settings;
  // Liste de souhaits : identifiants du catalogue, sans doublon
  if (key === 'wishlist') {
    if (!Array.isArray(value)) return state.settings;
    value = [...new Set(value.filter((x) => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/.test(x)))].slice(0, 200);
  }
  if (key === 'librarySort' && !['name', 'lastPlayed', 'playtime'].includes(value)) return state.settings;
  if (key === 'libraryView' && !['list', 'grid'].includes(value)) return state.settings;
  state.settings[key] = value;
  await saveState();
  if (key === 'autoUpdate' && value) scheduleAutoCheck();
  if (key === 'launchAtStartup') syncLoginItem();
  if (key === 'crashReports' && crashReporter) {
    if (value) crashReporter.flushSoon();
    else await crashReporter.clear(); // décoché : rien de ce qui attend n'est envoyé
  }
  return state.settings;
});
// Préférences d'un logiciel : autoUpdate (true / false / null = réglage général), beta
// args : options de lancement (texte) ; startup : lancé au démarrage de Windows
ipcMain.handle('set-app-pref', async (_e, id, key, value) => {
  if (typeof id !== 'string' || !['autoUpdate', 'beta', 'args', 'startup'].includes(key)) return state.appPrefs[id] || {};
  const p = (state.appPrefs[id] = { ...(state.appPrefs[id] || {}) });
  if (key === 'autoUpdate') {
    if (typeof value === 'boolean') p.autoUpdate = value;
    else delete p.autoUpdate;
  } else if (key === 'args') {
    const v = typeof value === 'string' ? value.trim().slice(0, 2000) : '';
    if (v) p.args = v;
    else delete p.args;
  } else if (value) p[key] = true;
  else delete p[key];
  if (!Object.keys(p).length) delete state.appPrefs[id];
  await saveState();
  if (key === 'autoUpdate' || key === 'beta') scheduleAutoCheck(); // le canal bêta peut rendre une mise à jour disponible
  if (key === 'startup') syncLoginItem();
  return state.appPrefs[id] || {};
});

// Favoris et collections perso
const cleanName = (n) => (typeof n === 'string' ? n.replace(/\s+/g, ' ').trim().slice(0, 60) : '');
ipcMain.handle('library-meta', async (_e, op, a, b, c) => {
  const cols = state.collections;
  const find = (cid) => cols.find((x) => x.id === cid);
  if (op === 'favorite' && typeof a === 'string') {
    state.favorites = state.favorites.filter((x) => x !== a);
    if (b) state.favorites.push(a);
  } else if (op === 'collection-create' && cleanName(a)) {
    const existing = cols.find((x) => x.name.toLowerCase() === cleanName(a).toLowerCase());
    const col = existing || { id: 'col-' + Date.now().toString(36), name: cleanName(a), items: [] };
    if (!existing) cols.push(col);
    if (typeof b === 'string' && !col.items.includes(b)) col.items.push(b);
  } else if (op === 'collection-rename' && find(a) && cleanName(b)) {
    find(a).name = cleanName(b);
  } else if (op === 'collection-delete') {
    state.collections = cols.filter((x) => x.id !== a);
  } else if (op === 'collection-toggle' && find(a) && typeof b === 'string') {
    const col = find(a);
    col.items = col.items.filter((x) => x !== b);
    if (c) col.items.push(b);
  } else {
    return { ok: false, favorites: state.favorites, collections: state.collections };
  }
  await saveState();
  return { ok: true, favorites: state.favorites, collections: state.collections };
});

// Partage et Atelier
ipcMain.handle('github-status', () => githubStatus());
ipcMain.handle('github-connect', async () => {
  try {
    return await githubConnect();
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('github-cancel', () => {
  if (githubFlow) githubFlow.abort();
  githubFlow = null;
  return githubStatus();
});
ipcMain.handle('github-disconnect', async () => {
  github = null;
  await saveGithub();
  return githubStatus();
});
ipcMain.handle('share-game', (_e, id) => exclusive('share:' + id, () => shareGame(id)));
ipcMain.handle('share-link-of', (_e, info) => {
  try {
    return { ok: true, ...partage.encodeShare(partage.decodeShare(partage.encodeShare(info).data)) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('open-share-link', (_e, link) => openShareLink(link));
// Fiche de l'Atelier : enregistrée dans la bibliothèque pour pouvoir l'installer et la mettre à jour
ipcMain.handle('shared-upsert', async (_e, info, atelierId) => {
  if (!/^[0-9a-f-]{36}$/.test(String(atelierId || ''))) return { ok: false, error: 'Jeu de l\'Atelier inconnu' };
  try {
    const entry = await addShared(info, 'atelier', `atelier-${atelierId}`);
    return { ok: true, entry };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('shared-remove', async (_e, id) => {
  if (state.installed[id]) return { ok: false, error: 'Désinstalle-le d\'abord.' };
  state.shared = state.shared.filter((x) => x.id !== id);
  await saveState();
  return { ok: true };
});
ipcMain.handle('set-published', async (_e, id, patch) => {
  if (!state.published[id] || !patch || typeof patch !== 'object') return { ok: false };
  if (typeof patch.atelierId === 'string' && /^[0-9a-f-]{36}$/.test(patch.atelierId)) state.published[id].atelierId = patch.atelierId;
  if (patch.atelierId === null) delete state.published[id].atelierId;
  await saveState();
  return { ok: true };
});
// Session du compte (Supabase) pour les sauvegardes cloud ; null à la déconnexion
ipcMain.handle('cloud-session', (_e, c) => {
  // https obligatoire (http seulement en local, pour les tests)
  cloud = c && typeof c.token === 'string' && /^(https:\/\/|http:\/\/127\.0\.0\.1:)/.test(c.url) && /^[0-9a-f-]{36}$/.test(c.userId) ? c : null;
  return { ok: true };
});
// Profil affiché par les logiciels reliés (nom, avatar) : seulement des informations publiques
ipcMain.handle('account-profile', (_e, p) => {
  accountProfile =
    p && /^[0-9a-f-]{36}$/.test(String(p.id || ''))
      ? {
          id: p.id,
          username: String(p.username || '').slice(0, 40),
          displayName: String(p.displayName || p.username || '').slice(0, 60),
          avatarUrl: /^https:\/\//.test(String(p.avatarUrl || '')) ? String(p.avatarUrl).slice(0, 500) : null,
        }
      : null;
  return { ok: true };
});
ipcMain.handle('set-appearance', async (_e, patch) => {
  const p = patch || {};
  if (p.theme === 'light' || p.theme === 'dark') state.settings.theme = p.theme;
  if (p.accent === '' || /^#[0-9a-fA-F]{6}$/.test(String(p.accent || ''))) state.settings.accent = p.accent;
  if (p.language === 'fr') state.settings.language = p.language;
  await saveState();
  if (localApi) localApi.broadcastPreferences();
  return appearance();
});
ipcMain.handle('resume-open', (_e, id) => {
  const r = state.resume[id];
  if (!r) return { ok: false, error: 'Rien à reprendre.' };
  return launchApp(id, ['--ednid-resume=' + r.resume]);
});
// Défis de la saison et Ednid Wrapped : compteurs jour par jour
function seasonData() {
  return { daily: state.daily, tops: state.tops, challengesDone: state.challengesDone, today: dayKey() };
}
ipcMain.handle('season-data', () => seasonData());
ipcMain.handle('get-challenges', (_e, opts) => getChallenges(opts || {}));
// Défi réussi : gardé (succès saisonnier sur le profil) et annoncé dans le fil des amis
ipcMain.handle('challenge-done', async (_e, c) => {
  const id = String((c && c.id) || '');
  if (!/^[A-Za-z0-9._:-]{1,100}$/.test(id) || state.challengesDone[id]) return { ok: false };
  const clip = (v, n) => String(v || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
  state.challengesDone[id] = { title: clip(c.title, 80), description: clip(c.description, 160), icon: clip(c.icon, 8) || '🏅', season: clip(c.season, 80), at: new Date().toISOString() };
  await saveState();
  send('season-data', seasonData());
  return { ok: true, done: state.challengesDone[id] };
});
// Notes de la mise à jour installée : lues (« Vu »)
ipcMain.handle('notes-seen', async (_e, id) => {
  if (id === 'launcher') {
    launcherUpdated = null;
    return { ok: true };
  }
  const inst = state.installed[id];
  if (inst) {
    delete inst.notesUnseen;
    delete inst.notesFrom;
    await saveState();
  }
  return { ok: true };
});
ipcMain.handle('resume-remove', async (_e, id) => {
  delete state.resume[id];
  await saveState();
  return { ok: true };
});
ipcMain.handle('cloud-sync', async (_e, id) => {
  try {
    const down = await syncSavesDown(id);
    const up = down ? null : await syncSavesUp(id);
    return { ok: true, downloaded: !!(down && down.downloaded), uploaded: !!(up && up.uploaded) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('shortcut', async (_e, id, name, on) => {
  const r = on ? createShortcut(id, name) : await removeShortcut(id);
  await saveState();
  return r;
});
// Lancer en ouvrant un fichier (un projet…) choisi pour cette fois
ipcMain.handle('launch-with-file', async (_e, id) => {
  const r = await dialog.showOpenDialog(mainWindow, { title: 'Ouvrir un fichier avec ce logiciel', properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  return launchApp(id, [r.filePaths[0]]);
});
// Choisir un fichier à mettre dans les options de lancement
ipcMain.handle('pick-file', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { title: 'Choisir un fichier', properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0] || null;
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
  if (updateState.status === 'manual') return void shell.openExternal(updateState.url);
  if (updater && updateState.status === 'ready') {
    quitting = true;
    updater.quitAndInstall(false, true);
  }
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

ipcMain.handle('install', (_e, appInfo) =>
  exclusive(appInfo && appInfo.id, () =>
    enqueue({ id: appInfo.id, name: appInfo.name || appInfo.id, version: appInfo.version, background: false, run: () => installApp(appInfo) })
  )
);
ipcMain.handle('cancel-install', (_e, id) => {
  cancelJob(id);
  return { ok: true };
});
ipcMain.handle('auto-update-check', async () => {
  await checkAutoUpdates();
  return { ok: true, queue: queueSnapshot() };
});
ipcMain.handle('uninstall', (_e, id, opts) => exclusive(id, () => uninstallApp(id, opts || {})));
ipcMain.handle('repair', (_e, appInfo, opts) => exclusive(appInfo && appInfo.id, () => repairApp(appInfo, opts || {})));
ipcMain.handle('rollback', (_e, id, opts) => exclusive(id, () => rollbackApp(id, opts || {})));
ipcMain.handle('journal-clear', (_e, id) => {
  if (journal) journal.clear(id);
  return { ok: true };
});
// opts.join : secret de « Rejoindre » d'un ami, passé au jeu en --ednid-join=<secret>
ipcMain.handle('launch', (_e, id, opts) => {
  const join = opts && opts.join;
  if (join && !/^[A-Za-z0-9._:~-]{1,200}$/.test(String(join))) return { ok: false, error: 'Invitation invalide.' };
  return launchApp(id, join ? ['--ednid-join=' + join] : []);
});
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
    filters: IS_MAC ? [{ name: 'Applications', extensions: ['app'] }] : [{ name: 'Programmes', extensions: ['exe', 'bat', 'cmd'] }],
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
  await removeShortcut(id);
  delete state.appPrefs[id];
  state.favorites = state.favorites.filter((x) => x !== id);
  for (const col of state.collections) col.items = col.items.filter((x) => x !== id);
  syncLoginItem();
  await forgetMedia(id);
  await saveState();
  return { ok: true };
});

app.whenReady().then(async () => {
  if (!gotLock) return;
  if (IS_MAC) {
    setupMacMenu();
    if (await offerApplicationsFolder()) return;
    startup.boot = startup.boot || !!app.getLoginItemSettings?.().wasOpenedAtLogin;
  }
  registerProtocol();
  pendingLink = parseLink(linkInArgs(process.argv)) || pendingLink;
  await loadState();
  forgetStaleIcons();
  {
    const cur = app.getVersion();
    const last = state.lastRunVersion;
    if (last && V.compare(cur, last) > 0) launcherUpdated = { from: last, to: cur };
    state.lastRunVersion = cur;
  }
  if (!/^[0-9a-f-]{36}$/.test(String(state.installId || ''))) state.installId = crypto.randomUUID();
  {
    const config = require('./src/config');
    crashReporter = createCrashReporter({
      dir: CRASH_DIR,
      supabaseUrl: config.supabaseUrl,
      anonKey: config.supabaseAnonKey,
      installId: () => state.installId,
      launcherVersion: app.getVersion(),
      enabled: () => state.settings.crashReports !== false,
    });
    crashReporter.flushSoon(15000); // rapports écrits pendant que le launcher était fermé
    setInterval(() => crashReporter.flush().catch(() => {}), 60 * 60 * 1000).unref();
  }
  loadGithub();
  journal = maintenance.createJournal(path.join(USER_DIR, 'journal.json'));
  await saveState(); // écrit gamesDir pour que les éditeurs le retrouvent (sdk/ednid-export.js)
  await scanExportedGames();
  cleanupInstallDir();
  createWindow();
  startLocalApi();
  startTracker();
  setupUpdater();
  // Mises à jour automatiques des logiciels : peu après le démarrage, puis toutes les heures
  scheduleAutoCheck(8000);
  setInterval(checkAutoUpdates, AUTO_CHECK_EVERY);
  ready = true;
  syncLoginItem(); // garde le bon chemin après une mise à jour du launcher
  if (startup.launch) launchFromShortcut(startup.launch);
  if (startup.boot) launchStartupApps();
  if (startup.share) setTimeout(() => openShareLink(startup.share), 1500); // laisse l'interface se charger
  // Les liens ednidfactory:// ouvrent Ednid Factory
  if (app.isPackaged && app.setAsDefaultProtocolClient) app.setAsDefaultProtocolClient(partage.PROTOCOL);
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
  if (localApi) localApi.stop();
});

app.on('before-quit', () => (quitting = true));
app.on('activate', () => showWindow()); // Mac : clic sur l'icône du Dock

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
