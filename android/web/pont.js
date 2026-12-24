// Ednid Factory sur Android : remplace preload.js et main.js.
// L'interface (src/) est la même que sur PC ; ce fichier lui donne le même « window.ednid »,
// en s'appuyant sur la partie Android (MainActivity.java) par « EdnidNatif ».
//
// Un logiciel Android est une application (.apk) décrite dans catalog.json :
//   "android": { "version": "1.0.0", "package": "com.ednidfactory.anirate",
//                "download": "…/releases/download/v1.0.0/AniRate-1.0.0.apk", "sha256": "…", "size": "12 Mo" }
// Les launchers Windows et Mac ne lisent pas ce champ.
(function () {
  'use strict';
  window.EDNID_ANDROID = true;

  const RAW = 'https://raw.githubusercontent.com/Hiryonn/ednid-factory/main/';
  const NET_TIMEOUT = 8000;
  const AUTH_KEY = 'ednid-factory-auth'; // comme dans social.js
  const V = () => window.EdnidVersion;

  // ---------------------------------------------------------------------------
  // Appels à la partie Android : une promesse par appel, et des événements
  // ---------------------------------------------------------------------------
  const TOKEN = document.querySelector('meta[name="ednid-jeton"]').content;
  const waiting = new Map();
  let nextId = 1;
  function natif(method, args = {}) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      window.EdnidNatif.appeler(TOKEN, id, method, JSON.stringify(args));
    });
  }
  window.__ednidReponse = (id, ok, value) => {
    const w = waiting.get(id);
    waiting.delete(id);
    if (!w) return;
    if (ok) w.resolve(value);
    else w.reject(new Error(value || 'Erreur Android'));
  };

  const listeners = {};
  const on = (name) => (cb) => (listeners[name] = listeners[name] || []).push(cb);
  const send = (name, payload) => (listeners[name] || []).forEach((cb) => cb(payload));
  window.__ednidEvenement = (name, payload) => {
    if (name === 'installation') return onNativeProgress(payload);
    if (name === 'applications') return void readPackages().then(() => send('library-changed'));
    if (name === 'lien') return receiveLink(payload);
    send(name, payload);
  };

  // ---------------------------------------------------------------------------
  // État gardé sur le téléphone
  // ---------------------------------------------------------------------------
  const state = {
    apps: {}, // id -> { lastPlayed, notesUnseen, notesFrom, updatedAt }
    appPrefs: {},
    favorites: [],
    collections: [],
    media: {}, // id -> { icon, banner, v } (noms de fichiers)
    daily: {},
    tops: {},
    challengesDone: {},
    lastRunVersion: null,
    settings: {
      showUninstalled: false,
      autoUpdate: false, // Android demande une confirmation : les mises à jour sont annoncées, pas installées seules
      newsSeenAt: null,
      wishlist: [],
      devMode: false,
      librarySort: 'name',
      libraryView: 'grid',
      cloudSaves: true,
      theme: 'dark',
      accent: '',
      language: 'fr',
      crashReports: false,
      onboardingDone: false,
    },
  };
  let packages = {}; // package -> { version, size }
  let info = { version: '0.0.0' };
  let catalog = [];
  let launcherUpdated = null;
  let update = { status: 'idle' };
  let updateInfo = null;

  const readJson = async (name) => {
    try {
      return JSON.parse(await natif('lire', { nom: name }));
    } catch {
      return null; // absent ou illisible
    }
  };
  const writeJson = (name, data) => natif('ecrire', { nom: name, texte: JSON.stringify(data) });
  const save = () => writeJson('etat', state);
  async function readPackages() {
    packages = (await natif('applications', { packages: catalog.map((a) => a.android && a.android.package).filter(Boolean) })) || {};
  }

  const ready = (async () => {
    info = await natif('infos');
    const saved = await readJson('etat');
    if (saved) Object.assign(state, saved, { settings: { ...state.settings, ...(saved.settings || {}) } });
    if (state.lastRunVersion && V().compare(info.version, state.lastRunVersion) > 0) launcherUpdated = { from: state.lastRunVersion, to: info.version };
    state.lastRunVersion = info.version;
    await save();
  })();

  // ---------------------------------------------------------------------------
  // Catalogue, actualités, défis : en ligne, sinon derniers reçus, sinon ceux de l'application
  // ---------------------------------------------------------------------------
  async function fetchJson(url, ms = NET_TIMEOUT) {
    const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
    return res.json();
  }
  async function source(name, valid, cachedOnly) {
    let error = null;
    if (!cachedOnly) {
      try {
        if (!navigator.onLine) throw new Error('pas de connexion');
        const data = await fetchJson(`${RAW}${name}.json`);
        if (!valid(data)) throw new Error('fichier illisible');
        const at = new Date().toISOString();
        writeJson('cache-' + name, { at, data }).catch(() => {});
        return { source: 'online', data, at };
      } catch (e) {
        error = e.name === 'TimeoutError' ? 'délai dépassé' : e.message;
      }
    }
    const cached = await readJson('cache-' + name);
    const builtIn = await (await fetch(`../${name}.json`)).json();
    return { cached: cached && valid(cached.data) ? cached : null, builtIn, error };
  }

  const okPackage = (p) => /^com\.ednidfactory\.[a-z][a-z0-9_]*$/.test(String(p || ''));
  function androidRelease(m) {
    if (!m || typeof m !== 'object' || !m.version || !okPackage(m.package) || !/^https:\/\/github\.com\/.+\.apk$/i.test(m.download || '') || !/^[a-f0-9]{64}$/.test(m.sha256 || '')) return null;
    return { version: m.version, executable: m.package, download: m.download, sha256: m.sha256, ...(m.size ? { size: m.size } : {}) };
  }
  /** Catalogue vu depuis Android : un logiciel sans version Android est affiché, mais pas installable. */
  function forAndroid(apps) {
    return apps
      .filter((a) => a && typeof a === 'object' && a.id)
      .map((a) => {
        const { mac, beta, patch, download, sha256, size, diskSpace, executable, ...rest } = a;
        const out = { ...rest };
        // Le créateur se lit d'habitude dans le lien de téléchargement
        const owner = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\//.exec(download || '');
        if (owner && !out.creator) out.creator = owner[1];
        if (a.requirements) out.requirements = a.android ? { os: 'Android 8 ou plus récent' } : undefined;
        const rel = androidRelease(a.android);
        return rel ? Object.assign(out, rel) : { ...out, unavailable: true };
      });
  }
  const newest = (data) =>
    (data.apps || []).map((a) => a && a.date).filter((d) => d && !Number.isNaN(Date.parse(d))).sort((x, y) => Date.parse(y) - Date.parse(x))[0] || null;

  async function getCatalog(opts = {}) {
    await ready;
    const r = await source('catalog', (d) => d && Array.isArray(d.apps), opts.cachedOnly);
    const pack = async (src, data, at, extra = {}) => {
      const apps = forAndroid(data.apps);
      catalog = apps;
      await readPackages();
      const released = new Set(apps.map((a) => a.id));
      const upcoming = (Array.isArray(data.upcoming) ? data.upcoming : [])
        .filter((u) => u && /^[a-z0-9][a-z0-9-]*$/.test(u.id || '') && typeof u.name === 'string' && !released.has(u.id))
        .map((u) => ({ ...u, kind: u.kind === 'game' ? 'game' : 'software', upcoming: true }));
      return { source: src, apps, upcoming, at, ...extra };
    };
    if (r.source === 'online') return pack('online', r.data, r.at);
    const extra = { error: r.error, offline: !opts.cachedOnly };
    const date = newest(r.builtIn);
    if (r.cached && !(date && Date.parse(date) > Date.parse(r.cached.at))) return pack('cache', r.cached.data, r.cached.at, extra);
    return pack('local', r.builtIn, date, extra);
  }

  async function getNews(opts = {}) {
    await ready;
    const r = await source('news', (d) => d && Array.isArray(d.items), opts.cachedOnly);
    const data = r.data || (r.cached && r.cached.data) || r.builtIn;
    const https = (u) => /^https:\/\//.test(String(u || ''));
    const items = data.items
      .filter((n) => n && typeof n.title === 'string' && n.title.trim() && !Number.isNaN(Date.parse(n.date)))
      .map((n) => ({
        date: n.date,
        type: ['update', 'new', 'announce', 'beta'].includes(n.type) ? n.type : 'announce',
        title: n.title,
        text: typeof n.text === 'string' ? n.text : '',
        app: typeof n.app === 'string' ? n.app : null,
        version: typeof n.version === 'string' && /^\d+\.\d+\.\d+/.test(n.version) ? n.version : null,
        link: https(n.link) ? n.link : null,
        media: Array.isArray(n.media) ? n.media.filter((m) => https(typeof m === 'string' ? m : m && m.src)).slice(0, 12) : [],
      }))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    return { source: r.source || 'cache', items };
  }

  async function getChallenges(opts = {}) {
    await ready;
    const r = await source('challenges', (d) => d && Array.isArray(d.challenges), opts.cachedOnly);
    const data = r.data || (r.cached && r.cached.data) || r.builtIn;
    return { source: r.source || 'cache', season: data.season || null, challenges: data.challenges || [] };
  }

  // ---------------------------------------------------------------------------
  // Installation : une application à la fois, Android demande la confirmation
  // ---------------------------------------------------------------------------
  const entry = (id) => catalog.find((a) => a.id === id);
  const packageOf = (id) => (entry(id) && !entry(id).unavailable ? entry(id).executable : null);
  const queue = []; // [{ id, name, active, run, resolve }]
  const snapshot = () => queue.map((j) => ({ id: j.id, name: j.name, background: false, active: !!j.active }));
  function publishQueue() {
    queue.forEach((j, i) => !j.active && send('install-progress', { id: j.id, phase: 'queued', position: i + 1 }));
    send('queue', snapshot());
  }
  async function pump() {
    if (!queue.length || queue[0].active) return;
    const job = queue[0];
    job.active = true;
    publishQueue();
    let result;
    try {
      result = await job.run();
    } catch (e) {
      result = { ok: false, error: e.message };
    }
    queue.shift();
    send('install-progress', { id: job.id, phase: 'done' });
    publishQueue();
    job.resolve(result);
    pump();
  }
  function onNativeProgress(p) {
    if (p.id === 'launcher') {
      if (p.phase === 'download') setUpdate({ status: 'downloading', version: updateInfo && updateInfo.version, percent: p.total ? Math.round((p.received / p.total) * 100) : 0 });
      return;
    }
    send('install-progress', p);
  }
  function install(app) {
    if (queue.some((j) => j.id === app.id)) return Promise.resolve({ ok: false, error: 'Une opération est déjà en cours pour ce logiciel.' });
    return new Promise((resolve) => {
      queue.push({
        id: app.id,
        name: app.name || app.id,
        resolve,
        run: async () => {
          const pkg = packageOf(app.id);
          if (!pkg || app.executable !== pkg) return { ok: false, error: "Ce logiciel n'existe pas encore sur Android." };
          const before = packages[pkg];
          await natif('installer', { id: app.id, url: app.download, sha256: app.sha256, package: pkg, version: app.version });
          await readPackages();
          const s = (state.apps[app.id] = state.apps[app.id] || {});
          s.updatedAt = new Date().toISOString();
          if (before) Object.assign(s, { notesUnseen: true, notesFrom: before.version });
          await save();
          return { ok: true };
        },
      });
      publishQueue();
      pump();
    });
  }
  function cancelInstall(id) {
    const i = queue.findIndex((j) => j.id === id);
    if (i < 0) return { ok: true };
    if (queue[i].active) natif('annuler', { id }).catch(() => {});
    else {
      const [job] = queue.splice(i, 1);
      send('install-progress', { id, phase: 'done' });
      publishQueue();
      job.resolve({ ok: false, error: 'Annulé' });
    }
    return { ok: true };
  }
  const attempt = async (fn) => {
    try {
      return { ok: true, ...(await fn()) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };

  // ---------------------------------------------------------------------------
  // Mise à jour du launcher : android.json (version, download, sha256) à la racine du dépôt
  // ---------------------------------------------------------------------------
  function setUpdate(u) {
    update = u;
    send('updater', u);
  }
  async function checkUpdate() {
    if (update.status === 'downloading') return update;
    setUpdate({ status: 'checking' });
    try {
      const u = await fetchJson(RAW + 'android.json');
      const rel = androidRelease({ ...u, package: info.package });
      if (rel && V().compare(rel.version, info.version) > 0) {
        updateInfo = rel;
        setUpdate({ status: 'manual', version: rel.version });
      } else setUpdate({ status: 'uptodate' });
    } catch (e) {
      // 404 : aucune version Android publiée pour l'instant
      setUpdate(e.status === 404 ? { status: 'uptodate' } : { status: 'error', error: e.name === 'TimeoutError' ? 'délai dépassé' : 'pas de connexion' });
    }
    return update;
  }
  async function installUpdate() {
    if (!updateInfo || update.status === 'downloading') return;
    const u = updateInfo;
    try {
      setUpdate({ status: 'downloading', version: u.version, percent: 0 });
      await natif('installer', { id: 'launcher', url: u.download, sha256: u.sha256, package: info.package, version: u.version });
    } catch (e) {
      send('notice', { message: e.message, error: e.message !== 'Annulé' });
    }
    setUpdate({ status: 'manual', version: u.version });
  }

  // ---------------------------------------------------------------------------
  // Liens ednid-factory:// (Midcord, notifications)
  // ---------------------------------------------------------------------------
  let pendingLink = null;
  let linkTaken = false; // l'interface a fini de démarrer : les liens suivants lui sont envoyés
  function receiveLink(url) {
    const m = /^ednid-factory:\/\/(join|profile|app)\/([A-Za-z0-9_-]{1,100})(?:\/([a-z0-9-]{1,64}))?\/?$/i.exec(String(url || '').trim());
    if (!m) return;
    const link = { action: m[1].toLowerCase(), target: m[2] };
    if (m[3] && link.action === 'join') link.app = m[3].toLowerCase();
    if (linkTaken) send('open-link', link);
    else pendingLink = link;
  }

  // ---------------------------------------------------------------------------
  // Même interface que preload.js
  // ---------------------------------------------------------------------------
  const cleanName = (n) => (typeof n === 'string' ? n.replace(/\s+/g, ' ').trim().slice(0, 60) : '');
  const pad2 = (n) => String(n).padStart(2, '0');
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };
  const seasonData = () => ({ daily: state.daily, tops: state.tops, challengesDone: state.challengesDone, today: today() });
  const onPc = async () => ({ ok: false, error: 'Disponible seulement sur PC.' });
  const nothing = async () => null;

  function installed() {
    const out = {};
    for (const a of catalog) {
      const p = !a.unavailable && packages[a.executable];
      if (!p) continue;
      const s = state.apps[a.id] || {};
      out[a.id] = { version: p.version, installedSize: p.size || 0, dl: 2, playtime: 0, lastPlayed: s.lastPlayed || null, updatedAt: s.updatedAt || null, notesUnseen: !!s.notesUnseen, notesFrom: s.notesFrom || null };
    }
    return out;
  }
  function mediaUrls() {
    const out = {};
    for (const [id, m] of Object.entries(state.media)) {
      out[id] = {};
      for (const k of ['icon', 'banner']) if (m[k]) out[id][k] = `/media/${m[k]}?v=${m.v || 0}`;
    }
    return out;
  }
  const mediaName = (id, kind) => `${id.replace(/[^\w-]/g, '_')}-${kind}.png`;
  async function setMedia(id, kind, dataUrl) {
    const m = (state.media[id] = state.media[id] || {});
    await natif('ecrireImage', { nom: mediaName(id, kind), donnees: dataUrl });
    m[kind] = mediaName(id, kind);
    m.v = Date.now();
    await save();
  }

  window.ednid = {
    getCatalog,
    getNews,
    getChallenges,
    async getState() {
      await ready;
      await readPackages();
      return {
        settings: state.settings,
        appPrefs: state.appPrefs,
        favorites: state.favorites,
        collections: state.collections,
        installed: installed(),
        custom: [],
        shared: [],
        published: {},
        achievements: {},
        appAchievements: {},
        appStats: {},
        pendingUpdates: {},
        resume: {},
        exportedGames: [],
        mediaUrls: mediaUrls(),
        appVersion: info.version,
        update,
        running: [],
        downloading: queue.filter((j) => j.active).map((j) => j.id),
        queue: snapshot(),
        github: { configured: false, login: null, connecting: false },
        presence: {},
        activities: {},
        cloudConnected: false,
        manifests: {},
        shortcuts: [],
        journal: {},
        platform: 'android',
        launcherUpdated,
        ...seasonData(),
      };
    },
    openExternal: (url) => (/^https:\/\//.test(String(url)) ? natif('ouvrirLien', { url }).catch((e) => send('notice', { message: e.message, error: true })) : null),

    // Logiciels
    install,
    cancelInstall: async (id) => cancelInstall(id),
    uninstall: (id) =>
      attempt(async () => {
        await natif('desinstaller', { package: packageOf(id) });
        await readPackages();
        delete state.apps[id];
        delete state.media[id];
        await save();
      }),
    launch: (id, opts) =>
      attempt(async () => {
        const join = opts && opts.join;
        if (join && !/^[A-Za-z0-9._:~-]{1,200}$/.test(String(join))) throw new Error('Invitation invalide.');
        if (!packages[packageOf(id)]) throw new Error(`${(entry(id) || { name: 'Ce logiciel' }).name} n'est pas installé sur ce téléphone.`);
        await natif('lancer', { package: packageOf(id), join: join || null });
        (state.apps[id] = state.apps[id] || {}).lastPlayed = new Date().toISOString();
        await save();
      }),
    async autoUpdateCheck() {
      return { ok: true, queue: snapshot() };
    },
    repair: onPc,
    rollback: onPc,
    journalClear: nothing,

    // Préférences
    async setSetting(key, value) {
      if (!(key in state.settings)) return state.settings;
      if (key === 'wishlist' && !Array.isArray(value)) return state.settings;
      state.settings[key] = value;
      await save();
      return state.settings;
    },
    async setAppPref(id, key, value) {
      if (key !== 'beta') return state.appPrefs[id] || {};
      if (value) state.appPrefs[id] = { ...(state.appPrefs[id] || {}), beta: true };
      else delete state.appPrefs[id];
      await save();
      return state.appPrefs[id] || {};
    },
    async setAppearance(p) {
      if (p.theme === 'light' || p.theme === 'dark') state.settings.theme = p.theme;
      if (p.accent === '' || /^#[0-9a-fA-F]{6}$/.test(String(p.accent || ''))) state.settings.accent = p.accent;
      await save();
      return { theme: state.settings.theme, accent: state.settings.accent, language: 'fr' };
    },
    async libraryMeta(op, a, b, c) {
      const find = (id) => state.collections.find((x) => x.id === id);
      const reply = (ok) => ({ ok, favorites: state.favorites, collections: state.collections });
      if (op === 'favorite' && typeof a === 'string') {
        state.favorites = state.favorites.filter((x) => x !== a);
        if (b) state.favorites.push(a);
      } else if (op === 'collection-create' && cleanName(a)) {
        let col = state.collections.find((x) => x.name.toLowerCase() === cleanName(a).toLowerCase());
        if (!col) state.collections.push((col = { id: 'col-' + Date.now().toString(36), name: cleanName(a), items: [] }));
        if (typeof b === 'string' && !col.items.includes(b)) col.items.push(b);
      } else if (op === 'collection-rename' && find(a) && cleanName(b)) find(a).name = cleanName(b);
      else if (op === 'collection-delete') state.collections = state.collections.filter((x) => x.id !== a);
      else if (op === 'collection-toggle' && find(a) && typeof b === 'string') {
        const col = find(a);
        col.items = col.items.filter((x) => x !== b);
        if (c) col.items.push(b);
      } else return reply(false);
      await save();
      return reply(true);
    },
    async notesSeen(id) {
      if (id === 'launcher') launcherUpdated = null;
      else if (state.apps[id]) {
        delete state.apps[id].notesUnseen;
        delete state.apps[id].notesFrom;
        await save();
      }
      return { ok: true };
    },

    // Images
    async mediaPrepare(id) {
      const m = state.media[id] || {};
      if (!m.icon) {
        const icon = await natif('icone', { package: packageOf(id) });
        if (icon) await setMedia(id, 'icon', icon);
      }
      const now = state.media[id] || {};
      return { icon: now.icon ? `/media/${now.icon}?v=${now.v}` : null, needsBanner: !now.banner };
    },
    mediaSaveBanner: (id, dataUrl) => setMedia(id, 'banner', dataUrl).then(() => ({ ok: true })),
    async mediaChoose(id, kind) {
      const img = await natif('choisirImage', { taille: kind === 'icon' ? 512 : 1600 });
      if (!img) return { ok: false };
      await setMedia(id, kind === 'icon' ? 'icon' : 'banner', img);
      return { ok: true };
    },
    async mediaReset(id) {
      delete state.media[id];
      await save();
      return { ok: true };
    },

    // Mise à jour du launcher
    updaterCheck: checkUpdate,
    updaterInstall: installUpdate,

    // Communauté
    notify: (n) => natif('notifier', { titre: String(n.title || 'Ednid Factory').slice(0, 120), texte: String(n.body || '').slice(0, 300), nav: n.nav || null }).catch(() => false),
    async takeLink() {
      linkTaken = true;
      const l = pendingLink;
      pendingLink = null;
      return l;
    },
    seasonData: async () => seasonData(),
    async challengeDone(c) {
      const id = String((c && c.id) || '');
      if (!id || state.challengesDone[id]) return { ok: false };
      state.challengesDone[id] = { title: c.title, description: c.description, icon: c.icon || '🏅', season: c.season, at: new Date().toISOString() };
      await save();
      return { ok: true, done: state.challengesDone[id] };
    },
    // Pour les logiciels Ednid installés (LienLogiciels.java) : le compte connecté ici
    async accountProfile(p) {
      await writeJson('profil', p && p.id ? { id: p.id, username: String(p.username || ''), displayName: String(p.displayName || p.username || ''), avatarUrl: /^https:\/\//.test(String(p.avatarUrl || '')) ? p.avatarUrl : null } : {});
      return { ok: true };
    },
    async cloudSession(c) {
      if (c) await writeJson('serveur', { url: c.url, anonKey: c.anonKey });
      return { ok: true };
    },
    // Session gardée dans un fichier plutôt que dans la page : LienLogiciels.java peut la renouveler
    // quand un logiciel la demande et que le launcher est fermé
    authStorage: {
      getItem: (key) => (key === AUTH_KEY ? natif('lire', { nom: 'session' }).then((t) => t || null, () => null) : localStorage.getItem(key)),
      setItem: (key, value) => (key === AUTH_KEY ? natif('ecrire', { nom: 'session', texte: value }) : localStorage.setItem(key, value)),
      removeItem: (key) => (key === AUTH_KEY ? natif('ecrire', { nom: 'session', texte: '' }) : localStorage.removeItem(key)),
    },
    cloudSync: onPc,
    resumeOpen: onPc,
    resumeRemove: nothing,

    // Programmes et jeux Windows, dossiers, GitHub : seulement sur PC
    shareLinkOf: onPc,
    shareGame: onPc,
    openShareLink: async () => {
      send('notice', { message: "Les jeux partagés par lien sont des programmes Windows : ouvre le lien sur ton PC.", error: true });
      return { ok: false };
    },
    sharedUpsert: onPc,
    sharedRemove: onPc,
    setPublished: onPc,
    githubConnect: onPc,
    githubCancel: nothing,
    githubDisconnect: nothing,
    githubStatus: async () => ({ configured: false, login: null, connecting: false }),
    shortcut: onPc,
    launchWithFile: onPc,
    pickFile: nothing,
    addCustom: nothing,
    removeCustom: nothing,
    openFolder: nothing,
    openPath: nothing,
    chooseInstallDir: nothing,
    chooseGamesDir: nothing,

    // Événements
    onProgress: on('install-progress'),
    onQueue: on('queue'),
    onUpdater: on('updater'),
    onLibraryChanged: on('library-changed'),
    onNotice: on('notice'),
    onLink: on('open-link'),
    onNotifyClick: on('notify-click'),
    onSeasonData: on('season-data'),
    onStatus: on('app-status'),
    onGamesChanged: on('games-changed'),
  };

  // Le presse-papiers du navigateur est refusé dans une WebView : on passe par Android
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => natif('copier', { texte: String(t) }) } });
  } catch {
    /* le presse-papiers habituel reste en place */
  }

  // Nouvelle version du launcher : peu après le démarrage, puis toutes les 6 h
  setTimeout(checkUpdate, 6000);
  setInterval(checkUpdate, 6 * 60 * 60 * 1000);
})();
