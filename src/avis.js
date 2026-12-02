// Ednid Factory — avis et notes de tes amis (comme les recommandations de Steam).
// Une note de 1 à 5 étoiles et un petit mot par logiciel ou jeu du catalogue,
// visibles seulement par toi et tes amis (table launcher_reviews, supabase/avis.sql).
(function () {
  'use strict';
  const R = {
    rows: [], // avis visibles : les miens et ceux de mes amis
    loadedFor: null, // id du compte pour lequel les avis sont chargés
    loading: false,
    missing: false, // table absente : script supabase/avis.sql pas encore exécuté
    error: null,
    draft: {}, // id du logiciel -> { stars, body } en cours d'écriture
    editing: {}, // id du logiciel -> true : formulaire ouvert alors qu'un avis existe déjà
    saving: false,
    channel: null,
  };
  let C = null; // contexte fourni par renderer.js
  const sb = () => (window.Social && Social.client) || null;
  const me = () => (window.Social && Social.signedIn && Social.me) || null;
  const MAX = 300;

  function setup(ctx) {
    C = ctx;
  }

  function isMissing(error) {
    const m = String((error && (error.message || error.details)) || error || '');
    return /launcher_reviews/.test(m) && /(does not exist|Could not find|schema cache)/i.test(m);
  }
  function friendly(error) {
    const m = String((error && (error.message || error.details)) || error || '');
    if (/Failed to fetch|NetworkError/i.test(m)) return 'Pas de connexion à Internet.';
    if (/row-level security|violates/i.test(m)) return "Ce n'est pas autorisé.";
    return m || 'Erreur inconnue';
  }

  // Charge les avis une fois par compte connecté, puis suit les changements en direct
  function ensure() {
    const u = me();
    if (!u || !sb()) return;
    if (R.loadedFor && R.loadedFor !== u.id) reset(); // autre compte
    if (R.loadedFor === u.id || R.loading) return;
    load();
  }
  async function load() {
    const u = me();
    if (!u || !sb()) return;
    R.loading = true;
    const { data, error } = await sb().from('launcher_reviews').select('*').order('updated_at', { ascending: false }).limit(1000);
    R.loading = false;
    R.loadedFor = u.id;
    if (error) {
      R.missing = isMissing(error);
      R.error = R.missing ? null : friendly(error);
      R.rows = [];
      return C.rerender();
    }
    R.missing = false;
    R.error = null;
    R.rows = data || [];
    await Social.ensureProfiles(R.rows.map((r) => r.user_id)).catch(() => {});
    subscribe();
    C.rerender();
  }
  function subscribe() {
    if (R.channel || !sb()) return;
    R.channel = sb()
      .channel('ef-reviews')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'launcher_reviews' }, () => {
        clearTimeout(R.reloadTimer);
        R.reloadTimer = setTimeout(() => load().catch(() => {}), 400);
      })
      .subscribe();
  }
  // Déconnexion ou changement de compte : on oublie tout
  function reset() {
    if (R.channel && sb()) sb().removeChannel(R.channel);
    Object.assign(R, { rows: [], loadedFor: null, missing: false, error: null, draft: {}, editing: {}, channel: null });
  }

  const forApp = (appId) => R.rows.filter((r) => r.app_id === appId);
  const mineFor = (appId) => {
    const u = me();
    return u ? R.rows.find((r) => r.app_id === appId && r.user_id === u.id) : null;
  };
  function summary(appId) {
    const u = me();
    const friends = forApp(appId).filter((r) => !u || r.user_id !== u.id);
    if (!friends.length) return null;
    const avg = friends.reduce((n, r) => n + r.stars, 0) / friends.length;
    return { avg, count: friends.length };
  }
  const fmtAvg = (v) => (Math.round(v * 10) / 10).toString().replace('.', ',');

  function stars(n, { pick = false, mine = 0 } = {}) {
    if (pick) {
      return `<span class="stars pick">${[1, 2, 3, 4, 5]
        .map((i) => `<button type="button" data-ract="stars" data-stars="${i}" class="${i <= mine ? 'on' : ''}" title="${i} étoile${i > 1 ? 's' : ''}">★</button>`)
        .join('')}</span>`;
    }
    return `<span class="stars" title="${fmtAvg(n)} / 5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= Math.round(n) ? 'on' : ''}">★</i>`).join('')}</span>`;
  }
  const VERDICT = ['', 'Pas fan', 'Bof', 'Sympa', 'Très bien', 'Coup de cœur'];

  // Petite pastille sur les vignettes de la Boutique : « ★ 4,5 · 3 amis »
  function tileBadge(appId) {
    ensure();
    const s = summary(appId);
    if (!s) return '';
    return `<span class="rv-pill" title="Note moyenne de tes amis">★ ${fmtAvg(s.avg)} <small>· ${s.count} ami${s.count > 1 ? 's' : ''}</small></span>`;
  }

  // Carte « Avis de tes amis » sur la page d'un logiciel ou d'un jeu du catalogue
  function card(e) {
    if (e.source !== 'catalog') return '';
    const esc = C.esc;
    const head = '<h3>Avis de tes amis</h3>';
    if (!sb()) return '';
    if (!me()) return `<div class="card">${head}<p class="muted small">Connecte-toi à ton compte (en haut à droite) pour voir ce que tes amis pensent de ${esc(e.name)} et donner ton avis.</p></div>`;
    ensure();
    if (R.missing) return `<div class="card">${head}<p class="muted small">Les avis arrivent dès que la base est à jour (script <b>supabase/avis.sql</b> à exécuter une fois dans Supabase).</p></div>`;
    if (R.loadedFor !== me().id) return `<div class="card">${head}<p class="muted small">Chargement…</p></div>`;

    const u = me();
    const mine = mineFor(e.id);
    const friends = forApp(e.id).filter((r) => r.user_id !== u.id);
    const s = summary(e.id);
    const top = s
      ? `<div class="rv-sum"><span class="rv-big">${fmtAvg(s.avg)}</span>${stars(s.avg)}<span class="muted small">${s.count > 1 ? `${s.count} amis ont donné leur avis` : '1 ami a donné son avis'}</span></div>`
      : '';
    const list = friends.length
      ? `<ul class="rv-list">${friends
          .map(
            (r) => `<li>${Social.avatar(r.user_id, 34, false)}<div class="rv-body">
              <div class="rv-who"><b>${esc(Social.nameOf(r.user_id))}</b>${stars(r.stars)}<span class="rv-verdict s${r.stars}">${VERDICT[r.stars]}</span>
                <span class="h-date">${esc(C.fmtDate(r.updated_at))}</span></div>
              ${r.body ? `<p>${esc(r.body)}</p>` : ''}</div></li>`
          )
          .join('')}</ul>`
      : `<p class="muted small" style="margin:0">Aucun de tes amis n'a encore donné son avis${mine ? '' : ' : sois le premier'}.</p>`;

    let form;
    if (mine && !R.editing[e.id]) {
      form = `<div class="rv-mine"><div class="rv-who"><b>Ton avis</b>${stars(mine.stars)}<span class="rv-verdict s${mine.stars}">${VERDICT[mine.stars]}</span>
          <button class="link" data-ract="edit">Modifier</button><button class="link" data-ract="delete">Supprimer</button></div>
          ${mine.body ? `<p>${esc(mine.body)}</p>` : ''}</div>`;
    } else if (!e.installed && !mine) {
      form = `<p class="muted small rv-hint">Installe ${esc(e.name)} pour donner ton avis à tes amis.</p>`;
    } else {
      const d = R.draft[e.id] || (R.draft[e.id] = { stars: mine ? mine.stars : 0, body: mine ? mine.body : '' });
      form = `<form class="rv-form" data-rform="${esc(e.id)}">
          <div class="rv-who"><b>${mine ? 'Modifier ton avis' : 'Ton avis'}</b>${stars(0, { pick: true, mine: d.stars })}
            <span class="rv-verdict s${d.stars}">${d.stars ? VERDICT[d.stars] : 'Choisis une note'}</span></div>
          <textarea class="input" name="body" maxlength="${MAX}" rows="2" placeholder="Un petit mot pour tes amis (facultatif)">${esc(d.body)}</textarea>
          <div class="rv-actions"><span class="muted small rv-count">${d.body.length} / ${MAX} · visible par tes amis seulement</span>
            ${mine ? '<button type="button" class="mini-btn" data-ract="cancel">Annuler</button>' : ''}
            <button type="submit" class="mini-btn ok" ${d.stars && !R.saving ? '' : 'disabled'}>${R.saving ? 'Envoi…' : 'Publier'}</button></div>
          ${R.error ? `<p class="form-error">${esc(R.error)}</p>` : ''}
        </form>`;
    }
    return `<div class="card rv-card">${head}${top}${list}${form}</div>`;
  }

  async function save(appId) {
    const d = R.draft[appId];
    const u = me();
    if (!d || !d.stars || !u || R.saving) return;
    R.saving = true;
    R.error = null;
    C.rerender();
    const row = { user_id: u.id, app_id: appId, stars: d.stars, body: d.body.trim().slice(0, MAX), updated_at: new Date().toISOString() };
    const { error } = await sb().from('launcher_reviews').upsert(row, { onConflict: 'user_id,app_id' });
    R.saving = false;
    if (error) {
      R.missing = isMissing(error);
      R.error = R.missing ? null : friendly(error);
      return C.rerender();
    }
    R.rows = [row, ...R.rows.filter((r) => !(r.app_id === appId && r.user_id === u.id))];
    delete R.draft[appId];
    delete R.editing[appId];
    C.toast('Avis publié : tes amis le voient sur la page du logiciel.');
    C.rerender();
  }

  async function action(act, el, appId) {
    const u = me();
    if (!u || !appId) return;
    if (act === 'stars') {
      const d = R.draft[appId] || (R.draft[appId] = { stars: 0, body: '' });
      d.stars = Number(el.dataset.stars) || 0;
      return C.rerender();
    }
    if (act === 'edit') {
      const mine = mineFor(appId);
      R.editing[appId] = true;
      R.draft[appId] = { stars: mine ? mine.stars : 0, body: mine ? mine.body : '' };
      return C.rerender();
    }
    if (act === 'cancel') {
      delete R.editing[appId];
      delete R.draft[appId];
      R.error = null;
      return C.rerender();
    }
    if (act === 'delete') {
      if (!C.confirmInline('Supprimer ton avis ?')) return;
      const { error } = await sb().from('launcher_reviews').delete().eq('user_id', u.id).eq('app_id', appId);
      if (error) return C.toast(friendly(error), true);
      R.rows = R.rows.filter((r) => !(r.app_id === appId && r.user_id === u.id));
      delete R.editing[appId];
      delete R.draft[appId];
      return C.rerender();
    }
  }

  // Texte tapé : gardé dans le brouillon (le compteur suit sans tout redessiner)
  function input(el) {
    const form = el.closest('[data-rform]');
    if (!form || el.name !== 'body') return;
    const id = form.dataset.rform;
    const d = R.draft[id] || (R.draft[id] = { stars: 0, body: '' });
    d.body = el.value.slice(0, MAX);
    const n = form.querySelector('.rv-count');
    if (n) n.textContent = `${d.body.length} / ${MAX} · visible par tes amis seulement`;
  }

  window.Reviews = { setup, card, tileBadge, action, input, save, reset, load, _state: R };
})();
