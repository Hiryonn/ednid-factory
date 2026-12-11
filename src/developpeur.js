// Ednid Factory — Mode développeur (réservé à Xarrin).
// Le droit est vérifié par le serveur (supabase/developpeur.sql : launcher_is_developer,
// règles d'accès des tables) : la case des Paramètres ne fait qu'afficher l'onglet.
// - Valider les publications de l'Atelier (accepter / refuser).
// - Ajouter ou supprimer des succès sur les logiciels et les jeux (launcher_achievements).
// - Rapports de plantage (supabase/crashes.sql) : erreurs regroupées par message, personnes touchées par version.
(function () {
  'use strict';
  const D = {
    isDev: false,
    checked: false, // droit vérifié auprès du serveur
    ach: [], // lignes de launcher_achievements
    subs: [], // publications de l'Atelier (liste vue par le développeur)
    loading: false,
    error: null,
    app: '', // logiciel choisi pour les succès
    rule: 'time',
    crashes: [], // groupes renvoyés par launcher_crash_groups
    crashLoading: false,
    crashError: null,
    crashApp: '', // filtre par logiciel ('' = tous)
    crashDays: 30,
  };
  let C = null; // contexte fourni par renderer.js
  const sb = () => (window.Social && Social.client) || null;
  const esc = (s) => C.esc(s);

  function setup(ctx) {
    C = ctx;
  }

  function friendly(error) {
    const m = String((error && (error.message || error.details)) || error || '');
    if (/(launcher_\w+|atelier_review)/.test(m) && /(does not exist|Could not find|schema cache)/i.test(m)) {
      return 'Le mode développeur n\'est pas encore activé sur le serveur (scripts supabase/developpeur.sql puis atelier.sql à exécuter).';
    }
    if (/row-level security|permission denied|Réservé/i.test(m)) return 'Refusé par le serveur : réservé au mode développeur.';
    if (/duplicate key|23505/.test(m)) return 'Un succès avec ce nom existe déjà pour ce logiciel.';
    if (/Failed to fetch|NetworkError/i.test(m)) return 'Pas de connexion à Internet.';
    return m || 'Erreur inconnue';
  }

  // Droit du compte connecté (demandé au serveur à chaque connexion)
  async function refreshRole() {
    const was = D.isDev;
    if (!sb() || !(window.Social && Social.signedIn)) D.isDev = false;
    else {
      const { data, error } = await sb().rpc('launcher_is_developer');
      D.isDev = !error && !!data;
    }
    D.checked = true;
    if (was !== D.isDev) C.onRole(D.isDev);
    if (D.isDev) {
      loadSubmissions();
      loadCrashes();
    }
    return D.isDev;
  }

  // Succès ajoutés : lus par tout le monde, pour les afficher sur les pages
  async function loadAchievements() {
    if (!sb()) return;
    const { data, error } = await sb().from('launcher_achievements').select('*').order('app_id').order('created_at');
    if (error) return; // script pas encore exécuté ou hors ligne : on garde la copie locale
    D.ach = data || [];
    if (window.Trophees && Trophees.setExtra) Trophees.setExtra(D.ach);
    C.onAchievements();
  }

  async function loadSubmissions() {
    if (!sb() || !D.isDev) return;
    D.loading = true;
    C.rerender();
    const { data, error } = await sb().rpc('atelier_list');
    D.loading = false;
    D.error = error ? friendly(error) : null;
    D.subs = (data || []).filter((g) => g.status && g.status !== 'approved');
    if (window.Social) await Social.ensureProfiles(D.subs.map((g) => g.owner)).catch(() => {});
    C.onPending(D.subs.filter((g) => g.status === 'pending').length);
    C.rerender();
  }

  // Rapports de plantage regroupés (lecture réservée au développeur par le serveur)
  async function loadCrashes() {
    if (!sb() || !D.isDev) return;
    D.crashLoading = true;
    C.rerender();
    const { data, error } = await sb().rpc('launcher_crash_groups', { p_days: D.crashDays });
    D.crashLoading = false;
    D.crashError = error
      ? /launcher_crash|Could not find|schema cache/i.test(String(error.message || ''))
        ? 'Les rapports de plantage ne sont pas encore activés sur le serveur (script supabase/crashes.sql à exécuter).'
        : friendly(error)
      : null;
    D.crashes = data || [];
    C.rerender();
  }

  const pendingCount = () => D.subs.filter((g) => g.status === 'pending').length;
  const creatorOf = (g) => (window.Atelier && Atelier.creatorOf ? Atelier.creatorOf(g) : g.creator || '?');

  /* ------------------------------ Affichage ------------------------------ */
  function subsCard() {
    const pending = D.subs.filter((g) => g.status === 'pending');
    const refused = D.subs.filter((g) => g.status === 'refused');
    const row = (g) => `
      <li class="dv-sub">
        <div class="dv-sub-text"><b>${esc(g.name)}</b> <span class="muted">v${esc(g.version)}</span>
          <div class="muted small">${g.kind === 'software' ? 'Logiciel' : 'Jeu'} · créateur <b>${esc(creatorOf(g))}</b> · publié par ${esc(Social.nameOf(g.owner))} · ${esc(C.fmtDate(g.updated_at))}${
            g.status === 'refused' && g.review_note ? ` · refusé : « ${esc(g.review_note)} »` : ''
          }</div>
          ${g.description ? `<div class="small dv-desc">${esc(g.description.slice(0, 220))}${g.description.length > 220 ? '…' : ''}</div>` : ''}
        </div>
        <div class="dv-sub-actions">
          <button class="mini-btn" data-dact="open-sub" data-id="${esc(g.id)}">Voir</button>
          <button class="mini-btn ok" data-dact="approve" data-id="${esc(g.id)}">Accepter</button>
          ${g.status === 'pending' ? `<input class="input" id="dvNote-${esc(g.id)}" maxlength="500" placeholder="Raison du refus (facultatif)" />
          <button class="mini-btn" data-dact="refuse" data-id="${esc(g.id)}">Refuser</button>` : ''}
        </div>
      </li>`;
    return `<div class="card"><div class="ach-head"><h3>Atelier : publications à valider${pending.length ? ` (${pending.length})` : ''}</h3>
        <button class="link" data-dact="reload">Actualiser</button></div>
      ${D.error ? `<p class="form-error">${esc(D.error)}</p>` : ''}
      ${
        D.loading && !D.subs.length
          ? '<p class="muted">Chargement…</p>'
          : pending.length
          ? `<ul class="dv-subs">${pending.map(row).join('')}</ul>`
          : '<p class="muted">Rien à valider pour l\'instant.</p>'
      }
      ${refused.length ? `<div class="j-title" style="margin-top:14px">Refusées (${refused.length})</div><ul class="dv-subs">${refused.map(row).join('')}</ul>` : ''}
      <p class="muted small">Une publication n'est visible par tous qu'une fois acceptée. Les signalements et le masquage se gèrent dans l'Atelier (case « À modérer »).</p>
    </div>`;
  }

  function apps() {
    const list = (C.catalog() || []).map((a) => ({ id: a.id, name: a.name, kind: a.kind || 'software' }));
    for (const e of C.entries()) {
      if (e.origin === 'atelier' && !list.some((a) => a.id === e.id)) list.push({ id: e.id, name: `${e.name} (Atelier)`, kind: e.kind });
    }
    return list;
  }

  function goalText(r) {
    if (r.rule === 'time') {
      const h = Number(r.goal) / 3600;
      return `${String(Math.round(h * 10) / 10).replace('.', ',')} h d'utilisation`;
    }
    if (r.rule === 'stat') return `compteur « ${r.stat} » ≥ ${Number(r.goal).toLocaleString('fr-FR')}`;
    return 'envoyé par le logiciel';
  }

  function achCard() {
    const list = apps();
    if (!D.app || !list.some((a) => a.id === D.app)) D.app = (list[0] || {}).id || '';
    const app = list.find((a) => a.id === D.app);
    const mine = D.ach.filter((r) => r.app_id === D.app);
    const entry = C.entries().find((e) => e.id === D.app);
    const builtIn = entry && entry.trophies ? entry.trophies.filter((t) => !t.key.startsWith('dev:') && !mine.some((r) => r.ach_id === t.id)) : [];
    const stats = Object.keys(((C.state() || {}).appStats || {})[D.app] || {});
    const T = Trophees.TIERS;
    return `<div class="card"><h3>Succès</h3>
      <label class="field">Logiciel ou jeu
        <select id="dvApp">${list.map((a) => `<option value="${esc(a.id)}" ${a.id === D.app ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      ${
        app
          ? `<div class="j-title" style="margin-top:14px">Ajoutés depuis le mode développeur (${mine.length})</div>
        ${
          mine.length
            ? `<ul class="achievements">${mine
                .map(
                  (r) => `<li class="got tier-${esc(r.tier)}"><span class="ach-ic">${Trophees.icon(r.tier, { size: 28 })}</span>
                  <div><b>${esc(r.name)}</b>${r.hidden ? ' <span class="muted small">(secret)</span>' : ''}<span>${esc(r.description || '')} · ${esc(goalText(r))}</span></div>
                  <button class="mini-btn" data-dact="del-ach" data-id="${esc(r.id)}" style="margin-left:auto">Supprimer</button></li>`
                )
                .join('')}</ul>`
            : '<p class="muted small">Aucun pour l\'instant.</p>'
        }
        ${builtIn.length ? `<p class="muted small">Déjà présents (définis dans le code ou par le logiciel) : ${builtIn.map((t) => esc(t.name)).join(', ')}.</p>` : ''}
        <form class="dv-ach" data-sform="dvach" style="margin-top:14px">
          <div class="j-title">Nouveau succès pour ${esc(app.name)}</div>
          <div class="dv-grid">
            <label class="field">Nom<input class="input" name="name" maxlength="80" required placeholder="ex. Collectionneur" /></label>
            <label class="field">Rang
              <select name="tier">${['bronze', 'argent', 'or'].map((t) => `<option value="${t}">${esc(T[t].label)}</option>`).join('')}</select></label>
            <label class="field" style="grid-column:1/-1">Description<input class="input" name="desc" maxlength="200" placeholder="ex. Noter 50 animés" /></label>
            <label class="field">Condition
              <select name="rule" id="dvRule">
                <option value="time" ${D.rule === 'time' ? 'selected' : ''}>Temps d'utilisation</option>
                <option value="stat" ${D.rule === 'stat' ? 'selected' : ''}>Compteur du logiciel</option>
                <option value="event" ${D.rule === 'event' ? 'selected' : ''}>Envoyé par le logiciel</option>
              </select></label>
            ${
              D.rule === 'time'
                ? '<label class="field">Heures<input class="input" name="goal" type="number" min="0.1" step="0.1" required placeholder="ex. 25" /></label>'
                : D.rule === 'stat'
                ? `<label class="field">Compteur<input class="input" name="stat" list="dvStats" required placeholder="ex. anirate_completed" pattern="[A-Za-z0-9_.\\-]{1,64}" /></label>
                   <datalist id="dvStats">${stats.map((k) => `<option value="${esc(k)}"></option>`).join('')}</datalist>
                   <label class="field">Valeur à atteindre<input class="input" name="goal" type="number" min="1" step="1" required placeholder="ex. 50" /></label>`
                : '<label class="field">Identifiant envoyé<input class="input" name="achid" required pattern="[A-Za-z0-9_.\\-]{1,64}" placeholder="ex. boss-final" /></label>'
            }
          </div>
          <label class="toggle" style="margin-top:8px"><input type="checkbox" name="hidden" /><span>Succès secret (caché tant qu'il n'est pas obtenu)</span></label>
          <div class="row" style="margin-top:10px"><button class="mini-btn ok" type="submit">Ajouter le succès</button></div>
          <p class="muted small">${
            D.rule === 'time'
              ? 'Mesuré par le launcher : aucune mise à jour du logiciel nécessaire.'
              : D.rule === 'stat'
              ? `Compteurs déjà reçus de ce logiciel sur ce PC : ${stats.length ? stats.map(esc).join(', ') : 'aucun'}.`
              : 'Le logiciel ou le jeu doit envoyer ce succès (SDK : POST /v1/achievement, ou ednid-game.js pour un jeu).'
          } Visible par tous dès l'ajout.</p>
        </form>`
          : '<p class="muted">Aucun logiciel dans le catalogue.</p>'
      }
    </div>`;
  }

  const KIND_LABEL = {
    main: 'processus principal',
    page: 'page',
    renderer: 'page fermée brutalement',
    launch: 'lancement refusé',
    exit: 'fermé avec une erreur',
  };
  const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

  function crashCard() {
    const names = new Map(apps().map((a) => [a.id, a.name]));
    names.set('ednid-factory', 'Ednid Factory (launcher)');
    const nameOf = (id) => names.get(id) || id;
    const appIds = [...new Set(D.crashes.map((g) => g.app_id))].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    if (D.crashApp && !appIds.includes(D.crashApp)) D.crashApp = '';
    const list = D.crashes.filter((g) => !D.crashApp || g.app_id === D.crashApp);
    const cmp = window.EdnidVersion ? (a, b) => EdnidVersion.compare(b.version, a.version) : () => 0;
    const row = (g, i) => {
      const versions = (Array.isArray(g.versions) ? g.versions : []).slice().sort(cmp);
      return `<li class="dv-sub dv-crash">
        <div class="dv-sub-text">
          <div class="dv-crash-head"><b>${esc(nameOf(g.app_id))}</b>
            <span class="muted small">${esc(KIND_LABEL[g.kind] || g.kind || '')} · ${esc(plural(Number(g.people), 'personne'))} · ${esc(Number(g.total))} fois · dernière ${esc(C.fmtDate(g.last_seen))}</span></div>
          <code class="dv-crash-msg">${esc(g.message)}</code>
          <div class="dv-versions">${versions
            .map((v) => `<span class="dv-ver" title="${esc(plural(Number(v.count), 'rapport'))}">${esc(v.version ? 'v' + v.version : 'version ?')} : <b>${esc(plural(Number(v.people), 'personne'))}</b></span>`)
            .join('')}</div>
          ${
            g.stack || g.os
              ? `<details class="dv-crash-details"><summary>Pile d'appels${g.os ? ` · ${esc(g.os)}` : ''}</summary><pre>${esc(g.stack || '(aucune)')}</pre></details>`
              : ''
          }
        </div>
        <div class="dv-sub-actions"><button class="mini-btn" data-dact="crash-resolve" data-i="${i}" title="Efface ces rapports : l'erreur réapparaîtra si elle revient">Résolu</button></div>
      </li>`;
    };
    return `<div class="card dv-crashes"><div class="ach-head"><h3>Rapports de plantage${list.length ? ` (${list.length})` : ''}</h3>
        <button class="link" data-dact="crash-reload">Actualiser</button></div>
      <div class="dv-grid">
        <label class="field">Logiciel
          <select id="dvCrashApp"><option value="">Tous</option>${appIds
            .map((id) => `<option value="${esc(id)}" ${id === D.crashApp ? 'selected' : ''}>${esc(nameOf(id))}</option>`)
            .join('')}</select></label>
        <label class="field">Période
          <select id="dvCrashDays">${[1, 7, 30, 90]
            .map((d) => `<option value="${d}" ${d === D.crashDays ? 'selected' : ''}>${d === 1 ? 'Dernières 24 h' : `${d} derniers jours`}</option>`)
            .join('')}</select></label>
      </div>
      ${D.crashError ? `<p class="form-error">${esc(D.crashError)}</p>` : ''}
      ${
        D.crashLoading && !D.crashes.length
          ? '<p class="muted">Chargement…</p>'
          : list.length
          ? `<p class="muted small" style="margin-top:10px">${esc(plural(list.length, 'erreur'))} différente${list.length > 1 ? 's' : ''}, regroupées par message.</p><ul class="dv-subs">${list
              .map((g) => row(g, D.crashes.indexOf(g)))
              .join('')}</ul>`
          : '<p class="muted" style="margin-top:10px">Aucun plantage sur cette période. 🎉</p>'
      }
      <p class="muted small">Envoyés sans compte par les PC dont la case « Rapports de plantage » est cochée (Paramètres → Confidentialité). Une personne = une installation du launcher.</p>
    </div>`;
  }

  function html() {
    if (!D.isDev) {
      return `<div class="empty">${D.checked ? 'Le mode développeur est réservé au compte de Xarrin.' : 'Vérification du compte…'}</div>`;
    }
    return `<div class="store dev">
      <div class="store-head"><div><h2>Mode développeur</h2>
        <div class="sub">Modifie le contenu d'Ednid Factory pour tout le monde. Chaque action est vérifiée par le serveur.</div></div></div>
      <div class="dv-cols">
        ${subsCard()}
        ${achCard()}
      </div>
      ${crashCard()}
    </div>`;
  }

  /* ------------------------------ Actions ------------------------------ */
  const slugify = (s) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56) || 'succes';

  async function action(act, el) {
    const id = el.dataset.id;
    switch (act) {
      case 'reload':
        return loadSubmissions();
      case 'open-sub':
        return C.openAtelier(id);
      case 'approve':
      case 'refuse': {
        const g = D.subs.find((x) => x.id === id);
        if (!g) return;
        if (act === 'refuse' && !C.confirmInline(`Refuser ${g.name} ?`)) return;
        const note = act === 'refuse' ? ((document.getElementById(`dvNote-${id}`) || {}).value || '').trim() : null;
        const { error } = await sb().rpc('atelier_review', { game: id, decision: act, note });
        if (error) return C.toast(friendly(error), true);
        C.toast(act === 'approve' ? `${g.name} est accepté : visible par tous dans l'Atelier.` : `${g.name} a été refusé.`);
        if (window.Atelier) Atelier.load(true);
        return loadSubmissions();
      }
      case 'crash-reload':
        return loadCrashes();
      case 'crash-resolve': {
        const g = D.crashes[Number(el.dataset.i)];
        if (!g || !C.confirmInline(`Effacer les rapports de cette erreur (${g.total}) ? Elle réapparaîtra si elle revient.`)) return;
        const { error } = await sb().from('launcher_crashes').delete().eq('app_id', g.app_id).eq('message', g.message);
        if (error) return C.toast(friendly(error), true);
        C.toast('Erreur marquée comme résolue.');
        return loadCrashes();
      }
      case 'del-ach': {
        const r = D.ach.find((x) => x.id === id);
        if (!r || !C.confirmInline(`Supprimer le succès « ${r.name} » pour tout le monde ?`)) return;
        const { error } = await sb().from('launcher_achievements').delete().eq('id', id);
        if (error) return C.toast(friendly(error), true);
        C.toast(`Succès « ${r.name} » supprimé.`);
        return loadAchievements();
      }
    }
  }

  async function submit(form) {
    if (!D.isDev || !form.classList.contains('dv-ach')) return false;
    const f = form.elements;
    const name = f.name.value.trim();
    if (!name || !D.app) return true;
    const rule = f.rule.value;
    const row = {
      app_id: D.app,
      ach_id: rule === 'event' ? f.achid.value.trim() : slugify(name),
      tier: f.tier.value,
      name,
      description: f.desc.value.trim(),
      rule,
      stat: rule === 'stat' ? f.stat.value.trim() : null,
      goal: rule === 'time' ? Math.round(Number(f.goal.value) * 3600) : rule === 'stat' ? Number(f.goal.value) : null,
      hidden: f.hidden.checked,
    };
    if (rule !== 'event' && !(row.goal > 0)) {
      C.toast('Indique une valeur à atteindre.', true);
      return true;
    }
    // Même nom déjà utilisé : on ajoute un suffixe
    if (rule !== 'event') {
      let n = 2;
      const base = row.ach_id;
      while (D.ach.some((r) => r.app_id === D.app && r.ach_id === row.ach_id)) row.ach_id = `${base}-${n++}`;
    }
    const { error } = await sb().from('launcher_achievements').insert(row);
    if (error) {
      C.toast(friendly(error), true);
      return true;
    }
    form.reset();
    C.toast(`Succès « ${name} » ajouté : tout le monde le voit sur la page du logiciel.`);
    await loadAchievements();
    return true;
  }

  function change(t) {
    if (t.id === 'dvApp') D.app = t.value;
    else if (t.id === 'dvRule') D.rule = t.value;
    else if (t.id === 'dvCrashApp') D.crashApp = t.value;
    else if (t.id === 'dvCrashDays') {
      D.crashDays = Number(t.value) || 30;
      loadCrashes();
      return true;
    } else return false;
    C.rerender();
    return true;
  }

  window.Dev = {
    setup,
    refreshRole,
    loadAchievements,
    loadSubmissions,
    loadCrashes,
    html,
    action,
    submit,
    change,
    pendingCount,
    get isDev() {
      return D.isDev;
    },
  };
})();
