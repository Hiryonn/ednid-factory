// Ednid Factory — Atelier communautaire : jeux et logiciels publiés par la communauté.
// Données : tables atelier_* du projet Supabase (supabase/atelier.sql).
// Les fichiers sont sur GitHub (Releases du dépôt ednid-jeux de chaque créateur) ;
// le créateur affiché est le propriétaire GitHub de ce dépôt.
// Chaque publication attend la validation d'un développeur (mode développeur) avant
// d'être visible par tous.
(function () {
  'use strict';
  const A = {
    games: [],
    loaded: false,
    loading: false,
    error: null,
    sort: 'recent',
    madeWith: '',
    kind: '', // '' (tout), 'game' ou 'software'
    search: '',
    modOnly: false,
    selected: null,
    comments: {}, // id du jeu -> [commentaires]
    myRatings: {}, // id du jeu -> étoiles
    myReports: new Set(),
    stats: {}, // id du jeu -> statistiques (créateur)
    isMod: false,
    isDev: false, // mode développeur (vérifié par le serveur)
    reportOpen: false,
  };
  let C = null; // contexte fourni par renderer.js
  const sb = () => (window.Social && Social.client) || null;
  const me = () => (window.Social && Social.me) || null;

  function setup(ctx) {
    C = ctx;
  }

  function friendly(error) {
    const m = String((error && (error.message || error.details)) || error || '');
    if (/atelier_\w+/.test(m) && /(does not exist|Could not find|schema cache)/i.test(m)) {
      return "L'Atelier n'est pas encore activé sur le serveur (script supabase/atelier.sql à exécuter une fois).";
    }
    if (/Failed to fetch|NetworkError/i.test(m)) return 'Pas de connexion à Internet.';
    if (/duplicate key|23505/.test(m)) return 'Déjà fait.';
    return m || 'Erreur inconnue';
  }

  async function load(force = false) {
    if (!sb()) {
      A.error = "L'Atelier n'est pas disponible dans cette version.";
      return C.rerender();
    }
    if (A.loading || (A.loaded && !force)) return;
    A.loading = true;
    C.rerender();
    const { data, error } = await sb().rpc('atelier_list');
    A.loading = false;
    if (error) {
      A.error = friendly(error);
      return C.rerender();
    }
    A.error = null;
    A.games = data || [];
    A.loaded = true;
    await Social.ensureProfiles(A.games.map((g) => g.owner)).catch(() => {});
    if (me()) {
      const [mod, dev, mine, reports] = await Promise.all([
        sb().rpc('atelier_is_moderator'),
        sb().rpc('launcher_is_developer'),
        sb().from('atelier_ratings').select('game_id, stars').eq('user_id', me().id),
        sb().from('atelier_reports').select('game_id').eq('user_id', me().id),
      ]);
      A.isMod = !!mod.data;
      A.isDev = !dev.error && !!dev.data;
      A.myRatings = Object.fromEntries((mine.data || []).map((r) => [r.game_id, r.stars]));
      A.myReports = new Set((reports.data || []).map((r) => r.game_id));
    } else {
      A.isMod = false;
      A.isDev = false;
      A.myRatings = {};
    }
    C.onGames(A.games);
    C.rerender();
  }

  const game = (id) => A.games.find((g) => g.id === id);
  // Créateur = propriétaire GitHub du fichier publié (calculé par le serveur)
  const creatorOf = (g) => g.creator || (/^https:\/\/github\.com\/([A-Za-z0-9-]+)\//.exec(g.download || '') || [])[1] || Social.nameOf(g.owner);
  const isSoft = (g) => g.kind === 'software';
  const noun = (g) => (isSoft(g) ? 'logiciel' : 'jeu');
  const approved = (g) => !g.status || g.status === 'approved';
  const statusBadge = (g) =>
    g.status === 'pending'
      ? '<span class="badge soon at-flag">En attente de validation</span>'
      : g.status === 'refused'
      ? '<span class="badge upd at-flag">Refusé</span>'
      : g.hidden
      ? '<span class="badge upd at-flag">Masqué</span>'
      : g.report_count
      ? `<span class="badge upd at-flag">${g.report_count} signalement(s)</span>`
      : '';
  const shareInfo = (g) => ({
    name: g.name,
    version: g.version,
    download: g.download,
    sha256: g.sha256,
    executable: g.executable,
    author: creatorOf(g),
    kind: g.kind || 'game',
    description: g.description,
    madeWith: g.made_with,
    cover: g.cover_url,
    size: g.size,
  });

  function stars(n, { interactive = false, mine = 0 } = {}) {
    if (interactive) {
      return `<span class="stars pick">${[1, 2, 3, 4, 5]
        .map((i) => `<button data-aact="rate" data-stars="${i}" class="${i <= mine ? 'on' : ''}" title="${i} étoile${i > 1 ? 's' : ''}">★</button>`)
        .join('')}</span>`;
    }
    const v = Number(n) || 0;
    return `<span class="stars" title="${v ? v.toString().replace('.', ',') + ' / 5' : 'Pas encore noté'}">${[1, 2, 3, 4, 5]
      .map((i) => `<i class="${i <= Math.round(v) ? 'on' : ''}">★</i>`)
      .join('')}</span>`;
  }

  function cover(g, h = 130) {
    const bg = g.cover_url
      ? `background-image:url('${C.esc(g.cover_url)}')`
      : `background:linear-gradient(135deg, hsl(${hueOf(g.id)} 45% 38%), #0f1117)`;
    return `<div class="cover" style="height:${h}px;${bg}"></div>`;
  }
  function hueOf(id) {
    let h = 0;
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }

  function filtered() {
    const q = A.search.toLowerCase();
    let list = A.games.filter(
      (g) =>
        (!A.madeWith || g.made_with === A.madeWith) &&
        (!A.kind || (g.kind || 'game') === A.kind) &&
        (!q || g.name.toLowerCase().includes(q) || Social.nameOf(g.owner).toLowerCase().includes(q) || creatorOf(g).toLowerCase().includes(q))
    );
    if (A.modOnly) list = list.filter((g) => g.hidden || g.report_count > 0 || !approved(g));
    const by = {
      recent: (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
      rating: (a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0) || b.ratings - a.ratings,
      players: (a, b) => b.players - a.players,
    }[A.sort];
    return [...list].sort(by);
  }

  function tile(g) {
    const editor = g.made_with ? C.softwareName(g.made_with) : null;
    return `
      <button class="tile at-tile" data-aact="open" data-id="${C.esc(g.id)}">
        ${cover(g)}
        <div class="body">
          <div class="title">${C.esc(g.name)}</div>
          <div class="tl">${isSoft(g) ? 'Logiciel' : 'Jeu'} · par ${C.esc(creatorOf(g))}${editor ? ` · ${C.esc(editor)}` : ''}</div>
          <div class="foot">
            <span>${stars(g.rating)} <span class="muted">${g.ratings ? `(${g.ratings})` : ''}</span></span>
            <span class="muted">👥 ${g.players}</span>
          </div>
          ${statusBadge(g)}
        </div>
      </button>`;
  }

  function listHtml() {
    const editors = [...new Set(A.games.map((g) => g.made_with).filter(Boolean))];
    const list = filtered();
    return `
      <div class="store atelier">
        <div class="store-head"><div><h2>Atelier</h2>
          <div class="sub">Les jeux et logiciels créés par la communauté. Chaque publication est vérifiée avant d'être visible par tous.</div></div>
          <button class="btn install" data-aact="how">+ Publier</button></div>
        <div class="at-tools">
          <div class="filters">
            ${[['', 'Tout'], ['game', 'Jeux'], ['software', 'Logiciels']]
              .map(([k, l]) => `<button class="chip ${A.kind === k ? 'active' : ''}" data-aact="kind" data-kind="${k}">${l}</button>`)
              .join('')}
          </div>
          <div class="filters">
            ${editors.length ? `<button class="chip ${A.madeWith ? '' : 'active'}" data-aact="editor" data-editor="">Tous les éditeurs</button>` : ''}
            ${editors.map((m) => `<button class="chip ${A.madeWith === m ? 'active' : ''}" data-aact="editor" data-editor="${C.esc(m)}">${C.esc(C.softwareName(m))}</button>`).join('')}
          </div>
          <input class="search" id="atSearch" type="search" placeholder="Rechercher un jeu, un logiciel ou un créateur…" value="${C.esc(A.search)}" />
          <select id="atSort">
            <option value="recent" ${A.sort === 'recent' ? 'selected' : ''}>Les plus récents</option>
            <option value="rating" ${A.sort === 'rating' ? 'selected' : ''}>Les mieux notés</option>
            <option value="players" ${A.sort === 'players' ? 'selected' : ''}>Les plus joués</option>
          </select>
          ${A.isMod ? `<label class="toggle"><input type="checkbox" id="atModOnly" ${A.modOnly ? 'checked' : ''} /><span>À modérer</span></label>` : ''}
        </div>
        ${
          A.error
            ? `<div class="card warn" style="margin-top:20px">${C.esc(A.error)} <button class="link" data-aact="reload">Réessayer</button></div>`
            : A.loading && !A.loaded
            ? '<div class="empty" style="height:auto;padding:60px 0">Chargement de l\'Atelier…</div>'
            : list.length
            ? `<div class="grid" style="margin-top:20px">${list.map(tile).join('')}</div>`
            : `<div class="empty" style="height:auto;padding:60px 0">${A.games.length ? 'Rien ne correspond.' : "Rien n'est publié pour l'instant. Sois le premier !"}</div>`
        }
      </div>`;
  }

  function fmtPlay(sec) {
    sec = Number(sec) || 0;
    if (!sec) return '0 min';
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return h ? `${h} h ${m} min` : `${m} min`;
  }

  function statsCard(g) {
    const st = A.stats[g.id];
    if (!st) return `<div class="card"><h3>Statistiques</h3><p class="muted">Chargement…</p></div>`;
    if (st.error) return `<div class="card"><h3>Statistiques</h3><p class="muted">${C.esc(st.error)}</p></div>`;
    const versions = Object.entries(st.versions || {}).sort((a, b) => b[1] - a[1]);
    const total = versions.reduce((n, [, v]) => n + v, 0) || 1;
    return `<div class="card"><h3>Statistiques (visibles par toi seul)</h3>
      <div class="at-stats">
        <div><b>${st.installs}</b><span>installations</span></div>
        <div><b>${st.players}</b><span>joueurs</span></div>
        <div><b>${C.esc(fmtPlay(st.avgPlaytime))}</b><span>temps moyen</span></div>
        <div><b>${C.esc(fmtPlay(st.totalPlaytime))}</b><span>temps total</span></div>
      </div>
      ${
        versions.length
          ? `<div class="j-title">Versions installées</div>${versions
              .map(([v, n]) => `<div class="at-bar"><span>${C.esc(v)}</span><i style="width:${Math.round((n / total) * 100)}%"></i><em>${n}</em></div>`)
              .join('')}`
          : ''
      }
      <p class="muted small">Calculées à partir des bibliothèques Ednid Factory (comme le temps de jeu vu par les amis). Les bibliothèques privées et la tienne ne sont pas comptées.${
        st.lastPlayed ? ` Dernière partie : ${C.esc(C.fmtDate(st.lastPlayed))}.` : ''
      }</p></div>`;
  }

  function commentsCard(g) {
    const list = A.comments[g.id];
    const mine = me();
    const canDelete = (c) => mine && (c.user_id === mine.id || g.owner === mine.id || A.isMod);
    return `<div class="card"><h3>Commentaires${list ? ` (${list.length})` : ''}</h3>
      ${
        mine
          ? `<form class="at-comment" data-sform="atc-${C.esc(g.id)}"><textarea class="input" name="body" maxlength="1000" rows="2" placeholder="Ton avis sur ${C.esc(g.name)}…"></textarea>
             <button class="mini-btn ok" type="submit">Envoyer</button></form>`
          : '<p class="muted small">Connecte-toi (en haut à droite) pour noter et commenter.</p>'
      }
      ${
        !list
          ? '<p class="muted">Chargement…</p>'
          : list.length
          ? `<ul class="at-comments">${list
              .map(
                (c) => `<li>${Social.avatar(c.user_id, 30, false)}<div><div class="h-head"><b>${C.esc(Social.nameOf(c.user_id))}</b>
                  <span class="h-date">${C.esc(C.fmtDate(c.created_at))}</span>
                  ${canDelete(c) ? `<button class="link" data-aact="del-comment" data-cid="${C.esc(c.id)}">Supprimer</button>` : ''}</div>
                  <p>${C.esc(c.body)}</p></div></li>`
              )
              .join('')}</ul>`
          : '<p class="muted">Pas encore de commentaire.</p>'
      }</div>`;
  }

  function detailHtml(g) {
    const mine = me();
    const owner = mine && g.owner === mine.id;
    const entry = C.libraryEntry(g.id);
    const editor = g.made_with ? C.softwareName(g.made_with) : null;
    const actions = [];
    if (entry && entry.installed) actions.push(`<button class="btn play" data-aact="library">Voir dans ma bibliothèque</button>`);
    else actions.push(`<button class="btn install" data-aact="install">Installer</button>`);
    actions.push(`<button class="icon-btn" data-aact="copy-link" style="margin-left:0">🔗 Copier le lien</button>`);
    if (mine && !owner) {
      actions.push(
        A.myReports.has(g.id)
          ? '<span class="muted small">Signalé</span>'
          : `<button class="icon-btn danger" data-aact="report" style="margin-left:0">⚑ Signaler</button>`
      );
    }
    if (owner) actions.push(`<button class="icon-btn danger" data-aact="unpublish" style="margin-left:0">Retirer de l'Atelier</button>`);
    return `
      <div class="store atelier">
        <button class="link" data-aact="back">← Atelier</button>
        <div class="at-head">
          ${cover(g, 200)}
          <div class="at-head-text">
            <h2>${C.esc(g.name)}</h2>
            <div class="at-by">${Social.avatar(g.owner, 26, false)} ${isSoft(g) ? 'Logiciel' : 'Jeu'} par <button class="link" data-link="https://github.com/${C.esc(creatorOf(g))}" title="Voir son profil GitHub"><b>${C.esc(creatorOf(g))}</b></button>${
              Social.nameOf(g.owner).toLowerCase() !== creatorOf(g).toLowerCase() ? ` <span class="muted">(publié par ${C.esc(Social.nameOf(g.owner))})</span>` : ''
            }${editor ? ` · créé avec ${C.esc(editor)}` : ''}</div>
            <div class="at-meta">${stars(g.rating)} <span class="muted">${g.ratings ? `${String(g.rating).replace('.', ',')} / 5 (${g.ratings} note${g.ratings > 1 ? 's' : ''})` : 'pas encore noté'}</span>
              · 👥 ${g.players} joueur${g.players > 1 ? 's' : ''} · v${C.esc(g.version)}${g.size ? ` · ${C.esc(C.fmtBytes(g.size))}` : ''}</div>
            <div class="at-actions">${actions.join('')}</div>
          </div>
        </div>
        ${reviewBox(g, owner)}
        ${
          g.hidden || (g.report_count && (owner || A.isMod))
            ? `<div class="blocked-box" style="margin:16px 0 0">
                <span>${g.hidden ? `⚠ Ce ${noun(g)} est masqué : les joueurs ne le voient plus.` : ''} ${g.report_count ? `${g.report_count} signalement(s).` : ''}
                ${owner && !A.isMod ? ' Xarrin va regarder.' : ''}</span>
                ${A.isMod ? `${g.hidden ? '<button class="mini-btn ok" data-aact="mod" data-mod="show">Remettre en ligne</button>' : '<button class="mini-btn" data-aact="mod" data-mod="hide">Masquer</button>'}
                  <button class="mini-btn" data-aact="mod" data-mod="delete">Supprimer</button>` : ''}
              </div>`
            : A.isMod
            ? `<div class="row" style="margin-top:12px;gap:8px"><span class="muted small">Modération :</span><button class="mini-btn" data-aact="mod" data-mod="hide">Masquer</button><button class="mini-btn" data-aact="mod" data-mod="delete">Supprimer</button></div>`
            : ''
        }
        ${
          A.reportOpen
            ? `<form class="card at-report" data-sform="atr-${C.esc(g.id)}" style="margin-top:16px"><h3>Signaler ce ${noun(g)}</h3>
                <input class="input" name="reason" maxlength="500" placeholder="Pourquoi ? (contenu choquant, virus, vol…)" />
                <div class="row" style="margin-top:10px"><button class="mini-btn ok" type="submit">Envoyer le signalement</button><button class="mini-btn" type="button" data-aact="report-cancel">Annuler</button></div>
                <p class="muted small">À partir de 3 signalements, le ${noun(g)} est masqué en attendant la modération.</p></form>`
            : ''
        }
        <div class="details" style="padding:24px 0 40px">
          <div style="display:flex;flex-direction:column;gap:24px">
            <div class="card"><h3>À propos</h3><p>${C.esc(g.description || 'Pas de description.')}</p></div>
            ${commentsCard(g)}
          </div>
          <div style="display:flex;flex-direction:column;gap:24px">
            ${mine && !owner ? `<div class="card"><h3>Ta note</h3>${stars(0, { interactive: true, mine: A.myRatings[g.id] || 0 })}</div>` : ''}
            ${owner || A.isMod ? statsCard(g) : ''}
            <div class="card"><h3>Infos</h3>
              <div class="meta-row"><span>Type</span><span>${isSoft(g) ? 'Logiciel' : 'Jeu'}</span></div>
              <div class="meta-row"><span>Créateur</span><span>${C.esc(creatorOf(g))}</span></div>
              <div class="meta-row"><span>Version</span><span>${C.esc(g.version)}</span></div>
              <div class="meta-row"><span>Mis à jour</span><span>${C.esc(C.fmtDate(g.updated_at))}</span></div>
              <div class="meta-row"><span>Publié le</span><span>${C.esc(C.fmtDate(g.created_at))}</span></div>
              ${g.size ? `<div class="meta-row"><span>Téléchargement</span><span>${C.esc(C.fmtBytes(g.size))}</span></div>` : ''}
              <div class="meta-row"><span>Hébergé sur</span><span>GitHub</span></div>
            </div>
            <p class="muted small">N'installe que ce que publient des personnes en qui tu as confiance. Un problème ? Utilise « Signaler ».</p>
          </div>
        </div>
      </div>`;
  }

  // Validation : état pour le créateur, boutons pour le développeur
  function reviewBox(g, owner) {
    if (approved(g) || !(owner || A.isMod || A.isDev)) return '';
    const text =
      g.status === 'pending'
        ? `⏳ En attente de validation : ce ${noun(g)} n'est visible que par toi${owner ? '' : ' et son créateur'} tant qu'il n'est pas accepté.`
        : `✖ Publication refusée${g.review_note ? ` : « ${C.esc(g.review_note)} »` : '.'}${owner ? ' Publie une nouvelle version pour la proposer à nouveau.' : ''}`;
    const buttons = A.isDev
      ? `<input class="input" id="atReviewNote" maxlength="500" placeholder="Raison du refus (facultatif)" style="max-width:260px" />
         <button class="mini-btn ok" data-aact="review" data-decision="approve">Accepter</button>
         ${g.status === 'pending' ? '<button class="mini-btn" data-aact="review" data-decision="refuse">Refuser</button>' : ''}`
      : '';
    return `<div class="blocked-box" style="margin:16px 0 0"><span>${text}</span>${buttons}</div>`;
  }

  function html() {
    if (!A.loaded && !A.loading && !A.error) load();
    const g = A.selected && game(A.selected);
    if (A.selected && !g && A.loaded) A.selected = null;
    return g ? detailHtml(g) : listHtml();
  }

  async function openGame(id) {
    A.selected = id;
    A.reportOpen = false;
    C.rerender();
    const g = game(id);
    if (!g) return;
    const { data, error } = await sb().from('atelier_comments').select('*').eq('game_id', id).order('created_at', { ascending: false }).limit(100);
    A.comments[id] = error ? [] : data || [];
    await Social.ensureProfiles(A.comments[id].map((c) => c.user_id)).catch(() => {});
    if (me() && (g.owner === me().id || A.isMod)) {
      const st = await sb().rpc('atelier_stats', { game: id });
      A.stats[id] = st.error ? { error: friendly(st.error) } : st.data;
    }
    C.rerender();
  }

  async function action(act, el) {
    const g = A.selected && game(A.selected);
    let r;
    switch (act) {
      case 'open':
        return openGame(el.dataset.id);
      case 'back':
        A.selected = null;
        return C.rerender();
      case 'reload':
        return load(true);
      case 'editor':
        A.madeWith = el.dataset.editor;
        return C.rerender();
      case 'kind':
        A.kind = el.dataset.kind;
        return C.rerender();
      case 'how':
        return C.toast(
          "Pour publier : mets ton jeu ou ton logiciel dans ton dossier des jeux créés avec un fichier ednid-game.json (\"kind\": \"software\" pour un logiciel), ouvre-le dans la Bibliothèque, puis « Publier dans l'Atelier » (carte Partager). Il sera visible après validation."
        );
      case 'review': {
        const decision = el.dataset.decision;
        const note = (document.getElementById('atReviewNote') || {}).value || '';
        if (decision === 'refuse' && !C.confirmInline(`Refuser ${g.name} ?`)) return;
        const { error } = await sb().rpc('atelier_review', { game: g.id, decision, note });
        if (error) return C.toast(friendly(error), true);
        C.toast(decision === 'approve' ? `${g.name} est accepté : il est maintenant visible par tous.` : `${g.name} a été refusé.`);
        return load(true);
      }
      case 'install':
        return C.installFromAtelier(g, shareInfo(g), true);
      case 'library':
        return C.installFromAtelier(g, shareInfo(g), false);
      case 'copy-link': {
        r = await C.api.shareLinkOf(shareInfo(g));
        if (!r.ok) return C.toast(r.error, true);
        await navigator.clipboard.writeText(r.link).catch(() => {});
        return C.toast('Lien copié : colle-le à un ami (Midcord, Discord…).');
      }
      case 'rate': {
        if (!me()) return;
        const n = Number(el.dataset.stars);
        const q = A.myRatings[g.id]
          ? sb().from('atelier_ratings').update({ stars: n, updated_at: new Date().toISOString() }).eq('game_id', g.id).eq('user_id', me().id)
          : sb().from('atelier_ratings').insert({ game_id: g.id, stars: n });
        const { error } = await q;
        if (error) return C.toast(friendly(error), true);
        A.myRatings[g.id] = n;
        C.toast(`Merci ! Tu as donné ${n} étoile${n > 1 ? 's' : ''} à ${g.name}.`);
        return load(true);
      }
      case 'del-comment': {
        if (!C.confirmInline('Supprimer ce commentaire ?')) return;
        const { error } = await sb().from('atelier_comments').delete().eq('id', el.dataset.cid);
        if (error) return C.toast(friendly(error), true);
        return openGame(g.id);
      }
      case 'report':
        A.reportOpen = true;
        return C.rerender();
      case 'report-cancel':
        A.reportOpen = false;
        return C.rerender();
      case 'unpublish': {
        if (!C.confirmInline(`Retirer ${g.name} de l'Atelier ? Les joueurs qui l'ont installé le gardent.`)) return;
        const { error } = await sb().from('atelier_games').delete().eq('id', g.id);
        if (error) return C.toast(friendly(error), true);
        C.onUnpublished(g.id);
        A.selected = null;
        C.toast(`${g.name} a été retiré de l'Atelier.`);
        return load(true);
      }
      case 'mod': {
        const what = el.dataset.mod;
        if (what === 'delete' && !C.confirmInline(`Supprimer définitivement ${g.name} de l'Atelier ?`)) return;
        const { error } = await sb().rpc('atelier_moderate', { game: g.id, action: what });
        if (error) return C.toast(friendly(error), true);
        C.toast({ hide: 'Publication masquée.', show: 'Publication remise en ligne, signalements effacés.', delete: 'Publication supprimée.' }[what]);
        if (what === 'delete') A.selected = null;
        return load(true);
      }
    }
  }

  async function submit(form) {
    const g = A.selected && game(A.selected);
    if (!g || !me()) return;
    if (form.classList.contains('at-comment')) {
      const body = form.elements.body.value.trim();
      if (!body) return;
      const { error } = await sb().from('atelier_comments').insert({ game_id: g.id, body });
      if (error) return C.toast(friendly(error), true);
      form.elements.body.value = '';
      return openGame(g.id);
    }
    if (form.classList.contains('at-report')) {
      const { error } = await sb().from('atelier_reports').insert({ game_id: g.id, reason: form.elements.reason.value.trim() });
      if (error) return C.toast(/Déjà/.test(friendly(error)) ? `Tu as déjà signalé ce ${noun(g)}.` : friendly(error), true);
      A.myReports.add(g.id);
      A.reportOpen = false;
      C.toast('Merci, le signalement a été envoyé.');
      return load(true);
    }
  }

  function change(t) {
    if (t.id === 'atSort') A.sort = t.value;
    else if (t.id === 'atModOnly') A.modOnly = t.checked;
    else return false;
    C.rerender();
    return true;
  }
  function input(t) {
    if (t.id !== 'atSearch') return false;
    A.search = t.value;
    const pos = t.selectionStart;
    C.rerender();
    const n = document.getElementById('atSearch');
    if (n) {
      n.focus();
      try {
        n.setSelectionRange(pos, pos);
      } catch {
        /* rien */
      }
    }
    return true;
  }

  /**
   * Publie (ou met à jour) un jeu ou un logiciel partagé dans l'Atelier. pub = infos du partage GitHub.
   * Renvoie l'id dans l'Atelier. Une nouvelle publication attend la validation d'un développeur.
   */
  async function publish(pub, existingId) {
    if (!me()) throw new Error("Connecte-toi à ton compte Ednid Factory (en haut à droite) pour publier dans l'Atelier.");
    const row = {
      kind: pub.kind === 'software' ? 'software' : 'game',
      name: pub.name,
      description: pub.description || '',
      made_with: pub.madeWith || null,
      version: pub.version,
      download: pub.download,
      sha256: pub.sha256,
      executable: pub.executable,
      size: pub.size || null,
      cover_url: pub.cover || null,
    };
    if (existingId) {
      const { data, error } = await sb().from('atelier_games').update({ ...row, updated_at: new Date().toISOString() }).eq('id', existingId).select('id');
      if (error) throw new Error(friendly(error));
      if (data && data.length) {
        await load(true);
        return existingId;
      }
    }
    let { data, error } = await sb().from('atelier_games').insert({ ...row, slug: pub.slug }).select('id').single();
    if (error && /duplicate|23505/.test(error.message + error.code)) {
      // déjà publié depuis un autre PC : on met à jour la fiche existante
      const found = await sb().from('atelier_games').select('id').eq('owner', me().id).eq('slug', pub.slug).maybeSingle();
      if (found.data) return publish(pub, found.data.id);
    }
    if (error) throw new Error(friendly(error));
    await load(true);
    return data.id;
  }

  window.Atelier = {
    setup,
    load,
    html,
    action,
    submit,
    change,
    input,
    publish,
    openGame,
    creatorOf,
    game,
    get state() {
      return A;
    },
  };
})();
