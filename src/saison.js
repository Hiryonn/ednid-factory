// Ednid Factory — onglet Saison : défis limités dans le temps, classement entre amis,
// succès saisonniers et récap de fin d'année « Ednid Wrapped ».
//
// Données locales : compteurs jour par jour tenus par le launcher (main.js : state.daily,
// state.tops), alimentés par le temps d'utilisation et les compteurs des logiciels
// (sdk/ednid-link.js : music_seconds, anime_episodes_completed, photodraw_exports…).
// Défis : challenges.json du dépôt. Classement : table launcher_challenges (amis seulement),
// récap partagé : table launcher_wrapped (supabase/launcher.sql).
(function () {
  'use strict';

  const Z = {
    defs: null, // { season, challenges }
    data: null, // { daily, tops, challengesDone, today }
    loading: false,
    messages: new Map(), // fenêtre -> { n, at } (messages Midcord comptés dans Supabase)
    board: new Map(), // id de défi (avec la semaine) -> lignes des amis
    seasonBoard: null, // [{ user_id, done }]
    boardError: '',
    boardAt: 0,
    pushed: new Map(), // id -> dernière valeur envoyée
    pushAt: 0,
    wrappedYear: null, // récap ouvert
    wrappedMessages: new Map(), // année -> nombre | 'loading'
    sharing: false,
  };
  let C = null; // contexte fourni par renderer.js
  const sb = () => (window.Social && Social.signedIn && Social.client) || null;
  const me = () => (window.Social && Social.me) || null;
  const esc = (s) => (C ? C.esc(s) : String(s ?? ''));

  // ---------------------------------------------------------------------------
  // Dates (jours locaux « AAAA-MM-JJ »)
  // ---------------------------------------------------------------------------
  const pad2 = (n) => String(n).padStart(2, '0');
  const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const parseDay = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
  const fmtDay = (d) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

  function timeLeft(end) {
    const ms = addDays(end, 1) - Date.now();
    if (ms <= 0) return 'terminé';
    const d = Math.floor(ms / 86400000);
    const h = Math.floor((ms % 86400000) / 3600000);
    return d >= 1 ? `encore ${d} j${h ? ` ${h} h` : ''}` : `encore ${Math.max(1, h)} h`;
  }

  // ---------------------------------------------------------------------------
  // Défis : définitions -> instances (un défi de la semaine = une instance par semaine)
  // ---------------------------------------------------------------------------
  const METRICS = /^(stat:[a-z0-9_]{1,40}|time:\*|time:[a-z0-9][a-z0-9-]*|days|messages)$/;

  function season() {
    const s = Z.defs && Z.defs.season;
    if (!s || !s.id) return null;
    const start = parseDay(s.start);
    const end = parseDay(s.end);
    return start && end ? { ...s, startD: start, endD: end } : null;
  }

  /** Instances des défis de la saison : en cours, et terminées (pour le classement). */
  function instances(now = new Date()) {
    const s = season();
    if (!s) return [];
    const today = parseDay(dayKey(now));
    const out = [];
    for (const def of (Z.defs && Z.defs.challenges) || []) {
      if (!def || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(String(def.id || '')) || !METRICS.test(String(def.metric || '')) || !(Number(def.goal) > 0)) continue;
      if (def.repeat === 'week') {
        const from = monday(today);
        const to = addDays(from, 6);
        if (to < s.startD || from > s.endD) continue;
        const start = from < s.startD ? s.startD : from;
        const end = to > s.endD ? s.endD : to;
        out.push({ def, key: `${def.id}@${dayKey(from)}`, start, end, weekly: true, active: true });
      } else {
        const start = parseDay(def.start) || s.startD;
        const end = parseDay(def.end) || s.endD;
        if (!start || !end) continue;
        out.push({ def, key: def.id, start, end, weekly: false, active: today >= start && today <= end, upcoming: today < start });
      }
    }
    return out;
  }

  function sumDays(from, to, fn) {
    const daily = (Z.data && Z.data.daily) || {};
    const a = dayKey(from);
    const b = dayKey(to);
    let n = 0;
    for (const [k, v] of Object.entries(daily)) if (k >= a && k <= b && v) n += fn(v) || 0;
    return n;
  }
  const timeOf = (v) => Object.values(v.t || {}).reduce((x, y) => x + y, 0);

  function progressOf(inst) {
    const m = inst.def.metric;
    const end = inst.end;
    if (m === 'messages') {
      const c = Z.messages.get(inst.key);
      if (!c || Date.now() - c.at > 5 * 60 * 1000) countMessages(inst.key, inst.start, addDays(end, 1));
      return c ? c.n : null;
    }
    if (m === 'days') return sumDays(inst.start, end, (v) => (timeOf(v) >= 300 ? 1 : 0));
    if (m === 'time:*') return sumDays(inst.start, end, timeOf);
    if (m.startsWith('time:')) {
      const id = m.slice(5);
      return sumDays(inst.start, end, (v) => (v.t || {})[id] || 0);
    }
    const key = m.slice(5);
    return sumDays(inst.start, end, (v) => (v.s || {})[key] || 0);
  }

  const isHours = (def) => def.unit === 'hours';
  function fmtValue(def, v) {
    if (v == null) return '…';
    if (isHours(def)) {
      const h = v / 3600;
      return `${h >= 10 ? Math.floor(h) : (Math.floor(h * 10) / 10).toString().replace('.', ',')} h`;
    }
    return String(Math.floor(v));
  }

  // Messages envoyés dans Midcord pendant la fenêtre (Supabase, même compte)
  async function countMessages(key, from, to) {
    const client = sb();
    const u = me();
    if (!client || !u) return;
    const prev = Z.messages.get(key);
    if (prev && prev.loading) return;
    Z.messages.set(key, { ...(prev || { n: null }), loading: true, at: Date.now() });
    try {
      const { count, error } = await client
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .eq('author_id', u.id)
        .gte('created_at', from.toISOString())
        .lt('created_at', to.toISOString());
      if (error) throw error;
      Z.messages.set(key, { n: count || 0, at: Date.now() });
    } catch {
      Z.messages.set(key, { n: prev ? prev.n : null, at: Date.now() });
    }
    check();
    C && C.rerender();
  }

  // ---------------------------------------------------------------------------
  // Réussite : succès saisonnier, fil des amis, classement
  // ---------------------------------------------------------------------------
  const done = () => (Z.data && Z.data.challengesDone) || {};

  async function check() {
    if (!Z.defs || !Z.data) return;
    const s = season();
    for (const inst of instances()) {
      if (!inst.active) continue;
      const v = progressOf(inst);
      if (v == null || v < Number(inst.def.goal) || done()[inst.key]) continue;
      const r = await C.api.challengeDone({ id: inst.key, title: inst.def.title, description: inst.def.description || '', icon: inst.def.icon || '🏅', season: s ? s.name : '' });
      if (!r || !r.ok) continue;
      Z.data.challengesDone = { ...done(), [inst.key]: r.done };
      C.notify({ title: `${inst.def.icon || '🏅'} Défi réussi : ${inst.def.title}`, body: s ? `Succès de la ${s.name}.` : 'Succès saisonnier débloqué.', nav: { view: 'season' } });
      if (window.Social && Social.signedIn) {
        Social.postEvent({ type: 'achievement', id: null, name: 'Ednid Factory', kind: 'software', data: { key: 'season:' + inst.key, title: inst.def.title, description: inst.def.description || '' } });
      }
    }
    pushProgress();
  }

  // Avancement envoyé pour le classement (au plus toutes les 2 min, seulement s'il a changé)
  async function pushProgress(force = false) {
    const client = sb();
    const u = me();
    const s = season();
    if (!client || !u || !s || Z.boardError) return;
    if (window.EDNID_ANDROID) return; // les compteurs sont sur le PC : ne pas remettre l'avancement à zéro
    if (!force && Date.now() - Z.pushAt < 2 * 60 * 1000) return;
    Z.pushAt = Date.now();
    const rows = [];
    for (const inst of instances()) {
      if (!inst.active) continue;
      const v = progressOf(inst);
      if (v == null) continue;
      const progress = Math.round(Math.min(v, 1e8) * 100) / 100;
      if (Z.pushed.get(inst.key) === progress) continue;
      const d = done()[inst.key];
      rows.push({ user_id: u.id, challenge_id: inst.key, season_id: s.id, progress, goal: Number(inst.def.goal), completed_at: d ? d.at : null, updated_at: new Date().toISOString() });
    }
    if (!rows.length) return;
    const { error } = await client.from('launcher_challenges').upsert(rows, { onConflict: 'user_id,challenge_id' });
    if (error) {
      Z.boardError = friendly(error);
      return;
    }
    for (const r of rows) Z.pushed.set(r.challenge_id, r.progress);
    loadBoard(true);
  }

  function friendly(error) {
    const m = String((error && (error.message || error.details)) || error || '');
    if (/launcher_challenges|launcher_wrapped/.test(m) && /(does not exist|Could not find|schema cache)/i.test(m)) {
      return "Le classement n'est pas encore activé sur le serveur : relance supabase/launcher.sql dans Supabase (une fois).";
    }
    if (/Failed to fetch|NetworkError/i.test(m)) return 'Pas de connexion à Internet.';
    return m || 'Erreur inconnue';
  }

  async function loadBoard(force = false) {
    const client = sb();
    const s = season();
    if (!client || !s) return;
    if (!force && Date.now() - Z.boardAt < 60 * 1000) return;
    Z.boardAt = Date.now();
    const keys = instances().map((i) => i.key);
    try {
      const [cur, all] = await Promise.all([
        client.from('launcher_challenges').select('user_id, challenge_id, progress, goal, completed_at').in('challenge_id', keys.length ? keys : ['-']).eq('season_id', s.id),
        client.from('launcher_challenges').select('user_id, completed_at').eq('season_id', s.id).not('completed_at', 'is', null),
      ]);
      if (cur.error) throw cur.error;
      if (all.error) throw all.error;
      Z.board = new Map();
      for (const r of cur.data || []) {
        const list = Z.board.get(r.challenge_id) || [];
        list.push(r);
        Z.board.set(r.challenge_id, list);
      }
      const per = new Map();
      for (const r of all.data || []) per.set(r.user_id, (per.get(r.user_id) || 0) + 1);
      Z.seasonBoard = [...per.entries()].map(([user_id, n]) => ({ user_id, done: n })).sort((a, b) => b.done - a.done);
      Z.boardError = '';
      const ids = [...new Set([...(cur.data || []), ...(all.data || [])].map((r) => r.user_id))];
      if (ids.length && Social.ensureProfiles) await Social.ensureProfiles(ids);
    } catch (e) {
      Z.boardError = friendly(e);
    }
    C && C.rerender();
  }

  // ---------------------------------------------------------------------------
  // Succès saisonniers sur le profil (un par défi et par saison, « ×3 » pour les hebdomadaires)
  // ---------------------------------------------------------------------------
  function seasonalBadges() {
    const groups = new Map();
    for (const [key, d] of Object.entries(done())) {
      const base = key.split('@')[0];
      const g = groups.get(base + '|' + d.season) || { key: `season:${base}:${d.season}`, icon: d.icon || '🏅', name: d.title, desc: d.description, season: d.season, n: 0, at: d.at };
      g.n++;
      if (String(d.at) > String(g.at)) g.at = d.at;
      groups.set(base + '|' + d.season, g);
    }
    return [...groups.values()].map((g) => ({
      key: g.key,
      icon: g.icon,
      name: g.n > 1 ? `${g.name} ×${g.n}` : g.name,
      desc: `${g.desc || ''}${g.season ? ` (${g.season})` : ''}`.trim(),
      at: g.at,
    }));
  }

  // ---------------------------------------------------------------------------
  // Ednid Wrapped : récap de l'année
  // ---------------------------------------------------------------------------
  function wrappedOf(year) {
    const daily = (Z.data && Z.data.daily) || {};
    const days = Object.keys(daily).filter((k) => k.startsWith(year + '-')).sort();
    const entries = C.entries();
    const byId = new Map(entries.map((e) => [e.id, e]));
    const nameOf = (id) => (byId.get(id) && byId.get(id).name) || (C.catalog().find((a) => a.id === id) || {}).name || null;
    // Les compteurs jour par jour existent depuis le launcher 1.8 : la première année,
    // on complète avec les totaux depuis les débuts.
    const since = days[0] || null;
    const partial = !since || since > `${year}-01-15`;
    const perApp = new Map();
    const stats = {};
    const months = new Array(12).fill(0);
    let activeDays = 0;
    let streak = 0;
    let best = 0;
    let prev = null;
    for (const k of days) {
      const v = daily[k] || {};
      let t = 0;
      for (const [id, s] of Object.entries(v.t || {})) {
        perApp.set(id, (perApp.get(id) || 0) + s);
        t += s;
      }
      for (const [key, n] of Object.entries(v.s || {})) stats[key] = (stats[key] || 0) + n;
      months[Number(k.slice(5, 7)) - 1] += t;
      if (t >= 300) {
        activeDays++;
        const d = parseDay(k);
        streak = prev && dayKey(addDays(prev, 1)) === k ? streak + 1 : 1;
        prev = d;
        best = Math.max(best, streak);
      }
    }
    if (partial) {
      for (const e of entries) if (e.installed && (e.playtime || 0) > (perApp.get(e.id) || 0)) perApp.set(e.id, e.playtime);
      for (const st of Object.values((C.state() || {}).appStats || {})) {
        for (const [key, n] of Object.entries(st || {})) if ((Number(n) || 0) > (stats[key] || 0)) stats[key] = Number(n) || 0;
      }
    }
    const apps = [...perApp.entries()]
      .map(([id, seconds]) => ({ id, name: nameOf(id), kind: (byId.get(id) || {}).kind || 'software', seconds: Math.round(seconds) }))
      .filter((a) => a.name && a.seconds >= 60)
      .sort((a, b) => b.seconds - a.seconds);
    const tops = ((Z.data && Z.data.tops) || {})[String(year)] || {};
    const topOf = (key, n = 5) =>
      Object.entries(tops[key] || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([title, v]) => ({ title, value: Math.round(v) }));
    const bestMonth = months.some((x) => x > 0) ? months.indexOf(Math.max(...months)) : -1;
    const challenges = Object.values(done()).filter((d) => String(d.at || '').startsWith(String(year))).length;
    return {
      year,
      name: (me() && (me().display_name || me().username)) || '',
      since: partial ? since : null,
      totalSeconds: apps.reduce((n, a) => n + a.seconds, 0),
      apps: apps.slice(0, 5),
      tracks: topOf('music_seconds'),
      animeTitles: topOf('anime_series_completed'),
      musicSeconds: Math.round(stats.music_seconds || 0),
      episodes: Math.round(stats.anime_episodes_completed || 0),
      animeCompleted: Math.round(stats.anime_series_completed || 0),
      exports: Math.round(stats.photodraw_exports || 0),
      messages: null,
      activeDays,
      bestStreak: best,
      bestMonth: bestMonth >= 0 ? MONTHS[bestMonth] : null,
      challenges,
    };
  }

  async function wrappedMessages(year) {
    const client = sb();
    const u = me();
    if (!client || !u || Z.wrappedMessages.has(year)) return;
    Z.wrappedMessages.set(year, 'loading');
    try {
      const { count, error } = await client
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .eq('author_id', u.id)
        .gte('created_at', new Date(year, 0, 1).toISOString())
        .lt('created_at', new Date(year + 1, 0, 1).toISOString());
      if (error) throw error;
      Z.wrappedMessages.set(year, count || 0);
    } catch {
      Z.wrappedMessages.set(year, null);
    }
    C.rerender();
  }

  const fmtH = (sec) => {
    const h = sec / 3600;
    if (h >= 10) return `${Math.round(h)} h`;
    if (h >= 1) return `${(Math.round(h * 10) / 10).toString().replace('.', ',')} h`;
    return `${Math.max(1, Math.round(sec / 60))} min`;
  };
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

  /** Le récap en HTML (aussi utilisé tel quel par Midcord, avec les mêmes données). */
  function wrappedHtml(w) {
    const maxApp = Math.max(1, ...w.apps.map((a) => a.seconds));
    const tiles = [
      w.musicSeconds ? ['🎧', fmtH(w.musicSeconds), 'de musique dans Spot-On'] : null,
      w.animeCompleted ? ['📺', plural(w.animeCompleted, 'animé terminé', 'animés terminés'), w.episodes ? plural(w.episodes, 'épisode', 'épisodes') + ' en tout' : 'dans AniWatch'] : w.episodes ? ['🍿', plural(w.episodes, 'épisode', 'épisodes'), 'dans AniWatch'] : null,
      w.exports ? ['🖌', plural(w.exports, 'image exportée', 'images exportées'), 'dans PhotoDraw'] : null,
      w.messages != null ? ['💬', plural(w.messages, 'message', 'messages'), 'envoyés dans Midcord'] : null,
      w.activeDays ? ['📅', plural(w.activeDays, 'jour actif', 'jours actifs'), w.bestStreak > 1 ? `série record : ${w.bestStreak} jours` : ''] : null,
      w.challenges ? ['🏅', plural(w.challenges, 'défi réussi', 'défis réussis'), 'dans les saisons Ednid'] : null,
    ].filter(Boolean);
    return `<div class="wr-card">
      <div class="wr-head"><div class="wr-kicker">Ednid Wrapped</div><div class="wr-year">${esc(w.year)}</div>
        ${w.name ? `<div class="wr-name">L'année de ${esc(w.name)}</div>` : ''}</div>
      <div class="wr-big"><span>${esc(fmtH(w.totalSeconds))}</span>passées dans les logiciels et jeux Ednid${w.bestMonth ? `, surtout en ${esc(w.bestMonth)}` : ''}</div>
      ${
        w.apps.length
          ? `<div class="wr-sec"><h4>Tes logiciels de l'année</h4>${w.apps
              .map((a, i) => `<div class="wr-bar"><span class="wr-rank">${i + 1}</span><span class="wr-label">${esc(a.name)}</span><span class="wr-track"><i style="width:${Math.max(4, Math.round((a.seconds / maxApp) * 100))}%"></i></span><span class="wr-val">${esc(fmtH(a.seconds))}</span></div>`)
              .join('')}</div>`
          : ''
      }
      ${
        w.tracks.length
          ? `<div class="wr-sec"><h4>Morceaux les plus écoutés</h4><ol class="wr-list">${w.tracks
              .map((t) => `<li><span>${esc(t.title)}</span><small>${esc(fmtH(t.value))}</small></li>`)
              .join('')}</ol></div>`
          : ''
      }
      ${
        w.animeTitles.length
          ? `<div class="wr-sec"><h4>Animés terminés</h4><ol class="wr-list">${w.animeTitles.map((t) => `<li><span>${esc(t.title)}</span></li>`).join('')}</ol></div>`
          : ''
      }
      ${tiles.length ? `<div class="wr-tiles">${tiles.map(([i, a, b]) => `<div class="wr-tile"><span class="wr-ic">${i}</span><b>${esc(a)}</b><small>${esc(b)}</small></div>`).join('')}</div>` : ''}
      ${w.since ? `<div class="wr-foot">Compté jour par jour depuis le ${esc(fmtDay(parseDay(w.since)))} ; avant, les totaux depuis tes débuts.</div>` : ''}
    </div>`;
  }

  // Lien du récap (page docs/wrapped.html ; Midcord l'affiche en carte)
  const wrappedLink = (uid, year) => `https://hiryonn.github.io/ednid-factory/wrapped.html#${uid}/${year}`;

  async function shareWrapped(year) {
    const client = sb();
    const u = me();
    if (!client || !u) return C.toast('Connecte-toi (onglet Amis) pour partager ton récap dans Midcord.', true);
    if (window.EDNID_ANDROID) return C.toast('Partage ton récap depuis ton PC : c\'est là que ton temps est compté.', true);
    Z.sharing = true;
    C.rerender();
    try {
      const w = wrappedOf(year);
      const m = Z.wrappedMessages.get(year);
      w.messages = typeof m === 'number' ? m : null;
      const { error } = await client.from('launcher_wrapped').upsert({ user_id: u.id, year, data: w, updated_at: new Date().toISOString() }, { onConflict: 'user_id,year' });
      if (error) throw error;
      const link = wrappedLink(u.id, year);
      await navigator.clipboard.writeText(link).catch(() => {});
      C.toast('Lien de ton Ednid Wrapped copié : colle-le dans une discussion Midcord.');
      // Midcord installé : on l'ouvre pour coller le lien tout de suite
      const chat = C.entries().find((e) => e.id === 'ednid-chat' && e.installed);
      if (chat) C.api.launch('ednid-chat');
    } catch (e) {
      C.toast(friendly(e), true);
    } finally {
      Z.sharing = false;
      C.rerender();
    }
  }

  function wrappedText(w) {
    const lines = [`✨ Mon Ednid Wrapped ${w.year}`, `⏱ ${fmtH(w.totalSeconds)} dans les logiciels Ednid`];
    if (w.apps[0]) lines.push(`🥇 ${w.apps[0].name} (${fmtH(w.apps[0].seconds)})`);
    if (w.tracks[0]) lines.push(`🎧 Morceau n°1 : ${w.tracks[0].title}`);
    if (w.animeCompleted) lines.push(`📺 ${plural(w.animeCompleted, 'animé terminé', 'animés terminés')}`);
    if (w.exports) lines.push(`🖌 ${plural(w.exports, 'image exportée', 'images exportées')}`);
    if (w.messages != null) lines.push(`💬 ${plural(w.messages, 'message', 'messages')} dans Midcord`);
    return lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // Affichage
  // ---------------------------------------------------------------------------
  function boardHtml(inst) {
    const rows = (Z.board.get(inst.key) || []).slice().sort((a, b) => b.progress - a.progress);
    if (!rows.length) return '';
    const goal = Number(inst.def.goal);
    const u = me();
    return `<ol class="zs-board">${rows
      .slice(0, 6)
      .map(
        (r) => `<li class="${u && r.user_id === u.id ? 'me' : ''}">${Social.avatar(r.user_id, 22, false)}<span class="zs-who">${esc(u && r.user_id === u.id ? 'Toi' : Social.nameOf(r.user_id))}</span>
          <span class="zs-mini"><i style="width:${Math.min(100, Math.round((r.progress / goal) * 100))}%"></i></span>
          <span class="zs-val">${r.completed_at ? '✓' : esc(fmtValue(inst.def, r.progress))}</span></li>`
      )
      .join('')}</ol>`;
  }

  function challengeCard(inst) {
    const def = inst.def;
    const v = progressOf(inst);
    const goal = Number(def.goal);
    const d = done()[inst.key];
    const pct = v == null ? 0 : Math.min(100, Math.round((v / goal) * 100));
    const needsAccount = def.metric === 'messages' && !sb();
    const when = inst.upcoming ? `à partir du ${fmtDay(inst.start)}` : inst.active ? `${inst.weekly ? 'cette semaine · ' : ''}${timeLeft(inst.end)}` : 'terminé';
    return `<div class="zs-ch ${d ? 'done' : ''} ${inst.active ? '' : 'off'}">
      <div class="zs-ch-head"><span class="zs-ic">${esc(def.icon || '🏅')}</span>
        <div class="zs-ch-txt"><b>${esc(def.title)}</b><small>${esc(def.description || '')}</small><span class="zs-when">${esc(when)}</span></div></div>
      <div class="zs-progress"><i style="width:${d ? 100 : pct}%"></i></div>
      <div class="zs-ch-foot">${
        d
          ? `<span class="badge ok">Réussi le ${esc(C.fmtDate(d.at))}</span>`
          : needsAccount
          ? '<span class="muted small">Connecte-toi pour compter tes messages Midcord.</span>'
          : `<span><b>${esc(fmtValue(def, v))}</b> / ${esc(fmtValue(def, goal))}</span>`
      }</div>
      ${sb() ? boardHtml(inst) : ''}
    </div>`;
  }

  function seasonBoardHtml() {
    if (!sb()) return '<p class="muted">Connecte-toi (onglet Amis) pour comparer tes défis avec ceux de tes amis.</p>';
    if (Z.boardError) return `<p class="form-error">${esc(Z.boardError)}</p>`;
    const rows = Z.seasonBoard || [];
    const u = me();
    if (!rows.length) return '<p class="muted">Personne n\'a encore réussi de défi cette saison : à toi de commencer !</p>';
    return `<ol class="zs-board big">${rows
      .slice(0, 10)
      .map(
        (r, i) => `<li class="${u && r.user_id === u.id ? 'me' : ''}"><span class="zs-pos">${i + 1}</span>${Social.avatar(r.user_id, 28, false)}
          <span class="zs-who">${esc(u && r.user_id === u.id ? 'Toi' : Social.nameOf(r.user_id))}</span><span class="zs-val">${esc(plural(r.done, 'défi', 'défis'))}</span></li>`
      )
      .join('')}</ol>`;
  }

  // Le récap de l'année en cours est proposé à partir du 1er décembre, celui de l'an passé jusqu'à fin janvier
  function wrappedYears() {
    const now = new Date();
    const y = now.getFullYear();
    const out = [];
    if (now.getMonth() === 11) out.push(y);
    if (now.getMonth() === 0) out.push(y - 1);
    return out;
  }

  function wrappedSection() {
    const years = wrappedYears();
    const y = Z.wrappedYear || years[0] || new Date().getFullYear();
    if (Z.wrappedYear) {
      wrappedMessages(Z.wrappedYear);
      const w = wrappedOf(Z.wrappedYear);
      const m = Z.wrappedMessages.get(Z.wrappedYear);
      w.messages = typeof m === 'number' ? m : null;
      return `<div class="zs-wrapped-open">
        ${wrappedHtml(w)}
        <div class="zs-actions">
          <button class="btn zs-share" data-zact="wrapped-share" ${Z.sharing ? 'disabled' : ''}>${Z.sharing ? 'Partage…' : '↗ Partager dans Midcord'}</button>
          <button class="mini-btn" data-zact="wrapped-copy">Copier en texte</button>
          <button class="mini-btn" data-zact="wrapped-close">Fermer</button>
        </div></div>`;
    }
    return `<div class="zs-wrapped-teaser">
        <div><div class="wr-kicker">Ednid Wrapped</div><h3>Ton année ${esc(y)} en un coup d'œil</h3>
        <p class="muted">Temps passé par logiciel, morceaux les plus écoutés, animés terminés, images exportées et messages envoyés. À partager dans Midcord.</p></div>
        <button class="btn" data-zact="wrapped-open" data-year="${esc(y)}">${years.length ? 'Voir mon récap' : 'Aperçu de mon année'}</button>
      </div>`;
  }

  function html() {
    if (!Z.defs && !Z.loading) load();
    const s = season();
    const list = instances();
    const active = list.filter((i) => i.active);
    const later = list.filter((i) => i.upcoming);
    const ended = list.filter((i) => !i.active && !i.upcoming);
    if (sb()) loadBoard();
    const nDone = Object.values(done()).filter((d) => s && d.season === s.name).length;
    return `<div class="store season-page">
      ${wrappedSection()}
      <div class="store-head"><div><h2>${s ? esc(s.name) : 'Saison'}</h2>
        <div class="sub">${
          s
            ? `Du ${esc(fmtDay(s.startD))} au ${esc(fmtDay(s.endD))} · ${esc(timeLeft(s.endD))} · ${esc(plural(nDone, 'défi réussi', 'défis réussis'))}`
            : Z.loading
            ? 'Chargement des défis…'
            : 'Pas de saison en cours pour l\'instant.'
        }</div></div></div>
      ${active.length ? `<div class="zs-grid">${active.map(challengeCard).join('')}</div>` : s ? '<p class="muted">Aucun défi en cours.</p>' : ''}
      ${later.length ? `<div class="section-title">Bientôt</div><div class="zs-grid">${later.map(challengeCard).join('')}</div>` : ''}
      ${ended.length ? `<div class="section-title">Terminés</div><div class="zs-grid">${ended.map(challengeCard).join('')}</div>` : ''}
      ${s ? `<div class="section-title">Classement de la saison entre amis</div><div class="card">${seasonBoardHtml()}</div>` : ''}
    </div>`;
  }

  async function action(act, el) {
    if (act === 'wrapped-open') {
      Z.wrappedYear = Number(el.dataset.year) || new Date().getFullYear();
      return C.rerender();
    }
    if (act === 'wrapped-close') {
      Z.wrappedYear = null;
      return C.rerender();
    }
    if (act === 'wrapped-share') return shareWrapped(Z.wrappedYear);
    if (act === 'wrapped-copy') {
      const w = wrappedOf(Z.wrappedYear);
      const m = Z.wrappedMessages.get(Z.wrappedYear);
      w.messages = typeof m === 'number' ? m : null;
      await navigator.clipboard.writeText(wrappedText(w)).catch(() => {});
      return C.toast('Récap copié.');
    }
  }

  // ---------------------------------------------------------------------------
  // Chargement
  // ---------------------------------------------------------------------------
  async function load() {
    if (Z.loading) return;
    Z.loading = true;
    try {
      const [defs, data] = await Promise.all([C.api.getChallenges(), C.api.seasonData()]);
      Z.defs = defs;
      Z.data = data;
    } catch {
      /* on réessaiera */
    }
    Z.loading = false;
    check();
    C.rerender();
  }

  function setup(ctx) {
    C = ctx;
    load();
    if (C.api.onSeasonData) {
      C.api.onSeasonData((d) => {
        Z.data = d;
        check();
      });
    }
    // Le temps passe : avancement relu et défis vérifiés chaque minute ; défis relus toutes les heures
    setInterval(async () => {
      try {
        Z.data = await C.api.seasonData();
      } catch {
        /* */
      }
      check();
      if (C.visible()) C.rerender();
    }, 60 * 1000);
    setInterval(async () => {
      try {
        Z.defs = await C.api.getChallenges();
      } catch {
        /* */
      }
    }, 60 * 60 * 1000);
  }

  // Connexion / déconnexion du compte : classement à recharger
  function onAccount() {
    Z.board = new Map();
    Z.seasonBoard = null;
    Z.boardAt = 0;
    Z.boardError = '';
    Z.pushed.clear();
    Z.pushAt = 0;
    Z.messages.clear();
    Z.wrappedMessages.clear();
    if (sb()) pushProgress(true);
  }

  window.Saison = {
    setup,
    html,
    action,
    seasonalBadges,
    onAccount,
    // pour les tests
    _z: Z,
    _instances: instances,
    _progressOf: progressOf,
    _wrappedOf: wrappedOf,
    _wrappedHtml: wrappedHtml,
  };
})();
