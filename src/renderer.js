// Ednid Factory — interface
const api = window.ednid;

const ui = {
  view: 'library',
  filter: 'all',
  search: '',
  selected: null,
  catalog: [],
  catalogSource: 'local',
  state: null,
  progress: {}, // id -> { phase, received, total, message }
  friendId: null, // profil d'ami affiché dans l'onglet Amis (null = liste)
  blocked: {}, // id -> { action: 'install' | 'uninstall' | 'repair' | 'rollback', names } : logiciel encore ouvert
  journalAll: false, // journal complet affiché
};

const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------------------
// Données
// ---------------------------------------------------------------------------
function cmpVersion(a, b) {
  const pa = String(a || '0').split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Fusionne catalogue, jeux exportés et ajouts manuels en une seule liste. */
function allEntries() {
  const s = ui.state;
  const list = ui.catalog.map((a) => {
    const inst = s.installed[a.id];
    return {
      ...a,
      kind: a.kind || 'software',
      source: 'catalog',
      installed: !!inst,
      installedVersion: inst?.version,
      // une version abandonnée par un retour en arrière n'est pas reproposée
      hasUpdate: !!inst && cmpVersion(a.version, inst.version) > 0 && a.version !== inst.skippedVersion,
      skippedVersion: inst && a.version === inst.skippedVersion ? inst.skippedVersion : null,
      previous: inst?.previous || null,
      // installé avant le correctif du téléchargement : le fichier peut être abîmé
      needsRepair: !!inst && inst.dl !== 2,
      playtime: inst?.playtime || 0,
      lastPlayed: inst?.lastPlayed,
    };
  });
  for (const g of s.exportedGames || []) list.push({ ...g, installed: true });
  for (const c of s.custom) {
    list.push({ ...c, kind: c.kind || 'game', source: 'custom', installed: true });
  }
  const mu = s.mediaUrls || {};
  for (const e of list) {
    const m = mu[e.id] || {};
    e.ownBanner = !!e.banner;
    e.iconImage = m.icon || e.cover || null;
    e.banner = m.banner || e.banner || null;
  }
  return list;
}

const byId = (id) => allEntries().find((e) => e.id === id);
const softwareName = (id) => ui.catalog.find((a) => a.id === id)?.name || id;

async function refresh() {
  ui.state = await api.getState();
  render();
  ensureMedia();
  syncSocial();
}

// ---------------------------------------------------------------------------
// Profils et amis (src/social.js)
// ---------------------------------------------------------------------------
const hasSocial = () => typeof window.Social !== 'undefined';

// Envoie la bibliothèque et le logiciel en cours d'utilisation (si connecté)
function syncSocial() {
  if (!hasSocial() || !ui.state) return;
  const entries = allEntries();
  Social.syncLibrary(entries);
  const names = new Map(entries.map((e) => [e.id, e.name]));
  Social.setRunning(ui.state.running.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id) })));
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

function renderFriends() {
  if (!hasSocial()) {
    $('#content').innerHTML = `<div class="empty">Les profils ne sont pas disponibles dans cette version.</div>`;
    return;
  }
  const html = ui.friendId
    ? Social.friendProfileHtml(ui.friendId, {
        catalog: ui.catalog,
        installedIds: new Set(allEntries().filter((e) => e.installed).map((e) => e.id)),
      })
    : Social.friendsHtml();
  setContentKeepingInputs(html);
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
function fmtBytes(b) {
  if (!b) return '0 Mo';
  return (b / 1024 / 1024).toFixed(1) + ' Mo';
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
function renderSidebar() {
  const q = ui.search.toLowerCase();
  const showAll = ui.state.settings?.showUninstalled;
  const entries = allEntries()
    .filter((e) => showAll || e.installed || ui.progress[e.id]) // non installés masqués par défaut
    .filter((e) => ui.filter === 'all' || e.kind === ui.filter)
    .filter((e) => !q || e.name.toLowerCase().includes(q));

  const groups = [
    ['software', 'Logiciels'],
    ['game', 'Jeux'],
  ];
  let html = '';
  for (const [kind, label] of groups) {
    const items = entries.filter((e) => e.kind === kind).sort((a, b) => a.name.localeCompare(b.name));
    if (!items.length) continue;
    html += `<div class="group-title">${label} (${items.length})</div>`;
    for (const e of items) {
      const isRunning = ui.state.running.includes(e.id);
      html += `
        <button class="lib-item ${e.installed ? '' : 'not-installed'} ${ui.selected === e.id ? 'selected' : ''}" data-id="${esc(e.id)}">
          <span class="mini ${e.iconImage ? '' : 'mini-empty'}">${iconHtml(e)}</span>
          <span class="name">${esc(e.name)}</span>
          ${isRunning ? '<span class="dot" title="En cours"></span>' : ''}
        </button>`;
    }
  }
  $('#libraryList').innerHTML = html || (q || ui.filter !== 'all'
      ? '<div class="group-title">Aucun résultat</div>'
      : '<div class="group-title">Bibliothèque vide</div><button class="ghost" data-goto-store>→ Parcourir la Boutique</button>');
}

// ---------------------------------------------------------------------------
// Page détail
// ---------------------------------------------------------------------------
function actionButton(e) {
  const p = ui.progress[e.id];
  if (p && p.phase === 'verify') {
    return `<div class="progress"><div class="bar"><div class="fill pulse" style="width:100%"></div></div><div class="txt">Vérification des fichiers…</div></div>`;
  }
  if (p && (p.phase === 'start' || p.phase === 'download' || p.phase === 'extract')) {
    const pct = p.total ? Math.round((p.received / p.total) * 100) : 0;
    const txt =
      p.phase === 'extract'
        ? 'Installation…'
        : p.total
        ? `${fmtBytes(p.received)} / ${fmtBytes(p.total)} (${pct} %)`
        : `${fmtBytes(p.received)} téléchargés`;
    return `
      <div class="progress">
        <div class="bar"><div class="fill" style="width:${p.phase === 'extract' ? 100 : pct}%"></div></div>
        <div class="txt">${txt}</div>
      </div>
      ${p.phase !== 'extract' ? `<button class="btn cancel" data-act="cancel">Annuler</button>` : ''}`;
  }
  // Déjà lancé (par exemple réduit dans la zone de notification) : on peut le réafficher
  if (ui.state.running.includes(e.id)) return `<button class="btn running" data-act="launch" title="Le logiciel tourne déjà : clique pour réafficher sa fenêtre">Afficher</button>`;
  if (!e.installed) return `<button class="btn install" data-act="install">Installer</button>`;
  if (e.hasUpdate) return `<button class="btn update" data-act="install">Mettre à jour</button>`;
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
  const managed = e.installed && e.source === 'catalog';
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

function renderDetail(e) {
  const kindLabel = e.kind === 'game' ? 'Jeu' : 'Logiciel';
  const madeWith = e.madeWith
    ? `<div class="made-with">Créé avec ${esc(softwareName(e.madeWith))}</div>`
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
    e.installedVersion || e.version ? ['Version', e.installedVersion ? `${e.installedVersion}${e.hasUpdate ? ` → ${e.version}` : ''}` : e.version] : null,
    e.author ? ['Auteur', e.author] : null,
    e.size && !e.installed ? ['Taille', e.size] : null,
    ['Source', { catalog: 'Catalogue Ednid Factory', exported: 'Jeu exporté', custom: 'Ajout manuel' }[e.source]],
  ].filter(Boolean);

  const p = ui.progress[e.id];
  const b = ui.blocked[e.id];
  const errorLine = b
    ? `<div class="blocked-box">
         <span>⚠ <b>${esc(b.names.join(', '))}</b> est encore ouvert (peut-être réduit dans la zone de notification, près de l'horloge).
         Il faut le fermer pour ${{ uninstall: 'le désinstaller', repair: 'le réparer', rollback: 'revenir à la version précédente' }[b.action] || 'le mettre à jour'}.</span>
         <button class="mini-btn ok" data-act="force-${b.action}">Fermer et continuer</button>
         <button class="mini-btn" data-act="unblock">Annuler</button>
       </div>`
    : p?.phase === 'error'
    ? `<div style="color:var(--danger);padding:10px 36px 0">⚠ ${esc(p.message)}</div>`
    : '';

  const extraBtns = [];
  if (e.installed && (e.source === 'catalog' || e.source === 'exported')) extraBtns.push(`<button class="icon-btn" data-act="folder">📁 Dossier</button>`);
  if (e.installed && e.source === 'catalog') extraBtns.push(`<button class="icon-btn danger" data-act="uninstall" style="margin-left:0">Désinstaller</button>`);
  if (e.source === 'custom') extraBtns.push(`<button class="icon-btn danger" data-act="remove">Retirer de la bibliothèque</button>`);

  $('#content').innerHTML = `
    <section class="hero" style="${visual(e)}">
      ${e.iconImage ? `<div class="hero-icon">${iconHtml(e)}</div>` : ''}
      <div>
        <h1>${esc(e.name)}</h1>
        ${e.tagline ? `<div class="tagline">${esc(e.tagline)}</div>` : ''}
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
      ${extraBtns.join('')}
    </div>
    ${errorLine}
    <div class="details">
      <div style="display:flex;flex-direction:column;gap:24px">
        <div class="card"><h3>À propos</h3><p>${esc(e.description || 'Pas de description.')}</p></div>
        ${e.changelog ? `<div class="card"><h3>Nouveautés</h3><p>${esc(e.changelog)}</p></div>` : ''}
      </div>
      <div style="display:flex;flex-direction:column;gap:24px">
        <div class="card"><h3>Infos</h3>${metas.map(([k, v]) => `<div class="meta-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('')}</div>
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
    </div>`;
}

function renderLibrary() {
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
  const badge = e.hasUpdate
    ? '<span class="badge upd">Mise à jour</span>'
    : e.installed
    ? '<span class="badge ok">Installé</span>'
    : `<span class="badge">${esc(e.size || 'Gratuit')}</span>`;
  return `
    <button class="tile" data-goto="${esc(e.id)}">
      <div class="cover" style="${visual(e)}">${e.banner ? '' : iconHtml(e, 'big')}</div>
      <div class="body">
        <div class="title">${esc(e.name)}</div>
        <div class="tl">${esc(e.tagline || (e.madeWith ? 'Créé avec ' + softwareName(e.madeWith) : ''))}</div>
        <div class="foot"><span style="color:var(--muted)">v${esc(e.version || '?')}</span>${badge}</div>
      </div>
    </button>`;
}

function renderStore() {
  const entries = allEntries().filter((e) => e.source === 'catalog');
  const soft = entries.filter((e) => e.kind === 'software');
  const games = entries.filter((e) => e.kind === 'game');
  $('#content').innerHTML = `
    <div class="store">
      <h2>Boutique Ednid Factory</h2>
      <div class="sub">Tous les logiciels et jeux publiés par Ednid Factory.</div>
      <div class="section-title">Logiciels</div>
      <div class="grid">${soft.map(tile).join('') || '<div style="color:var(--muted)">Aucun logiciel publié.</div>'}</div>
      <div class="section-title">Jeux</div>
      <div class="grid">${games.map(tile).join('') || '<div style="color:var(--muted)">Aucun jeu publié pour l\'instant.</div>'}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Paramètres
// ---------------------------------------------------------------------------
function renderSettings() {
  const s = ui.state;
  $('#content').innerHTML = `
    <div class="settings">
      <h2 style="margin:0">Paramètres</h2>
      <div class="card">
        <h3>Affichage</h3>
        <label class="toggle">
          <input type="checkbox" id="optShowUninstalled" ${s.settings?.showUninstalled ? 'checked' : ''} />
          <span>Afficher les logiciels et jeux non installés dans la bibliothèque</span>
        </label>
      </div>
      ${hasSocial() ? Social.settingsHtml() : ''}
      <div class="card">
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
      </div>
      <div class="card">
        <h3>Launcher</h3>
        <div class="row"><span style="flex:1">Version ${esc(s.appVersion)} — ${esc(updateText(s.update))}</span>
          ${s.update?.status === 'ready'
            ? '<button class="secondary" data-act="update-install">Redémarrer et mettre à jour</button>'
            : '<button class="secondary" data-act="update-check">Rechercher une mise à jour</button>'}
        </div>
      </div>
      <div class="card">
        <h3>Catalogue</h3>
        <p>${ui.catalogSource === 'online' ? 'Catalogue en ligne chargé ✔' : 'Catalogue en ligne injoignable : catalogue intégré utilisé.'}</p>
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
    error: 'impossible de vérifier les mises à jour' + (u.error ? ` (${u.error})` : ''),
  }[u.status] || '';
}

function renderUpdateBar() {
  const u = ui.state.update || {};
  const bar = $('#updateBar');
  if (u.status === 'ready') {
    bar.innerHTML = `✨ La version <b>${esc(u.version)}</b> d'Ednid Factory est prête. <button data-act="update-install">Redémarrer maintenant</button>`;
    bar.classList.remove('hidden-bar');
  } else if (u.status === 'downloading') {
    bar.innerHTML = `⬇️ Téléchargement de la mise à jour ${esc(u.version || '')}… ${u.percent || 0} %`;
    bar.classList.remove('hidden-bar');
  } else bar.classList.add('hidden-bar');
}

function render() {
  if (!ui.state) return;
  renderUpdateBar();
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === ui.view));
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === ui.filter));
  $('#catalogSource').textContent = ui.catalogSource === 'online' ? '● En ligne' : '○ Hors ligne';
  renderAccount();
  renderSidebar();
  if (ui.view === 'library') renderLibrary();
  else if (ui.view === 'store') renderStore();
  else if (ui.view === 'friends') renderFriends();
  else renderSettings();
}

async function doAction(act) {
  const e = byId(ui.selected);
  let r;
  switch (act) {
    case 'install':
    case 'force-install':
      delete ui.blocked[e.id];
      ui.progress[e.id] = { phase: 'start', received: 0, total: 0 };
      render();
      r = await api.install({
        id: e.id,
        name: e.name,
        download: e.download,
        executable: e.executable,
        version: e.version,
        kind: e.kind,
        sha256: e.sha256,
        closeRunning: act === 'force-install',
      });
      delete ui.progress[e.id];
      if (r.code === 'RUNNING') ui.blocked[e.id] = { action: 'install', names: r.names };
      else if (r.ok) toast(`${e.name} est installé !`);
      else if (r.error !== 'Annulé') {
        toast(r.error, true);
        ui.progress[e.id] = { phase: 'error', message: r.error };
      }
      return refresh();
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
    ui.view = tab.dataset.view;
    if (ui.view === 'friends') ui.friendId = null;
    if (ui.view === 'library') return refresh();
    return render();
  }
  const chip = ev.target.closest('.chip');
  if (chip) {
    ui.filter = chip.dataset.filter;
    return render();
  }
  if (ev.target.closest('[data-goto-store]')) {
    ui.view = 'store';
    return render();
  }
  const item = ev.target.closest('.lib-item, [data-goto]');
  if (item) {
    ui.selected = item.dataset.id || item.dataset.goto;
    ui.journalAll = false;
    ui.view = 'library';
    return render();
  }
  const act = ev.target.closest('[data-act]');
  if (act) return doAction(act.dataset.act);
});

document.addEventListener('change', async (ev) => {
  if (ev.target.id === 'optShowUninstalled') {
    ui.state.settings = await api.setSetting('showUninstalled', ev.target.checked);
    renderSidebar();
  }
});

$('#search').addEventListener('input', (ev) => {
  ui.search = ev.target.value;
  renderSidebar();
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
  else ui.progress[p.id] = { ...ui.progress[p.id], ...p };
  if (ui.view === 'library' && ui.selected === p.id) renderLibrary();
});
api.onStatus((s) => {
  if (s.error) toast(s.error, true);
  refresh();
});
api.onGamesChanged(() => refresh());
if (api.onJournal) api.onJournal(() => refresh());
if (api.onCrash) api.onCrash((c) => toast(`${byId(c.id)?.name || c.id} s'est fermé avec une erreur : ${c.message.replace(/^.*?: /, '')}`, true));
// Temps d'utilisation qui avance pendant qu'un logiciel tourne (toutes les 20 s)
if (api.onPlaytime) api.onPlaytime(() => refresh());
api.onUpdater((u) => {
  if (!ui.state) return;
  ui.state.update = u;
  renderUpdateBar();
  if (ui.view === 'settings') renderSettings();
});

// Démarrage
(async () => {
  const cat = await api.getCatalog();
  ui.catalog = cat.apps;
  ui.catalogSource = cat.source;
  await refresh();
  if (hasSocial()) {
    Social.init({
      onChange() {
        if (!ui.state) return;
        renderAccount();
        if (ui.view === 'friends') renderFriends();
        else if (ui.view === 'settings') renderSettings();
        syncSocial();
      },
      navigate(to) {
        if (to.view === 'app') {
          ui.selected = to.appId;
          ui.view = 'library';
        } else {
          ui.view = 'friends';
          ui.friendId = to.friendId || null;
        }
        render();
      },
      toast,
    });
  }
})();
