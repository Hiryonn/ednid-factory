// Ednid Factory — profils et amis.
// Même compte et mêmes amis que Midcord (même projet Supabase, tables profiles et friendships).
// La bibliothèque est partagée avec les amis via la table launcher_libraries (supabase/launcher.sql).
(function () {
  'use strict';

  const CFG = window.EDNID_CONFIG || {};
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem('ef:' + k);
        return v == null ? d : JSON.parse(v);
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem('ef:' + k, JSON.stringify(v));
      } catch {
        /* stockage indisponible */
      }
    },
  };

  const S = {
    sb: null,
    ready: false,
    unavailable: false, // pas de bibliothèque Supabase ou pas de configuration
    me: null,
    profiles: new Map(), // id -> profil
    friendships: [], // lignes de la table friendships
    chatPresence: new Map(), // id -> { status } (présence de Midcord)
    launcherPresence: new Map(), // id -> { playing: [{ id, name }] } (présence du launcher)
    libraries: new Map(), // id -> ligne launcher_libraries | null (privée / absente) | 'loading'
    myLibrary: null,
    running: [], // [{ id, name }] logiciels lancés en ce moment
    authMode: 'login',
    authError: '',
    authInfo: '',
    friendError: '',
    friendInfo: '',
    channels: [],
    hooks: { onChange() {}, navigate() {} },
  };
  const settings = Object.assign({ shareActivity: true }, store.get('social', {}));
  const saveSettings = () => store.set('social', settings);

  const changed = (() => {
    let t = 0;
    return () => {
      if (t) return;
      t = requestAnimationFrame(() => {
        t = 0;
        S.hooks.onChange();
      });
    };
  })();

  function friendlyError(err) {
    const m = String((err && (err.message || err.error_description)) || err || '');
    const map = [
      [/Invalid login credentials/i, 'E-mail ou mot de passe incorrect.'],
      [/Email not confirmed/i, "Ton adresse e-mail n'est pas encore confirmée : ouvre le lien reçu par e-mail."],
      [/User already registered/i, 'Un compte existe déjà avec cette adresse e-mail.'],
      [/Password should be at least/i, 'Le mot de passe doit faire au moins 6 caractères.'],
      [/Unable to validate email|invalid format/i, 'Adresse e-mail invalide.'],
      [/Failed to fetch|NetworkError|network/i, 'Pas de connexion au serveur. Vérifie ta connexion internet.'],
      [/launcher_libraries|relation .* does not exist/i, "La base n'a pas encore la table du launcher : lance supabase/launcher.sql dans Supabase."],
    ];
    for (const [re, txt] of map) if (re.test(m)) return txt;
    return m || 'Une erreur est survenue.';
  }

  /* ------------------------------ Démarrage ------------------------------ */
  async function init(hooks) {
    Object.assign(S.hooks, hooks || {});
    if (!window.supabase || !window.supabase.createClient || !CFG.supabaseUrl || !CFG.supabaseAnonKey) {
      S.unavailable = true;
      S.ready = true;
      changed();
      return;
    }
    S.sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'ednid-factory-auth' },
    });
    S.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        reset();
        changed();
      }
      // Session (jeton qui se renouvelle) pour les sauvegardes cloud du launcher
      if (S.hooks.onSession) S.hooks.onSession(event === 'SIGNED_OUT' ? null : session || null);
    });
    try {
      const {
        data: { session },
      } = await S.sb.auth.getSession();
      S.ready = true;
      if (session) await start(session);
      else changed();
    } catch (e) {
      console.warn('Profils indisponibles :', e);
      S.ready = true;
      changed();
    }
  }

  function reset() {
    for (const ch of S.channels) S.sb && S.sb.removeChannel(ch);
    S.channels = [];
    S.me = null;
    S.friendships = [];
    S.chatPresence.clear();
    S.launcherPresence.clear();
    S.libraries.clear();
    S.myLibrary = null;
    S.lastSynced = null;
  }

  async function start(session) {
    const uid = session.user.id;
    let me = null;
    for (let i = 0; i < 5 && !me; i++) {
      const { data, error } = await S.sb.from('profiles').select('*').eq('id', uid).maybeSingle();
      if (error) throw error;
      me = data;
      if (!me) await new Promise((r) => setTimeout(r, 600));
    }
    if (!me) throw new Error('Profil introuvable.');
    S.me = me;
    S.profiles.set(me.id, me);
    await Promise.all([loadFriends(), loadMyLibrary()]);
    subscribe();
    changed();
  }

  async function ensureProfiles(ids) {
    const missing = [...new Set(ids)].filter((id) => id && !S.profiles.has(id));
    if (!missing.length) return;
    const { data } = await S.sb.from('profiles').select('*').in('id', missing);
    for (const p of data || []) S.profiles.set(p.id, p);
  }

  async function loadFriends() {
    const { data, error } = await S.sb.from('friendships').select('*');
    if (error) throw error;
    S.friendships = data || [];
    await ensureProfiles(S.friendships.flatMap((f) => [f.requester, f.addressee]));
    changed();
  }

  async function loadMyLibrary() {
    const { data, error } = await S.sb.from('launcher_libraries').select('*').eq('user_id', S.me.id).maybeSingle();
    if (error) {
      S.libraryError = friendlyError(error);
      return;
    }
    S.libraryError = '';
    S.myLibrary = data || { user_id: S.me.id, visibility: 'friends', apps: [] };
  }

  async function loadLibrary(userId) {
    S.libraries.set(userId, 'loading');
    changed();
    const { data, error } = await S.sb.from('launcher_libraries').select('*').eq('user_id', userId).maybeSingle();
    S.libraries.set(userId, error ? { error: friendlyError(error) } : data || null);
    changed();
  }

  function subscribe() {
    const sb = S.sb;
    // Changements d'amis et de bibliothèques (filtrés par les règles de sécurité)
    const db = sb
      .channel('ef-db')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'friendships' }, () => loadFriends().catch(() => {}))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'launcher_libraries' }, (p) => {
        const id = (p.new && p.new.user_id) || (p.old && p.old.user_id);
        if (id && id !== S.me.id && S.libraries.has(id)) loadLibrary(id);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' }, (p) => {
        if (p.new && p.new.id) {
          S.profiles.set(p.new.id, p.new);
          if (S.me && p.new.id === S.me.id) S.me = p.new;
          changed();
        }
      })
      .subscribe();

    // Présence de Midcord : on écoute seulement (sans s'y annoncer)
    const chat = sb.channel('ednid-presence', { config: { presence: { key: S.me.id } } });
    chat
      .on('presence', { event: 'sync' }, () => {
        S.chatPresence = presenceMap(chat.presenceState());
        changed();
      })
      .subscribe();

    // Présence du launcher : « en ligne sur Ednid Factory » + logiciel utilisé
    const launcher = sb.channel('ednid-factory-presence', { config: { presence: { key: S.me.id } } });
    launcher
      .on('presence', { event: 'sync' }, () => {
        S.launcherPresence = presenceMap(launcher.presenceState());
        changed();
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') trackPresence();
      });
    S.launcherCh = launcher;
    S.channels = [db, chat, launcher];
  }

  function presenceMap(state) {
    const out = new Map();
    for (const [k, metas] of Object.entries(state || {})) {
      if (!metas || !metas.length) continue;
      out.set(k, metas.reduce((a, b) => ((b.at || 0) >= (a.at || 0) ? b : a)));
    }
    return out;
  }

  function trackPresence() {
    if (!S.launcherCh || !S.me) return;
    S.launcherCh.track({ at: Date.now(), playing: settings.shareActivity ? S.running : [] }).catch(() => {});
  }

  /* ------------------------------ Compte ------------------------------ */
  async function login(email, password) {
    const { error } = await S.sb.auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw error;
    const {
      data: { session },
    } = await S.sb.auth.getSession();
    if (session) await start(session);
  }

  async function register(email, username, displayName, password) {
    const u = username.trim();
    if (!/^[a-zA-Z0-9_.]{2,32}$/.test(u)) {
      throw new Error("Nom d'utilisateur : 2 à 32 caractères, lettres, chiffres, _ et . uniquement.");
    }
    const { data: free, error: e1 } = await S.sb.rpc('username_available', { name: u });
    if (e1) throw e1;
    if (!free) throw new Error("Ce nom d'utilisateur est déjà pris.");
    const { data, error } = await S.sb.auth.signUp({
      email: email.trim(),
      password,
      options: { data: { username: u, display_name: displayName.trim() || u } },
    });
    if (error) throw error;
    if (data.session) await start(data.session);
    else S.authInfo = 'Compte créé ! Ouvre le lien de confirmation reçu par e-mail, puis connecte-toi.';
  }

  async function logout() {
    if (S.launcherCh) await S.launcherCh.untrack().catch(() => {});
    await S.sb.auth.signOut();
    reset();
    changed();
  }

  /* ------------------------------ Amis ------------------------------ */
  const otherOf = (f) => (f.requester === S.me.id ? f.addressee : f.requester);
  const friendRows = () => S.friendships.filter((f) => f.status === 'accepted');
  const incoming = () => S.friendships.filter((f) => f.status === 'pending' && f.addressee === S.me.id);
  const outgoing = () => S.friendships.filter((f) => f.status === 'pending' && f.requester === S.me.id);
  const friendship = (id) => S.friendships.find((f) => otherOf(f) === id);
  const isFriend = (id) => friendRows().some((f) => otherOf(f) === id);

  async function sendFriendRequest(username) {
    const name = username.trim().replace(/^@/, '');
    if (!name) throw new Error("Indique un nom d'utilisateur.");
    const { data, error } = await S.sb
      .from('profiles')
      .select('*')
      .ilike('username', name.replace(/[\\%_]/g, '\\$&'))
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error(`Personne ne s'appelle « ${name} ». Vérifie l'orthographe.`);
    if (data.id === S.me.id) throw new Error("C'est toi ! Tu ne peux pas t'ajouter en ami.");
    S.profiles.set(data.id, data);
    const existing = friendship(data.id);
    if (existing) {
      if (existing.status === 'accepted') throw new Error(`${nameOf(data.id)} est déjà ton ami.`);
      if (existing.addressee === S.me.id) return acceptFriend(existing.id);
      throw new Error('Demande déjà envoyée.');
    }
    const { error: e2 } = await S.sb.from('friendships').insert({ requester: S.me.id, addressee: data.id });
    if (e2) throw e2;
    await loadFriends();
    return data;
  }
  async function acceptFriend(fid) {
    const { error } = await S.sb.from('friendships').update({ status: 'accepted' }).eq('id', fid);
    if (error) throw error;
    await loadFriends();
  }
  async function removeFriendship(fid) {
    const { error } = await S.sb.from('friendships').delete().eq('id', fid);
    if (error) throw error;
    await loadFriends();
  }

  /* ------------------------------ Bibliothèque partagée ------------------------------ */
  // entries : la liste du launcher (catalogue + jeux exportés + ajouts manuels).
  // On n'envoie que des informations sans risque : jamais de chemin de fichier.
  function syncLibrary(entries) {
    if (!S.me || !S.myLibrary || S.libraryError) return;
    const apps = entries
      .filter((e) => e.installed)
      .map((e) => ({
        id: e.id,
        name: e.name,
        kind: e.kind || 'software',
        source: e.source,
        version: e.installedVersion || e.version || '',
        playtime: Math.round(e.playtime || 0),
        lastPlayed: e.lastPlayed || null,
        madeWith: e.madeWith || null,
        // succès débloqués / total (jeux avec le SDK)
        ...(e.achievementsTotal ? { achievements: { unlocked: e.achievementsUnlocked || 0, total: e.achievementsTotal } } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const json = JSON.stringify(apps);
    if (json === S.lastSynced) return;
    clearTimeout(S.syncTimer);
    S.syncTimer = setTimeout(async () => {
      const { error } = await S.sb
        .from('launcher_libraries')
        .upsert({ user_id: S.me.id, apps, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
      if (error) {
        S.libraryError = friendlyError(error);
        changed();
        return;
      }
      S.lastSynced = json;
      S.myLibrary = { ...S.myLibrary, apps };
    }, 1500);
  }

  async function setVisibility(visibility) {
    const { error } = await S.sb
      .from('launcher_libraries')
      .upsert({ user_id: S.me.id, visibility }, { onConflict: 'user_id' });
    if (error) throw error;
    S.myLibrary = { ...(S.myLibrary || {}), visibility };
    changed();
  }

  // running : [{ id, name }] des logiciels lancés
  function setRunning(running) {
    const key = JSON.stringify(running);
    if (key === S.runningKey) return;
    S.runningKey = key;
    S.running = running;
    trackPresence();
  }

  /* ------------------------------ Affichage ------------------------------ */
  const STATUS_LABEL = { online: 'En ligne', idle: 'Absent', dnd: 'Ne pas déranger', offline: 'Hors ligne' };

  function statusOf(id) {
    const c = S.chatPresence.get(id);
    if (c) return c.status || 'online';
    if (S.launcherPresence.has(id)) return 'online';
    if (S.me && id === S.me.id && S.launcherCh) return 'online'; // soi-même : connecté au launcher
    return 'offline';
  }
  function activityOf(id) {
    const l = S.launcherPresence.get(id);
    const p = l && Array.isArray(l.playing) ? l.playing : [];
    return p.length ? p.map((x) => (x.detail ? `${x.name} — ${x.detail}` : x.name)).join(', ') : '';
  }
  function nameOf(id) {
    const p = S.profiles.get(id);
    return p ? p.display_name || p.username : 'Utilisateur';
  }
  function hue(id) {
    let h = 0;
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }
  function avatar(id, size = 40, withStatus = true) {
    const p = S.profiles.get(id) || {};
    const st = statusOf(id);
    const inner = p.avatar_url
      ? `<img src="${esc(p.avatar_url)}" alt="" />`
      : `<span style="background:hsl(${hue(id)} 45% 42%)">${esc((nameOf(id)[0] || '?').toUpperCase())}</span>`;
    return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px">${inner}${
      withStatus ? `<i class="status-dot ${st}" title="${STATUS_LABEL[st]}"></i>` : ''
    }</span>`;
  }
  function fmtTime(sec) {
    if (!sec) return 'Jamais lancé';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return h ? `${h} h ${m} min` : `${m} min`;
  }
  function fmtDate(iso) {
    return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  }
  function statusLine(id) {
    const act = activityOf(id);
    if (act) return `<span class="activity">Utilise ${esc(act)}</span>`;
    return `<span class="muted">${STATUS_LABEL[statusOf(id)]}</span>`;
  }

  // Bouton de compte dans la barre du haut
  function chipHtml() {
    if (S.unavailable || !S.ready) return '';
    if (!S.me) return `<button class="account-btn" data-sact="open-friends">Se connecter</button>`;
    return `<button class="account-chip" data-sact="open-friends" title="Profil et amis">
      ${avatar(S.me.id, 28)}<span>${esc(nameOf(S.me.id))}</span></button>`;
  }

  function authHtml() {
    const reg = S.authMode === 'register';
    return `
      <div class="social-auth">
        <form class="card auth-card" data-sform="${reg ? 'register' : 'login'}">
          <h2>${reg ? 'Créer un compte' : 'Connexion'}</h2>
          <p class="muted">Le même compte que <b>Midcord</b> : tes amis sont déjà là.</p>
          <label>E-mail</label>
          <input class="input" name="email" type="email" autocomplete="email" placeholder="toi@exemple.fr" required />
          ${
            reg
              ? `<label>Nom d'utilisateur</label>
                 <input class="input" name="username" maxlength="32" placeholder="ex. hiryonn" required />
                 <label>Nom d'affichage</label>
                 <input class="input" name="display" maxlength="32" placeholder="Comment les autres te verront" />`
              : ''
          }
          <label>Mot de passe</label>
          <input class="input" name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" placeholder="••••••••" required />
          ${S.authError ? `<div class="form-error">${esc(S.authError)}</div>` : ''}
          ${S.authInfo ? `<div class="form-info">${esc(S.authInfo)}</div>` : ''}
          <button class="btn install full" type="submit">${reg ? 'Créer mon compte' : 'Se connecter'}</button>
          <p class="auth-switch">${reg ? 'Déjà un compte ?' : 'Pas encore de compte ?'}
            <a href="#" data-sact="auth-mode" data-mode="${reg ? 'login' : 'register'}">${reg ? 'Se connecter' : "S'inscrire"}</a></p>
        </form>
      </div>`;
  }

  function friendsHtml() {
    if (S.unavailable) {
      return `<div class="empty">Les profils ne sont pas disponibles dans cette version (bibliothèque Supabase manquante).</div>`;
    }
    if (!S.ready) return `<div class="empty">Chargement…</div>`;
    if (!S.me) return authHtml();

    const rank = { online: 0, idle: 1, dnd: 2, offline: 3 };
    const friends = friendRows()
      .map((f) => ({ f, id: otherOf(f) }))
      .sort((a, b) => {
        const d = (activityOf(b.id) ? 1 : 0) - (activityOf(a.id) ? 1 : 0) || rank[statusOf(a.id)] - rank[statusOf(b.id)];
        return d || nameOf(a.id).localeCompare(nameOf(b.id));
      });
    const online = friends.filter((x) => statusOf(x.id) !== 'offline').length;
    const inc = incoming();
    const out = outgoing();
    const me = S.profiles.get(S.me.id) || S.me;

    const row = (id, actions) => `
      <div class="friend-row" data-sact="open-friend" data-id="${esc(id)}">
        ${avatar(id, 40)}
        <div class="friend-text"><b>${esc(nameOf(id))}</b><small>@${esc((S.profiles.get(id) || {}).username || '')}</small>${statusLine(id)}</div>
        <div class="friend-actions">${actions}</div>
      </div>`;

    return `
      <div class="social">
        <div class="me-card card">
          ${avatar(S.me.id, 64)}
          <div class="me-text">
            <h2>${esc(nameOf(S.me.id))}</h2>
            <div class="muted">@${esc(me.username)}${me.status_text ? ' · ' + esc(me.status_text) : ''}</div>
            <div class="muted small">Profil, avatar et statut se modifient dans Midcord.</div>
          </div>
          <button class="secondary" data-sact="open-friend" data-id="${esc(S.me.id)}">Voir ma bibliothèque</button>
        </div>

        ${S.libraryError ? `<div class="card warn">⚠ ${esc(S.libraryError)}</div>` : ''}

        <form class="card add-friend" data-sform="add-friend">
          <h3>Ajouter un ami</h3>
          <div class="row"><input class="input" name="username" placeholder="Nom d'utilisateur, ex. hiryonn" maxlength="33" />
          <button class="btn install" type="submit">Envoyer la demande</button></div>
          ${S.friendError ? `<div class="form-error">${esc(S.friendError)}</div>` : ''}
          ${S.friendInfo ? `<div class="form-info">${esc(S.friendInfo)}</div>` : ''}
        </form>

        ${
          inc.length
            ? `<div class="card"><h3>Demandes reçues (${inc.length})</h3>${inc
                .map((f) =>
                  row(
                    f.requester,
                    `<button class="mini-btn ok" data-sact="accept" data-fid="${esc(f.id)}">Accepter</button>
                     <button class="mini-btn" data-sact="remove" data-fid="${esc(f.id)}">Refuser</button>`
                  )
                )
                .join('')}</div>`
            : ''
        }

        <div class="card">
          <h3>Amis — ${online} en ligne sur ${friends.length}</h3>
          ${
            friends.length
              ? friends.map((x) => row(x.id, '')).join('')
              : `<p class="muted">Pas encore d'amis. Ajoute-les avec leur nom d'utilisateur : ce sont les mêmes que dans Midcord.</p>`
          }
        </div>

        ${
          out.length
            ? `<div class="card"><h3>Demandes envoyées</h3>${out
                .map((f) => row(f.addressee, `<button class="mini-btn" data-sact="remove" data-fid="${esc(f.id)}">Annuler</button>`))
                .join('')}</div>`
            : ''
        }
      </div>`;
  }

  // ctx : { catalog: [...], installedIds: Set }
  function friendProfileHtml(id, ctx) {
    if (!S.me) return authHtml();
    const self = id === S.me.id;
    if (!self && !S.libraries.has(id)) loadLibrary(id);
    const lib = self ? S.myLibrary : S.libraries.get(id);
    const p = S.profiles.get(id) || {};
    const f = friendship(id);

    let body;
    if (lib === 'loading' || (self && !lib)) body = `<p class="muted">Chargement de la bibliothèque…</p>`;
    else if (lib && lib.error) body = `<p class="form-error">${esc(lib.error)}</p>`;
    else if (!lib) {
      body = `<p class="muted">${
        isFriend(id)
          ? `${esc(nameOf(id))} n'a pas encore utilisé Ednid Factory, ou sa bibliothèque est privée.`
          : `Seuls les amis de ${esc(nameOf(id))} peuvent voir sa bibliothèque.`
      }</p>`;
    } else {
      const apps = Array.isArray(lib.apps) ? lib.apps : [];
      const cat = new Map((ctx.catalog || []).map((a) => [a.id, a]));
      const tile = (a) => {
        const c = cat.get(a.id);
        const mine = ctx.installedIds && ctx.installedIds.has(a.id);
        const bg = c && (c.banner || c.cover)
          ? `background-image:url('${esc(c.banner || c.cover)}')`
          : `background:linear-gradient(135deg, ${esc((c && c.color) || '#334155')}, #0f1117)`;
        let action = '';
        if (!self && c) {
          action = mine
            ? `<span class="badge ok">Tu l'as aussi</span>`
            : `<button class="mini-btn ok" data-sact="open-app" data-id="${esc(a.id)}">Voir dans la boutique</button>`;
        }
        return `
          <div class="lib-tile">
            <div class="lib-cover" style="${bg}"></div>
            <div class="body">
              <div class="title">${esc(a.name)}</div>
              <div class="tl">${a.kind === 'game' ? 'Jeu' : 'Logiciel'}${a.version ? ' · v' + esc(a.version) : ''}</div>
              <div class="tl">${fmtTime(a.playtime)} · dernière session ${fmtDate(a.lastPlayed)}</div>
              ${a.achievements && a.achievements.total ? `<div class="tl">🏆 ${Number(a.achievements.unlocked) || 0} / ${Number(a.achievements.total)} succès</div>` : ''}
              <div class="foot">${action}</div>
            </div>
          </div>`;
      };
      const soft = apps.filter((a) => a.kind !== 'game');
      const games = apps.filter((a) => a.kind === 'game');
      body = apps.length
        ? `${soft.length ? `<div class="section-title">Logiciels (${soft.length})</div><div class="grid">${soft.map(tile).join('')}</div>` : ''}
           ${games.length ? `<div class="section-title">Jeux (${games.length})</div><div class="grid">${games.map(tile).join('')}</div>` : ''}
           <p class="muted small">Mise à jour : ${fmtDate(lib.updated_at)}</p>`
        : `<p class="muted">Bibliothèque vide pour l'instant.</p>`;
    }

    const actions = self
      ? `<span class="badge">${(S.myLibrary && S.myLibrary.visibility) === 'private' ? 'Bibliothèque privée' : 'Visible par tes amis'}</span>`
      : f && f.status === 'accepted'
      ? `<button class="mini-btn" data-sact="remove" data-fid="${esc(f.id)}" data-confirm="1">Retirer des amis</button>`
      : '';

    return `
      <div class="social">
        <button class="ghost back" data-sact="open-friends">← Amis</button>
        <div class="me-card card">
          ${avatar(id, 72)}
          <div class="me-text">
            <h2>${esc(nameOf(id))}</h2>
            <div class="muted">@${esc(p.username || '')}${p.status_text ? ' · ' + esc(p.status_text) : ''}</div>
            <div>${statusLine(id)}</div>
          </div>
          ${actions}
        </div>
        ${body}
      </div>`;
  }

  function settingsHtml() {
    if (S.unavailable) return '';
    if (!S.me) {
      return `<div class="card"><h3>Compte</h3>
        <div class="row"><span style="flex:1">Connecte-toi avec ton compte Midcord pour retrouver tes amis et partager ta bibliothèque.</span>
        <button class="secondary" data-sact="open-friends">Se connecter</button></div></div>`;
    }
    const vis = (S.myLibrary && S.myLibrary.visibility) || 'friends';
    return `
      <div class="card"><h3>Compte</h3>
        <div class="row">${avatar(S.me.id, 36, false)}<span style="flex:1">Connecté en tant que <b>${esc(nameOf(S.me.id))}</b> (@${esc(S.me.username)})</span>
        <button class="secondary" data-sact="logout">Se déconnecter</button></div>
      </div>
      <div class="card"><h3>Confidentialité</h3>
        <label class="toggle"><input type="radio" name="ef-vis" data-schange="visibility" value="friends" ${vis === 'friends' ? 'checked' : ''} />
          <span>Mes amis peuvent voir ma bibliothèque</span></label>
        <label class="toggle"><input type="radio" name="ef-vis" data-schange="visibility" value="private" ${vis === 'private' ? 'checked' : ''} />
          <span>Ma bibliothèque est privée</span></label>
        <label class="toggle" style="margin-top:10px"><input type="checkbox" data-schange="activity" ${settings.shareActivity ? 'checked' : ''} />
          <span>Montrer le logiciel que j'utilise (« Utilise Ednid Anime »)</span></label>
        <p class="muted small">Seuls le nom, la version et le temps d'utilisation de tes logiciels sont partagés, jamais l'emplacement des fichiers sur ton PC.</p>
      </div>`;
  }

  /* ------------------------------ Événements ------------------------------ */
  async function run(fn, errKey) {
    try {
      await fn();
    } catch (e) {
      if (errKey) S[errKey] = friendlyError(e);
      else S.hooks.toast && S.hooks.toast(friendlyError(e), true);
    }
    changed();
  }

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-sact]');
    if (!el) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = el.dataset.sact;
    if (act === 'open-friends') return S.hooks.navigate({ view: 'friends', friendId: null });
    if (act === 'open-friend') return S.hooks.navigate({ view: 'friends', friendId: el.dataset.id });
    if (act === 'open-app') return S.hooks.navigate({ view: 'app', appId: el.dataset.id });
    if (act === 'auth-mode') {
      S.authMode = el.dataset.mode;
      S.authError = S.authInfo = '';
      return changed();
    }
    if (act === 'logout') return run(logout);
    if (act === 'accept') return run(() => acceptFriend(el.dataset.fid));
    if (act === 'remove') {
      if (el.dataset.confirm && el.dataset.armed !== '1') {
        el.dataset.armed = '1';
        el.textContent = 'Clique pour confirmer';
        setTimeout(() => {
          el.dataset.armed = '';
          el.textContent = 'Retirer des amis';
        }, 3500);
        return;
      }
      return run(async () => {
        await removeFriendship(el.dataset.fid);
        if (el.dataset.confirm) S.hooks.navigate({ view: 'friends', friendId: null });
      });
    }
  });

  document.addEventListener('submit', (ev) => {
    const form = ev.target.closest('[data-sform]');
    if (!form) return;
    ev.preventDefault();
    const v = (n) => (form.elements[n] ? form.elements[n].value : '');
    const btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    const kind = form.dataset.sform;
    if (kind === 'login' || kind === 'register') {
      S.authError = S.authInfo = '';
      return run(() => (kind === 'login' ? login(v('email'), v('password')) : register(v('email'), v('username'), v('display'), v('password'))), 'authError');
    }
    if (kind === 'add-friend') {
      S.friendError = S.friendInfo = '';
      return run(async () => {
        const p = await sendFriendRequest(v('username'));
        if (p) S.friendInfo = `Demande envoyée à ${nameOf(p.id)} !`;
      }, 'friendError');
    }
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-schange]');
    if (!el) return;
    if (el.dataset.schange === 'visibility') return run(() => setVisibility(el.value));
    if (el.dataset.schange === 'activity') {
      settings.shareActivity = el.checked;
      saveSettings();
      trackPresence();
      changed();
    }
  });

  window.Social = {
    init,
    chipHtml,
    friendsHtml,
    friendProfileHtml,
    settingsHtml,
    syncLibrary,
    setRunning,
    get signedIn() {
      return !!S.me;
    },
    // Pour l'Atelier (renderer.js)
    get client() {
      return S.sb;
    },
    get me() {
      return S.me;
    },
    ensureProfiles,
    nameOf,
    avatar,
    _state: S, // pour les tests
  };
})();
