// Trophées : succès de chaque logiciel et de chaque jeu, en quatre rangs
// (bronze, argent, or, platine), avec leur icône.
//
// - Logiciels : succès définis ici, calculés à partir du temps d'utilisation et des
//   compteurs envoyés par les logiciels (sdk/ednid-link.js, POST /v1/stat). Aucune
//   mise à jour des logiciels n'est nécessaire.
// - Succès envoyés par un logiciel (POST /v1/achievement) et succès des jeux
//   (ednid-game.json) : ajoutés à la liste, rang « tier » facultatif (bronze par défaut).
// - Platine : obtenu quand tous les autres succès du logiciel ou du jeu le sont.
//
// Rangs choisis selon l'effort : bronze = découverte (quelques minutes), argent = usage
// régulier (plusieurs jours), or = gros investissement (des semaines), platine = tout.
(function () {
  'use strict';

  const TIERS = {
    bronze: { label: 'Bronze', light: '#f3b27a', dark: '#8a4b22', rank: 1 },
    argent: { label: 'Argent', light: '#f4f7fb', dark: '#8b98aa', rank: 2 },
    or: { label: 'Or', light: '#ffe58a', dark: '#c2780a', rank: 3 },
    platine: { label: 'Platine', light: '#eef7ff', dark: '#6f8fb8', rank: 4 },
  };
  const tierOf = (t) => (TIERS[t] ? t : 'bronze');

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Icône de trophée (SVG), couleur selon le rang ; « locked » : grisée avec un cadenas
  function icon(tier, opts = {}) {
    const t = tierOf(tier);
    const c = TIERS[t];
    const g = `tr-${t}`;
    const star = t === 'platine' ? '<path d="M12 4.6l.9 1.9 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3z" fill="#fff" opacity=".95"/>' : '';
    const lock = opts.locked
      ? '<g class="tr-lock"><circle cx="18.6" cy="18.6" r="4.6" fill="#1f2430"/><rect x="16.4" y="18" width="4.4" height="3.4" rx=".7" fill="#cbd5e1"/><path d="M17.3 18v-1a1.3 1.3 0 0 1 2.6 0v1" fill="none" stroke="#cbd5e1" stroke-width="1"/></g>'
      : '';
    return `<svg class="trophy tr-${t}${opts.locked ? ' locked' : ''}" viewBox="0 0 24 24" width="${opts.size || 28}" height="${opts.size || 28}" role="img" aria-label="Trophée ${c.label.toLowerCase()}">
      <defs><linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c.light}"/><stop offset="1" stop-color="${c.dark}"/></linearGradient></defs>
      <path d="M6.6 4.6H4.4a.8.8 0 0 0-.8.9c.3 2.3 1.8 3.9 4 4.2M17.4 4.6h2.2a.8.8 0 0 1 .8.9c-.3 2.3-1.8 3.9-4 4.2" fill="none" stroke="url(#${g})" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M6.4 2.8h11.2v4.6a5.6 5.6 0 0 1-11.2 0z" fill="url(#${g})"/>
      <path d="M10.7 12.6h2.6v3.2h-2.6z" fill="url(#${g})"/>
      <path d="M8.2 15.8h7.6l.8 2.8H7.4z" fill="url(#${g})"/>
      <path d="M6.6 18.6h10.8v2.1H6.6z" fill="${c.dark}"/>
      <path d="M8.3 3.9v3.4a3.8 3.8 0 0 0 1.4 2.9" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1" stroke-linecap="round"/>
      ${star}${lock}</svg>`;
  }

  /* ------------------------------ Définitions ------------------------------ */
  const H = 3600;
  // Pour tous les logiciels : temps d'utilisation mesuré par le launcher
  const TIME = [
    { id: 'time-1h', tier: 'bronze', name: 'Prise en main', desc: "1 h d'utilisation", playtime: H },
    { id: 'time-10h', tier: 'argent', name: 'Fidèle', desc: "10 h d'utilisation", playtime: 10 * H },
    { id: 'time-50h', tier: 'or', name: 'Inséparable', desc: "50 h d'utilisation", playtime: 50 * H },
  ];
  // Par logiciel : compteurs envoyés par le logiciel. « key » garde les anciens succès
  // Ednid (ef:…) pour ne pas perdre leur date ni la vitrine du profil.
  const APPS = {
    anirate: [
      { id: 'done-1', tier: 'bronze', name: 'Générique de fin', desc: 'Terminer un premier animé', stat: 'anirate_completed', goal: 1 },
      { id: 'done-25', tier: 'argent', name: 'Cinéphile', desc: '25 animés terminés', stat: 'anirate_completed', goal: 25 },
      { id: 'done-100', tier: 'or', name: 'Encyclopédie vivante', desc: '100 animés terminés', stat: 'anirate_completed', goal: 100 },
    ],
    'ednid-anime': [
      { id: 'ep-1', tier: 'bronze', name: 'Premier épisode', desc: 'Regarder un épisode en entier', stat: 'anime_episodes_completed', goal: 1 },
      { id: 'ep-100', key: 'ef:anime-100ep', tier: 'argent', name: 'Marathon', desc: '100 épisodes regardés', stat: 'anime_episodes_completed', goal: 100 },
      { id: 'series-10', key: 'ef:anime-10', tier: 'argent', name: 'Otaku', desc: '10 animés terminés', stat: 'anime_series_completed', goal: 10 },
      { id: 'ep-500', tier: 'or', name: 'Insomniaque', desc: '500 épisodes regardés', stat: 'anime_episodes_completed', goal: 500 },
    ],
    'ednid-music': [
      { id: 'music-1h', tier: 'bronze', name: 'Première écoute', desc: '1 h de musique', stat: 'music_seconds', goal: H, hours: true },
      { id: 'music-10h', key: 'ef:music-10h', tier: 'argent', name: "À l'écoute", desc: '10 h de musique', stat: 'music_seconds', goal: 10 * H, hours: true },
      { id: 'music-100h', key: 'ef:music-100h', tier: 'or', name: 'Mélomane', desc: '100 h de musique', stat: 'music_seconds', goal: 100 * H, hours: true },
    ],
    photoeditor: [
      { id: 'export-1', tier: 'bronze', name: 'Premier tableau', desc: 'Exporter une première image', stat: 'photodraw_exports', goal: 1 },
      { id: 'export-50', key: 'ef:photodraw-50', tier: 'argent', name: 'Artiste', desc: '50 images exportées', stat: 'photodraw_exports', goal: 50 },
      { id: 'export-250', tier: 'or', name: 'Galeriste', desc: '250 images exportées', stat: 'photodraw_exports', goal: 250 },
    ],
  };

  /* ------------------------------ Dates d'obtention ------------------------------ */
  const STORE = 'ef:trophees';
  let saved = { init: false, at: {} };
  try {
    saved = Object.assign(saved, JSON.parse(localStorage.getItem(STORE) || '{}'));
  } catch {
    /* stockage illisible */
  }
  // Anciens succès Ednid : on reprend leur date
  try {
    const old = (JSON.parse(localStorage.getItem('ef:social') || '{}') || {}).badgesAt || {};
    for (const [k, v] of Object.entries(old)) if (k.startsWith('ef:') && !saved.at[k]) saved.at[k] = v;
  } catch {
    /* rien */
  }
  let dirty = false;
  let fresh = []; // obtenus depuis le dernier appel à takeFresh()
  const save = () => {
    if (!dirty) return;
    dirty = false;
    try {
      localStorage.setItem(STORE, JSON.stringify(saved));
    } catch {
      /* stockage indisponible */
    }
  };

  function stamp(key, item, e) {
    if (saved.at[key]) return saved.at[key];
    const at = new Date().toISOString();
    saved.at[key] = at;
    dirty = true;
    if (saved.init) fresh.push({ ...item, app: e.id, appName: e.name || e.id });
    return at;
  }

  const fmtNum = (n) => Math.floor(n).toLocaleString('fr-FR');
  const fmtHours = (n) => (n < 10 ? Math.floor(n * 10) / 10 : Math.floor(n)).toLocaleString('fr-FR');

  /* ------------------------------ Liste d'un logiciel ou d'un jeu ------------------------------ */
  // e : entrée du launcher ; s : état (appStats, appAchievements, achievements)
  // Renvoie [{ key, name, desc, tier, at, hidden, progress: { cur, goal, text } }]
  function listFor(e, s) {
    if (!e || !e.id || !s) return [];
    const out = [];
    const stats = (s.appStats || {})[e.id] || {};
    if (e.kind === 'game') {
      // Jeux : succès de leur ednid-game.json
      const got = (s.achievements || {})[e.id] || {};
      for (const a of e.achievementDefs || []) {
        out.push({ key: `app:${e.id}:${a.id}`, id: a.id, name: a.name, desc: a.description || '', tier: tierOf(a.tier), at: got[a.id] || null, hidden: !!a.hidden });
      }
      if (out.length >= 3 && !out.some((a) => a.tier === 'platine')) addPlatinum(e, out);
      return out;
    }
    if (e.source !== 'catalog' && e.source !== 'upcoming' && e.source !== 'custom') return out;
    // Logiciels : temps d'utilisation, puis compteurs du logiciel
    const defs = [...TIME.map((d) => ({ ...d })), ...(APPS[e.id] || [])];
    // Succès déclarés dans le catalogue (« achievements » d'une entrée), débloqués par le logiciel
    const declared = Array.isArray(e.achievements) && e.source !== 'exported' ? e.achievements : [];
    const sent = (s.appAchievements || {})[e.id] || {};
    for (const d of defs) {
      const key = d.key || `tr:${e.id}:${d.id}`;
      const cur = d.playtime ? e.playtime || 0 : Number(stats[d.stat]) || 0;
      const goal = d.playtime || d.goal;
      const ok = cur >= goal;
      const item = { key, id: d.id, name: d.name, desc: d.desc, tier: d.tier, at: null };
      if (ok) item.at = stamp(key, item, e);
      else if (cur > 0) {
        const hours = d.playtime || d.hours;
        item.progress = { cur, goal, text: hours ? `${fmtHours(cur / H)} / ${fmtNum(goal / H)} h` : `${fmtNum(cur)} / ${fmtNum(goal)}` };
      }
      out.push(item);
    }
    for (const d of declared) {
      if (!d || !d.id) continue;
      const a = sent[d.id];
      out.push({ key: `app:${e.id}:${d.id}`, id: d.id, name: d.name || d.id, desc: d.description || '', tier: tierOf(d.tier || (a && a.tier)), at: (a && a.at) || null, hidden: !!d.hidden });
    }
    for (const [id, a] of Object.entries(sent)) {
      if (declared.some((d) => d && d.id === id)) continue;
      out.push({ key: `app:${e.id}:${id}`, id, name: a.name || id, desc: a.description || '', tier: tierOf(a.tier), at: a.at || null });
    }
    addPlatinum(e, out);
    save();
    return out;
  }

  function addPlatinum(e, out) {
    const key = `tr:${e.id}:platine`;
    const all = out.length > 0 && out.every((a) => a.at);
    const item = { key, id: 'platine', name: `Maître de ${e.name || 'ce logiciel'}`, desc: 'Obtenir tous les autres succès', tier: 'platine', at: null };
    if (all) item.at = stamp(key, item, e);
    else item.progress = { cur: out.filter((a) => a.at).length, goal: out.length, text: `${out.filter((a) => a.at).length} / ${out.length} succès` };
    out.push(item);
    save();
  }

  // Les trophées obtenus pour le profil : { id: { succès: { key, name, description, tier, at } } }
  function profileMap(entries, s) {
    const out = {};
    for (const e of entries || []) {
      if (!e.installed && !(e.playtime > 0)) continue;
      for (const a of e.trophies || listFor(e, s)) {
        if (!a.at) continue;
        (out[e.id] = out[e.id] || {})[a.id] = { key: a.key, name: a.name, description: a.hidden ? '' : a.desc, tier: a.tier, at: a.at };
      }
    }
    return out;
  }

  // Trophées obtenus depuis le dernier appel (le premier passage n'annonce rien)
  function takeFresh() {
    if (!saved.init) {
      saved.init = true;
      dirty = true;
      save();
      fresh = [];
      return [];
    }
    const f = fresh;
    fresh = [];
    return f;
  }

  function count(list) {
    return { unlocked: list.filter((a) => a.at).length, total: list.length };
  }

  window.Trophees = { TIERS, tierOf, icon, listFor, profileMap, takeFresh, count, esc };
})();
