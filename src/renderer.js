// Ednid Factory — interface
const api = window.ednid;

const ui = {
  view: 'library',
  filter: 'all',
  search: '',
  selected: null,
  catalog: [],
  catalogSource: 'local', // online | cache (dernier catalogue reçu) | local (catalogue intégré)
  catalogOffline: false, // le catalogue en ligne n'a pas pu être lu (bandeau « Hors ligne »)
  catalogDate: null, // date du catalogue affiché (réception, ou versions du catalogue intégré)
  catalogPending: true, // première lecture en ligne pas encore terminée
  catalogAt: 0, // dernière lecture du catalogue (ms)
  catalogLoading: false,
  upcoming: [], // logiciels et jeux « à venir » (catalog.json → upcoming)
  state: null,
  progress: {}, // id -> { phase, received, total, message }
  friendId: null, // profil d'ami affiché dans l'onglet Amis (null = liste)
  blocked: {}, // id -> { action: 'install' | 'uninstall' | 'repair' | 'rollback', names } : logiciel encore ouvert
  journalAll: false, // journal complet affiché
  historyAll: false, // historique des versions complet affiché
  news: [], // actualités (news.json)
  newsAll: false,
  newsSince: null, // actualités plus récentes que cette date : marquées « Nouveau »
  queue: [], // file de téléchargements [{ id, name, background, active }]
  collection: '', // filtre de la bibliothèque : '' (tout), 'fav' ou id d'une collection
  libraryHome: true, // vue grille : page d'accueil de la bibliothèque (sinon fiche d'un logiciel)
  share: {}, // partage en cours : id -> { step, sent, total, message }
};
const Ver = window.EdnidVersion;

const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------------------
// Données
// ---------------------------------------------------------------------------
const cmpVersion = (a, b) => Ver.compare(a, b);
const isMac = () => ui.state?.platform === 'darwin';
const isAndroid = () => ui.state?.platform === 'android'; // interface servie par android/ (voir android/web/pont.js)
const notYetHere = () => (isAndroid() ? 'Pas encore sur Android' : 'Pas encore sur Mac');
const atBoot = () => (isMac() ? 'à l\'ouverture de session du Mac' : 'au démarrage de Windows');

/** Fusionne catalogue, jeux exportés et ajouts manuels en une seule liste. */
function allEntries() {
  const s = ui.state;
  const list = ui.catalog.map((a) => {
    const inst = s.installed[a.id];
    const prefs = (s.appPrefs || {})[a.id] || {};
    // Version proposée : la version de test si on la reçoit et qu'elle est plus récente
    const rel = Ver.effectiveRelease(a, prefs.beta);
    const target = Ver.updateTarget(a, inst, prefs.beta); // une version abandonnée par un retour en arrière n'est pas reproposée
    const pending = (s.pendingUpdates || {})[a.id];
    return {
      ...a,
      kind: a.kind || 'software',
      source: 'catalog',
      stableVersion: a.version,
      version: rel.version,
      download: rel.download,
      sha256: rel.sha256,
      executable: rel.executable,
      changelog: rel.changelog,
      patch: rel.patch || null, // mise à jour légère (fichiers modifiés seulement)
      releaseDate: rel.date,
      isBeta: rel.isBeta,
      betaAvailable: Ver.hasBeta(a),
      betaOn: !!prefs.beta,
      autoPref: typeof prefs.autoUpdate === 'boolean' ? prefs.autoUpdate : null,
      autoUpdate: typeof prefs.autoUpdate === 'boolean' ? prefs.autoUpdate : s.settings?.autoUpdate !== false,
      installed: !!inst,
      installedVersion: inst?.version,
      installedBeta: !!inst && Ver.isPrerelease(inst.version),
      installedSize: inst?.installedSize || 0,
      hasUpdate: !!target,
      // mise à jour déjà téléchargée, qui s'installera à la fermeture du logiciel
      pending: pending && target && pending.version === target.version ? pending : null,
      skippedVersion: inst && rel.version === inst.skippedVersion ? inst.skippedVersion : null,
      previous: inst?.previous || null,
      // installé avant le correctif du téléchargement : le fichier peut être abîmé
      needsRepair: !!inst && inst.dl !== 2,
      playtime: inst?.playtime || 0,
      lastPlayed: inst?.lastPlayed,
    };
  });
  // Jeux reçus par lien ou installés depuis l'Atelier
  for (const x of s.shared || []) {
    const inst = s.installed[x.id];
    list.push({
      ...x,
      kind: x.kind === 'software' ? 'software' : 'game',
      source: 'shared',
      unavailable: ['darwin', 'android'].includes(s.platform) && /\.exe$/i.test(x.executable || ''), // programme Windows
      installed: !!inst,
      installedVersion: inst?.version,
      installedSize: inst?.installedSize || 0,
      hasUpdate: !!inst && cmpVersion(x.version, inst.version) > 0 && x.version !== inst.skippedVersion,
      previous: inst?.previous || null,
      playtime: inst?.playtime || 0,
      lastPlayed: inst?.lastPlayed,
    });
  }
  // « À venir » : page boutique sans téléchargement, à ajouter à sa liste de souhaits
  for (const u of ui.upcoming) list.push({ ...u, source: 'upcoming', installed: false, hasUpdate: false, playtime: 0 });
  for (const g of s.exportedGames || []) list.push({ ...g, installed: true });
  for (const c of s.custom) {
    list.push({ ...c, kind: c.kind || 'game', source: 'custom', installed: true });
  }
  const mu = s.mediaUrls || {};
  const favs = new Set(s.favorites || []);
  const shortcuts = new Set(s.shortcuts || []);
  const wished = new Set(s.settings?.wishlist || []);
  for (const e of list) {
    e.wished = wished.has(e.id);
    const pr = (s.appPrefs || {})[e.id] || {};
    e.favorite = favs.has(e.id);
    e.launchArgs = pr.args || '';
    e.startup = !!pr.startup;
    e.hasShortcut = shortcuts.has(e.id);
    // Succès et sauvegardes (jeux avec le SDK) : manifeste du jeu exporté ou installé
    const man = (s.manifests || {})[e.id];
    e.achievementDefs = (e.source === 'exported' ? e.achievements : man && man.achievements) || [];
    const got = (s.achievements || {})[e.id] || {};
    e.achievementsUnlocked = e.achievementDefs.filter((a) => got[a.id]).length;
    e.achievementsTotal = e.achievementDefs.length;
    e.unlockedAt = got;
    // Trophées (src/trophees.js) : tous les succès possibles, obtenus ou non
    if (hasTrophees()) {
      e.trophies = Trophees.listFor(e, s);
      const n = Trophees.count(e.trophies);
      e.achievementsUnlocked = n.unlocked;
      e.achievementsTotal = n.total;
    }
    e.cloudSaves = e.installed && !!(e.source === 'exported' ? e.saves : man && man.saves);
    const m = mu[e.id] || {};
    e.ownBanner = !!e.banner;
    e.iconImage = m.icon || e.cover || null;
    e.banner = m.banner || e.banner || null;
  }
  return list;
}

const byId = (id) => allEntries().find((e) => e.id === id);
const softwareName = (id) => ui.catalog.find((a) => a.id === id)?.name || id;
// Créateur d'un logiciel : propriétaire GitHub du dépôt qui le publie (lien de téléchargement),
// ou « creator » dans le catalogue. Sinon l'auteur indiqué (jeux exportés, ajouts manuels).
const GH_OWNER = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\//;
function creatorOf(e) {
  if (!e) return '';
  if (e.creator) return e.creator;
  if (e.githubOwner) return e.githubOwner;
  const m = GH_OWNER.exec(e.download || '');
  if (m) return m[1];
  return e.author || '';
}
const creatorIsGithub = (e) => !!(e && (e.creator || e.githubOwner || GH_OWNER.test(e.download || '')));

async function refresh() {
  ui.state = await api.getState();
  applyAppearance();
  render();
  ensureMedia();
  syncSocial();
}

// ---------------------------------------------------------------------------
// Profils et amis (src/social.js)
// ---------------------------------------------------------------------------
const hasSocial = () => typeof window.Social !== 'undefined';
const hasTrophees = () => typeof window.Trophees !== 'undefined';
const hasAccueil = () => typeof window.Accueil !== 'undefined';

// ---------------------------------------------------------------------------
// Apparence commune (thème, accent) et widgets « Reprendre »
// ---------------------------------------------------------------------------
const ACCENTS = [
  ['', 'Celle de chaque logiciel'],
  ['#f59e0b', 'Ambre'],
  ['#8f6bff', 'Violet'],
  ['#3d8bfd', 'Bleu'],
  ['#22c55e', 'Vert'],
  ['#ff5fa2', 'Rose'],
  ['#ef4444', 'Rouge'],
];

function applyAppearance() {
  const s = (ui.state && ui.state.settings) || {};
  const root = document.documentElement;
  root.dataset.theme = s.theme === 'light' ? 'light' : 'dark';
  root.style.colorScheme = s.theme === 'light' ? 'light' : 'dark';
  if (/^#[0-9a-fA-F]{6}$/.test(s.accent || '')) {
    root.style.setProperty('--accent', s.accent);
    root.style.setProperty('--accent-2', s.accent);
    // texte lisible sur l'accent (bouton Lancer…) : foncé sur une couleur claire, blanc sinon
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(s.accent.slice(i, i + 2), 16) / 255);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    root.style.setProperty('--on-accent', lum > 0.4 ? '#111' : '#fff');
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-2');
    root.style.removeProperty('--on-accent');
  }
}

function appearanceCard() {
  const s = ui.state.settings || {};
  const theme = s.theme === 'light' ? 'light' : 'dark';
  return `<div class="card">
      <h3>Apparence${isAndroid() ? '' : ' (launcher et logiciels Ednid)'}</h3>
      <div class="row" style="gap:8px">
        <button class="chip ${theme === 'dark' ? 'active' : ''}" data-act="theme" data-theme="dark">🌙 Sombre</button>
        <button class="chip ${theme === 'light' ? 'active' : ''}" data-act="theme" data-theme="light">☀️ Clair</button>
      </div>
      <div class="field-title">Couleur d'accent</div>
      <div class="swatches">${ACCENTS.map(
        ([c, label]) =>
          `<button class="swatch ${(s.accent || '') === c ? 'active' : ''}" data-act="accent" data-accent="${c}" title="${esc(label)}" style="${
            c ? `background:${c}` : ''
          }">${c ? '' : 'Auto'}</button>`
      ).join('')}</div>
      <label class="field" style="margin-top:12px">Langue
        <select id="optLanguage" disabled title="Seul le français est disponible pour l'instant"><option value="fr" selected>Français (seule langue disponible pour l'instant)</option></select>
      </label>
      <p class="muted small">Le thème et l'accent ${isAndroid() ? "s'appliquent à Ednid Factory sur ce téléphone." : "s'appliquent tout de suite à Spot-On, AniWatch et PhotoDraw quand ils sont lancés depuis le launcher (et à leur prochain démarrage sinon)."} Le choix de la langue arrivera avec la traduction anglaise.</p>
    </div>`;
}

async function setAppearance(patch) {
  const a = await api.setAppearance(patch);
  ui.state.settings = { ...ui.state.settings, ...a };
  applyAppearance();
  render();
}

// Cartes « Reprendre » : le dernier élément ouvert dans chaque logiciel relié
function resumeItems() {
  const r = (ui.state && ui.state.resume) || {};
  return Object.entries(r)
    .map(([id, it]) => ({ id, ...it, entry: byId(id) }))
    .filter((x) => x.entry && x.entry.installed)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 6);
}

function resumeCard(x) {
  const img = x.image
    ? `<div class="resume-img" style="background-image:url('${esc(x.image)}')"></div>`
    : `<div class="resume-img" style="${visual(x.entry)}">${x.entry.banner ? '' : iconHtml(x.entry, 'big')}</div>`;
  return `<div class="resume-card" data-act="resume-open" data-id="${esc(x.id)}" title="Reprendre dans ${esc(x.entry.name)}">
      ${img}
      <div class="resume-body">
        <div class="resume-app">${esc(x.entry.name)}</div>
        <div class="resume-title">${esc(x.title)}</div>
        ${x.subtitle ? `<div class="resume-sub">${esc(x.subtitle)}</div>` : ''}
      </div>
      <button class="resume-x" data-act="resume-remove" data-id="${esc(x.id)}" title="Retirer">✕</button>
    </div>`;
}

function resumeSection() {
  const items = resumeItems();
  if (!items.length) return '';
  return `<div class="section-title">Reprendre</div><div class="resume-row">${items.map(resumeCard).join('')}</div>`;
}

// Tous les succès obtenus pour le profil : trophées des logiciels (src/trophees.js),
// succès envoyés par les logiciels (sdk/ednid-link.js) et succès des jeux (ednid-game.json)
let lastAccountProfile = null;
function profileAchievements() {
  if (hasTrophees()) return Trophees.profileMap(allEntries(), ui.state);
  const out = {};
  for (const [id, list] of Object.entries(ui.state.appAchievements || {})) out[id] = { ...list };
  return out;
}

// Trophées obtenus depuis la dernière fois : notification et fil des amis
function checkTrophies() {
  if (!hasTrophees() || !ui.state) return;
  allEntries();
  const fresh = Trophees.takeFresh();
  if (!fresh.length) return;
  const t = fresh[fresh.length - 1];
  const tier = (Trophees.TIERS[t.tier] || Trophees.TIERS.bronze).label.toLowerCase();
  toast(fresh.length > 1 ? `🏆 ${fresh.length} trophées obtenus, dont « ${t.name} » (${t.appName})` : `🏆 Trophée ${tier} obtenu : « ${t.name} » dans ${t.appName}`);
  if (hasSocial())
    for (const f of fresh)
      Social.postEvent({ type: 'achievement', id: f.app || null, name: f.appName || 'Ednid Factory', kind: 'software', data: { key: f.key, title: f.name, description: f.desc || '', tier: f.tier } });
}

// Envoie la bibliothèque, le profil et ce qui est en cours d'utilisation (si connecté)
function syncSocial() {
  if (!ui.state) return;
  checkTrophies();
  if (!hasSocial()) return;
  const entries = allEntries();
  Social.syncLibrary(entries);
  Social.syncProfile(entries, profileAchievements(), {
    appStats: ui.state.appStats || {},
    published: Object.keys(ui.state.published || {}).length,
    seasonal: hasSaison() ? Saison.seasonalBadges() : [],
  });
  // Nom et avatar montrés par les logiciels reliés (compte unique)
  const me = Social.me;
  const prof = me ? { id: me.id, username: me.username, displayName: me.display_name || me.username, avatarUrl: me.avatar_url || null } : null;
  const key = JSON.stringify(prof);
  if (key !== lastAccountProfile && api.accountProfile) {
    lastAccountProfile = key;
    api.accountProfile(prof);
  }
  const map = new Map(entries.map((e) => [e.id, e]));
  const acts = ui.state.activities || {};
  const pres = ui.state.presence || {}; // texte écrit par les jeux (sdk/ednid-game.js)
  // Logiciels lancés + ceux qui ont envoyé leur activité avant d'être repérés
  const ids = [...new Set([...ui.state.running, ...Object.keys(acts), ...Object.keys(pres)])].filter((id) => map.has(id));
  Social.setRunning(
    ids.map((id) => {
      const e = map.get(id);
      const a = acts[id] || {};
      return { id, name: e.name, kind: e.kind || 'software', details: a.details || pres[id] || '', state: a.state || '', startedAt: a.startedAt || null, join: a.join || null };
    })
  );
  // Les mises à jour automatiques s'installent seules : on ne prévient que pour les autres
  Social.notifyUpdates(entries.filter((e) => !e.autoUpdate));
}

function renderAccount() {
  $('#account').innerHTML = hasSocial() ? Social.chipHtml() : '';
}

// Réécrit le contenu sans perdre ce qui est en train d'être tapé dans un formulaire
function setContentKeepingInputs(html) {
  const root = $('#content');
  const saved = {};
  root.querySelectorAll('form[data-sform] input').forEach((i) => {
    if (i.type !== 'password' || i === document.activeElement) saved[i.form.dataset.sform + ':' + i.name] = i.value;
  });
  const a = document.activeElement;
  const focus = a && a.form && a.form.dataset && a.form.dataset.sform ? a.form.dataset.sform + ':' + a.name : null;
  const caret = focus && typeof a.selectionStart === 'number' ? a.selectionStart : null;
  root.innerHTML = html;
  root.querySelectorAll('form[data-sform] input').forEach((i) => {
    const k = i.form.dataset.sform + ':' + i.name;
    if (k in saved) i.value = saved[k];
    if (k === focus) {
      i.focus();
      if (caret != null) try { i.setSelectionRange(caret, caret); } catch { /* type email */ }
    }
  });
}

// Onglet Amis : la liste, puis ce que font tes amis (« Partagé avec toi », « En ce moment », fil d'activité)
function renderFriends() {
  if (!hasSocial()) {
    $('#content').innerHTML = `<div class="empty">Les profils ne sont pas disponibles dans cette version.</div>`;
    return;
  }
  const html = ui.friendId ? Social.friendProfileHtml(ui.friendId) : Social.friendsHtml() + (Social.signedIn ? Social.feedHtml() : '');
  setContentKeepingInputs(html);
}

// Pastille « partagé avec toi » sur l'onglet Amis
function renderTabBadges() {
  const tab = document.querySelector('.tab[data-view="friends"]');
  if (!tab) return;
  const n = hasSocial() ? Social.unseenCount() : 0;
  tab.innerHTML = `Amis${n ? ` <span class="tab-badge">${n}</span>` : ''}`;
}

// Notification Windows si le launcher n'est pas au premier plan, sinon simple message
function notifyUser(n) {
  if (document.hasFocus()) {
    toast(n.body ? `${n.title} — ${n.body}` : n.title);
    return;
  }
  api.notify(n);
}

function navigateTo(to) {
  if (!to) return;
  if (to.view === 'app') {
    if (to.appId) ui.selected = to.appId;
    ui.view = 'library';
  } else if (to.view === 'friends' || to.view === 'activity') {
    // l'ancien onglet Activité fait maintenant partie de l'onglet Amis
    ui.view = 'friends';
    ui.friendId = to.friendId || null;
  } else if (['library', 'store', 'news', 'settings', 'season'].includes(to.view)) ui.view = to.view;
  render();
}

// ---------------------------------------------------------------------------
// Formatage
// ---------------------------------------------------------------------------
function fmtTime(sec) {
  if (!sec) return 'Jamais';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}
function fmtDate(iso) {
  return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}
// Date de sortie : « 2 déc. 2026 à 18:42 » (l'heure seulement si elle est connue)
const hasTime = (iso) => typeof iso === 'string' && iso.length > 10;
const fmtHM = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
function fmtRelease(iso) {
  if (!iso) return '—';
  return hasTime(iso) ? `${fmtDate(iso)} à ${fmtHM(iso)}` : fmtDate(iso);
}
function fmtBytes(b) {
  if (!b) return '0 Mo';
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2).replace('.', ',') + ' Go';
  return (b / 1024 / 1024).toFixed(1).replace('.', ',') + ' Mo';
}
function visual(e) {
  // Style d'image/couleur pour un fond
  const img = e.banner;
  if (img) return `background-image:url('${esc(img)}')`;
  const c = e.color || '#334155';
  return `background:linear-gradient(135deg, ${c}, #0f1117)`;
}

// Seulement la vraie icône du logiciel ; rien du tout tant qu'on ne l'a pas.
function iconHtml(e, cls = '') {
  return e.iconImage ? `<img class="ico ${cls}" src="${esc(e.iconImage)}" alt="" />` : '';
}

// ---------------------------------------------------------------------------
// Génération automatique de l'icône + de l'image de fond
// ---------------------------------------------------------------------------
const mediaTried = new Set();
let mediaBusy = false;

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = reject;
    i.src = src;
  });
}

/** Couleur dominante de l'icône (moyenne pondérée par l'opacité et la saturation). */
function dominantColor(img) {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, 32, 32);
  const d = x.getImageData(0, 0, 32, 32).data;
  let r = 0, g = 0, b = 0, w = 0;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    if (a < 0.3) continue;
    const max = Math.max(d[i], d[i + 1], d[i + 2]), min = Math.min(d[i], d[i + 1], d[i + 2]);
    const weight = a * (0.25 + (max - min) / 255); // privilégie les couleurs vives
    r += d[i] * weight; g += d[i + 1] * weight; b += d[i + 2] * weight; w += weight;
  }
  return w ? [r / w, g / w, b / w] : [59, 74, 107];
}

const rgb = (c, k = 1) => `rgb(${c.map((v) => Math.max(0, Math.min(255, Math.round(v * k)))).join(',')})`;

async function generateBanner(iconSrc, fallbackColor) {
  const W = 1600, H = 560;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d');
  let img = null;
  try { img = iconSrc ? await loadImg(iconSrc) : null; } catch {}

  let col = [59, 74, 107];
  if (img) col = dominantColor(img);
  else if (fallbackColor && /^#[0-9a-f]{6}$/i.test(fallbackColor)) {
    col = [1, 3, 5].map((i) => parseInt(fallbackColor.slice(i, i + 2), 16));
  }

  // Dégradé de base
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, rgb(col, 0.55));
  g.addColorStop(0.55, rgb(col, 0.28));
  g.addColorStop(1, rgb(col, 0.1));
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);

  if (img) {
    x.imageSmoothingQuality = 'high';
    // Halo : icône géante floutée
    x.save();
    x.globalAlpha = 0.6;
    x.filter = 'blur(70px) saturate(1.5)';
    x.drawImage(img, W * 0.42, -H * 0.55, H * 1.9, H * 1.9);
    x.restore();
    // Grande icône inclinée et discrète à droite
    if (img.naturalWidth >= 96) {
      x.save();
      x.globalAlpha = 0.22;
      x.translate(W * 0.8, H * 0.55);
      x.rotate(-0.2);
      const sz = H * 1.15;
      x.drawImage(img, -sz / 2, -sz / 2, sz, sz);
      x.restore();
    }
  }

  // Lumière en haut à gauche + assombrissement en bas pour la lisibilité du titre
  const l = x.createRadialGradient(W * 0.15, 0, 0, W * 0.15, 0, W * 0.6);
  l.addColorStop(0, 'rgba(255,255,255,0.14)');
  l.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = l;
  x.fillRect(0, 0, W, H);
  const v = x.createLinearGradient(0, H * 0.35, 0, H);
  v.addColorStop(0, 'rgba(10,12,17,0)');
  v.addColorStop(1, 'rgba(10,12,17,0.65)');
  x.fillStyle = v;
  x.fillRect(0, 0, W, H);

  return cv.toDataURL('image/png');
}

/** Pour chaque entrée installée sans icône/fond : extrait l'icône du .exe et crée le fond. */
async function ensureMedia() {
  if (mediaBusy) return;
  const todo = allEntries().filter(
    (e) => e.installed && !mediaTried.has(e.id) && (!(ui.state.mediaUrls || {})[e.id]?.icon || (!e.banner && !e.ownBanner))
  );
  if (!todo.length) return;
  mediaBusy = true;
  let changed = false;
  for (const e of todo) {
    mediaTried.add(e.id);
    try {
      const r = await api.mediaPrepare(e.id);
      if (r.needsBanner && !e.ownBanner) {
        await api.mediaSaveBanner(e.id, await generateBanner(r.icon || e.cover, e.color));
      }
      changed = true;
    } catch (err) {
      console.warn('Images impossibles pour', e.name, err);
    }
  }
  mediaBusy = false;
  if (changed) refresh();
}

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 3500);
}

// ---------------------------------------------------------------------------
// Barre latérale
// ---------------------------------------------------------------------------
// Entrées de la bibliothèque après recherche, filtres, collection et tri
function libraryEntries() {
  const q = ui.search.toLowerCase();
  const showAll = ui.state.settings?.showUninstalled;
  let list = allEntries()
    .filter((e) => e.source !== 'upcoming') // « à venir » : seulement dans la Boutique
    .filter((e) => showAll || e.installed || ui.progress[e.id]) // non installés masqués par défaut
    .filter((e) => ui.filter === 'all' || e.kind === ui.filter)
    .filter((e) => !q || e.name.toLowerCase().includes(q));
  if (ui.collection === 'fav') list = list.filter((e) => e.favorite);
  else if (ui.collection) {
    const col = (ui.state.collections || []).find((c) => c.id === ui.collection);
    if (col) list = list.filter((e) => col.items.includes(e.id));
    else ui.collection = '';
  }
  return sortEntries(list);
}

const SORTS = { name: 'Nom', lastPlayed: 'Dernier lancement', playtime: 'Temps passé' };
function sortEntries(list) {
  const by = ui.state.settings?.librarySort || 'name';
  const byName = (a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
  const t = (e) => (e.lastPlayed ? Date.parse(e.lastPlayed) || 0 : 0);
  const cmp =
    by === 'lastPlayed'
      ? (a, b) => t(b) - t(a) || byName(a, b)
      : by === 'playtime'
      ? (a, b) => (b.playtime || 0) - (a.playtime || 0) || byName(a, b)
      : byName;
  return [...list].sort(cmp);
}

// Rayons : Favoris (en haut), Logiciels, Jeux
function libraryGroups(list) {
  const groups = [];
  const inFav = ui.collection === 'fav';
  const favs = list.filter((e) => e.favorite);
  if (favs.length && !inFav) groups.push(['★ Favoris', favs]);
  const rest = inFav ? list : list.filter((e) => !e.favorite);
  for (const [kind, label] of [['software', 'Logiciels'], ['game', 'Jeux']]) {
    const items = rest.filter((e) => e.kind === kind);
    if (items.length) groups.push([label, items]);
  }
  return groups;
}

function renderLibraryTools() {
  const s = ui.state;
  const cols = s.collections || [];
  const count = (c) => c.items.filter((id) => byId(id)).length;
  $('#collectionSel').innerHTML = [
    `<option value="">Toute la bibliothèque</option>`,
    `<option value="fav" ${ui.collection === 'fav' ? 'selected' : ''}>★ Favoris (${(s.favorites || []).filter((id) => byId(id)).length})</option>`,
    ...cols.map((c) => `<option value="${esc(c.id)}" ${ui.collection === c.id ? 'selected' : ''}>${esc(c.name)} (${count(c)})</option>`),
  ].join('');
  const by = s.settings?.librarySort || 'name';
  $('#sortSel').innerHTML = Object.entries(SORTS)
    .map(([k, v]) => `<option value="${k}" ${by === k ? 'selected' : ''}>Tri : ${v}</option>`)
    .join('');
  const grid = s.settings?.libraryView === 'grid';
  const vt = $('#viewToggle');
  vt.textContent = grid ? '☰' : '▦';
  vt.title = grid ? 'Afficher en liste' : 'Afficher en grille';
}

function renderSidebar() {
  renderLibraryTools();
  const groups = libraryGroups(libraryEntries());
  let html = '';
  for (const [label, items] of groups) {
    html += `<div class="group-title">${label} (${items.length})</div>`;
    for (const e of items) {
      const isRunning = ui.state.running.includes(e.id);
      html += `
        <button class="lib-item ${e.installed ? '' : 'not-installed'} ${ui.selected === e.id && !(isGrid() && ui.libraryHome && ui.view === 'library') ? 'selected' : ''}" data-id="${esc(e.id)}">
          <span class="mini ${e.iconImage ? '' : 'mini-empty'}">${iconHtml(e)}</span>
          <span class="name">${esc(e.name)}</span>
          ${e.hasUpdate ? `<span class="upd-mark" title="${e.pending ? 'Mise à jour prête' : 'Mise à jour disponible'}">↑</span>` : ''}
          ${isRunning ? '<span class="dot" title="En cours"></span>' : ''}
        </button>`;
    }
  }
  const filtered = ui.search || ui.filter !== 'all' || ui.collection;
  $('#libraryList').innerHTML = html || (filtered
      ? `<div class="group-title">${ui.collection === 'fav' ? 'Aucun favori' : ui.collection ? 'Collection vide' : 'Aucun résultat'}</div>`
      : '<div class="group-title">Bibliothèque vide</div><button class="ghost" data-goto-store>→ Parcourir la Boutique</button>');
}

const isGrid = () => ui.state?.settings?.libraryView === 'grid';

// Vue grille : toute la bibliothèque en vignettes
function libTile(e) {
  const isRunning = ui.state.running.includes(e.id);
  const info = e.installed
    ? e.lastPlayed
      ? `${fmtTime(e.playtime)} · ${fmtDate(e.lastPlayed)}`
      : 'Jamais lancé'
    : 'Non installé';
  return `
    <button class="tile lib-card ${e.installed ? '' : 'not-installed'}" data-goto="${esc(e.id)}">
      <div class="cover" style="${visual(e)}">${e.banner ? '' : iconHtml(e, 'big')}
        ${e.favorite ? '<span class="fav-mark" title="Favori">★</span>' : ''}</div>
      <div class="body">
        <div class="title">${esc(e.name)}</div>
        <div class="foot"><span style="color:var(--muted)">${esc(info)}</span>
          ${isRunning ? '<span class="badge ok">En cours</span>' : e.hasUpdate ? '<span class="badge upd">Mise à jour</span>' : ''}</div>
      </div>
    </button>`;
}

function renderLibraryGrid() {
  const groups = libraryGroups(libraryEntries());
  const col = ui.collection === 'fav' ? '★ Favoris' : (ui.state.collections || []).find((c) => c.id === ui.collection)?.name;
  $('#content').innerHTML = `
    <div class="store">
      <div class="store-head"><div><h2>${esc(col || 'Bibliothèque')}</h2>
        <div class="sub">Triée par ${esc(SORTS[ui.state.settings?.librarySort || 'name'].toLowerCase())}</div></div></div>
      ${ui.collection ? '' : resumeSection()}
      ${
        groups.length
          ? groups.map(([label, items]) => `<div class="section-title">${label} (${items.length})</div><div class="grid">${items.map(libTile).join('')}</div>`).join('')
          : `<div class="empty" style="height:auto;padding:60px 0">${ui.collection ? 'Rien dans cette collection pour l\'instant : ajoute des logiciels depuis leur page (carte « Collections »).' : 'Ta bibliothèque est vide.'}${!ui.collection && isAndroid() ? '<button class="btn install" data-goto-store style="margin-top:18px">Parcourir la Boutique</button>' : ''}</div>`
      }
    </div>`;
}

// ---------------------------------------------------------------------------
// Page détail
// ---------------------------------------------------------------------------
function actionButton(e) {
  const p = ui.progress[e.id];
  if (p && p.phase === 'verify') {
    return `<div class="progress"><div class="bar"><div class="fill pulse" style="width:100%"></div></div><div class="txt">Vérification des fichiers…</div></div>`;
  }
  if (p && p.phase === 'queued') {
    return `<div class="progress"><div class="bar"><div class="fill" style="width:0"></div></div>
      <div class="txt">${p.background ? 'Mise à jour automatique en attente' : 'En attente'} (n° ${esc(p.position || '?')} dans la file de téléchargements)</div></div>
      <button class="btn cancel" data-act="cancel">${p.background ? 'Plus tard' : 'Retirer'}</button>`;
  }
  if (p && (p.phase === 'start' || p.phase === 'download' || p.phase === 'extract')) {
    const pct = p.total ? Math.round((p.received / p.total) * 100) : 0;
    let txt =
      p.phase === 'extract'
        ? 'Installation…'
        : p.retrying
        ? `Connexion perdue, reprise du téléchargement… (essai ${p.retrying})`
        : p.total
        ? `${fmtBytes(p.received)} / ${fmtBytes(p.total)} (${pct} %)`
        : p.phase === 'start'
        ? 'Préparation…'
        : `${fmtBytes(p.received)} téléchargés`;
    if (p.phase === 'download' && !p.retrying) {
      if (p.resumed) txt += ' · repris là où il s\'était arrêté';
      if (p.throttled) txt += ' · débit limité pendant que tu joues';
    }
    if (p.background) txt = 'Mise à jour automatique · ' + txt;
    return `
      <div class="progress">
        <div class="bar"><div class="fill" style="width:${p.phase === 'extract' ? 100 : pct}%"></div></div>
        <div class="txt">${txt}</div>
      </div>
      ${p.phase !== 'extract' ? `<button class="btn cancel" data-act="cancel">${p.background ? 'Plus tard' : 'Annuler'}</button>` : ''}`;
  }
  // Déjà lancé (par exemple réduit dans la zone de notification) : on peut le réafficher
  if (ui.state.running.includes(e.id)) return `<button class="btn running" data-act="launch" title="Le logiciel tourne déjà : clique pour réafficher sa fenêtre">Afficher</button>`;
  if (e.source === 'upcoming') {
    return e.wished
      ? `<button class="btn wish on" data-act="wish" title="Retirer de ta liste de souhaits">♥ Dans ta liste de souhaits</button>`
      : `<button class="btn wish" data-act="wish" title="Tu seras prévenu dès sa sortie">♡ Ajouter à ma liste de souhaits</button>`;
  }
  if (!e.installed && e.unavailable) return `<button class="btn install" disabled title="La version ${isAndroid() ? 'Android' : 'Mac'} n'est pas encore publiée">${notYetHere()}</button>`;
  if (!e.installed) return `<button class="btn install" data-act="install">Installer</button>`;
  if (e.hasUpdate) return `<button class="btn update" data-act="install" ${e.pending ? 'title="Déjà téléchargée : installation immédiate"' : ''}>Mettre à jour${e.isBeta ? ' (test)' : ''}</button>`;
  if (e.needsRepair) {
    return `<button class="btn update" data-act="install" title="Installé avec l'ancienne version du launcher : le fichier peut être abîmé">Réparer</button>`;
  }
  return `<button class="btn play" data-act="launch">${e.kind === 'game' ? 'Jouer' : 'Lancer'}</button>`;
}

// Carte « Maintenance » : réparer, revenir en arrière, journal
const JOURNAL_ICON = { error: '✗', warn: '⚠', info: '•' };
function fmtDateTime(iso) {
  return new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function maintenanceCard(e) {
  const entries = (ui.state.journal || {})[e.id] || [];
  // Android vérifie et répare lui-même les applications installées
  const managed = !isAndroid() && e.installed && (e.source === 'catalog' || e.source === 'shared');
  if (!managed && !entries.length) return '';
  const btns = [];
  if (managed) {
    btns.push(`<button data-act="repair" title="Vérifie les fichiers du logiciel et remplace ceux qui manquent ou sont abîmés. Tes données ne sont pas touchées.">🔧 Réparer</button>`);
    if (e.previous) {
      const until = new Date(Date.parse(e.previous.keptAt) + 7 * 86400000);
      btns.push(`<button data-act="rollback" title="Version gardée jusqu'au ${esc(fmtDate(until.toISOString()))}">↩ Revenir à la version ${esc(e.previous.version)}</button>`);
    }
    if (e.skippedVersion) btns.push(`<button data-act="install-skipped" title="Tu étais revenu en arrière depuis cette version">⬆ Réinstaller la version ${esc(e.skippedVersion)}</button>`);
  }
  const shown = ui.journalAll ? entries : entries.slice(0, 5);
  const list = entries.length
    ? `<ul class="journal">${shown
        .map(
          (j) => `<li class="j-${esc(j.level)}"><span class="j-ic">${JOURNAL_ICON[j.level] || '•'}</span>
            <span class="j-when">${esc(fmtDateTime(j.at))}${j.version ? ` · v${esc(j.version)}` : ''}</span>
            <span class="j-msg">${esc(j.message)}</span></li>`
        )
        .join('')}</ul>
       <div class="j-foot">
         ${entries.length > 5 ? `<button class="link" data-act="journal-more">${ui.journalAll ? 'Voir moins' : `Tout afficher (${entries.length})`}</button>` : ''}
         <button class="link" data-act="journal-copy">Copier</button>
         <button class="link" data-act="journal-clear">Effacer</button>
       </div>`
    : `<p style="color:var(--muted);margin:8px 0 0">Aucun incident enregistré.</p>`;
  return `<div class="card"><h3>Maintenance</h3>
    ${btns.length ? `<div class="games-list">${btns.join('')}</div>` : ''}
    <div class="j-title">Journal</div>${list}</div>`;
}

// ---------------------------------------------------------------------------
// Page boutique : galerie, vidéo, historique, configuration requise
// ---------------------------------------------------------------------------
const httpsUrl = (u) => typeof u === 'string' && /^https:\/\//.test(u);
const shotsOf = (e) =>
  (Array.isArray(e.screenshots) ? e.screenshots : [])
    .map((x) => (typeof x === 'string' ? { src: x, caption: '' } : x && { src: x.src, caption: x.caption || '' }))
    .filter((x) => x && httpsUrl(x.src));

function youtubeId(u) {
  const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(u || '');
  return m ? m[1] : null;
}

function galleryCard(e) {
  const shots = shotsOf(e);
  const video = httpsUrl(e.video) ? e.video : null;
  if (!shots.length && !video) return '';
  const yt = video && youtubeId(video);
  const player = !video
    ? ''
    : yt
    ? `<div class="video"><iframe src="https://www.youtube-nocookie.com/embed/${esc(yt)}?rel=0" title="Vidéo de ${esc(e.name)}" allow="encrypted-media; picture-in-picture; fullscreen"></iframe></div>`
    : `<div class="video"><video src="${esc(video)}" controls preload="metadata"></video></div>`;
  const thumbs = shots
    .map((x, i) => `<button class="shot" data-shot="${i}" title="${esc(x.caption)}"><img src="${esc(x.src)}" alt="${esc(x.caption)}" loading="lazy" /></button>`)
    .join('');
  return `<div class="card"><h3>Galerie</h3>${player}${thumbs ? `<div class="shots">${thumbs}</div>` : ''}</div>`;
}

function openLightbox(e, i) {
  const shots = shotsOf(e);
  if (!shots.length) return;
  const n = (i + shots.length) % shots.length;
  const lb = $('#lightbox');
  lb.dataset.index = n;
  lb.innerHTML = `
    <button class="lb-close" data-lb="close" title="Fermer (Échap)">✕</button>
    ${shots.length > 1 ? '<button class="lb-nav prev" data-lb="prev" title="Précédente">‹</button><button class="lb-nav next" data-lb="next" title="Suivante">›</button>' : ''}
    <figure><img src="${esc(shots[n].src)}" alt="" />${shots[n].caption ? `<figcaption>${esc(shots[n].caption)}</figcaption>` : ''}
      <div class="lb-count">${n + 1} / ${shots.length}</div></figure>`;
  lb.classList.remove('hidden-bar');
}
const closeLightbox = () => $('#lightbox').classList.add('hidden-bar');

// Notes de version mises en forme (Markdown léger + captures : sdk/ednid-whatsnew.js)
const WN = window.EdnidWhatsNew || null;
const md = (t) => (WN ? `<div class="ewn-md">${WN.markdown(t)}</div>` : `<p>${esc(t)}</p>`);
const notesHtml = (rel) => (WN ? WN.releaseHtml(rel) : rel && rel.changelog ? `<p>${esc(rel.changelog)}</p>` : '');
if (WN) WN.injectCss();

// Logiciel mis à jour par le launcher : « Mise à jour installée » + ses notes, jusqu'à « Vu »
function updateNotesCard(e) {
  const inst = e.installed && e.source === 'catalog' ? ui.state.installed[e.id] : null;
  if (!inst || !inst.notesUnseen || !WN) return '';
  const entry = ui.catalog.find((a) => a.id === e.id);
  const rels = WN.notesBetween(entry, inst.notesFrom || null, inst.version);
  return `<div class="card notes-card">
      <div class="notes-head"><span class="notes-ic">✨</span><div style="flex:1"><h3 style="margin:0">Mise à jour installée</h3>
        <div class="muted small">${inst.notesFrom ? `${esc(inst.notesFrom)} → ` : ''}<b>${esc(inst.version)}</b>${inst.updatedAt ? ` · ${esc(fmtRelease(inst.updatedAt))}` : ''}</div></div>
        <button class="mini-btn" data-act="notes-seen">OK, vu</button></div>
      ${
        rels.length
          ? rels.map((r) => `${rels.length > 1 ? `<div class="notes-ver">Version ${esc(r.version)}</div>` : ''}${notesHtml(r)}`).join('')
          : '<p class="muted">Pas de notes pour cette version.</p>'
      }
    </div>`;
}

// Ednid Factory vient d'être mis à jour : bandeau « Mise à jour installée » au premier lancement
function showLauncherNotes() {
  const u = ui.state && ui.state.launcherUpdated;
  if (!u || !WN || showLauncherNotes.done) return;
  showLauncherNotes.done = true;
  const releases = (ui.news || [])
    .filter((n) => n.app === 'launcher' && n.version && cmpVersion(n.version, u.to) <= 0 && cmpVersion(n.version, u.from) > 0)
    .sort((a, b) => cmpVersion(b.version, a.version))
    .slice(0, 5)
    .map((n) => ({ version: n.version, date: n.date, changelog: n.text, media: n.media || [] }));
  api.notesSeen && api.notesSeen('launcher');
  if (!releases.length) return toast(`Ednid Factory a été mis à jour (version ${u.to}).`);
  WN.banner({
    appName: 'Ednid Factory',
    version: u.to,
    onOpen: () => WN.openNotes({ appName: 'Ednid Factory', releases }),
  });
}

function historyCard(e) {
  if (e.source !== 'catalog') return e.changelog ? `<div class="card"><h3>Nouveautés</h3>${md(e.changelog)}</div>` : '';
  const rows = [];
  const seen = new Set();
  const add = (version, date, text, tag, media) => {
    if (!version || seen.has(version)) return;
    seen.add(version);
    rows.push({ version, date, text, tag, media: media || [] });
  };
  const cat = ui.catalog.find((a) => a.id === e.id);
  if (e.betaAvailable) add(e.beta.version, e.beta.date, e.beta.changelog, 'test', e.beta.media);
  add(e.stableVersion, e.date, e.stableChangelog ?? cat?.changelog, null, cat?.media);
  for (const h of Array.isArray(e.history) ? e.history : []) if (h && h.version) add(h.version, h.date, h.changelog, null, h.media);
  rows.sort((a, b) => cmpVersion(b.version, a.version));
  if (!rows.some((r) => r.text || r.media.length)) return '';
  const shown = ui.historyAll ? rows : rows.slice(0, 3);
  return `<div class="card"><h3>Historique des versions</h3>
    <ul class="history">${shown
      .map(
        (r) => `<li class="${r.version === e.installedVersion ? 'current' : ''}">
          <div class="h-head"><b>${esc(r.version)}</b>${r.tag ? '<span class="badge beta">Test</span>' : ''}
            ${r.version === e.installedVersion ? '<span class="badge ok">Installée</span>' : ''}
            <span class="h-date">${r.date ? esc(fmtRelease(r.date)) : ''}</span></div>
          ${r.text || r.media.length ? notesHtml({ changelog: r.text, media: r.media }) : ''}</li>`
      )
      .join('')}</ul>
    ${rows.length > 3 ? `<button class="link" data-act="history-more">${ui.historyAll ? 'Voir moins' : `Toutes les versions (${rows.length})`}</button>` : ''}
  </div>`;
}

const REQ_LABELS = { os: 'Système', cpu: 'Processeur', ram: 'Mémoire', gpu: 'Carte graphique', storage: 'Stockage', network: 'Réseau', other: 'Autre' };
function requirementsCard(e) {
  const r = e.requirements;
  let rows = [];
  if (typeof r === 'string' && r.trim()) rows = [['', r]];
  else if (Array.isArray(r)) rows = r.filter((x) => typeof x === 'string' && x.trim()).map((x) => ['', x]);
  else if (r && typeof r === 'object') rows = Object.entries(r).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [REQ_LABELS[k] || k, v]);
  if (e.diskSpace) rows.push(['Espace disque', e.diskSpace]);
  if (!rows.length) return '';
  return `<div class="card"><h3>Configuration requise</h3>${rows
    .map(([k, v]) => (k ? `<div class="meta-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>` : `<div class="meta-row"><span>${esc(v)}</span></div>`))
    .join('')}</div>`;
}

// Carte « Mises à jour » : automatiques ou non, versions de test
function updatesCard(e) {
  if (e.source !== 'catalog' || isAndroid()) return '';
  const general = ui.state.settings?.autoUpdate !== false ? 'activées' : 'désactivées';
  const sel = e.autoPref === true ? 'on' : e.autoPref === false ? 'off' : '';
  const stable = ui.catalog.find((a) => a.id === e.id);
  return `<div class="card"><h3>Mises à jour</h3>
    ${
      e.installed
        ? `<label class="field">Mises à jour automatiques
            <select data-pref="autoUpdate">
              <option value="" ${sel === '' ? 'selected' : ''}>Réglage général (${general})</option>
              <option value="on" ${sel === 'on' ? 'selected' : ''}>Toujours pour ${esc(e.name)}</option>
              <option value="off" ${sel === 'off' ? 'selected' : ''}>Jamais pour ${esc(e.name)}</option>
            </select></label>`
        : ''
    }
    <label class="toggle" style="margin-top:12px">
      <input type="checkbox" data-pref="beta" ${e.betaOn ? 'checked' : ''} />
      <span>Recevoir les versions de test</span>
    </label>
    <p class="muted small">${
      e.betaAvailable
        ? `Version de test disponible : <b>${esc(e.beta.version)}</b>. Elle peut contenir des bugs.`
        : 'Aucune version de test pour l\'instant : tu restes sur la version normale.'
    }</p>
    ${
      e.installedBeta && !e.betaOn && stable && cmpVersion(stable.version, e.installedVersion) < 0
        ? `<div class="games-list" style="margin-top:10px"><button data-act="install-stable">⬇ Revenir à la version normale ${esc(stable.version)}</button></div>`
        : ''
    }
  </div>`;
}

// Carte « Lancement » : options, fichier à ouvrir, raccourci bureau, démarrage de Windows
function launchCard(e) {
  if (!e.installed || isAndroid()) return '';
  const win = ui.state.platform === 'win32';
  const boot = win || isMac();
  return `<div class="card"><h3>Lancement</h3>
    <form data-sform="launch-${esc(e.id)}" class="launch-form">
      <label class="field" for="launchArgs">Options de lancement</label>
      <div class="row"><input class="input" id="launchArgs" name="args" value="${esc(e.launchArgs)}" spellcheck="false"
          placeholder='ex. --projet "${isMac() ? '/Users/moi/mon-jeu' : 'C:\\Projets\\mon-jeu'}"' />
        <button class="mini-btn" type="button" data-act="args-file" title="Ajouter le chemin d'un fichier">📄 Fichier…</button></div>
      <p class="muted small">Ajoutées à chaque lancement, depuis le launcher ou le raccourci. Entrée pour enregistrer.</p>
    </form>
    <div class="games-list" style="margin-top:12px">
      <button data-act="launch-file">📂 Lancer en ouvrant un fichier…</button>
      ${
        win
          ? e.hasShortcut
            ? `<button data-act="shortcut-off" title="Supprime le raccourci du bureau">✓ Raccourci sur le bureau · le retirer</button>`
            : `<button data-act="shortcut-on">🖥️ Créer un raccourci sur le bureau</button>`
          : ''
      }
    </div>
    ${
      e.cloudSaves
        ? `<div class="cloud-line">☁ ${
            !ui.state.settings?.cloudSaves
              ? 'Sauvegardes en ligne désactivées (Paramètres).'
              : ui.state.cloudConnected
              ? 'Sauvegardes en ligne : récupérées avant chaque partie, envoyées après. <button class="link" data-act="cloud-sync">Synchroniser maintenant</button>'
              : 'Connecte-toi à ton compte Ednid Factory pour retrouver tes sauvegardes sur un autre PC.'
          }</div>`
        : ''
    }
    <label class="toggle" style="margin-top:12px">
      <input type="checkbox" data-pref="startup" ${e.startup ? 'checked' : ''} ${boot ? '' : 'disabled'} />
      <span>Lancer ${esc(e.name)} ${atBoot()}</span>
    </label>
  </div>`;
}

// Carte « Collections » : favori et collections perso
function collectionsCard(e) {
  if (!e.installed) return '';
  const cols = ui.state.collections || [];
  return `<div class="card"><h3>Collections</h3>
    ${cols
      .map(
        (c) => `<div class="col-row"><label class="toggle"><input type="checkbox" data-col="${esc(c.id)}" ${c.items.includes(e.id) ? 'checked' : ''} />
          <span>${esc(c.name)}</span></label>
          <button class="link" data-col-del="${esc(c.id)}" title="Supprimer la collection « ${esc(c.name)} » (les logiciels restent installés)">Supprimer</button></div>`
      )
      .join('')}
    ${cols.length ? '' : '<p class="muted small" style="margin:0 0 8px">Range tes logiciels et jeux dans tes propres collections, par exemple « Jeux Fire Emblem » ou « Outils ».</p>'}
    <form data-sform="col-${esc(e.id)}" class="row new-col" style="margin-top:8px">
      <input class="input" name="colname" maxlength="60" placeholder="Nouvelle collection…" />
      <button class="mini-btn" type="submit">Ajouter</button>
    </form>
  </div>`;
}

// Carte « Partager » (jeux exportés par tes éditeurs) : lien pour un ami, Atelier
function shareCard(e) {
  if (e.source !== 'exported') return '';
  const gh = ui.state.github || {};
  const pub = (ui.state.published || {})[e.id];
  const p = ui.share[e.id];
  const current = pub && pub.version === (e.version || '1.0.0');
  let body;
  if (p && !['done', 'error'].includes(p.step)) {
    const pct = p.total ? Math.round((p.sent / p.total) * 100) : 0;
    const txt = { zip: 'Préparation du zip…', release: 'Création de la Release sur GitHub…', upload: `Envoi sur GitHub… ${fmtBytes(p.sent)} / ${fmtBytes(p.total)} (${pct} %)`, atelier: "Publication dans l'Atelier…" }[p.step] || 'Envoi…';
    body = `<div class="progress"><div class="bar"><div class="fill ${p.step === 'upload' ? '' : 'pulse'}" style="width:${p.step === 'upload' ? pct : 100}%"></div></div><div class="txt">${esc(txt)}</div></div>`;
  } else if (!gh.configured) {
    body = `<p class="muted">Le partage n'est pas encore activé dans cette version d'Ednid Factory.</p>`;
  } else if (!gh.login) {
    body = `<p class="muted small" style="margin:0 0 10px">Le jeu est mis en ligne sur <b>ton</b> compte GitHub (gratuit), puis tu reçois un lien à envoyer. Ton ami clique dessus : le jeu apparaît dans sa bibliothèque Ednid Factory, prêt à installer.</p>
      <div class="games-list"><button data-act="github-connect">🔑 Connecter mon compte GitHub</button></div>`;
  } else {
    const link = current ? `<div class="row share-link"><input class="input" readonly value="${esc(pub.link)}" />
        <button class="mini-btn ok" data-act="copy-share">Copier</button></div>
        <p class="muted small">Lien de la version ${esc(pub.version)} · colle-le à un ami (Midcord, Discord…).</p>` : '';
    const atelier = pub && pub.atelierId
      ? `<button data-act="atelier-open" data-id="${esc(pub.atelierId)}">🏪 Voir dans l'Atelier</button>
         ${current && pub.atelierVersion !== pub.version ? `<button data-act="atelier-publish">⬆ Mettre à jour dans l'Atelier (${esc(pub.version)})</button>` : ''}`
      : `<button data-act="atelier-publish" class="${e.atelierRequest ? 'hl' : ''}">🏪 Publier dans l'Atelier${e.atelierRequest ? ' (proposé par l\'éditeur)' : ''}</button>`;
    body = `${link}
      <div class="games-list" style="margin-top:${current ? 10 : 0}px">
        ${current ? '' : `<button data-act="share">🔗 ${pub ? `Créer le lien de la version ${esc(e.version || '1.0.0')}` : 'Envoyer à un ami (créer le lien)'}</button>`}
        ${atelier}
      </div>
      <p class="muted small">GitHub : @${esc(gh.login)} · <button class="link" data-act="github-disconnect">se déconnecter</button></p>`;
  }
  return `<div class="card"><h3>Partager</h3>${body}${p && p.step === 'error' ? `<p class="form-error">${esc(p.message)}</p>` : ''}</div>`;
}

// Bandeau d'un jeu reçu par lien ou installé depuis l'Atelier
function sharedBox(e) {
  if (e.source !== 'shared') return '';
  return `<div class="shared-box">${
    e.origin === 'atelier'
      ? `🏪 ${e.kind === 'software' ? 'Logiciel' : 'Jeu'} de l'Atelier${creatorOf(e) ? ` · par <b>${esc(creatorOf(e))}</b>` : ''} · <button class="link" data-act="atelier-open" data-id="${esc(e.atelierId || '')}">voir sa page</button>`
      : `🔗 Partagé par lien${creatorOf(e) ? ` · par <b>${esc(creatorOf(e))}</b>` : ''}`
  } · N'installe que si tu fais confiance à la personne qui l'a créé.</div>`;
}

// Carte « Succès » : tous les succès du logiciel ou du jeu, obtenus ou non, en trophées
function achievementsCard(e) {
  const list = e.trophies || [];
  if (!list.length) return '';
  const order = { platine: 0, or: 1, argent: 2, bronze: 3 };
  const tiers = {};
  for (const a of list) if (a.at) tiers[a.tier] = (tiers[a.tier] || 0) + 1;
  const rows = [...list]
    .sort((a, b) => (b.at ? 1 : 0) - (a.at ? 1 : 0) || (a.at && b.at ? String(b.at).localeCompare(String(a.at)) : 0) || order[b.tier] - order[a.tier])
    .map((a) => {
      const tier = Trophees.TIERS[a.tier] || Trophees.TIERS.bronze;
      if (!a.at && a.hidden)
        return `<li class="locked"><span class="ach-ic">${Trophees.icon(a.tier, { locked: true, size: 32 })}</span><div><b>Succès secret</b><span>Continue à jouer pour le découvrir.</span></div></li>`;
      const prog = !a.at && a.progress
        ? `<div class="ach-prog"><div class="bar"><div class="fill" style="width:${Math.min(100, Math.round((a.progress.cur / a.progress.goal) * 100))}%"></div></div><em>${esc(a.progress.text)}</em></div>`
        : '';
      return `<li class="${a.at ? 'got' : 'locked'} tier-${esc(a.tier)}" title="Trophée ${esc(tier.label.toLowerCase())}"><span class="ach-ic">${Trophees.icon(a.tier, { locked: !a.at, size: 32 })}</span><div><b>${esc(a.name)}</b>
        <span>${esc(a.desc || '')}${a.at ? ` · obtenu le ${esc(fmtDate(a.at))}` : ''}</span>${prog}</div></li>`;
    });
  const n = Trophees.count(list);
  const pct = Math.round((n.unlocked / n.total) * 100);
  const chips = ['platine', 'or', 'argent', 'bronze']
    .map((t) => `<span class="tier-chip" title="${esc(Trophees.TIERS[t].label)}">${Trophees.icon(t, { size: 16 })}${tiers[t] || 0}/${list.filter((a) => a.tier === t).length}</span>`)
    .join('');
  return `<div class="card"><div class="ach-head"><h3>Succès · ${n.unlocked} / ${n.total}</h3><div class="tier-chips">${chips}</div></div>
    <div class="progress" style="margin-bottom:12px"><div class="bar"><div class="fill" style="width:${pct}%"></div></div></div>
    ${e.installed || n.unlocked ? '' : `<p class="muted small">Installe ${esc(e.name)} pour commencer à les débloquer.</p>`}
    <ul class="achievements">${rows.join('')}</ul></div>`;
}

function renderDetail(e) {
  const kindLabel = e.kind === 'game' ? 'Jeu' : 'Logiciel';
  const madeWith = e.madeWith
    ? `<div class="made-with">Créé avec ${esc(softwareName(e.madeWith))}</div>`
    : '';
  const creator = creatorOf(e);
  const byLine = creator
    ? `<div class="made-with by-line">par ${
        creatorIsGithub(e)
          ? `<button class="link" data-link="https://github.com/${esc(creator)}" title="Voir son profil GitHub"><b>${esc(creator)}</b></button>`
          : `<b>${esc(creator)}</b>`
      }</div>`
    : '';

  // Pour un logiciel : les jeux qu'il a servi à créer
  let createdGames = '';
  if (e.kind === 'software') {
    const games = allEntries().filter((g) => g.kind === 'game' && g.madeWith === e.id);
    createdGames = `
      <div class="card">
        <h3>Jeux créés avec ${esc(e.name)}</h3>
        ${
          games.length
            ? `<div class="games-list">${games.map((g) => `<button data-goto="${esc(g.id)}">${esc(g.name)}</button>`).join('')}</div>`
            : `<p style="color:var(--muted)">Aucun pour l'instant. Exporte un jeu depuis ${esc(e.name)} dans ton dossier de jeux et il apparaîtra ici.</p>`
        }
      </div>`;
  }

  const metas = [
    ['Type', kindLabel],
    e.installedVersion || e.version ? ['Version', e.installedVersion ? `${e.installedVersion}${e.hasUpdate ? ` → ${e.version}` : ''}` : e.version + (e.isBeta ? ' (test)' : '')] : null,
    e.source === 'catalog' && (e.releaseDate || e.date) ? ['Mise à jour', fmtRelease(e.releaseDate || e.date)] : null,
    e.source === 'upcoming' ? ['Sortie prévue', expectedText(e)] : null,
    creator ? ['Créateur', creator] : null,
    e.author && e.author !== creator ? ['Auteur', e.author] : null,
    e.size ? ['Téléchargement', e.size] : null,
    e.hasUpdate && e.patch && e.patch.size && e.patch.from === e.installedVersion ? ['Taille de la mise à jour', `${e.patch.size} (seulement les fichiers modifiés)`] : null,
    e.diskSpace && !e.installed ? ['Espace nécessaire', e.diskSpace] : null,
    e.installed && e.installedSize ? ['Espace utilisé', fmtBytes(e.installedSize)] : null,
    ['Source', { catalog: 'Catalogue Ednid Factory', upcoming: 'Bientôt dans le catalogue', exported: 'Jeu exporté', custom: 'Ajout manuel', shared: 'Partagé' }[e.source]],
  ].filter(Boolean);

  const p = ui.progress[e.id];
  const b = ui.blocked[e.id];
  const errorLine = b
    ? `<div class="blocked-box">
         <span>⚠ <b>${esc(b.names.join(', '))}</b> est encore ouvert${isMac() ? '' : " (peut-être réduit dans la zone de notification, près de l'horloge)"}.
         Il faut le fermer pour ${{ uninstall: 'le désinstaller', repair: 'le réparer', rollback: 'revenir à la version précédente' }[b.action] || 'le mettre à jour'}.</span>
         <button class="mini-btn ok" data-act="force-${b.action}">Fermer et continuer</button>
         <button class="mini-btn" data-act="unblock">Annuler</button>
       </div>`
    : p?.phase === 'error'
    ? `<div style="color:var(--danger);padding:10px 36px 0">⚠ ${esc(p.message)}</div>`
    : '';

  const extraBtns = [];
  if (e.installed) {
    extraBtns.push(`<button class="icon-btn fav-btn ${e.favorite ? 'on' : ''}" data-act="favorite" title="${e.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${e.favorite ? '★' : '☆'}</button>`);
  }
  if (!isAndroid() && e.installed && ['catalog', 'exported', 'shared'].includes(e.source)) extraBtns.push(`<button class="icon-btn" data-act="folder">📁 Dossier</button>`);
  if (e.installed && (e.source === 'catalog' || e.source === 'shared')) extraBtns.push(`<button class="icon-btn danger" data-act="uninstall">Désinstaller</button>`);
  if (e.source === 'shared') extraBtns.push(`<button class="icon-btn" data-act="copy-share">🔗 Lien</button>`);
  if (e.source === 'shared' && !e.installed) extraBtns.push(`<button class="icon-btn danger" data-act="remove-shared">Retirer</button>`);
  if (e.source === 'custom') extraBtns.push(`<button class="icon-btn danger" data-act="remove">Retirer de la bibliothèque</button>`);
  if (hasSocial() && Social.signedIn && (e.installed || e.source === 'catalog')) {
    extraBtns.splice(e.installed ? 1 : 0, 0, `<button class="icon-btn" data-act="share-friend" title="Envoyer à un ami">↗ Partager</button>`);
  }

  setContentKeepingInputs(`
    <section class="hero" style="${visual(e)}">
      ${ui.view === 'library' && isGrid() ? '<button class="hero-back" data-act="lib-home">← Bibliothèque</button>' : ''}
      ${e.iconImage ? `<div class="hero-icon">${iconHtml(e)}</div>` : ''}
      <div>
        <h1>${esc(e.name)}</h1>
        ${e.tagline ? `<div class="tagline">${esc(e.tagline)}</div>` : ''}
        ${byLine}
        ${madeWith}
      </div>
    </section>
    <div class="action-bar">
      ${actionButton(e)}
      ${
        e.installed
          ? `<div class="stat"><span class="label">Temps d'utilisation</span><span class="value">${fmtTime(e.playtime)}</span></div>
             <div class="stat"><span class="label">Dernière session</span><span class="value">${fmtDate(e.lastPlayed)}</span></div>`
          : ''
      }
      <div class="extra-btns">${extraBtns.join('')}</div>
    </div>
    ${errorLine}
    ${e.installed && ui.state.resume && ui.state.resume[e.id] ? `<div class="resume-row single">${resumeCard({ id: e.id, ...ui.state.resume[e.id], entry: e })}</div>` : ''}
    ${sharedBox(e)}
    ${
      e.source === 'upcoming'
        ? `<div class="upcoming-box">⏳ <b>Bientôt disponible</b>${e.expected ? ` · sortie prévue ${esc(expectedText(e))}` : ''}.
            ${e.wished ? 'Tu seras prévenu dès sa sortie.' : 'Ajoute-le à ta liste de souhaits pour être prévenu dès sa sortie.'}</div>`
        : ''
    }
    ${
      e.pending && !p
        ? `<div class="pending-box">✓ La version <b>${esc(e.pending.version)}</b> est téléchargée : elle s'installera à la fermeture de ${esc(e.name)}.</div>`
        : ''
    }
    <div class="details">
      <div style="display:flex;flex-direction:column;gap:24px">
        ${updateNotesCard(e)}
        ${galleryCard(e)}
        ${achievementsCard(e)}
        <div class="card"><h3>À propos</h3><p>${esc(e.description || 'Pas de description.')}</p></div>
        ${hasReviews() ? Reviews.card(e) : ''}
        ${historyCard(e)}
      </div>
      <div style="display:flex;flex-direction:column;gap:24px">
        <div class="card"><h3>Infos</h3>${metas.map(([k, v]) => `<div class="meta-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('')}</div>
        ${requirementsCard(e)}
        ${shareCard(e)}
        ${launchCard(e)}
        ${updatesCard(e)}
        ${collectionsCard(e)}
        ${createdGames}
        ${maintenanceCard(e)}
        ${
          e.installed
            ? `<div class="card"><h3>Personnaliser</h3>
                <div class="games-list">
                  <button data-act="pick-banner">🖼️ Changer l'image de fond</button>
                  <button data-act="pick-icon">🔷 Changer l'icône</button>
                  <button data-act="reset-media">↺ Recréer depuis le logiciel</button>
                </div></div>`
            : ''
        }
      </div>
    </div>`);
}

function renderLibrary() {
  if (isGrid() && ui.libraryHome) return renderLibraryGrid();
  const entries = allEntries();
  const showAll = ui.state.settings?.showUninstalled;
  if (!ui.selected || !byId(ui.selected)) {
    ui.selected = entries.find((e) => e.installed)?.id || (showAll ? entries[0]?.id : null);
  }
  const e = ui.selected ? byId(ui.selected) : null;
  if (!e) {
    $('#content').innerHTML = `<div class="empty"><div>Ta bibliothèque est vide.<br>Va dans la Boutique pour installer tes logiciels.<br><br>
      <button class="btn install" data-goto-store>Parcourir la Boutique</button></div></div>`;
    return;
  }
  renderDetail(e);
}

// ---------------------------------------------------------------------------
// Boutique
// ---------------------------------------------------------------------------
function tile(e) {
  const badge =
    e.source === 'upcoming'
      ? `<span class="badge soon">${e.wished ? '♥ ' : ''}Bientôt</span>`
      : e.hasUpdate
      ? '<span class="badge upd">Mise à jour</span>'
      : e.installed
      ? '<span class="badge ok">Installé</span>'
      : `<span class="badge">${esc(e.unavailable ? notYetHere() : e.size || 'Gratuit')}</span>`;
  const left = e.source === 'upcoming' ? esc(expectedText(e)) : `v${esc(e.version || '?')}`;
  const shot = !e.banner && shotsOf(e)[0];
  return `
    <button class="tile ${e.source === 'upcoming' ? 'upcoming' : ''}" data-goto="${esc(e.id)}">
      <div class="cover" style="${shot ? `background-image:url('${esc(shot.src)}')` : visual(e)}">${e.banner || shot ? '' : iconHtml(e, 'big')}</div>
      <div class="body">
        <div class="title">${esc(e.name)}</div>
        <div class="tl">${esc(e.tagline || (e.madeWith ? 'Créé avec ' + softwareName(e.madeWith) : ''))}</div>
        ${e.source === 'catalog' && hasReviews() ? Reviews.tileBadge(e.id) : ''}
        <div class="foot"><span style="color:var(--muted)">${left}</span>${badge}</div>
      </div>
    </button>`;
}

// Date de sortie prévue : « 2027-03-01 » → « 1 mars 2027 », « 2027-03 » → « mars 2027 », sinon le texte tel quel
function expectedText(e) {
  const x = e.expected;
  if (typeof x !== 'string' || !x.trim()) return 'date à venir';
  if (/^\d{4}-\d{2}-\d{2}$/.test(x)) return new Date(x + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  if (/^\d{4}-\d{2}$/.test(x)) return new Date(x + '-15T12:00:00').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  return x.trim();
}
const hasReviews = () => typeof window.Reviews !== 'undefined' && hasSocial();

// ---------------------------------------------------------------------------
// Onglet Actualités : versions du launcher, nouveautés et mises à jour de la Boutique, annonces
// Sources : catalog.json (chaque version et son heure de sortie) et news.json (titres, annonces, launcher)
// ---------------------------------------------------------------------------
const NEWS_KINDS = {
  launcher: ['Ednid Factory', 'launcher'],
  update: ['Mise à jour', 'upd'],
  new: ['Nouveau dans la Boutique', 'ok'],
  announce: ['Annonce', ''],
  beta: ['Version de test', 'beta'],
};
const NEWS_FILTERS = { all: 'Tout', store: 'Boutique', launcher: 'Ednid Factory', announce: 'Annonces' };
const dateKey = (iso) => (hasTime(iso) ? iso : `${iso}T12:00:00Z`);
let feedCache = { key: '', list: [] };

function newsFeed() {
  const key = `${ui.catalogAt}|${ui.news.length}|${ui.news[0]?.date || ''}`;
  if (feedCache.key === key) return feedCache.list;
  const list = [];
  const byApp = new Map(); // id → entrées de versions (pour y rattacher les actualités)
  for (const a of ui.catalog) {
    const versions = [{ version: a.version, date: a.date, changelog: a.changelog }, ...(Array.isArray(a.history) ? a.history : [])]
      .filter((v) => v && v.version && v.date && !Number.isNaN(Date.parse(v.date)));
    versions.sort((x, y) => cmpVersion(x.version, y.version));
    const rows = versions.map((v, i) => ({
      kind: i === 0 ? 'new' : 'update',
      appId: a.id,
      name: a.name,
      version: v.version,
      date: v.date,
      title: i === 0 ? `${a.name} arrive dans la Boutique` : `${a.name} ${v.version}`,
      text: '',
      details: v.changelog || '',
    }));
    byApp.set(a.id, rows);
    list.push(...rows);
  }
  for (const n of ui.news) {
    if (n.app === 'launcher') {
      list.push({ kind: 'launcher', version: n.version, date: n.date, title: n.title, text: n.text, details: '', link: n.link, media: n.media });
      continue;
    }
    const rows = n.app && byApp.get(n.app);
    // Actualité d'une version du catalogue : elle lui donne son titre et son texte
    const row = rows && (n.version ? rows.find((r) => r.version === n.version) : rows.filter((r) => r.date.slice(0, 10) === n.date.slice(0, 10)).pop());
    if (row && !row.merged) {
      row.merged = true;
      row.title = n.title;
      row.text = n.text;
      row.media = n.media;
      if (row.details === n.text) row.details = '';
      if (n.link) row.link = n.link;
      continue;
    }
    list.push({ kind: NEWS_KINDS[n.type] && n.type !== 'update' ? n.type : n.app ? 'update' : 'announce', appId: n.app && ui.catalog.some((a) => a.id === n.app) ? n.app : null, version: n.version, date: n.date, title: n.title, text: n.text, details: '', link: n.link, media: n.media });
  }
  list.sort((x, y) => Date.parse(dateKey(y.date)) - Date.parse(dateKey(x.date)));
  feedCache = { key, list };
  return list;
}
const latestNewsDate = () => newsFeed()[0]?.date || null;
const unreadNews = () => {
  const seen = ui.state?.settings?.newsSeenAt;
  const last = latestNewsDate();
  return !!last && (!seen || Date.parse(dateKey(last)) > Date.parse(dateKey(seen)));
};
function dayTitle(iso) {
  const d = new Date(dateKey(iso));
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
  if (d.toDateString() === y.toDateString()) return 'Hier';
  const t = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  return t[0].toUpperCase() + t.slice(1);
}

function newsItemHtml(n, since) {
  const [label, cls] = NEWS_KINDS[n.kind] || NEWS_KINDS.announce;
  const fresh = since && Date.parse(dateKey(n.date)) > Date.parse(dateKey(since));
  const e = n.appId ? byId(n.appId) : null;
  const icon = n.kind === 'launcher' ? '<img class="news-ic" src="../build/icon.png" alt="" />' : e ? `<span class="news-ic" style="background:${esc(e.color || 'var(--panel-2)')}">${iconHtml(e) || esc((e.name || '?')[0])}</span>` : '<span class="news-ic">📣</span>';
  const mine = n.kind === 'launcher' && n.version === ui.state.appVersion;
  const installedHere = e && e.installedVersion === n.version;
  const open = ui.newsOpen === `${n.appId || n.kind}@${n.version}@${n.date}`;
  const actions = [];
  if (e) {
    const act = e.unavailable ? 'Voir' : !e.installed ? 'Installer' : e.hasUpdate && n.version === e.version ? 'Mettre à jour' : 'Voir';
    actions.push(`<button class="mini-btn ${act === 'Voir' ? '' : 'ok'}" data-goto="${esc(e.id)}">${act} ${act === 'Voir' ? esc(e.name) : ''}</button>`);
  }
  if (n.details) actions.push(`<button class="link" data-act="news-details" data-key="${esc(`${n.appId || n.kind}@${n.version}@${n.date}`)}">${open ? 'Masquer les détails' : 'Détails'}</button>`);
  if (n.link) actions.push(`<button class="mini-btn" data-link="${esc(n.link)}">En savoir plus ↗</button>`);
  return `<article class="news-item ${fresh ? 'fresh' : ''}">
    ${icon}
    <div class="news-body">
      <div class="news-head"><span class="badge ${cls}">${esc(label)}</span>
        ${n.version ? `<span class="news-ver">v${esc(n.version)}</span>` : ''}
        ${mine ? '<span class="badge ok">Ta version</span>' : installedHere ? '<span class="badge ok">Installée</span>' : ''}
        ${fresh ? '<span class="badge new">Nouveau</span>' : ''}
        <span class="news-time" title="${esc(fmtRelease(n.date))}">${hasTime(n.date) ? esc(fmtHM(n.date)) : ''}</span></div>
      <div class="news-title">${esc(n.title)}</div>
      ${n.text || (n.media && n.media.length) ? notesHtml({ changelog: n.text, media: n.media }) : ''}
      ${open && n.details ? `<div class="news-details">${md(n.details)}</div>` : ''}
      ${actions.length ? `<div class="news-actions">${actions.join('')}</div>` : ''}
    </div>
  </article>`;
}

function renderNews() {
  const f = ui.newsFilter || 'all';
  const all = newsFeed();
  const list = all.filter((n) => f === 'all' || (f === 'launcher' ? n.kind === 'launcher' : f === 'announce' ? n.kind === 'announce' : ['update', 'new', 'beta'].includes(n.kind)));
  const shown = list.slice(0, ui.newsLimit || 40);
  let lastDay = '';
  const rows = shown
    .map((n) => {
      const d = dayTitle(n.date);
      const head = d !== lastDay ? `<div class="news-day">${esc(d)}</div>` : '';
      lastDay = d;
      return head + newsItemHtml(n, ui.newsSince);
    })
    .join('');
  $('#content').innerHTML = `
    <div class="store news-page">
      <div class="store-head"><div><h2>Actualités</h2>
        <div class="sub">Les nouvelles versions d'Ednid Factory, les logiciels qui arrivent et se mettent à jour dans la Boutique, et les annonces.</div></div>
        <div class="store-tools"><button class="mini-btn" data-act="refresh-catalog" ${ui.catalogLoading ? 'disabled' : ''}>${ui.catalogLoading ? '↻ Actualisation…' : '↻ Actualiser'}</button></div></div>
      <div class="filters news-filters">${Object.entries(NEWS_FILTERS)
        .map(([id, label]) => `<button class="chip ${f === id ? 'active' : ''}" data-act="news-filter" data-f="${id}">${label}</button>`)
        .join('')}</div>
      <div class="news">${rows || '<p class="muted">Rien pour l\'instant.</p>'}</div>
      ${list.length > shown.length ? `<button class="link" data-act="news-more" style="margin-top:14px">Voir les plus anciennes (${list.length - shown.length})</button>` : ''}
    </div>`;
}

// En ouvrant les Actualités : on garde le repère « Nouveau » pour cette visite, puis on marque tout comme lu
async function markNewsSeen() {
  ui.newsSince = ui.state.settings?.newsSeenAt || null;
  const latest = latestNewsDate();
  if (latest && unreadNews()) ui.state.settings = await api.setSetting('newsSeenAt', latest);
  renderBadges();
}

function renderStore() {
  const all = allEntries();
  const entries = all.filter((e) => e.source === 'catalog');
  const soft = entries.filter((e) => e.kind === 'software');
  const games = entries.filter((e) => e.kind === 'game');
  const updates = entries.filter((e) => e.hasUpdate && !ui.progress[e.id]);
  const soon = all.filter((e) => e.source === 'upcoming').sort((a, b) => b.wished - a.wished);
  const at = ui.catalogAt ? new Date(ui.catalogAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
  $('#content').innerHTML = `
    <div class="store">
      <div class="store-head"><div><h2>Boutique Ednid Factory</h2>
        <div class="sub">Tous les logiciels et jeux publiés par Ednid Factory.</div></div>
        <div class="store-tools">
          <span class="muted small">${ui.catalogSource === 'online' ? (at ? `À jour à ${esc(at)}` : '') : ui.catalogPending ? 'Connexion…' : `Hors ligne : ${esc(catalogAgeText())}`}</span>
          <button class="mini-btn" data-act="refresh-catalog" ${ui.catalogLoading ? 'disabled' : ''} title="Relire le catalogue en ligne">${ui.catalogLoading ? '↻ Actualisation…' : '↻ Actualiser'}</button>
          ${updates.length ? `<button class="btn update" data-act="update-all">Tout mettre à jour (${updates.length})</button>` : ''}</div></div>
      <div class="section-title">Logiciels</div>
      <div class="grid">${soft.map(tile).join('') || '<div style="color:var(--muted)">Aucun logiciel publié.</div>'}</div>
      <div class="section-title">Jeux</div>
      <div class="grid">${games.map(tile).join('') || '<div style="color:var(--muted)">Aucun jeu publié pour l\'instant.</div>'}</div>
      ${
        soon.length
          ? `<div class="section-title">Bientôt disponible</div>
             <div class="sub" style="margin:-6px 0 12px">Ajoute-les à ta liste de souhaits : tu seras prévenu dès leur sortie.</div>
             <div class="grid">${soon.map(tile).join('')}</div>`
          : ''
      }
    </div>`;
}

// ---------------------------------------------------------------------------
// Paramètres
// ---------------------------------------------------------------------------
// Onglet Saison : défis, classement entre amis, Ednid Wrapped (src/saison.js)
const hasSaison = () => typeof window.Saison !== 'undefined';
function renderSeason() {
  if (!hasSaison()) {
    $('#content').innerHTML = `<div class="empty">Les défis ne sont pas disponibles dans cette version.</div>`;
    return;
  }
  setContentKeepingInputs(Saison.html());
}

const hasAtelier = () => typeof window.Atelier !== 'undefined' && hasSocial();
function renderAtelier() {
  if (!hasAtelier()) {
    $('#content').innerHTML = `<div class="empty">L'Atelier n'est pas disponible dans cette version.</div>`;
    return;
  }
  setContentKeepingInputs(Atelier.html());
}

// Onglet Développeur (src/developpeur.js) : réservé au compte de Xarrin
const hasDev = () => typeof window.Dev !== 'undefined' && hasSocial();
const devOn = () => hasDev() && Dev.isDev && !!ui.state?.settings?.devMode;
function renderDev() {
  if (!devOn()) {
    $('#content').innerHTML = `<div class="empty">Le mode développeur est réservé au compte de Xarrin.</div>`;
    return;
  }
  setContentKeepingInputs(Dev.html());
}

// Case des rapports de plantage (sdk/ednid-crash.js, crash-reports.js), dans la carte Confidentialité
function crashToggleHtml() {
  if (isAndroid()) return ''; // pas de rapport de plantage sur Android pour l'instant
  const on = ui.state?.settings?.crashReports !== false;
  return `<div class="priv-title" style="margin-top:0">Rapports de plantage</div>
    <label class="toggle"><input type="checkbox" id="optCrashReports" ${on ? 'checked' : ''} />
      <span>Envoyer un rapport anonyme quand un logiciel ou le launcher plante</span></label>
    <p class="muted small">Le rapport contient seulement le nom et la version du logiciel, le message d'erreur, l'endroit du code où elle s'est produite et la version de ${isMac() ? 'macOS' : 'Windows'} : de quoi corriger le problème sans attendre qu'on nous le signale. Jamais ton compte, ton nom ni tes fichiers (les dossiers de ton PC sont effacés du rapport avant l'envoi).</p>`;
}

function renderSettings() {
  const s = ui.state;
  $('#content').innerHTML = `
    <div class="settings">
      <h2 style="margin:0">Paramètres</h2>
      ${appearanceCard()}
      <div class="card">
        <h3>Affichage</h3>
        <label class="toggle">
          <input type="checkbox" id="optShowUninstalled" ${s.settings?.showUninstalled ? 'checked' : ''} />
          <span>Afficher les logiciels et jeux non installés dans la bibliothèque</span>
        </label>
      </div>
      ${
        s.platform === 'win32' || isMac()
          ? `<div class="card">
        <h3>Démarrage</h3>
        <label class="toggle">
          <input type="checkbox" id="optLaunchAtStartup" ${s.settings?.launchAtStartup ? 'checked' : ''} />
          <span>Lancer Ednid Factory ${atBoot()}</span>
        </label>
        <p class="muted small">Il s'ouvre réduit dans ${isMac() ? 'le Dock' : 'la barre des tâches'}. Il démarre aussi tout seul si un logiciel doit se lancer au démarrage (case sur la page du logiciel).</p>
      </div>`
          : ''
      }
      ${isAndroid() ? '' : `<div class="card">
        <h3>Jeux : partage et sauvegardes</h3>
        <div class="row"><span style="flex:1">${
          s.github?.login
            ? `Compte GitHub connecté : <b>@${esc(s.github.login)}</b> (pour partager tes jeux)`
            : s.github?.configured
            ? 'Compte GitHub : non connecté (nécessaire seulement pour partager tes jeux)'
            : "Partage des jeux : pas encore activé dans cette version"
        }</span>${
          s.github?.login
            ? '<button class="secondary" data-act="github-disconnect">Déconnecter</button>'
            : s.github?.configured
            ? '<button class="secondary" data-act="github-connect">Connecter</button>'
            : ''
        }</div>
        <label class="toggle" style="margin-top:12px">
          <input type="checkbox" id="optCloudSaves" ${s.settings?.cloudSaves !== false ? 'checked' : ''} />
          <span>Sauvegardes en ligne des jeux qui le permettent (avec ton compte Ednid Factory)</span>
        </label>
      </div>
      <div class="card">
        <h3>Mises à jour des logiciels</h3>
        <label class="toggle">
          <input type="checkbox" id="optAutoUpdate" ${s.settings?.autoUpdate !== false ? 'checked' : ''} />
          <span>Mettre à jour automatiquement les logiciels et les jeux</span>
        </label>
        <p class="muted small">Les mises à jour se téléchargent en arrière-plan et s'installent quand le logiciel est fermé (ou dès sa fermeture s'il est ouvert). Tu peux choisir autrement pour chaque logiciel, sur sa page.</p>
        <div class="row" style="margin-top:10px"><button class="secondary" data-act="auto-check">Rechercher maintenant</button></div>
      </div>
      <div class="card">
        <h3>Téléchargements</h3>
        <label class="toggle">
          <input type="checkbox" id="optThrottle" ${s.settings?.throttleWhilePlaying !== false ? 'checked' : ''} />
          <span>Limiter le débit pendant qu'un logiciel ou un jeu est ouvert</span>
        </label>
        <label class="field" style="margin-top:10px">Débit maximum
          <select id="optThrottleRate">${[0.5, 1, 2, 5, 10]
            .map((v) => `<option value="${v}" ${Number(s.settings?.throttleMBps || 2) === v ? 'selected' : ''}>${String(v).replace('.', ',')} Mo/s</option>`)
            .join('')}</select></label>
        <p class="muted small">Les logiciels s'installent l'un après l'autre. Un téléchargement coupé reprend là où il s'était arrêté.</p>
      </div>`}
      ${hasSocial() ? Social.settingsHtml(crashToggleHtml()) : isAndroid() ? '' : `<div class="card"><h3>Confidentialité</h3>${crashToggleHtml()}</div>`}
      ${
        hasDev() && Dev.isDev
          ? `<div class="card">
        <h3>Développeur</h3>
        <label class="toggle">
          <input type="checkbox" id="optDevMode" ${s.settings?.devMode ? 'checked' : ''} />
          <span>Mode développeur</span>
        </label>
        <p class="muted small">Affiche les onglets <b>Atelier</b> et <b>Développeur</b> (décoché, ils sont masqués) : valider les publications de l'Atelier, ajouter des succès aux logiciels et aux jeux. Réservé à ton compte, vérifié par le serveur.</p>
      </div>`
          : ''
      }
      ${isAndroid() ? '' : `<div class="card">
        <h3>Dossier d'installation des logiciels</h3>
        <div class="row"><code>${esc(s.installDir)}</code><button class="secondary" data-act="installdir">Changer</button></div>
      </div>
      <div class="card">
        <h3>Dossier des jeux créés</h3>
        <p style="color:var(--muted);margin-bottom:10px">Les jeux exportés par tes éditeurs dans ce dossier apparaissent automatiquement dans la bibliothèque.</p>
        <div class="row"><code>${esc(s.gamesDir)}</code><button class="secondary" data-act="gamesdir">Changer</button><button class="secondary" data-act="opengames">Ouvrir</button></div>
        <p style="color:var(--muted);margin-top:14px">Chaque jeu = un sous-dossier qui contient un fichier <b>ednid-game.json</b> :</p>
        <pre>{
  "name": "Mon fangame",
  "executable": "Game.exe",
  "madeWith": "ednid-pokemon-studio",
  "version": "0.1.0",
  "author": "Ednid",
  "description": "Mon premier jeu",
  "cover": "cover.png",
  "banner": "banner.png"
}</pre>
      </div>`}
      <div class="card">
        <h3>Launcher</h3>
        <div class="row"><span style="flex:1">Version ${esc(s.appVersion)} — ${esc(updateText(s.update))}</span>
          ${s.update?.status === 'ready'
            ? '<button class="secondary" data-act="update-install">Redémarrer et mettre à jour</button>'
            : s.update?.status === 'manual'
            ? `<button class="secondary" data-act="update-install">${isAndroid() ? 'Installer' : 'Télécharger'} la mise à jour</button>`
            : '<button class="secondary" data-act="update-check">Rechercher une mise à jour</button>'}
        </div>
        ${hasAccueil() ? '<div class="row" style="margin-top:10px"><span style="flex:1">Écran de premier lancement : compte, packs de logiciels et apparence</span><button class="secondary" data-act="onboarding">Revoir</button></div>' : ''}
      </div>
      <div class="card">
        <h3>Catalogue</h3>
        <p>${ui.catalogSource === 'online' ? 'Catalogue en ligne chargé ✔' : `Catalogue en ligne injoignable : ${esc(catalogAgeText())}.`}</p>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Rendu global + événements
// ---------------------------------------------------------------------------
function updateText(u) {
  if (!u) return '';
  return {
    dev: 'mode développement (pas de mise à jour)',
    idle: 'à jour',
    checking: 'recherche de mise à jour…',
    uptodate: 'à jour',
    downloading: `téléchargement de la version ${u.version || ''} (${u.percent || 0} %)`,
    ready: `version ${u.version} prête à être installée`,
    manual: isAndroid() ? `la version ${u.version} est disponible` : `la version ${u.version} est disponible : télécharge-la, puis glisse-la dans Applications pour remplacer l'ancienne`,
    error: 'impossible de vérifier les mises à jour' + (u.error ? ` (${u.error})` : ''),
  }[u.status] || '';
}

function renderUpdateBar() {
  const u = ui.state.update || {};
  const bar = $('#updateBar');
  if (u.status === 'ready') {
    bar.innerHTML = `✨ La version <b>${esc(u.version)}</b> d'Ednid Factory est prête. <button data-act="update-install">Redémarrer maintenant</button>`;
    bar.classList.remove('hidden-bar');
  } else if (u.status === 'manual') {
    bar.innerHTML = `✨ La version <b>${esc(u.version)}</b> d'Ednid Factory est disponible. <button data-act="update-install">${isAndroid() ? 'Installer' : 'Télécharger'}</button>`;
    bar.classList.remove('hidden-bar');
  } else if (u.status === 'downloading') {
    bar.innerHTML = `⬇️ Téléchargement de la mise à jour ${esc(u.version || '')}… ${u.percent || 0} %`;
    bar.classList.remove('hidden-bar');
  } else bar.classList.add('hidden-bar');
}

// Pastilles des onglets : mises à jour disponibles, actualités non lues
function renderBadges() {
  if (!ui.state) return;
  const n = allEntries().filter((e) => e.hasUpdate).length;
  const lib = $('#badgeLibrary');
  lib.textContent = n;
  lib.title = `${n} mise${n > 1 ? 's' : ''} à jour disponible${n > 1 ? 's' : ''}`;
  lib.classList.toggle('hidden', !n);
  $('#badgeNews').classList.toggle('hidden', !unreadNews());
}

// Indicateur de la file de téléchargements (barre du haut)
function renderQueueBox() {
  const box = $('#queueBox');
  const q = ui.queue || [];
  if (!q.length) {
    box.classList.add('hidden');
    return;
  }
  const act = q.find((j) => j.active) || q[0];
  const p = ui.progress[act.id] || {};
  const pct = p.total ? Math.round((p.received / p.total) * 100) + ' %' : p.phase === 'extract' ? 'installation' : '…';
  const waiting = q.length - 1;
  box.innerHTML = `⬇ <b>${esc(act.name)}</b> ${esc(pct)}${waiting ? ` <span class="muted">· ${waiting} en attente</span>` : ''}`;
  box.title = q.map((j, i) => `${i + 1}. ${j.name}${j.background ? ' (mise à jour automatique)' : ''}`).join('\n');
  box.dataset.goto = act.id;
  box.classList.remove('hidden');
}

function render() {
  if (!ui.state) return;
  renderUpdateBar();
  renderBadges();
  renderQueueBox();
  // Onglets Atelier et Développeur : seulement en mode développeur, c'est-à-dire pour le
  // compte de Xarrin (vérifié par le serveur) avec la case cochée dans les Paramètres.
  const dev = devOn();
  const atelierShown = hasAtelier() && dev;
  document.querySelector('.tab[data-view="atelier"]')?.classList.toggle('hidden', !atelierShown);
  if (ui.view === 'atelier' && !atelierShown) ui.view = 'library';
  document.querySelector('.tab[data-view="dev"]')?.classList.toggle('hidden', !dev);
  if (ui.view === 'dev' && !dev) ui.view = 'settings';
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === ui.view));
  document.querySelectorAll('.chip[data-filter]').forEach((c) => c.classList.toggle('active', c.dataset.filter === ui.filter));
  const src = $('#catalogSource');
  src.textContent = ui.catalogSource === 'online' ? '● En ligne' : ui.catalogPending ? '○ Connexion…' : '○ Hors ligne';
  src.classList.toggle('off', ui.catalogSource !== 'online' && !ui.catalogPending);
  src.title = ui.catalogSource === 'online' ? 'Catalogue en ligne chargé' : catalogAgeText();
  renderOfflineBar();
  renderAccount();
  renderTabBadges();
  renderSidebar();
  if (ui.view === 'library') renderLibrary();
  else if (ui.view === 'store') renderStore();
  else if (ui.view === 'friends') renderFriends();
  else if (ui.view === 'news') renderNews();
  else if (ui.view === 'atelier') renderAtelier();
  else if (ui.view === 'season') renderSeason();
  else if (ui.view === 'dev') renderDev();
  else renderSettings();
  if (hasAccueil()) Accueil.refresh();
  // Mise en page du téléphone (android/web/mobile.css)
  document.body.dataset.view = ui.view;
  document.body.dataset.home = isGrid() && ui.libraryHome ? 'oui' : 'non';
}

// Installe (ou met à jour) : la demande rejoint la file de téléchargements
async function runInstall(e, { force = false, release = null, quiet = false } = {}) {
  const rel = release || e;
  delete ui.blocked[e.id];
  ui.progress[e.id] = { phase: 'start', received: 0, total: 0 };
  render();
  const r = await api.install({
    id: e.id,
    name: e.name,
    download: rel.download,
    executable: rel.executable,
    version: rel.version,
    kind: e.kind,
    sha256: rel.sha256,
    patch: rel.patch || null,
    size: e.size,
    diskSpace: e.diskSpace,
    closeRunning: force,
  });
  delete ui.progress[e.id];
  if (r.code === 'RUNNING') ui.blocked[e.id] = { action: 'install', names: r.names };
  else if (r.ok) quiet || toast(`${e.name} est installé${e.installed ? ` en version ${rel.version}` : ''} !`);
  else if (r.error !== 'Annulé' && r.error !== 'Remplacé') {
    toast(`${e.name} : ${r.error}`, true);
    ui.progress[e.id] = { phase: 'error', message: r.error };
  }
  return r;
}

// Petite fenêtre (code GitHub, lien à coller)
function openDialog(html) {
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog-box">${html}</div>`;
  d.classList.remove('hidden-bar');
  const f = d.querySelector('input:not([readonly])');
  if (f) f.focus();
}
function closeDialog() {
  $('#dialog').classList.add('hidden-bar');
  $('#dialog').innerHTML = '';
}

async function githubConnect() {
  const r = await api.githubConnect();
  if (!r.ok) return toast(r.error, true);
  openDialog(`<h3>Connexion à GitHub</h3>
    <p>La page GitHub vient de s'ouvrir dans ton navigateur. Tape ce code :</p>
    <div class="gh-code">${esc(r.userCode)} <button class="mini-btn" data-act="copy-code" data-code="${esc(r.userCode)}">Copier</button></div>
    <p class="muted small">Puis clique sur « Authorize ». Ednid Factory pourra seulement créer et remplir ton dépôt public de jeux.
      Page pas ouverte ? <button class="link" data-link="${esc(r.url)}">L'ouvrir</button></p>
    <div class="progress"><div class="bar"><div class="fill pulse" style="width:100%"></div></div><div class="txt">En attente de GitHub…</div></div>
    <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="mini-btn" data-act="github-cancel">Annuler</button></div>`);
}

// Partage d'un jeu exporté : Release GitHub + lien
async function shareExported(e, { quiet = false } = {}) {
  ui.share[e.id] = { step: 'zip' };
  render();
  const r = await api.shareGame(e.id);
  if (!r.ok) {
    ui.share[e.id] = { step: 'error', message: r.error };
    if (r.code === 'GITHUB') delete ui.share[e.id];
    await refresh();
    if (r.code === 'GITHUB') githubConnect();
    return null;
  }
  delete ui.share[e.id];
  await navigator.clipboard.writeText(r.link).catch(() => {});
  if (!quiet) toast(`Lien de ${e.name} copié ! Colle-le à un ami : le jeu apparaîtra dans sa bibliothèque.`);
  await refresh();
  return r;
}

async function publishAtelier(e) {
  if (!hasSocial() || !Social.signedIn) return toast("Connecte-toi à ton compte Ednid Factory (en haut à droite) pour publier dans l'Atelier.", true);
  let pub = (ui.state.published || {})[e.id];
  if (!pub || pub.version !== (e.version || '1.0.0')) {
    const r = await shareExported(e, { quiet: true });
    if (!r) return;
    pub = (ui.state.published || {})[e.id];
  }
  ui.share[e.id] = { step: 'atelier' };
  render();
  try {
    const id = await Atelier.publish(pub, pub.atelierId);
    await api.setPublished(e.id, { atelierId: id });
    pub.atelierVersion = pub.version;
    delete ui.share[e.id];
    const g = Atelier.game(id);
    toast(
      g && g.status === 'pending'
        ? `${e.name} est envoyé dans l'Atelier : il sera visible par tous une fois validé.`
        : g && g.status === 'refused'
        ? `${e.name} a été refusé dans l'Atelier${g.review_note ? ` : « ${g.review_note} »` : ''}.`
        : `${e.name} est publié dans l'Atelier !`
    );
  } catch (err) {
    ui.share[e.id] = { step: 'error', message: err.message };
  }
  return refresh();
}

// Depuis l'Atelier : ajoute le jeu à la bibliothèque (et l'installe)
async function installFromAtelier(g, info, install) {
  const r = await api.sharedUpsert(info, g.id);
  if (!r.ok) return toast(r.error, true);
  await refresh();
  ui.selected = r.entry.id;
  ui.view = 'library';
  ui.libraryHome = false;
  $('#content').scrollTop = 0;
  render();
  const e = byId(r.entry.id);
  if (install && e && !e.installed) {
    await runInstall(e);
    return refresh();
  }
}

async function saveLaunchArgs(e, value) {
  if ((value || '').trim() === (e.launchArgs || '')) return;
  await api.setAppPref(e.id, 'args', value);
  toast(value.trim() ? `Options de lancement de ${e.name} enregistrées.` : `Options de lancement de ${e.name} effacées.`);
  return refresh();
}

async function doAction(act, el) {
  const e = byId(ui.selected);
  let r;
  switch (act) {
    case 'install':
    case 'force-install':
      if (!e || e.source === 'upcoming') return;
      await runInstall(e, { force: act === 'force-install' });
      return refresh();
    case 'install-stable': {
      const stable = ui.catalog.find((a) => a.id === e.id);
      if (!stable || !confirmInline(`Revenir à la version normale ${stable.version} de ${e.name} ?`)) return;
      await runInstall(e, { release: stable });
      return refresh();
    }
    case 'refresh-catalog':
      return reloadCatalog({ force: true, manual: true });
    case 'notes-seen':
      if (!e) return;
      await api.notesSeen(e.id);
      return refresh();
    case 'wish': {
      if (!e) return;
      const list = new Set(ui.state.settings?.wishlist || []);
      if (list.has(e.id)) list.delete(e.id);
      else list.add(e.id);
      ui.state.settings = await api.setSetting('wishlist', [...list]);
      toast(list.has(e.id) ? `${e.name} est dans ta liste de souhaits : tu seras prévenu dès sa sortie.` : `${e.name} retiré de ta liste de souhaits.`);
      return render();
    }
    case 'update-all': {
      const list = allEntries().filter((x) => x.source === 'catalog' && x.hasUpdate && !ui.progress[x.id]);
      if (!list.length) return;
      toast(`${list.length} mise${list.length > 1 ? 's' : ''} à jour ajoutée${list.length > 1 ? 's' : ''} à la file de téléchargements.`);
      const results = await Promise.all(list.map((x) => runInstall(x, { quiet: true })));
      const done = results.filter((x) => x.ok).length;
      const blocked = list.filter((x, i) => results[i].code === 'RUNNING').map((x) => x.name);
      toast(
        `${done} logiciel${done > 1 ? 's' : ''} mis à jour.` + (blocked.length ? ` Encore ouvert${blocked.length > 1 ? 's' : ''} : ${blocked.join(', ')}.` : ''),
        results.some((x) => !x.ok && x.code !== 'RUNNING' && x.error !== 'Annulé')
      );
      return refresh();
    }
    case 'github-connect':
      return githubConnect();
    case 'github-cancel':
      await api.githubCancel();
      return closeDialog();
    case 'github-disconnect':
      if (!confirmInline('Déconnecter ton compte GitHub ?')) return;
      await api.githubDisconnect();
      return refresh();
    case 'copy-code':
      await navigator.clipboard.writeText(el.dataset.code).catch(() => {});
      return toast('Code copié.');
    case 'share':
      return shareExported(e);
    case 'copy-share': {
      const link = e.source === 'exported' ? (ui.state.published || {})[e.id]?.link : (await api.shareLinkOf(e)).link;
      if (!link) return;
      await navigator.clipboard.writeText(link).catch(() => {});
      return toast('Lien copié : colle-le à un ami (Midcord, Discord…).');
    }
    case 'atelier-publish':
      return publishAtelier(e);
    case 'atelier-open':
      ui.view = 'atelier';
      $('#content').scrollTop = 0;
      render();
      if (el.dataset.id && hasAtelier()) {
        await Atelier.load();
        return Atelier.openGame(el.dataset.id);
      }
      return;
    case 'cloud-sync':
      r = await api.cloudSync(e.id);
      if (!r.ok) return toast(r.error, true);
      return toast(r.downloaded ? 'Sauvegarde récupérée en ligne.' : r.uploaded ? 'Sauvegarde envoyée en ligne.' : 'Sauvegarde déjà à jour.');
    case 'remove-shared':
      await api.sharedRemove(e.id);
      ui.selected = null;
      toast(`${e.name} a été retiré de la bibliothèque.`);
      return refresh();
    case 'add-link':
      return openDialog(`<h3>Ajouter un jeu par lien</h3>
        <form class="add-link" data-sform="addlink"><input class="input" name="link" placeholder="https://hiryonn.github.io/ednid-factory/jeu.html#…" spellcheck="false" />
        <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="mini-btn" type="button" data-act="dialog-close">Annuler</button><button class="mini-btn ok" type="submit">Ajouter</button></div></form>
        <p class="muted small">Colle le lien qu'un ami t'a envoyé. Astuce : cliquer directement sur le lien fait la même chose.</p>`);
    case 'dialog-close':
      return closeDialog();
    case 'favorite':
      await api.libraryMeta('favorite', e.id, !e.favorite);
      toast(e.favorite ? `${e.name} retiré des favoris.` : `${e.name} ajouté aux favoris ★`);
      return refresh();
    case 'lib-home':
      ui.libraryHome = true;
      return render();
    case 'view-toggle': {
      const grid = !isGrid();
      ui.state.settings = await api.setSetting('libraryView', grid ? 'grid' : 'list');
      ui.libraryHome = grid;
      $('#content').scrollTop = 0;
      if (ui.view !== 'library') ui.view = 'library';
      return render();
    }
    case 'shortcut-on':
    case 'shortcut-off':
      r = await api.shortcut(e.id, e.name, act === 'shortcut-on');
      if (!r.ok) toast(r.error, true);
      else toast(act === 'shortcut-on' ? `Raccourci « ${e.name} » créé sur le bureau.` : 'Raccourci retiré du bureau.');
      return refresh();
    case 'launch-file':
      r = await api.launchWithFile(e.id);
      if (!r.ok && !r.canceled) toast(r.error, true);
      return refresh();
    case 'args-file': {
      const f = await api.pickFile();
      if (!f) return;
      const input = $('#launchArgs');
      const quoted = /\s/.test(f) ? `"${f}"` : f;
      input.value = (input.value.trim() + ' ' + quoted).trim();
      return saveLaunchArgs(e, input.value);
    }
    case 'auto-check':
      await api.autoUpdateCheck();
      toast('Recherche des mises à jour lancée.');
      return refresh();
    case 'history-more':
      ui.historyAll = !ui.historyAll;
      return render();
    case 'news-filter':
      ui.newsFilter = el.dataset.f;
      ui.newsLimit = 40;
      return render();
    case 'news-details': {
      ui.newsOpen = ui.newsOpen === el.dataset.key ? null : el.dataset.key;
      return render();
    }
    case 'news-more':
      ui.newsLimit = (ui.newsLimit || 40) + 40;
      return render();
    case 'repair':
    case 'force-repair':
      delete ui.blocked[e.id];
      ui.progress[e.id] = { phase: 'verify' };
      render();
      r = await api.repair(
        { id: e.id, name: e.name, download: e.download, executable: e.executable, version: e.version, kind: e.kind, sha256: e.sha256 },
        { closeRunning: act === 'force-repair' }
      );
      delete ui.progress[e.id];
      if (r.code === 'RUNNING') ui.blocked[e.id] = { action: 'repair', names: r.names };
      else if (r.intact) toast(`Tout va bien : les ${r.total} fichiers de ${e.name} sont intacts.`);
      else if (r.repaired) toast(`${e.name} est réparé (${r.repaired} fichier(s) remplacé(s)).`);
      else if (r.ok) toast(`${e.name} a été réinstallé.`);
      else if (r.error !== 'Annulé') {
        toast(r.error, true);
        ui.progress[e.id] = { phase: 'error', message: r.error };
      }
      return refresh();
    case 'rollback':
    case 'force-rollback':
      if (act === 'rollback' && !confirmInline(`Revenir à la version ${e.previous?.version} de ${e.name} ?`)) return;
      delete ui.blocked[e.id];
      r = await api.rollback(e.id, { name: e.name, closeRunning: act === 'force-rollback' });
      if (r.code === 'RUNNING') ui.blocked[e.id] = { action: 'rollback', names: r.names };
      else r.ok ? toast(`${e.name} est revenu à la version ${r.version}.`) : toast(r.error, true);
      return refresh();
    case 'install-skipped':
      if (!confirmInline(`Réinstaller la version ${e.skippedVersion} de ${e.name} ?`)) return;
      return doAction('install');
    case 'journal-more':
      ui.journalAll = !ui.journalAll;
      return render();
    case 'journal-copy': {
      const lines = ((ui.state.journal || {})[e.id] || []).map(
        (j) => `${j.at}  ${j.level.toUpperCase()}  ${j.type}${j.version ? ' v' + j.version : ''}  ${j.message}`
      );
      await navigator.clipboard.writeText(`${e.name}\n${lines.join('\n')}`).catch(() => {});
      return toast('Journal copié dans le presse-papiers.');
    }
    case 'journal-clear':
      if (!confirmInline(`Effacer le journal de ${e.name} ?`)) return;
      await api.journalClear(e.id);
      return refresh();
    case 'unblock':
      delete ui.blocked[e.id];
      return render();
    case 'cancel':
      return api.cancelInstall(e.id);
    case 'launch':
      r = await api.launch(e.id);
      if (!r.ok) toast(r.error, true);
      return refresh();
    case 'uninstall':
    case 'force-uninstall':
      if (act === 'uninstall' && !confirmInline(`Désinstaller ${e.name} ?`)) return;
      delete ui.blocked[e.id];
      r = await api.uninstall(e.id, { name: e.name, closeRunning: act === 'force-uninstall' });
      if (r.code === 'RUNNING') ui.blocked[e.id] = { action: 'uninstall', names: r.names };
      else r.ok ? toast(`${e.name} a été désinstallé.`) : toast(r.error, true);
      return refresh();
    case 'remove':
      await api.removeCustom(e.id);
      ui.selected = null;
      return refresh();
    case 'folder':
      return e.source === 'exported' ? api.openPath(e.folder) : api.openFolder(e.id);
    case 'installdir':
      await api.chooseInstallDir();
      return refresh();
    case 'gamesdir':
      await api.chooseGamesDir();
      return refresh();
    case 'opengames':
      return api.openPath(ui.state.gamesDir);
    case 'pick-banner':
      await api.mediaChoose(e.id, 'banner');
      return refresh();
    case 'pick-icon':
      r = await api.mediaChoose(e.id, 'icon');
      if (r.ok && !e.ownBanner) {
        // le fond suit la nouvelle icône
        const st = await api.getState();
        const src = st.mediaUrls?.[e.id]?.icon;
        if (src) await api.mediaSaveBanner(e.id, await generateBanner(src, e.color));
      }
      return refresh();
    case 'reset-media':
      await api.mediaReset(e.id);
      mediaTried.delete(e.id);
      toast('Icône et fond recréés à partir du logiciel.');
      return refresh();
    case 'update-check':
      await api.updaterCheck();
      return render();
    case 'update-install':
      return api.updaterInstall();
    case 'onboarding':
      return Accueil.open();
    case 'theme':
      return setAppearance({ theme: el.dataset.theme });
    case 'accent':
      return setAppearance({ accent: el.dataset.accent });
    case 'resume-open': {
      const id = el.dataset.id;
      const r = await api.resumeOpen(id);
      if (r && r.ok === false) toast(r.error || 'Impossible de reprendre.', true);
      else toast(`Reprise dans ${byId(id)?.name || 'le logiciel'}…`);
      return refresh();
    }
    case 'resume-remove':
      await api.resumeRemove(el.dataset.id);
      return refresh();
    case 'share-friend':
      return hasSocial() && Social.openShare(e);
  }
}

// Confirmation à deux clics (évite les boîtes de dialogue bloquantes)
function confirmInline(msg) {
  if (confirmInline.pending === msg) {
    confirmInline.pending = null;
    return true;
  }
  confirmInline.pending = msg;
  toast(msg + ' Clique à nouveau pour confirmer.');
  setTimeout(() => (confirmInline.pending = null), 3500);
  return false;
}

document.addEventListener('click', async (ev) => {
  const tab = ev.target.closest('.tab');
  if (tab) {
    if (ui.view !== tab.dataset.view) $('#content').scrollTop = 0;
    if (tab.dataset.view === 'library' && ui.view === 'library') ui.libraryHome = true; // re-clic : accueil de la grille
    ui.view = tab.dataset.view;
    if (ui.view === 'friends') ui.friendId = null;
    if (ui.view === 'store' || ui.view === 'news') reloadCatalog(); // une nouvelle version publiée apparaît sans redémarrer
    if (ui.view === 'news') markNewsSeen();
    if (ui.view === 'library') return refresh();
    return render();
  }
  const chip = ev.target.closest('.chip[data-filter]');
  if (chip) {
    ui.filter = chip.dataset.filter;
    return render();
  }
  if (ev.target.closest('[data-goto-store]')) {
    ui.view = 'store';
    reloadCatalog();
    return render();
  }
  const ract = ev.target.closest('[data-ract]');
  if (ract && hasReviews()) return Reviews.action(ract.dataset.ract, ract, ui.selected);
  const item = ev.target.closest('.lib-item, [data-goto]');
  if (item) {
    ui.selected = item.dataset.id || item.dataset.goto;
    ui.journalAll = false;
    ui.historyAll = false;
    ui.libraryHome = false;
    $('#content').scrollTop = 0;
    ui.view = 'library';
    return render();
  }
  // Notes de version : liens vers le navigateur, captures en grand
  const ewl = ev.target.closest('[data-ewn-link]');
  if (ewl) {
    ev.preventDefault();
    return api.openExternal(ewl.dataset.ewnLink);
  }
  const ewz = ev.target.closest('[data-ewn-zoom]');
  if (ewz && WN && !ewz.closest('.ewn-modal')) return WN.zoom(ewz.dataset.ewnZoom);
  const act = ev.target.closest('[data-act]');
  if (act) return doAction(act.dataset.act, act);
  const aact = ev.target.closest('[data-aact]');
  if (aact && hasAtelier()) return Atelier.action(aact.dataset.aact, aact);
  const dact = ev.target.closest('[data-dact]');
  if (dact && hasDev()) return Dev.action(dact.dataset.dact, dact);
  const zact = ev.target.closest('[data-zact]');
  if (zact && hasSaison()) return Saison.action(zact.dataset.zact, zact);
  if (ev.target.id === 'dialog') return; // clic à côté : rien (évite de fermer par erreur)
  const colDel = ev.target.closest('[data-col-del]');
  if (colDel) {
    const col = (ui.state.collections || []).find((c) => c.id === colDel.dataset.colDel);
    if (!col || !confirmInline(`Supprimer la collection « ${col.name} » ?`)) return;
    await api.libraryMeta('collection-delete', col.id);
    if (ui.collection === col.id) ui.collection = '';
    return refresh();
  }
  const link = ev.target.closest('[data-link]');
  if (link) return api.openExternal(link.dataset.link);
  const shot = ev.target.closest('[data-shot]');
  if (shot) return openLightbox(byId(ui.selected), Number(shot.dataset.shot));
  const lb = ev.target.closest('[data-lb]');
  if (lb || ev.target.id === 'lightbox') {
    const i = Number($('#lightbox').dataset.index);
    if (!lb || lb.dataset.lb === 'close') return closeLightbox();
    return openLightbox(byId(ui.selected), i + (lb.dataset.lb === 'next' ? 1 : -1));
  }
});

document.addEventListener('keydown', (ev) => {
  if ($('#lightbox').classList.contains('hidden-bar')) return;
  const i = Number($('#lightbox').dataset.index);
  if (ev.key === 'Escape') closeLightbox();
  else if (ev.key === 'ArrowRight') openLightbox(byId(ui.selected), i + 1);
  else if (ev.key === 'ArrowLeft') openLightbox(byId(ui.selected), i - 1);
});

document.addEventListener('change', async (ev) => {
  const t = ev.target;
  if (t.id === 'optShowUninstalled') {
    ui.state.settings = await api.setSetting('showUninstalled', t.checked);
    renderSidebar();
  } else if (t.id === 'optAutoUpdate') {
    ui.state.settings = await api.setSetting('autoUpdate', t.checked);
    render();
  } else if (t.id === 'optThrottle') {
    ui.state.settings = await api.setSetting('throttleWhilePlaying', t.checked);
  } else if (t.id === 'optThrottleRate') {
    ui.state.settings = await api.setSetting('throttleMBps', Number(t.value));
  } else if (t.id === 'collectionSel') {
    ui.collection = t.value;
    if (isGrid() && ui.view === 'library') ui.libraryHome = true;
    render();
  } else if (t.id === 'sortSel') {
    ui.state.settings = await api.setSetting('librarySort', t.value);
    render();
  } else if (hasAtelier() && ui.view === 'atelier' && Atelier.change(t)) {
    return;
  } else if (hasDev() && ui.view === 'dev' && Dev.change(t)) {
    return;
  } else if (t.id === 'optCrashReports') {
    ui.state.settings = await api.setSetting('crashReports', t.checked);
    toast(t.checked ? 'Rapports de plantage activés. Merci !' : "Rapports de plantage désactivés : plus rien n'est envoyé.");
  } else if (t.id === 'optCloudSaves') {
    ui.state.settings = await api.setSetting('cloudSaves', t.checked);
  } else if (t.id === 'optDevMode') {
    if (!(hasDev() && Dev.isDev)) return;
    ui.state.settings = await api.setSetting('devMode', t.checked);
    toast(t.checked ? "Mode développeur activé : les onglets Atelier et Développeur sont affichés." : "Mode développeur désactivé : les onglets Atelier et Développeur sont masqués.");
    if (t.checked) Dev.loadSubmissions();
    render();
  } else if (t.id === 'optLaunchAtStartup') {
    ui.state.settings = await api.setSetting('launchAtStartup', t.checked);
  } else if (t.id === 'launchArgs' && ui.selected) {
    const e = byId(ui.selected);
    if (e) await saveLaunchArgs(e, t.value);
  } else if (t.dataset.col && ui.selected) {
    await api.libraryMeta('collection-toggle', t.dataset.col, ui.selected, t.checked);
    refresh();
  } else if (t.dataset.pref && ui.selected) {
    const value = t.type === 'checkbox' ? t.checked : t.value === 'on' ? true : t.value === 'off' ? false : null;
    await api.setAppPref(ui.selected, t.dataset.pref, value);
    if (t.dataset.pref === 'startup') {
      const e = byId(ui.selected);
      toast(value ? `${e?.name} se lancera ${atBoot()}.` : `${e?.name} ne se lancera plus ${atBoot()}.`);
    }
    if (t.dataset.pref === 'beta') {
      const e = byId(ui.selected);
      toast(value ? (e && e.betaAvailable ? `Versions de test activées : ${e.beta.version} est proposée.` : 'Versions de test activées. Aucune pour l\'instant.') : 'Versions de test désactivées.');
    }
    refresh();
  }
});

// Formulaires : options de lancement (Entrée) et nouvelle collection
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  if (f.dataset && f.dataset.rform && hasReviews()) {
    ev.preventDefault();
    return Reviews.save(f.dataset.rform);
  }
  if (!f.dataset || !f.dataset.sform) return;
  ev.preventDefault();
  if (hasDev() && f.classList.contains('dv-ach')) return Dev.submit(f);
  const e = byId(ui.selected);
  if (!e && !f.classList.contains('add-link') && !f.classList.contains('at-comment') && !f.classList.contains('at-report')) return;
  if (f.classList.contains('add-link')) {
    const r = await api.openShareLink(f.elements.link.value.trim());
    if (r.ok) closeDialog();
    return;
  }
  if (hasAtelier() && (f.classList.contains('at-comment') || f.classList.contains('at-report'))) return Atelier.submit(f);
  if (f.classList.contains('launch-form')) return f.elements.args.blur(); // l'événement « change » enregistre
  if (f.classList.contains('new-col')) {
    const name = f.elements.colname.value.trim();
    if (!name) return;
    f.elements.colname.value = '';
    const r = await api.libraryMeta('collection-create', name, e.id);
    if (r.ok) toast(`${e.name} ajouté à « ${name} ».`);
    return refresh();
  }
});

$('#viewToggle').addEventListener('click', () => doAction('view-toggle'));
$('#addLink').addEventListener('click', () => doAction('add-link'));
document.addEventListener('input', (ev) => {
  if (hasAtelier() && ui.view === 'atelier') Atelier.input(ev.target);
  if (hasReviews() && ev.target.closest && ev.target.closest('[data-rform]')) Reviews.input(ev.target);
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !$('#dialog').classList.contains('hidden-bar')) closeDialog();
});

$('#search').addEventListener('input', (ev) => {
  ui.search = ev.target.value;
  renderSidebar();
  if (isAndroid() && ui.view === 'library') renderLibrary(); // pas de liste sur le côté : la grille est filtrée
});

$('#addGame').addEventListener('click', async () => {
  const entry = await api.addCustom('game');
  if (entry) {
    ui.selected = entry.id;
    ui.view = 'library';
    refresh();
  }
});
$('#addSoftware').addEventListener('click', async () => {
  const entry = await api.addCustom('software');
  if (entry) {
    ui.selected = entry.id;
    ui.view = 'library';
    refresh();
  }
});

api.onProgress((p) => {
  if (p.phase === 'done') delete ui.progress[p.id];
  else if (p.phase === 'download' && !p.retrying) ui.progress[p.id] = { ...ui.progress[p.id], ...p, retrying: 0 };
  else ui.progress[p.id] = { ...ui.progress[p.id], ...p };
  if (ui.view === 'library' && ui.selected === p.id) renderLibrary();
  renderQueueBox();
  if (hasAccueil()) Accueil.onProgress(p);
});
if (api.onQueue) {
  api.onQueue((q) => {
    const before = new Set((ui.queue || []).map((j) => j.id));
    ui.queue = q;
    // retiré de la file sans résultat (mise à jour automatique terminée…) : on nettoie
    for (const id of before) if (!q.some((j) => j.id === id) && ui.progress[id] && ui.progress[id].phase !== 'error') delete ui.progress[id];
    renderQueueBox();
    if (ui.view === 'store') renderStore();
  });
}
if (api.onAutoUpdated) {
  api.onAutoUpdated((u) => {
    toast(`${u.name} a été mis à jour automatiquement (version ${u.version}).`);
    if (!document.hasFocus() && hasSocial()) Social.notify('update', `${u.name} est à jour`, `Version ${u.version} installée automatiquement.`, { view: 'app', appId: u.id });
  });
}
if (api.onGithub) {
  api.onGithub(async (g) => {
    if (g.connected) {
      closeDialog();
      toast(`Compte GitHub connecté : @${g.login}`);
    } else if (g.error) {
      closeDialog();
      toast(g.error, true);
    }
    if (ui.state) ui.state.github = { configured: g.configured, login: g.login, connecting: g.connecting };
    render();
  });
}
if (api.onShareProgress) {
  api.onShareProgress((p) => {
    if (p.step === 'done') delete ui.share[p.id];
    else ui.share[p.id] = { ...ui.share[p.id], ...p };
    if (ui.view === 'library' && ui.selected === p.id) renderLibrary();
  });
}
if (api.onOpenEntry) {
  api.onOpenEntry(async (p) => {
    await refresh();
    const e = byId(p.id);
    if (!e) return;
    ui.selected = p.id;
    ui.view = 'library';
    ui.libraryHome = false;
    $('#content').scrollTop = 0;
    render();
    toast(e.installed ? `${e.name} est déjà dans ta bibliothèque.` : `${e.name} a été ajouté à ta bibliothèque : clique sur « Installer ».`);
  });
}
if (api.onNotice) api.onNotice((n) => toast(n.message, !!n.error));
if (api.onAchievement) api.onAchievement((a) => {
  toast(`🏆 Succès débloqué dans ${byId(a.id)?.name || 'ton jeu'} : ${a.name}`);
  refresh();
});
if (api.onPresence) {
  api.onPresence((p) => {
    if (!ui.state) return;
    ui.state.presence = p;
    syncSocial();
  });
}
let libTimer = null;
if (api.onLibraryChanged) {
  api.onLibraryChanged(() => {
    clearTimeout(libTimer);
    libTimer = setTimeout(refresh, 300);
  });
}
api.onStatus((s) => {
  if (s.error) toast(s.error, true);
  refresh();
});
api.onGamesChanged(() => refresh());
if (api.onJournal) api.onJournal(() => refresh());
if (api.onCrash) api.onCrash((c) => toast(`${byId(c.id)?.name || c.id} s'est fermé avec une erreur : ${c.message.replace(/^.*?: /, '')}`, true));
// Temps d'utilisation qui avance pendant qu'un logiciel tourne (toutes les 20 s)
if (api.onPlaytime) api.onPlaytime(() => refresh());
let announcedLauncherUpdate = null;
api.onUpdater((u) => {
  if (!ui.state) return;
  if (u.status === 'ready' && u.version !== announcedLauncherUpdate && hasSocial()) {
    announcedLauncherUpdate = u.version;
    Social.notify('update', 'Ednid Factory est à jour', `La version ${u.version} s'installera au prochain redémarrage du launcher.`, { view: 'settings' });
  }
  ui.state.update = u;
  renderUpdateBar();
  if (ui.view === 'settings') renderSettings();
});

// Communauté : événements détectés par le launcher, activité envoyée par les logiciels, liens
if (api.onLauncherEvent) {
  api.onLauncherEvent((ev) => {
    if (!hasSocial()) return;
    const e = ev.id ? byId(ev.id) : null;
    const name = ev.name || (e && e.name);
    if (!name) return;
    Social.postEvent({ ...ev, name, kind: (e && e.kind) || ev.kind || 'software' });
  });
}
if (api.onActivity) {
  api.onActivity((a) => {
    if (!ui.state) return;
    ui.state.activities = a;
    syncSocial();
  });
}
if (api.onResume) {
  api.onResume((r) => {
    if (!ui.state) return;
    ui.state.resume = r;
    if (ui.view === 'library') render();
  });
}
if (api.onAppStats) {
  api.onAppStats((st) => {
    if (!ui.state) return;
    ui.state.appStats = st;
    syncSocial();
  });
}
if (api.onAppAchievements) {
  api.onAppAchievements((a) => {
    if (!ui.state) return;
    ui.state.appAchievements = a;
    syncSocial();
  });
}
if (api.onNotifyClick) api.onNotifyClick((nav) => navigateTo(nav));
if (api.onLink) api.onLink((l) => hasSocial() && Social.handleLink(l));

// ---------------------------------------------------------------------------
// Catalogue : relu au démarrage, toutes les heures, et en ouvrant la Boutique
// ---------------------------------------------------------------------------
function applyCatalog(cat) {
  ui.catalog = cat.apps || [];
  ui.upcoming = Array.isArray(cat.upcoming) ? cat.upcoming : [];
  ui.catalogSource = cat.source;
  ui.catalogDate = cat.at || null;
  ui.catalogOffline = cat.source !== 'online' && !!cat.offline;
  if (cat.source === 'online' || cat.offline) ui.catalogPending = false;
  ui.catalogAt = Date.now();
}

// « catalogue du 2 déc. 2026 à 17:42 » : de quand date ce qui est affiché hors ligne
function catalogAgeText() {
  const d = ui.catalogDate;
  if (ui.catalogSource === 'cache') return d ? `catalogue du ${fmtRelease(d)} (dernière connexion)` : 'dernier catalogue reçu';
  return d ? `catalogue intégré au launcher (versions jusqu'au ${fmtDate(d)})` : 'catalogue intégré au launcher';
}

// Bandeau « Hors ligne » : de quand date le catalogue, et ce qui marche quand même
function renderOfflineBar() {
  const bar = $('#offlineBar');
  if (!bar) return;
  if (!ui.catalogOffline) {
    bar.classList.add('hidden');
    return;
  }
  bar.innerHTML = `<span>📡</span><span class="ob-txt"><b>Hors ligne</b> · ${esc(catalogAgeText())}.
    Tes logiciels installés se lancent normalement ; les installations et mises à jour reprendront au retour du réseau.</span>
    <button data-act="refresh-catalog" ${ui.catalogLoading ? 'disabled' : ''}>${ui.catalogLoading ? 'Connexion…' : 'Réessayer'}</button>`;
  bar.classList.remove('hidden');
}
// Retour du réseau : on relit tout de suite ; coupure : le bandeau apparaît sans attendre
window.addEventListener('online', () => reloadCatalog({ force: true }));
window.addEventListener('offline', () => {
  if (ui.catalogSource !== 'online' && !ui.catalogPending) return;
  reloadCatalog({ force: true });
});

async function reloadCatalog({ force = false, manual = false } = {}) {
  if (ui.catalogLoading) return;
  if (!force && Date.now() - ui.catalogAt < 20 * 1000) return; // relu il y a moins de 20 s
  ui.catalogLoading = true;
  if (ui.view === 'store') renderStore();
  renderOfflineBar();
  const before = new Map(ui.catalog.map((a) => [a.id, a.version]));
  try {
    applyCatalog(await api.getCatalog());
    if (api.getNews) ui.news = (await api.getNews().catch(() => null))?.items || ui.news;
  } catch {
    /* hors ligne : on garde ce qu'on a */
  }
  ui.catalogLoading = false;
  const fresh = ui.catalog.filter((a) => before.has(a.id) && before.get(a.id) !== a.version).length;
  const added = ui.catalog.filter((a) => !before.has(a.id)).length;
  if (manual) {
    toast(
      ui.catalogSource !== 'online'
        ? `Pas de connexion : ${catalogAgeText()}.`
        : fresh || added
        ? [fresh && `${fresh} nouvelle${fresh > 1 ? 's' : ''} version${fresh > 1 ? 's' : ''}`, added && `${added} nouveauté${added > 1 ? 's' : ''}`].filter(Boolean).join(' et ') + ' dans le catalogue.'
        : 'Le catalogue est à jour.',
      ui.catalogSource !== 'online'
    );
  }
  await refresh();
  checkWishlist();
}

// Liste de souhaits : un logiciel « à venir » est sorti → notification, puis retiré de la liste
async function checkWishlist() {
  const wished = ui.state?.settings?.wishlist || [];
  if (!wished.length) return;
  const out = ui.catalog.filter((a) => wished.includes(a.id));
  if (!out.length) return;
  for (const a of out) {
    const nav = { view: 'app', appId: a.id };
    if (api.notify) api.notify({ title: `${a.name} est disponible !`, body: 'Il était dans ta liste de souhaits. Clique pour l\'installer.', nav });
    toast(`${a.name} est sorti : il était dans ta liste de souhaits.`);
  }
  ui.state.settings = await api.setSetting('wishlist', wished.filter((id) => !out.some((a) => a.id === id)));
  render();
}

// Avis de tes amis (src/avis.js)
if (hasReviews()) {
  Reviews.setup({
    esc,
    fmtDate,
    toast,
    confirmInline,
    // Pas de rafraîchissement pendant qu'on écrit son avis (le texte et le curseur restent en place)
    rerender: () => {
      if (document.activeElement && document.activeElement.matches && document.activeElement.matches('.rv-form textarea')) return;
      if (ui.view === 'library' || ui.view === 'store') render();
    },
  });
}

// Premier lancement guidé (src/accueil.js)
if (hasAccueil()) {
  Accueil.setup({
    esc,
    accents: ACCENTS,
    entries: () => (ui.state ? allEntries() : []),
    settings: () => ui.state?.settings || {},
    offline: () => ui.catalogOffline,
    catalogPending: () => ui.catalogPending,
    install: (e) => runInstall(e, { quiet: true }),
    cancel: (id) => api.cancelInstall(id),
    setAppearance,
    refresh,
    notify: notifyUser,
    done: async () => {
      ui.state.settings = await api.setSetting('onboardingDone', true);
      render();
    },
  });
}

// Démarrage : la bibliothèque s'affiche tout de suite avec le dernier catalogue connu
// (sans attendre le réseau), puis le catalogue en ligne est lu en arrière-plan.
(async () => {
  applyCatalog(await api.getCatalog({ cachedOnly: true }));
  if (api.getNews) ui.news = (await api.getNews({ cachedOnly: true }).catch(() => ({ items: [] }))).items || [];
  await refresh();
  if (hasAccueil() && ui.state.settings?.onboardingDone === false) Accueil.open();
  ui.catalogAt = 0;
  reloadCatalog({ force: true }).then(showLauncherNotes); // relit aussi les actualités (notes du launcher)
  ui.queue = ui.state.queue || [];
  renderQueueBox();
  if (hasSaison()) {
    Saison.setup({
      api,
      esc,
      fmtDate,
      toast,
      notify: notifyUser,
      entries: () => (ui.state ? allEntries() : []),
      catalog: () => ui.catalog,
      state: () => ui.state,
      visible: () => ui.view === 'season',
      rerender: () => ui.view === 'season' && renderSeason(),
    });
  }
  // Catalogue et actualités relus toutes les heures, et à chaque ouverture de la Boutique
  setInterval(() => reloadCatalog({ force: true }), 60 * 60 * 1000);
  if (hasAtelier()) {
    Atelier.setup({
      esc,
      fmtDate,
      fmtBytes,
      toast,
      confirmInline,
      softwareName,
      api,
      rerender: () => ui.view === 'atelier' && renderAtelier(),
      libraryEntry: (atelierId) => byId(`atelier-${atelierId}`),
      installFromAtelier,
      onUnpublished: (atelierId) => {
        for (const [id, pub] of Object.entries(ui.state.published || {})) if (pub.atelierId === atelierId) api.setPublished(id, { atelierId: null });
      },
      // Nouvelle version d'un jeu de l'Atelier déjà dans la bibliothèque : on met sa fiche à jour
      onGames: async (games) => {
        let changed = false;
        for (const x of ui.state.shared || []) {
          const g = x.origin === 'atelier' && games.find((y) => `atelier-${y.id}` === x.id);
          if (g && cmpVersion(g.version, x.version) > 0) {
            await api.sharedUpsert({ name: g.name, version: g.version, download: g.download, sha256: g.sha256, executable: g.executable, author: Atelier.creatorOf(g), kind: g.kind || 'game', description: g.description, madeWith: g.made_with, cover: g.cover_url, size: g.size }, g.id);
            changed = true;
          }
        }
        if (changed) refresh();
      },
    });
  }
  if (hasDev()) {
    Dev.setup({
      esc,
      fmtDate,
      toast,
      confirmInline,
      catalog: () => ui.catalog,
      entries: () => (ui.state ? allEntries() : []),
      state: () => ui.state,
      rerender: () => ui.view === 'dev' && renderDev(),
      // Droit obtenu ou perdu (connexion à un autre compte) : onglets et Paramètres
      onRole: () => render(),
      // Succès ajoutés lus sur le serveur : pages des logiciels à jour
      onAchievements: () => ui.state && render(),
      onPending: (n) => {
        const tab = document.querySelector('.tab[data-view="dev"] .tab-badge');
        if (tab) {
          tab.textContent = n;
          tab.classList.toggle('hidden', !n);
        }
      },
      openAtelier: async (id) => {
        ui.view = 'atelier';
        render();
        await Atelier.load();
        return Atelier.openGame(id);
      },
    });
  }
  if (hasSocial()) {
    Social.init({
      // Session du compte : sert aussi aux sauvegardes cloud des jeux
      onSession(session) {
        const cfg = window.EDNID_CONFIG || {};
        api.cloudSession && api.cloudSession(
          session ? { url: cfg.supabaseUrl, anonKey: cfg.supabaseAnonKey, token: session.access_token, userId: session.user.id } : null
        ).then(() => refresh());
      },
      onChange() {
        if (!ui.state) return;
        // Connexion ou déconnexion : classement des défis à recharger
        if (Social.signedIn !== ui.wasSignedIn) {
          ui.wasSignedIn = Social.signedIn;
          if (hasSaison()) Saison.onAccount();
          if (hasDev()) Dev.refreshRole(); // le mode développeur dépend du compte
          if (hasAtelier() && Atelier.state.loaded) Atelier.load(true);
        }
        renderAccount();
        renderTabBadges();
        if (ui.view === 'friends') renderFriends();
        else if (ui.view === 'news') renderNews();
        else if (ui.view === 'settings') renderSettings();
        else if (ui.view === 'season') renderSeason();
        if (hasAccueil()) Accueil.refresh();
        syncSocial();
      },
      navigate: navigateTo,
      ctx: () => (ui.state ? { catalog: ui.catalog, entries: allEntries() } : { catalog: ui.catalog, entries: [] }),
      launch: async (id, opts) => {
        const r = await api.launch(id, opts);
        refresh();
        return r;
      },
      notify: notifyUser,
      toast,
    }).then(async () => {
      if (hasDev()) {
        Dev.loadAchievements();
        Dev.refreshRole();
      }
      if (api.takeLink) Social.handleLink(await api.takeLink());
    });
  }
  await refresh();
})();
