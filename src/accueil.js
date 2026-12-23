// Ednid Factory — premier lancement guidé.
// Trois étapes : compte Midcord, logiciels à installer (par packs), thème et couleur.
// Les installations passent par la file habituelle du launcher (main.js) ; ce fichier les
// suit ensemble pour n'afficher qu'une seule barre, dans l'accueil puis en haut du launcher.
(function () {
  'use strict';

  // Un logiciel absent du catalogue est ignoré ; un pack vide n'est pas affiché.
  const PACKS = [
    { id: 'animes', icon: '🎬', name: 'Animés', text: 'Regarder, noter et deviner des animés', apps: ['ednid-anime', 'anirate', 'aniquizz', 'anideck'] },
    { id: 'bureau', icon: '📄', name: 'Bureau', text: 'Tableur, traitement de texte et notes', apps: ['ednid-sheets', 'ednid-writer', 'ednid-notes'] },
    { id: 'amis', icon: '💬', name: 'Entre amis', text: 'Discuter et écouter de la musique', apps: ['ednid-chat', 'ednid-music'] },
  ];
  const STEPS = ['Compte', 'Logiciels', 'Apparence'];
  const DEFAULT_MB = 100; // poids d'un logiciel dont le catalogue n'indique pas la taille
  const DOWNLOAD_PART = 0.9; // part du téléchargement dans la barre, le reste pour l'installation

  const A = { open: false, step: 0, picked: new Set(), html: '' };
  const items = new Map(); // id -> { id, name, mb, part (0 à 1), state: wait|download|retry|extract|ok|error, error }
  let hooks = null;
  let barKey = '';
  let hideTimer = null;

  const $ = (s) => document.querySelector(s);
  const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

  /** « 113 Mo », « 1,2 Go » -> Mo */
  function sizeMb(e) {
    const m = /([\d.,]+)\s*([kmg])?/i.exec(String(e.size || ''));
    const n = m ? Number(m[1].replace(',', '.')) : 0;
    if (!(n > 0)) return DEFAULT_MB;
    return n * ({ k: 1 / 1024, m: 1, g: 1024 }[(m[2] || 'm').toLowerCase()]);
  }
  const fmtMb = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1).replace('.', ',')} Go` : `${Math.round(mb)} Mo`);

  // ---------------------------------------------------------------------------
  // Choix des logiciels
  // ---------------------------------------------------------------------------
  const pending = (id) => items.has(id) && !['ok', 'error'].includes(items.get(id).state);
  const choosable = (e) => !e.installed && !pending(e.id) && !!e.download;

  function groups() {
    const apps = hooks.entries().filter((e) => e.source === 'catalog');
    const map = new Map(apps.map((e) => [e.id, e]));
    const inPack = new Set(PACKS.flatMap((p) => p.apps));
    const list = PACKS.map((p) => ({ ...p, entries: p.apps.map((id) => map.get(id)).filter(Boolean) }));
    list.push({ id: 'autres', icon: '🧩', name: 'Et aussi', text: 'Les autres logiciels de la Boutique', entries: apps.filter((e) => !inPack.has(e.id)) });
    return list.filter((g) => g.entries.length);
  }
  const pickedEntries = () => groups().flatMap((g) => g.entries).filter((e) => A.picked.has(e.id) && choosable(e));

  // ---------------------------------------------------------------------------
  // Installation groupée
  // ---------------------------------------------------------------------------
  function install(entries) {
    clearTimeout(hideTimer);
    // Nouveau lot : on oublie le résultat du précédent
    if (![...items.keys()].some(pending)) items.clear();
    for (const e of entries) {
      if (pending(e.id)) continue;
      const it = { id: e.id, name: e.name, mb: sizeMb(e), part: 0, state: 'wait', error: '' };
      items.set(e.id, it);
      hooks
        .install(e)
        .catch((err) => ({ ok: false, error: err.message }))
        .then((r) => settle(it, r || {}));
    }
    paintBar();
  }

  async function settle(it, r) {
    if (r.ok) {
      it.state = 'ok';
      it.part = 1;
    } else if (r.error === 'Annulé') items.delete(it.id);
    else {
      it.state = 'error';
      it.part = 1;
      it.error = r.code === 'RUNNING' ? 'encore ouvert, ferme-le puis réessaie' : r.error || 'erreur inconnue';
    }
    if (![...items.keys()].some(pending)) finished();
    paintBar();
    await hooks.refresh();
    refresh();
  }

  function finished() {
    const list = [...items.values()];
    const ok = list.filter((i) => i.state === 'ok');
    const failed = list.length - ok.length;
    if (!ok.length || failed) return; // les erreurs restent affichées dans la barre
    hooks.notify({
      title: ok.length > 1 ? `${ok.length} logiciels installés` : `${ok[0].name} est installé`,
      body: `Tu peux ${ok.length > 1 ? 'les' : 'le'} lancer depuis la Bibliothèque.`,
      nav: { view: 'library' },
    });
    hideTimer = setTimeout(dismiss, 15000);
  }

  function dismiss() {
    if ([...items.keys()].some(pending)) return;
    items.clear();
    paintBar();
  }

  function cancel() {
    // Ceux qui attendent d'abord : sinon le suivant démarrerait dès l'arrêt du premier
    const list = [...items.values()].filter((i) => pending(i.id));
    for (const i of [...list.filter((x) => x.state === 'wait'), ...list.filter((x) => x.state !== 'wait')]) hooks.cancel(i.id);
  }

  /** Progression envoyée par main.js (la même que sur la page de chaque logiciel). */
  function onProgress(p) {
    const it = items.get(p.id);
    if (!it || !pending(p.id)) return;
    if (p.phase === 'queued') it.state = 'wait';
    else if (p.phase === 'start') it.state = 'download';
    else if (p.phase === 'download') {
      it.state = p.retrying ? 'retry' : 'download';
      if (p.total) it.part = Math.max(it.part, (p.received / p.total) * DOWNLOAD_PART);
    } else if (p.phase === 'extract') {
      it.state = 'extract';
      it.part = Math.max(it.part, DOWNLOAD_PART);
    } else return; // « done » et « error » : le résultat de l'installation fait foi
    paintBar();
  }

  function barState() {
    const list = [...items.values()];
    const total = list.reduce((n, i) => n + i.mb, 0);
    const pct = total ? Math.floor((list.reduce((n, i) => n + i.mb * i.part, 0) / total) * 100) : 0;
    const errors = list.filter((i) => i.state === 'error');
    const running = list.some((i) => pending(i.id));
    const active = list.find((i) => ['download', 'retry', 'extract'].includes(i.state));
    const done = list.filter((i) => i.state === 'ok').length;
    let text;
    if (running) {
      const what = !active
        ? 'Préparation…'
        : active.state === 'extract'
        ? `Installation de ${active.name}`
        : active.state === 'retry'
        ? `Connexion perdue, reprise de ${active.name}…`
        : `Téléchargement de ${active.name}`;
      text = list.length > 1 ? `${what} · ${done} sur ${list.length} ${done > 1 ? 'installés' : 'installé'}` : what;
    } else if (errors.length) text = errors.map((i) => `${i.name} : ${i.error}`).join(' · ');
    else text = list.length > 1 ? `Les ${list.length} logiciels sont installés` : `${list[0] ? list[0].name : ''} est installé`;
    return { count: list.length, pct, running, errors, text };
  }

  // Une seule barre : dans l'accueil s'il est ouvert, sinon en haut du launcher.
  // Les boutons ne sont recréés que si l'état change (sinon un clic pendant un rafraîchissement se perdrait).
  function paintBar() {
    const host = A.open ? $('#obBar') : $('#packBar');
    const other = A.open ? $('#packBar') : $('#obBar');
    other.classList.add('hidden-bar');
    const s = barState();
    if (!s.count) {
      host.classList.add('hidden-bar');
      barKey = '';
      return;
    }
    const key = `${A.open}|${s.running ? 'run' : s.errors.length ? 'error' : 'ok'}`;
    if (key !== barKey) {
      barKey = key;
      host.className = `pack-bar ${s.running ? '' : s.errors.length ? 'error' : 'ok'}`;
      host.innerHTML = `<div class="pb-main">
          <div class="pb-text"><span data-pb="text" role="status"></span><b data-pb="pct"></b></div>
          <div class="pb-track" role="progressbar" aria-label="Installation des logiciels" aria-valuemin="0" aria-valuemax="100"><i></i></div>
        </div>
        ${
          s.running
            ? '<button class="mini-btn" data-oact="cancel">Annuler</button>'
            : `${s.errors.length ? '<button class="mini-btn" data-oact="retry">Réessayer</button>' : ''}<button class="mini-btn" data-oact="dismiss" title="Masquer" aria-label="Masquer">✕</button>`
        }`;
    }
    host.classList.remove('hidden-bar');
    const label = host.querySelector('[data-pb="text"]');
    if (label.textContent !== s.text) label.textContent = s.text;
    host.querySelector('[data-pb="pct"]').textContent = s.running ? `${s.pct} %` : '';
    host.querySelector('.pb-track').setAttribute('aria-valuenow', s.pct);
    host.querySelector('.pb-track i').style.width = `${s.pct}%`;
  }

  // ---------------------------------------------------------------------------
  // Les trois étapes
  // ---------------------------------------------------------------------------
  function accountStep() {
    const { esc } = hooks;
    const S = window.Social;
    const head = `<h2>Bienvenue sur Ednid Factory</h2>
      <p class="muted">${S && S.me ? 'Ton compte Midcord est relié : tes amis et tes sauvegardes te suivent.' : 'Connecte-toi avec ton compte Midcord pour retrouver tes amis et tes sauvegardes, ou crée-le maintenant.'}</p>`;
    if (!S || S.unavailable) return `${head}<div class="ob-note">Les comptes ne sont pas disponibles dans cette version. Tu peux continuer sans.</div>`;
    if (!S.ready) return `${head}<div class="ob-note">Chargement…</div>`;
    if (S.me) {
      return `${head}<div class="ob-me card">${S.avatar(S.me.id, 48, false)}
        <div><b>${esc(S.nameOf(S.me.id))}</b><div class="muted">@${esc(S.me.username)} · tu es connecté</div></div></div>`;
    }
    return head + S.authHtml();
  }

  function appRow(e) {
    const { esc } = hooks;
    const it = items.get(e.id);
    const can = choosable(e) && !hooks.offline();
    const info = e.installed ? 'Déjà installé' : pending(e.id) ? 'En cours…' : it && it.state === 'error' ? 'À réessayer' : e.unavailable ? (window.EDNID_ANDROID ? 'Pas encore sur Android' : 'Pas encore sur Mac') : e.size || '';
    const icon = e.iconImage
      ? `<img src="${esc(e.iconImage)}" alt="" />`
      : `<span style="background:${/^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : '#334155'}">${esc((e.name.replace(/^Ednid /, '') || '?')[0])}</span>`;
    return `<label class="ob-app ${can ? '' : 'off'}" title="${esc(e.tagline || '')}">
        <input type="checkbox" data-ocheck="app" data-id="${esc(e.id)}" ${e.installed || pending(e.id) || (can && A.picked.has(e.id)) ? 'checked' : ''} ${can ? '' : 'disabled'} />
        <span class="ob-ic">${icon}</span>
        <span class="ob-app-txt"><b>${esc(e.name)}</b><small>${esc(e.tagline || '')}</small></span>
        <span class="ob-size">${esc(info)}</span>
      </label>`;
  }

  function appsStep() {
    const { esc } = hooks;
    const cards = groups()
      .map((g) => {
        const free = g.entries.filter(choosable);
        const on = free.filter((e) => A.picked.has(e.id)).length;
        const can = free.length > 0 && !hooks.offline();
        const state = !free.length || on === free.length ? 'all' : on ? 'some' : 'none';
        return `<section class="ob-pack ${g.id === 'autres' ? 'wide' : ''} ${on ? 'on' : ''}">
          <label class="ob-pack-head">
            <input type="checkbox" data-ocheck="pack" data-id="${g.id}" data-state="${state}" ${state === 'all' ? 'checked' : ''} ${can ? '' : 'disabled'} aria-label="Tout le pack ${esc(g.name)}" />
            <span class="ob-pack-ic">${g.icon}</span>
            <span><b>${esc(g.name)}</b><small>${esc(g.text)}</small></span>
          </label>
          <div class="ob-apps">${g.entries.map(appRow).join('')}</div>
        </section>`;
      })
      .join('');
    return `<h2>Que veux-tu installer ?</h2>
      <p class="muted">Coche un pack entier ou seulement les logiciels qui t'intéressent. Le reste est toujours dans la Boutique.</p>
      ${hooks.offline() ? '<div class="ob-note">Pas de connexion à Internet : tu pourras installer tes logiciels plus tard, depuis la Boutique.</div>' : ''}
      <div class="ob-packs">${cards}</div>`;
  }

  function lookStep() {
    const { esc } = hooks;
    const s = hooks.settings();
    const theme = s.theme === 'light' ? 'light' : 'dark';
    const card = (id, label) => `<button class="ob-theme ${id} ${theme === id ? 'on' : ''}" data-oact="theme" data-value="${id}" aria-pressed="${theme === id}">
        <span class="ob-prev"><i></i><span><i></i><i></i><i></i></span></span><b>${label}</b></button>`;
    const accent = s.accent || '';
    return `<h2>Choisis ton apparence</h2>
      <p class="muted">Le launcher et les logiciels reliés suivent ce choix. Tu peux le changer à tout moment dans les Paramètres.</p>
      <div class="ob-themes">${card('dark', 'Sombre')}${card('light', 'Clair')}</div>
      <div class="field-title">Couleur</div>
      <div class="ob-colors">${hooks.accents
        .map(
          ([c, label]) => `<button class="ob-color ${accent === c ? 'on' : ''}" data-oact="accent" data-value="${c}" aria-pressed="${accent === c}">
            <i style="${c ? `background:${c}` : ''}">${c ? '' : 'A'}</i>${esc(c ? label : 'Automatique')}</button>`
        )
        .join('')}</div>`;
  }

  function footer() {
    const back = A.step ? '<button class="secondary" data-oact="back">Retour</button>' : '';
    let info = '';
    let next;
    if (A.step === 0) {
      const me = window.Social && Social.me;
      next = me
        ? '<button class="btn play" data-oact="next">Continuer</button>'
        : '<button class="secondary" data-oact="next">Continuer sans compte</button>';
    } else if (A.step === 1) {
      const list = hooks.offline() ? [] : pickedEntries();
      if (list.length) {
        info = `${fmtMb(list.reduce((n, e) => n + sizeMb(e), 0))} à télécharger`;
        next = hooks.catalogPending()
          ? '<button class="btn play" disabled>Lecture du catalogue…</button>'
          : `<button class="btn play" data-oact="install">Installer ${plural(list.length, 'logiciel')}</button>`;
      } else next = `<button class="secondary" data-oact="next">${items.size ? 'Continuer' : 'Continuer sans rien installer'}</button>`;
    } else next = '<button class="btn play" data-oact="finish">Terminer</button>';
    return `<footer class="ob-foot">${back}<span class="ob-info">${info}</span>${next}</footer>`;
  }

  function pageHtml() {
    const steps = STEPS.map(
      (name, i) => `<li class="${i === A.step ? 'on' : i < A.step ? 'done' : ''}" ${i === A.step ? 'aria-current="step"' : ''}><i>${i < A.step ? '✓' : i + 1}</i>${name}</li>`
    ).join('');
    return `<header class="ob-head"><img src="../build/icon.png" alt="" /><ol>${steps}</ol>
        <button class="link" data-oact="finish" ${A.step === 2 ? 'style="visibility:hidden"' : ''}>Passer l'accueil</button></header>
      <div class="ob-body step-${A.step}">${[accountStep, appsStep, lookStep][A.step]()}</div>
      ${footer()}`;
  }

  /** Redessine l'étape si quelque chose a changé, sans perdre la saisie, le défilement ni le focus. */
  function refresh() {
    if (!A.open) return;
    const root = $('#obMain');
    const html = pageHtml();
    if (html === A.html) {
      // même erreur de connexion deux fois de suite : le bouton du formulaire redevient utilisable
      root.querySelectorAll('form button[type=submit]').forEach((b) => (b.disabled = false));
      return;
    }
    A.html = html;
    const values = {};
    root.querySelectorAll('form input').forEach((i) => (values[i.name] = i.value));
    const act = root.contains(document.activeElement) ? document.activeElement : null;
    const key = act && (act.name ? `[name="${act.name}"]` : act.dataset.ocheck ? `[data-ocheck="${act.dataset.ocheck}"][data-id="${act.dataset.id}"]` : act.dataset.value != null ? `[data-oact="${act.dataset.oact}"][data-value="${act.dataset.value}"]` : null);
    const scroll = root.querySelector('.ob-body') ? root.querySelector('.ob-body').scrollTop : 0;
    root.innerHTML = html;
    root.querySelectorAll('form input').forEach((i) => values[i.name] && (i.value = values[i.name]));
    root.querySelectorAll('[data-state="some"]').forEach((i) => (i.indeterminate = true));
    root.querySelector('.ob-body').scrollTop = scroll;
    const again = key && root.querySelector(key);
    if (again) again.focus();
  }

  function goTo(step) {
    A.step = Math.max(0, Math.min(STEPS.length - 1, step));
    refresh();
    $('#obMain .ob-body').scrollTop = 0;
    $('#onboarding').focus();
  }

  // Le launcher derrière l'accueil ne doit pas être atteint au clavier
  function setBackground(inert) {
    for (const el of document.querySelectorAll('.topbar, .layout, #updateBar, #offlineBar, #packBar')) el.inert = inert;
  }

  function open() {
    A.open = true;
    A.picked.clear();
    A.html = '';
    setBackground(true);
    $('#onboarding').classList.remove('hidden-bar');
    goTo(0);
    paintBar();
  }

  async function close() {
    A.open = false;
    setBackground(false);
    $('#onboarding').classList.add('hidden-bar');
    $('#obMain').innerHTML = '';
    paintBar();
    await hooks.done();
  }

  // ---------------------------------------------------------------------------
  // Clics
  // ---------------------------------------------------------------------------
  function action(act, el) {
    if (act === 'next') return goTo(A.step + 1);
    if (act === 'back') return goTo(A.step - 1);
    if (act === 'finish') return close();
    if (act === 'install') {
      const list = pickedEntries();
      A.picked.clear();
      install(list);
      return goTo(2); // l'installation continue pendant le choix des couleurs
    }
    if (act === 'theme') return hooks.setAppearance({ theme: el.dataset.value }).then(refresh);
    if (act === 'accent') return hooks.setAppearance({ accent: el.dataset.value }).then(refresh);
    if (act === 'cancel') return cancel();
    if (act === 'dismiss') return dismiss();
    if (act === 'retry') {
      const ids = [...items.values()].filter((i) => i.state === 'error').map((i) => i.id);
      return install(hooks.entries().filter((e) => ids.includes(e.id) && !e.installed));
    }
  }

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-oact]');
    if (el && hooks) action(el.dataset.oact, el);
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-ocheck]');
    if (!el || !hooks) return;
    const g = el.dataset.ocheck === 'pack' && groups().find((x) => x.id === el.dataset.id);
    const ids = g ? g.entries.filter(choosable).map((e) => e.id) : [el.dataset.id];
    for (const id of ids) el.checked ? A.picked.add(id) : A.picked.delete(id);
    refresh();
  });

  window.Accueil = {
    /**
     * h : { esc, entries, settings, accents, offline, catalogPending, install(e), cancel(id),
     *       setAppearance(patch), refresh, notify, done }
     */
    setup(h) {
      hooks = h;
    },
    open,
    refresh,
    onProgress,
    get isOpen() {
      return A.open;
    },
  };
})();
