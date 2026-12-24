// Ednid Factory — profils, amis et communauté.
// Même compte et mêmes amis que Midcord (même projet Supabase, tables profiles et friendships).
// Tables du launcher (supabase/launcher.sql) :
//   launcher_libraries : bibliothèque partagée avec les amis
//   launcher_profiles  : profil (stats, vitrine) + réglages de confidentialité
//   launcher_activity  : ce que chacun fait en ce moment (présence détaillée, « Rejoindre »)
//   launcher_events    : fil d'activité (installations, sessions, jeux créés, succès)
//   launcher_shares    : jeux et logiciels partagés avec un ami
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
    friendsLoaded: false,
    chatPresence: new Map(), // id -> { status } (présence de Midcord)
    launcherPresence: new Map(), // id -> { at } (connecté au launcher)
    libraries: new Map(), // id -> ligne launcher_libraries | null (privée / absente) | 'loading'
    myLibrary: null,
    lprofiles: new Map(), // id -> ligne launcher_profiles | null (privé) | 'loading'
    myLProfile: null,
    communityError: '', // tables de la communauté absentes
    activity: new Map(), // id -> ligne launcher_activity
    running: [], // ce que je fais : [{ id, name, kind, details, state, startedAt, join }]
    published: [], // ce que je montre réellement à mes amis (après confidentialité)
    events: [], // fil d'activité
    feedLoaded: false,
    shares: [], // partages reçus et envoyés
    pendingEvents: [], // événements arrivés avant la connexion
    editShowcase: null, // Set des succès choisis pendant l'édition de la vitrine
    share: null, // fenêtre « Partager » ouverte : { id, name, kind, sent: Set }
    authMode: 'login',
    authError: '',
    authInfo: '',
    friendError: '',
    friendInfo: '',
    channels: [],
    hooks: { onChange() {}, navigate() {}, ctx: () => ({ catalog: [], entries: [] }) },
  };

  const DEFAULT_NOTIF = { online: true, request: true, update: true, share: true };
  const settings = Object.assign(
    { shareActivity: true, shareDetails: true, appPrivacy: {}, notif: { ...DEFAULT_NOTIF }, notified: {}, badgesAt: {} },
    store.get('social', {})
  );
  settings.notif = { ...DEFAULT_NOTIF, ...(settings.notif || {}) };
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
      [/launcher_\w+|relation .* does not exist|schema cache/i, "La base n'a pas encore les tables du launcher : relance supabase/launcher.sql dans Supabase."],
      [/row-level security|violates/i, "Ce n'est pas autorisé (vous n'êtes peut-être plus amis)."],
    ];
    for (const [re, txt] of map) if (re.test(m)) return txt;
    return m || 'Une erreur est survenue.';
  }

  const ctx = () => {
    const c = S.hooks.ctx() || {};
    const entries = c.entries || [];
    return {
      catalog: c.catalog || [],
      entries,
      installedIds: new Set(entries.filter((e) => e.installed).map((e) => e.id)),
    };
  };
  const catalogName = (id) => (ctx().catalog.find((a) => a.id === id) || {}).name || null;
  const privacyOf = (appId) => settings.appPrivacy[appId] || 'detail'; // 'detail' | 'name' | 'hidden'

  /* ------------------------------ Démarrage ------------------------------ */
  async function init(hooks) {
    Object.assign(S.hooks, hooks || {});
    setInterval(changed, 60 * 1000); // « depuis 12 min » avance
    if (!window.supabase || !window.supabase.createClient || !CFG.supabaseUrl || !CFG.supabaseAnonKey) {
      S.unavailable = true;
      S.ready = true;
      changed();
      return;
    }
    S.sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'ednid-factory-auth', ...(window.EDNID_ANDROID ? { storage: window.ednid.authStorage } : {}) },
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
    S.friendsLoaded = false;
    S.chatPresence.clear();
    S.launcherPresence.clear();
    S.libraries.clear();
    S.lprofiles.clear();
    S.activity.clear();
    S.events = [];
    S.shares = [];
    S.feedLoaded = false;
    S.myLibrary = null;
    S.myLProfile = null;
    S.lastSynced = null;
    S.lastProfile = null;
    S.pendingProfile = null;
    S.lastActivity = null;
    S.communityError = '';
    clearInterval(S.heartbeat);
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
    S.onlineReadyAt = Date.now() + 15 * 1000; // pas de rafale « X est en ligne » au démarrage
    await Promise.all([loadFriends(), loadMyLibrary(), loadMyLProfile()]);
    if (!S.communityError) await Promise.all([loadActivity(), loadFeed(), loadShares()]).catch((e) => (S.communityError = friendlyError(e)));
    subscribe();
    publishActivity();
    S.heartbeat = setInterval(() => {
      if (S.published.length) publishActivity(true);
    }, 2 * 60 * 1000);
    const queued = S.pendingEvents.splice(0);
    for (const ev of queued) postEvent(ev);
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
    const before = S.friendships;
    S.friendships = data || [];
    await ensureProfiles(S.friendships.flatMap((f) => [f.requester, f.addressee]));
    if (S.friendsLoaded) noticeFriendChanges(before, S.friendships);
    S.friendsLoaded = true;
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

  async function loadMyLProfile() {
    const { data, error } = await S.sb.from('launcher_profiles').select('*').eq('user_id', S.me.id).maybeSingle();
    if (error) {
      S.communityError = friendlyError(error);
      return;
    }
    S.communityError = '';
    S.myLProfile = data || {
      user_id: S.me.id,
      profile_visibility: 'friends',
      activity_visibility: settings.shareActivity ? 'friends' : 'private',
      feed_visibility: 'friends',
      showcase: [],
      stats: {},
      _new: true,
    };
  }

  async function loadLProfile(userId) {
    S.lprofiles.set(userId, 'loading');
    changed();
    await ensureProfiles([userId]).catch(() => {});
    const { data, error } = await S.sb.from('launcher_profiles').select('*').eq('user_id', userId).maybeSingle();
    S.lprofiles.set(userId, error ? { error: friendlyError(error) } : data || null);
    changed();
  }

  async function loadActivity() {
    const { data, error } = await S.sb.from('launcher_activity').select('*');
    if (error) throw error;
    S.activity = new Map((data || []).filter((r) => r.user_id !== S.me.id).map((r) => [r.user_id, r]));
  }

  async function loadFeed() {
    const ids = [S.me.id, ...friendRows().map(otherOf)];
    const since = new Date(Date.now() - 14 * 86400000).toISOString();
    const { data, error } = await S.sb
      .from('launcher_events')
      .select('*')
      .in('user_id', ids)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(150);
    if (error) throw error;
    S.events = data || [];
    S.feedLoaded = true;
  }

  async function loadShares() {
    const { data, error } = await S.sb.from('launcher_shares').select('*').order('created_at', { ascending: false }).limit(60);
    if (error) throw error;
    S.shares = data || [];
    await ensureProfiles(S.shares.flatMap((s) => [s.from_user, s.to_user]));
  }

  function subscribe() {
    const sb = S.sb;
    // Changements filtrés par les règles de sécurité : on ne reçoit que ce qu'on a le droit de voir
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
      });
    if (!S.communityError) {
      db.on('postgres_changes', { event: '*', schema: 'public', table: 'launcher_activity' }, (p) => {
        if (p.eventType === 'DELETE') {
          if (p.old && p.old.user_id) S.activity.delete(p.old.user_id);
        } else if (p.new && p.new.user_id && p.new.user_id !== S.me.id) {
          S.activity.set(p.new.user_id, p.new);
        }
        changed();
      })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'launcher_events' }, (p) => {
          const ev = p.new;
          if (!ev || S.events.some((e) => e.id === ev.id)) return;
          if (ev.user_id !== S.me.id && !isFriend(ev.user_id)) return;
          S.events.unshift(ev);
          S.events.length = Math.min(S.events.length, 150);
          changed();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'launcher_shares' }, async (p) => {
          const isNew = p.eventType === 'INSERT' && p.new && p.new.to_user === S.me.id;
          await loadShares().catch(() => {});
          if (isNew) {
            const s = p.new;
            notify('share', `${nameOf(s.from_user)} t'a partagé ${s.app_name}`, s.message || 'Ouvre le launcher pour le voir.', { view: 'activity' });
          }
          changed();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'launcher_profiles' }, (p) => {
          const id = (p.new && p.new.user_id) || (p.old && p.old.user_id);
          if (id && id !== S.me.id && S.lprofiles.has(id)) loadLProfile(id);
        });
    }
    db.subscribe();

    // Présence de Midcord : on écoute seulement (sans s'y annoncer)
    const chat = sb.channel('ednid-presence', { config: { presence: { key: S.me.id } } });
    chat
      .on('presence', { event: 'sync' }, () => {
        S.chatPresence = presenceMap(chat.presenceState());
        checkOnline();
        changed();
      })
      .subscribe();

    // Présence du launcher : « connecté à Ednid Factory ». Le détail de ce qu'on fait
    // n'y est plus : il passe par launcher_activity, visible seulement par les amis.
    const launcher = sb.channel('ednid-factory-presence', { config: { presence: { key: S.me.id } } });
    launcher
      .on('presence', { event: 'sync' }, () => {
        S.launcherPresence = presenceMap(launcher.presenceState());
        checkOnline();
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
    S.launcherCh.track({ at: Date.now(), playing: [] }).catch(() => {});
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
    if (!S.communityError && S.me && !window.EDNID_ANDROID) {
      await S.sb.from('launcher_activity').upsert({ user_id: S.me.id, apps: [], updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    }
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
    if (!S.communityError) await Promise.all([loadActivity(), loadFeed()]).catch(() => {});
  }
  async function removeFriendship(fid) {
    const { error } = await S.sb.from('friendships').delete().eq('id', fid);
    if (error) throw error;
    await loadFriends();
  }

  /* ------------------------------ Notifications ------------------------------ */
  // kind : online | request | update | share (réglables dans Paramètres)
  function notify(kind, title, body, nav) {
    if (!settings.notif[kind]) return;
    if (S.hooks.notify) S.hooks.notify({ title, body, nav });
  }

  function noticeFriendChanges(before, after) {
    const was = new Map(before.map((f) => [f.id, f]));
    for (const f of after) {
      const old = was.get(f.id);
      if (!old && f.status === 'pending' && f.addressee === S.me.id) {
        notify('request', "Nouvelle demande d'ami", `${nameOf(f.requester)} veut être ton ami.`, { view: 'friends' });
      } else if (old && old.status === 'pending' && f.status === 'accepted' && f.requester === S.me.id) {
        notify('request', 'Demande acceptée', `${nameOf(f.addressee)} est maintenant ton ami.`, { view: 'friends', friendId: f.addressee });
      }
    }
  }

  // « Léo est en ligne » : regroupé, et seulement après au moins 3 min hors ligne (pas de clignotement)
  const lastOffline = new Map();
  let wasOnline = new Set();
  let onlineBatch = [];
  let onlineTimer = 0;
  function checkOnline() {
    if (!S.me) return;
    const now = Date.now();
    const online = new Set(friendRows().map(otherOf).filter((id) => statusOf(id) !== 'offline'));
    for (const id of wasOnline) if (!online.has(id)) lastOffline.set(id, now);
    if (now >= (S.onlineReadyAt || 0)) {
      for (const id of online) {
        if (wasOnline.has(id)) continue;
        const off = lastOffline.get(id);
        if (off && now - off < 3 * 60 * 1000) continue;
        onlineBatch.push(id);
      }
    }
    wasOnline = online;
    if (onlineBatch.length && !onlineTimer) {
      onlineTimer = setTimeout(() => {
        onlineTimer = 0;
        const ids = [...new Set(onlineBatch)].filter((id) => statusOf(id) !== 'offline');
        onlineBatch = [];
        if (!ids.length) return;
        const names = ids.map(nameOf);
        const text =
          names.length === 1
            ? `${names[0]} est en ligne`
            : names.length === 2
            ? `${names[0]} et ${names[1]} sont en ligne`
            : `${names[0]}, ${names[1]} et ${names.length - 2} autre${names.length > 3 ? 's' : ''} sont en ligne`;
        const act = ids.length === 1 ? appsOf(ids[0])[0] : null;
        notify('online', text, act ? activityText(act) : 'Ouvre le launcher pour voir ce que font tes amis.', ids.length === 1 ? { view: 'friends', friendId: ids[0] } : { view: 'activity' });
      }, 4000);
    }
  }

  // Mises à jour disponibles : une seule notification par version
  function notifyUpdates(entries) {
    if (!S.hooks.notify) return; // interface pas encore prête : on réessaiera
    const fresh = entries.filter((e) => e.hasUpdate && !settings.notified[`${e.id}@${e.version}`]);
    if (!fresh.length) return;
    for (const e of fresh) settings.notified[`${e.id}@${e.version}`] = Date.now();
    // on oublie les vieilles versions déjà annoncées
    const keep = Object.entries(settings.notified).sort((a, b) => b[1] - a[1]).slice(0, 200);
    settings.notified = Object.fromEntries(keep);
    saveSettings();
    if (fresh.length === 1) {
      const e = fresh[0];
      notify('update', 'Mise à jour disponible', `${e.name} ${e.version} est disponible.`, { view: 'app', appId: e.id });
    } else {
      notify('update', `${fresh.length} mises à jour disponibles`, fresh.map((e) => e.name).join(', '), { view: 'app', appId: fresh[0].id });
    }
  }

  /* ------------------------------ Bibliothèque partagée ------------------------------ */
  // entries : la liste du launcher (catalogue + jeux exportés + ajouts manuels).
  // On n'envoie que des informations sans risque : jamais de chemin de fichier.
  function syncLibrary(entries) {
    if (!S.me || !S.myLibrary || S.libraryError) return;
    // Une seule bibliothèque par compte sur le serveur : le téléphone effacerait celle du PC
    if (window.EDNID_ANDROID) return;
    const apps = entries
      .filter((e) => e.installed && privacyOf(e.id) !== 'hidden')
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

  /* ------------------------------ Présence détaillée ------------------------------ */
  // running : [{ id, name, kind, details, state, startedAt, join }] logiciels lancés
  function setRunning(running) {
    const key = JSON.stringify(running);
    if (key === S.runningKey) return;
    S.runningKey = key;
    S.running = running;
    publishActivity();
  }

  // Applique la confidentialité : rien, nom seulement, ou détail
  function visibleApps() {
    if (!settings.shareActivity) return [];
    return S.running
      .filter((a) => privacyOf(a.id) !== 'hidden')
      .map((a) => {
        const base = { id: a.id, name: a.name, kind: a.kind || 'software', startedAt: a.startedAt || null };
        if (!settings.shareDetails || privacyOf(a.id) === 'name') return base;
        const out = { ...base, details: a.details || '', state: a.state || '' };
        if (a.join && a.join.secret) {
          out.joinable = true;
          out.join = { secret: a.join.secret, label: a.join.label || 'Rejoindre' };
        }
        return out;
      });
  }

  function publishActivity(heartbeat = false) {
    S.published = visibleApps();
    if (!S.me || S.communityError || !S.myLProfile) return;
    if (window.EDNID_ANDROID) return; // n'efface pas ce que le PC est en train de faire
    const key = JSON.stringify(S.published);
    if (!heartbeat && key === S.lastActivity) return;
    clearTimeout(S.activityTimer);
    S.activityTimer = setTimeout(
      async () => {
        const { error } = await S.sb
          .from('launcher_activity')
          .upsert({ user_id: S.me.id, apps: S.published, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
        if (!error) S.lastActivity = key;
      },
      heartbeat ? 0 : 1000
    );
  }

  // Ce que fait un ami en ce moment (seulement s'il est connecté au launcher)
  function appsOf(id) {
    if (S.me && id === S.me.id) return S.published;
    const row = S.activity.get(id);
    if (row && S.launcherPresence.has(id) && Array.isArray(row.apps)) {
      const age = Date.now() - Date.parse(row.updated_at || 0);
      if (age < 10 * 60 * 1000) return row.apps;
    }
    // Ami avec un ancien launcher : seulement le nom
    const l = S.launcherPresence.get(id);
    return l && Array.isArray(l.playing) ? l.playing.map((x) => ({ id: x.id, name: x.name })) : [];
  }

  const verb = (a) => (a.kind === 'game' ? 'Joue à' : 'Utilise');
  function activityText(a) {
    return a.details ? `${a.name} · ${a.details}` : `${verb(a)} ${a.name}`;
  }
  function since(ms) {
    if (!ms) return '';
    const min = Math.max(0, Math.floor((Date.now() - ms) / 60000));
    if (min < 1) return "depuis moins d'une minute";
    if (min < 60) return `depuis ${min} min`;
    const h = Math.floor(min / 60);
    return `depuis ${h} h${min % 60 ? ' ' + String(min % 60).padStart(2, '0') : ''}`;
  }

  function activityBlock(uid, a, opts = {}) {
    const installed = ctx().installedIds.has(a.id);
    const join =
      a.joinable && uid !== S.me.id
        ? `<button class="mini-btn ok" data-sact="join" data-uid="${esc(uid)}" data-app="${esc(a.id)}" title="${
            installed ? 'Lance le jeu et rejoint la partie' : `Il te faut ${esc(a.name)} : clique pour l'ouvrir dans la boutique`
          }">${esc((a.join && a.join.label) || 'Rejoindre')}</button>`
        : '';
    return `
      <div class="act-block${opts.compact ? ' compact' : ''}">
        <div class="act-text">
          <div class="act-app">${esc(verb(a))} <b>${esc(a.name)}</b></div>
          ${a.details ? `<div class="act-details">${esc(a.details)}</div>` : ''}
          ${a.state ? `<div class="act-state">${esc(a.state)}</div>` : ''}
          ${a.startedAt ? `<div class="act-since">${esc(since(a.startedAt))}</div>` : ''}
        </div>
        ${join}
      </div>`;
  }

  async function joinFriend(uid, appId) {
    let apps = appsOf(uid);
    if (!apps.some((a) => a.joinable)) {
      // ouvert depuis un lien : on relit l'activité de l'ami
      const { data } = await S.sb.from('launcher_activity').select('*').eq('user_id', uid).maybeSingle();
      if (data) S.activity.set(uid, data);
      apps = appsOf(uid);
    }
    const a = apps.find((x) => x.joinable && x.join && x.join.secret && (!appId || x.id === appId));
    if (!a) throw new Error(`${nameOf(uid)} n'a pas de partie à rejoindre en ce moment.`);
    if (!ctx().installedIds.has(a.id)) {
      S.hooks.navigate({ view: 'app', appId: a.id });
      throw new Error(`Installe ${a.name} pour rejoindre ${nameOf(uid)}.`);
    }
    const r = await S.hooks.launch(a.id, { join: a.join.secret });
    if (r && r.ok === false) throw new Error(r.error || 'Lancement impossible.');
    S.hooks.toast && S.hooks.toast(`Tu rejoins ${nameOf(uid)} sur ${a.name}…`);
  }

  /* ------------------------------ Fil d'activité ------------------------------ */
  // ev : { type, id, name, kind, data } (envoyé par le processus principal)
  function postEvent(ev) {
    if (!ev || !ev.name) return;
    if (!S.me) {
      if (S.pendingEvents.length < 20) S.pendingEvents.push(ev);
      return;
    }
    if (S.communityError || !S.myLProfile) return;
    if (S.myLProfile.feed_visibility === 'private') return;
    if (ev.id && privacyOf(ev.id) === 'hidden') return;
    const row = {
      user_id: S.me.id,
      type: ev.type,
      app_id: ev.id || null,
      app_name: String(ev.name).slice(0, 100),
      kind: ev.kind === 'game' ? 'game' : 'software',
      data: ev.data || {},
    };
    S.sb
      .from('launcher_events')
      .insert(row)
      .select()
      .single()
      .then(({ data }) => {
        if (data && !S.events.some((e) => e.id === data.id)) {
          S.events.unshift(data);
          changed();
        }
      });
  }

  function fmtDuration(sec) {
    const m = Math.round((sec || 0) / 60);
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`;
  }

  // Regroupe les sessions d'une même personne sur un même logiciel dans la journée
  function feedItems() {
    const out = [];
    const sessions = new Map();
    for (const e of S.events) {
      if (e.user_id !== S.me.id && !isFriend(e.user_id)) continue;
      if (e.type === 'session') {
        const k = `${e.user_id}|${e.app_id}|${new Date(e.created_at).toDateString()}`;
        const s = sessions.get(k);
        if (s) {
          s.seconds += (e.data && e.data.seconds) || 0;
          s.count++;
          continue;
        }
        const item = { ...e, seconds: (e.data && e.data.seconds) || 0, count: 1 };
        sessions.set(k, item);
        out.push(item);
      } else out.push(e);
    }
    return out;
  }

  function appLink(id, name) {
    const inCatalog = id && ctx().catalog.some((a) => a.id === id);
    return inCatalog ? `<a href="#" class="app-link" data-sact="open-app" data-id="${esc(id)}">${esc(name)}</a>` : `<b>${esc(name)}</b>`;
  }
  const userLink = (id) =>
    `<a href="#" class="user-link" data-sact="open-friend" data-id="${esc(id)}">${esc(id === S.me.id ? 'Toi' : nameOf(id))}</a>`;

  function feedLine(e) {
    const u = userLink(e.user_id);
    const a = appLink(e.app_id, e.app_name);
    const d = e.data || {};
    switch (e.type) {
      case 'install':
        return { icon: '⬇', html: `${u} ${e.user_id === S.me.id ? 'as' : 'a'} installé ${a}` };
      case 'session':
        return {
          icon: e.kind === 'game' ? '🎮' : '⏱',
          html:
            e.kind === 'game'
              ? `${u} ${e.user_id === S.me.id ? 'as' : 'a'} joué ${fmtDuration(e.seconds)} à ${a}`
              : `${u} ${e.user_id === S.me.id ? 'as' : 'a'} utilisé ${a} pendant ${fmtDuration(e.seconds)}`,
        };
      case 'game_created': {
        const tool = d.madeWith ? catalogName(d.madeWith) || d.madeWith : null;
        return { icon: '✨', html: `Nouveau jeu créé par ${u} : ${a}${tool ? ` <span class="muted">(avec ${esc(tool)})</span>` : ''}` };
      }
      case 'achievement':
        return { icon: window.Trophees ? Trophees.icon(d.tier, { size: 20 }) : '🏆', html: `${u} ${e.user_id === S.me.id ? 'as' : 'a'} débloqué <b>« ${esc(d.title || '?')} »</b> ${e.app_id ? `dans ${a}` : ''}` };
      default:
        return { icon: '•', html: `${u} · ${a}` };
    }
  }

  function dayLabel(iso) {
    const d = new Date(iso);
    const today = new Date();
    const y = new Date();
    y.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
    if (d.toDateString() === y.toDateString()) return 'Hier';
    return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  const fmtHour = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

  /* ------------------------------ Partages ------------------------------ */
  function openShare(entry) {
    if (!S.me) return S.hooks.navigate({ view: 'friends', friendId: null });
    S.share = { id: entry.id, name: entry.name, kind: entry.kind || 'software', sent: new Set(), error: '' };
    renderShareModal();
  }

  function renderShareModal() {
    let root = document.getElementById('ef-modal');
    if (!S.share) {
      if (root) root.remove();
      return;
    }
    if (!root) {
      root = document.createElement('div');
      root.id = 'ef-modal';
      root.className = 'modal-back';
      document.body.appendChild(root);
    }
    const msgInput = root.querySelector('input[name=share-msg]');
    const msg = msgInput ? msgInput.value : '';
    const friends = friendRows()
      .map(otherOf)
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    root.innerHTML = `
      <div class="card modal" role="dialog" aria-label="Partager">
        <h3>Partager ${esc(S.share.name)}</h3>
        <input class="input" name="share-msg" maxlength="200" placeholder="Un petit mot (facultatif)" value="${esc(msg)}" />
        <div class="share-list">
          ${
            friends.length
              ? friends
                  .map(
                    (id) => `<div class="friend-row static">${avatar(id, 32)}<div class="friend-text"><b>${esc(nameOf(id))}</b>${statusLine(id)}</div>
                    ${
                      S.share.sent.has(id)
                        ? '<span class="badge ok">Envoyé ✓</span>'
                        : `<button class="mini-btn ok" data-sact="share-send" data-uid="${esc(id)}">Envoyer</button>`
                    }</div>`
                  )
                  .join('')
              : '<p class="muted">Ajoute des amis pour leur partager tes jeux.</p>'
          }
        </div>
        ${S.share.error ? `<div class="form-error">${esc(S.share.error)}</div>` : ''}
        <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="secondary" data-sact="share-close">Fermer</button></div>
      </div>`;
  }

  async function sendShare(uid) {
    const root = document.getElementById('ef-modal');
    const message = ((root && root.querySelector('input[name=share-msg]')) || {}).value || '';
    const { error } = await S.sb.from('launcher_shares').insert({
      from_user: S.me.id,
      to_user: uid,
      app_id: S.share.id,
      app_name: S.share.name.slice(0, 100),
      kind: S.share.kind === 'game' ? 'game' : 'software',
      message: message.trim().slice(0, 200),
    });
    if (error) {
      S.share.error = friendlyError(error);
    } else {
      S.share.error = '';
      S.share.sent.add(uid);
      loadShares().then(changed).catch(() => {});
    }
    renderShareModal();
  }

  async function markShareSeen(id) {
    const s = S.shares.find((x) => x.id === id);
    if (s) s.seen = true;
    changed();
    await S.sb.from('launcher_shares').update({ seen: true }).eq('id', id);
  }

  /* ------------------------------ Profil et succès ------------------------------ */
  // Succès du launcher, calculés à partir de la bibliothèque
  // Rang du trophée (src/trophees.js) : bronze = découverte, argent = régulier, or = gros effort.
  // Les succès propres à un logiciel (Ednid Music, AniWatch, PhotoDraw, AniRate…) sont
  // maintenant sur la page de chaque logiciel : voir src/trophees.js.
  const BADGES = [
    { key: 'ef:first-install', tier: 'bronze', icon: '🚀', name: 'Premiers pas', desc: 'Installer un premier logiciel', test: (x) => x.installed >= 1 },
    { key: 'ef:collector', tier: 'argent', icon: '📚', name: 'Collectionneur', desc: 'Avoir 5 logiciels ou jeux', test: (x) => x.installed >= 5 },
    { key: 'ef:regular', tier: 'argent', icon: '⏱', name: 'Habitué', desc: "10 h sur un même logiciel", test: (x) => x.maxTime >= 36000 },
    { key: 'ef:pillar', tier: 'or', icon: '🏛', name: 'Pilier', desc: "100 h d'utilisation au total", test: (x) => x.total >= 360000 },
    { key: 'ef:creator', tier: 'bronze', icon: '🎨', name: 'Créateur', desc: 'Créer un premier jeu', test: (x) => x.created >= 1 },
    { key: 'ef:studio', tier: 'or', icon: '🎬', name: 'Studio', desc: 'Créer 5 jeux', test: (x) => x.created >= 5 },
    { key: 'ef:friends', tier: 'bronze', icon: '🤝', name: 'Bien entouré', desc: 'Avoir 5 amis', test: (x) => x.friends >= 5 },
    { key: 'ef:published', tier: 'argent', icon: '📦', name: 'Premier jeu publié', desc: 'Partager un de ses jeux (lien ou Atelier)', test: (x) => x.published >= 1 },
  ];

  // Somme d'un compteur sur tous les logiciels
  const statSum = (appStats, key) =>
    Object.entries(appStats || {}).reduce((sum, [id, st]) => sum + (privacyOf(id) === 'hidden' ? 0 : Number((st || {})[key]) || 0), 0);

  // entries : liste du launcher ; achievements : succès envoyés par les logiciels
  function computeProfile(entries, achievements, extra = {}) {
    const visible = entries.filter((e) => e.installed && privacyOf(e.id) !== 'hidden');
    const total = visible.reduce((s, e) => s + (e.playtime || 0), 0);
    const created = visible.filter((e) => e.source === 'exported');
    const facts = {
      installed: visible.length,
      maxTime: Math.max(0, ...visible.map((e) => e.playtime || 0)),
      total,
      created: created.length,
      friends: friendRows().length,
      musicSeconds: statSum(extra.appStats, 'music_seconds'),
      episodes: statSum(extra.appStats, 'anime_episodes_completed'),
      seriesCompleted: statSum(extra.appStats, 'anime_series_completed'),
      exports: statSum(extra.appStats, 'photodraw_exports'),
      published: Number(extra.published) || 0,
    };
    let fresh = [];
    const firstRun = !settings.badgesInit;
    const list = [];
    for (const b of BADGES) {
      if (!b.test(facts)) continue;
      if (!settings.badgesAt[b.key]) {
        settings.badgesAt[b.key] = new Date().toISOString();
        if (!firstRun) fresh.push(b);
      }
      list.push({ key: b.key, tier: b.tier, icon: b.icon, name: b.name, desc: b.desc, at: settings.badgesAt[b.key], app: null, appName: 'Ednid Factory' });
    }
    if (firstRun || fresh.length) {
      settings.badgesInit = true;
      saveSettings();
    }
    // Succès saisonniers : défis réussis (onglet Saison, src/saison.js)
    for (const b of extra.seasonal || []) list.push({ key: b.key, tier: 'argent', icon: b.icon, name: b.name, desc: b.desc, at: b.at, app: null, appName: 'Saison' });
    const byId = new Map(entries.map((e) => [e.id, e]));
    for (const [appId, items] of Object.entries(achievements || {})) {
      if (privacyOf(appId) === 'hidden') continue;
      const e = byId.get(appId);
      for (const [id, a] of Object.entries(items || {})) {
        list.push({ key: a.key || `app:${appId}:${id}`, tier: a.tier || 'bronze', icon: '⭐', name: a.name, desc: a.description || '', at: a.at, app: appId, appName: (e && e.name) || appId });
      }
    }
    list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const stats = {
      totalTime: Math.round(total),
      apps: visible.filter((e) => e.kind !== 'game').length,
      games: visible.filter((e) => e.kind === 'game').length,
      favorites: visible
        .filter((e) => (e.playtime || 0) >= 60)
        .sort((a, b) => (b.playtime || 0) - (a.playtime || 0))
        .slice(0, 3)
        .map((e) => ({ id: e.id, name: e.name, kind: e.kind || 'software', playtime: Math.round(e.playtime || 0) })),
      created: created.slice(0, 30).map((e) => ({ id: e.id, name: e.name, madeWith: e.madeWith || null, madeWithName: e.madeWith ? catalogName(e.madeWith) : null, version: e.version || '' })),
      achievements: list.slice(0, 80),
      musicSeconds: Math.round(facts.musicSeconds),
      episodes: Math.round(facts.episodes),
      seriesCompleted: Math.round(facts.seriesCompleted),
    };
    return { stats, fresh };
  }

  function syncProfile(entries, achievements, extra) {
    if (!S.me || S.communityError || !S.myLProfile) return;
    if (window.EDNID_ANDROID) return; // même raison : temps et succès du profil viennent du PC
    const { stats, fresh } = computeProfile(entries, achievements, extra);
    for (const b of fresh) postEvent({ type: 'achievement', id: null, name: 'Ednid Factory', kind: 'software', data: { key: b.key, title: b.name, description: b.desc, tier: b.tier } });
    const json = JSON.stringify(stats);
    if ((json === S.lastProfile && !S.myLProfile._new) || json === S.pendingProfile) return;
    S.myLProfile = { ...S.myLProfile, stats };
    S.pendingProfile = json;
    clearTimeout(S.profileTimer);
    S.profileTimer = setTimeout(
      () =>
        saveLProfile({ stats })
          .then(() => (S.lastProfile = json))
          .catch(() => {})
          .finally(() => (S.pendingProfile = null)),
      2000
    );
  }

  async function saveLProfile(patch) {
    const row = {
      user_id: S.me.id,
      profile_visibility: S.myLProfile.profile_visibility,
      activity_visibility: S.myLProfile.activity_visibility,
      feed_visibility: S.myLProfile.feed_visibility,
      showcase: S.myLProfile.showcase || [],
      stats: S.myLProfile.stats || {},
      ...patch,
      updated_at: new Date().toISOString(),
    };
    const { error } = await S.sb.from('launcher_profiles').upsert(row, { onConflict: 'user_id' });
    if (error) throw error;
    S.myLProfile = { ...S.myLProfile, ...row, _new: false };
    changed();
  }

  function showcaseOf(p) {
    const all = (p && p.stats && p.stats.achievements) || [];
    const chosen = Array.isArray(p && p.showcase) ? p.showcase : [];
    if (!chosen.length) return all.slice(0, 6);
    const byKey = new Map(all.map((a) => [a.key, a]));
    return chosen.map((k) => byKey.get(k)).filter(Boolean);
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
  // Texte court de ce que fait id (utilisé par l'Atelier et les listes)
  function activityOf(id) {
    return appsOf(id).map(activityText).join(', ');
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
  function fmtHours(sec) {
    const h = (sec || 0) / 3600;
    if (h >= 10) return `${Math.round(h)} h`;
    if (h >= 1) return `${h.toFixed(1).replace(/\.0$/, '').replace('.', ',')} h`;
    return `${Math.round((sec || 0) / 60)} min`;
  }
  function fmtDate(iso) {
    return iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  }
  function statusLine(id) {
    const apps = appsOf(id);
    if (apps.length) {
      const more = apps.length > 1 ? ` <span class="muted">+${apps.length - 1}</span>` : '';
      return `<span class="activity">${esc(activityText(apps[0]))}</span>${more}`;
    }
    return `<span class="muted">${STATUS_LABEL[statusOf(id)]}</span>`;
  }

  // Bouton de compte dans la barre du haut
  function chipHtml() {
    if (S.unavailable || !S.ready) return '';
    if (!S.me) return `<button class="account-btn" data-sact="open-friends">Se connecter</button>`;
    return `<button class="account-chip" data-sact="open-friend" data-id="${esc(S.me.id)}" title="Mon profil">
      ${avatar(S.me.id, 28)}<span>${esc(nameOf(S.me.id))}</span></button>`;
  }

  // Pastille sur l'onglet Activité : partages non vus
  function unseenCount() {
    return S.me ? S.shares.filter((s) => s.to_user === S.me.id && !s.seen).length : 0;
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

  function gate() {
    if (S.unavailable) return `<div class="empty">Les profils ne sont pas disponibles dans cette version (bibliothèque Supabase manquante).</div>`;
    if (!S.ready) return `<div class="empty">Chargement…</div>`;
    if (!S.me) return authHtml();
    return null;
  }

  function friendsHtml() {
    const g = gate();
    if (g) return g;

    const rank = { online: 0, idle: 1, dnd: 2, offline: 3 };
    const friends = friendRows()
      .map((f) => ({ f, id: otherOf(f) }))
      .sort((a, b) => {
        const d = (appsOf(b.id).length ? 1 : 0) - (appsOf(a.id).length ? 1 : 0) || rank[statusOf(a.id)] - rank[statusOf(b.id)];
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
    const joinBtn = (id) => {
      const a = appsOf(id).find((x) => x.joinable);
      return a ? `<button class="mini-btn ok" data-sact="join" data-uid="${esc(id)}" data-app="${esc(a.id)}">${esc((a.join && a.join.label) || 'Rejoindre')}</button>` : '';
    };

    return `
      <div class="social">
        <div class="me-card card">
          ${avatar(S.me.id, 64)}
          <div class="me-text">
            <h2>${esc(nameOf(S.me.id))}</h2>
            <div class="muted">@${esc(me.username)}${me.status_text ? ' · ' + esc(me.status_text) : ''}</div>
            <div>${statusLine(S.me.id)}</div>
            <div class="muted small">Avatar et statut se modifient dans Midcord.</div>
          </div>
          <button class="secondary" data-sact="open-friend" data-id="${esc(S.me.id)}">Voir mon profil</button>
        </div>

        ${S.libraryError ? `<div class="card warn">⚠ ${esc(S.libraryError)}</div>` : ''}
        ${S.communityError ? `<div class="card warn">⚠ ${esc(S.communityError)}</div>` : ''}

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
              ? friends.map((x) => row(x.id, joinBtn(x.id))).join('')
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

  /* ------------------------------ Onglet Activité ------------------------------ */
  function feedHtml() {
    const g = gate();
    if (g) return g;
    if (S.communityError) return `<div class="social"><div class="card warn">⚠ ${esc(S.communityError)}</div></div>`;

    const c = ctx();
    const shares = S.shares.filter((s) => s.to_user === S.me.id && !s.seen);
    const sharesHtml = shares.length
      ? `<div class="card"><h3>Partagé avec toi (${shares.length})</h3>${shares
          .map((s) => {
            const inCat = c.catalog.some((a) => a.id === s.app_id);
            const have = c.installedIds.has(s.app_id);
            return `<div class="feed-row">
              ${avatar(s.from_user, 36)}
              <div class="feed-text">${userLink(s.from_user)} t'a partagé ${appLink(inCat ? s.app_id : null, s.app_name)}
                ${s.message ? `<div class="share-msg">« ${esc(s.message)} »</div>` : ''}
                <div class="muted small">${esc(dayLabel(s.created_at))} à ${esc(fmtHour(s.created_at))}</div></div>
              <div class="friend-actions">
                ${inCat ? `<button class="mini-btn ok" data-sact="share-open-app" data-share="${esc(s.id)}" data-id="${esc(s.app_id)}">${have ? 'Ouvrir' : 'Voir dans la boutique'}</button>` : ''}
                <button class="mini-btn" data-sact="share-seen" data-share="${esc(s.id)}">OK</button>
              </div></div>`;
          })
          .join('')}</div>`
      : '';

    const now = friendRows()
      .map(otherOf)
      .map((id) => ({ id, apps: appsOf(id) }))
      .filter((x) => x.apps.length)
      .sort((a, b) => nameOf(a.id).localeCompare(nameOf(b.id)));
    const nowHtml = `<div class="card"><h3>En ce moment</h3>${
      now.length
        ? now
            .map(
              (x) => `<div class="feed-row now">
                <span data-sact="open-friend" data-id="${esc(x.id)}" style="cursor:pointer">${avatar(x.id, 40)}</span>
                <div class="feed-text">${userLink(x.id)}${x.apps.map((a) => activityBlock(x.id, a, { compact: true })).join('')}</div>
              </div>`
            )
            .join('')
        : `<p class="muted">Aucun ami n'utilise un logiciel Ednid Factory en ce moment.</p>`
    }</div>`;

    const items = feedItems();
    let lastDay = '';
    const lines = items
      .map((e) => {
        const day = dayLabel(e.created_at);
        const head = day !== lastDay ? `<div class="feed-day">${esc(day)}</div>` : '';
        lastDay = day;
        const l = feedLine(e);
        return `${head}<div class="feed-row">
          <span class="feed-icon">${l.icon}</span>
          <div class="feed-text">${l.html}</div>
          <span class="muted small">${esc(fmtHour(e.created_at))}</span></div>`;
      })
      .join('');
    const mine = S.myLProfile && S.myLProfile.feed_visibility === 'private';
    const feed = `<div class="card"><h3>Fil d'activité</h3>
      ${mine ? `<p class="muted small" style="margin-bottom:8px">Ton activité n'est pas publiée (Paramètres → Confidentialité).</p>` : ''}
      ${
        !S.feedLoaded
          ? '<p class="muted">Chargement…</p>'
          : lines || `<p class="muted">Rien pour l'instant. Les installations, les sessions de plus de 5 minutes, les jeux créés et les succès de tes amis apparaîtront ici.</p>`
      }</div>`;

    return `<div class="social">${sharesHtml}${nowHtml}${feed}</div>`;
  }

  /* ------------------------------ Profil ------------------------------ */
  function friendProfileHtml(id) {
    const g = gate();
    if (g) return g;
    const c = ctx();
    const self = id === S.me.id;
    if (!self && !S.libraries.has(id)) loadLibrary(id);
    if (!self && !S.communityError && !S.lprofiles.has(id)) loadLProfile(id);
    const lib = self ? S.myLibrary : S.libraries.get(id);
    const lp = self ? S.myLProfile : S.lprofiles.get(id);
    const p = S.profiles.get(id) || {};
    const f = friendship(id);

    // Bibliothèque
    let libBody;
    if (lib === 'loading' || (self && !lib)) libBody = `<p class="muted">Chargement de la bibliothèque…</p>`;
    else if (lib && lib.error) libBody = `<p class="form-error">${esc(lib.error)}</p>`;
    else if (!lib) {
      libBody = `<p class="muted">${
        isFriend(id)
          ? `${esc(nameOf(id))} n'a pas encore utilisé Ednid Factory, ou sa bibliothèque est privée.`
          : `Seuls les amis de ${esc(nameOf(id))} peuvent voir sa bibliothèque.`
      }</p>`;
    } else {
      const apps = Array.isArray(lib.apps) ? lib.apps : [];
      const cat = new Map(c.catalog.map((a) => [a.id, a]));
      const tile = (a) => {
        const ce = cat.get(a.id);
        const mine = c.installedIds.has(a.id);
        const bg = ce && (ce.banner || ce.cover)
          ? `background-image:url('${esc(ce.banner || ce.cover)}')`
          : `background:linear-gradient(135deg, ${esc((ce && ce.color) || '#334155')}, #0f1117)`;
        let action = '';
        if (!self && ce) {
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
      libBody = apps.length
        ? `${soft.length ? `<div class="section-title">Logiciels (${soft.length})</div><div class="grid">${soft.map(tile).join('')}</div>` : ''}
           ${games.length ? `<div class="section-title">Jeux (${games.length})</div><div class="grid">${games.map(tile).join('')}</div>` : ''}
           <p class="muted small">Mise à jour : ${fmtDate(lib.updated_at)}</p>`
        : `<p class="muted">Bibliothèque vide pour l'instant.</p>`;
    }

    // Profil (stats, préférés, vitrine, jeux créés)
    let profileBody = '';
    if (S.communityError) profileBody = '';
    else if (lp === 'loading' || lp === undefined) profileBody = `<p class="muted">Chargement du profil…</p>`;
    else if (lp && lp.error) profileBody = `<p class="form-error">${esc(lp.error)}</p>`;
    else if (!lp) profileBody = `<div class="card"><p class="muted">🔒 Le profil de ${esc(nameOf(id))} est privé${isFriend(id) ? '' : ' ou réservé à ses amis'}.</p></div>`;
    else {
      const st = lp.stats || {};
      const ach = st.achievements || [];
      const editing = self && S.editShowcase;
      const shown = editing ? ach : showcaseOf(lp);
      const statBox = (label, value) => `<div class="pstat"><span class="value">${esc(value)}</span><span class="label">${esc(label)}</span></div>`;
      profileBody = `
        <div class="pstats card">
          ${statBox("Temps d'utilisation", fmtHours(st.totalTime))}
          ${statBox('Logiciels', String(st.apps || 0))}
          ${statBox('Jeux', String(st.games || 0))}
          ${statBox('Jeux créés', String((st.created || []).length))}
          ${statBox('Succès', String(ach.length))}
          ${st.musicSeconds ? statBox('Musique écoutée', fmtHours(st.musicSeconds)) : ''}
          ${st.episodes ? statBox('Épisodes vus', String(st.episodes)) : ''}
          ${st.seriesCompleted ? statBox('Animés terminés', String(st.seriesCompleted)) : ''}
        </div>
        <div class="card">
          <div class="row" style="margin-bottom:10px"><h3 style="margin:0;flex:1">Vitrine de succès</h3>
            ${
              self
                ? editing
                  ? `<span class="muted small" style="margin:0">${S.editShowcase.size}/6 choisis</span>
                     <button class="mini-btn" data-sact="showcase-cancel">Annuler</button>
                     <button class="mini-btn ok" data-sact="showcase-save">Enregistrer</button>`
                  : ach.length
                  ? `<button class="mini-btn" data-sact="showcase-edit">Choisir</button>`
                  : ''
                : ''
            }
          </div>
          ${
            shown.length
              ? `<div class="badges">${shown
                  .map((a) => {
                    const on = editing && S.editShowcase.has(a.key);
                    return `<div class="badge-card${editing ? ' pick' : ''}${on ? ' on' : ''}" ${editing ? `data-sact="showcase-toggle" data-key="${esc(a.key)}"` : ''} title="${esc(a.desc)}">
                      <span class="b-ic">${window.Trophees ? Trophees.icon(a.tier, { size: 34 }) : esc(a.icon || '⭐')}</span>
                      <span class="b-name">${esc(a.name)}</span>
                      <span class="b-app">${esc(a.appName || '')}${a.at ? ' · ' + esc(fmtDate(a.at)) : ''}</span></div>`;
                  })
                  .join('')}</div>`
              : `<p class="muted">Pas encore de succès. ${self ? 'Ils se débloquent en utilisant tes logiciels et en créant des jeux.' : ''}</p>`
          }
        </div>
        <div class="details-2">
          <div class="card"><h3>Logiciels préférés</h3>${
            (st.favorites || []).length
              ? (st.favorites || [])
                  .map((a, i) => `<div class="meta-row"><span>${['🥇', '🥈', '🥉'][i] || ''} ${appLink(a.id, a.name)}</span><span>${esc(fmtHours(a.playtime))}</span></div>`)
                  .join('')
              : '<p class="muted">Pas encore assez utilisé.</p>'
          }</div>
          <div class="card"><h3>Jeux créés</h3>${
            (st.created || []).length
              ? (st.created || [])
                  .map((a) => `<div class="meta-row"><span><b>${esc(a.name)}</b>${a.version ? ` <span class="muted">v${esc(a.version)}</span>` : ''}</span><span class="muted">${esc(a.madeWithName || '')}</span></div>`)
                  .join('')
              : `<p class="muted">${self ? "Exporte un jeu depuis un de tes éditeurs et il apparaîtra ici." : 'Aucun pour l\'instant.'}</p>`
          }</div>
        </div>`;
    }

    const apps = appsOf(id);
    const nowCard = apps.length
      ? `<div class="card"><h3>En ce moment</h3>${apps.map((a) => activityBlock(id, a)).join('')}</div>`
      : '';

    const vis = (lp && lp.profile_visibility) || 'friends';
    const actions = self
      ? `<span class="badge">${{ public: 'Profil public', friends: 'Profil visible par tes amis', private: 'Profil privé' }[vis]}</span>`
      : f && f.status === 'accepted'
      ? `<button class="mini-btn" data-sact="remove" data-fid="${esc(f.id)}" data-confirm="1">Retirer des amis</button>`
      : !f
      ? `<button class="mini-btn ok" data-sact="add-by-id" data-id="${esc(id)}">Ajouter en ami</button>`
      : `<span class="badge">Demande en attente</span>`;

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
        ${nowCard}
        ${profileBody}
        <div class="section-title" style="margin-bottom:0">Bibliothèque</div>
        ${libBody}
      </div>`;
  }

  /* ------------------------------ Paramètres ------------------------------ */
  // extraPrivacy : réglages du launcher à montrer dans la carte Confidentialité (rapports de plantage)
  function settingsHtml(extraPrivacy = '') {
    const privacyCard = extraPrivacy ? `<div class="card"><h3>Confidentialité</h3>${extraPrivacy}</div>` : '';
    const notifCard = `
      <div class="card"><h3>Notifications</h3>
        ${[
          ['online', 'Un ami se connecte'],
          ['request', "Demande d'ami reçue ou acceptée"],
          ['update', 'Mise à jour disponible (logiciels et launcher)'],
          ['share', 'Un ami partage un jeu ou un logiciel avec toi'],
        ]
          .map(
            ([k, label]) => `<label class="toggle"><input type="checkbox" data-schange="notif" data-kind="${k}" ${settings.notif[k] ? 'checked' : ''} /><span>${label}</span></label>`
          )
          .join('')}
        <p class="muted small">${window.EDNID_ANDROID ? 'Notifications Android, affichées tant que le launcher reste ouvert en arrière-plan.' : 'Notifications Windows, affichées quand le launcher est ouvert mais pas au premier plan.'}</p>
      </div>`;
    if (S.unavailable) return privacyCard + notifCard;
    if (!S.me) {
      return `<div class="card"><h3>Compte</h3>
        <div class="row"><span style="flex:1">Connecte-toi avec ton compte Midcord pour retrouver tes amis et partager ta bibliothèque.</span>
        <button class="secondary" data-sact="open-friends">Se connecter</button></div></div>${privacyCard}${notifCard}`;
    }
    const vis = (S.myLibrary && S.myLibrary.visibility) || 'friends';
    const lp = S.myLProfile || {};
    const pvis = lp.profile_visibility || 'friends';
    const installed = ctx().entries.filter((e) => e.installed).sort((a, b) => a.name.localeCompare(b.name));
    const radio = (name, change, value, current, label) =>
      `<label class="toggle"><input type="radio" name="${name}" data-schange="${change}" value="${value}" ${current === value ? 'checked' : ''} /><span>${label}</span></label>`;
    const community = S.communityError
      ? `<p class="form-error">${esc(S.communityError)}</p>`
      : `
        <div class="priv-title">Profil (temps total, logiciels préférés, jeux créés, succès)</div>
        ${radio('ef-pvis', 'profile-vis', 'public', pvis, 'Tout le monde')}
        ${radio('ef-pvis', 'profile-vis', 'friends', pvis, 'Mes amis')}
        ${radio('ef-pvis', 'profile-vis', 'private', pvis, 'Moi seulement')}
        <div class="priv-title">Ce que je fais</div>
        <label class="toggle"><input type="checkbox" data-schange="activity" ${settings.shareActivity ? 'checked' : ''} />
          <span>Montrer à mes amis le logiciel que j'utilise</span></label>
        <label class="toggle ${settings.shareActivity ? '' : 'disabled'}"><input type="checkbox" data-schange="details" ${settings.shareDetails ? 'checked' : ''} ${settings.shareActivity ? '' : 'disabled'} />
          <span>Avec le détail (« Édite la carte 3 », musique écoutée, épisode regardé…)</span></label>
        <div class="priv-title">Fil d'activité</div>
        <label class="toggle"><input type="checkbox" data-schange="feed" ${lp.feed_visibility !== 'private' ? 'checked' : ''} />
          <span>Publier dans le fil de mes amis (installations, sessions, jeux créés, succès)</span></label>
        ${
          installed.length
            ? `<details class="priv-apps"><summary>Réglages par logiciel</summary>
                ${installed
                  .map(
                    (e) => `<div class="meta-row"><span>${esc(e.name)}</span>
                      <select class="select" data-schange="app-privacy" data-id="${esc(e.id)}">
                        <option value="detail" ${privacyOf(e.id) === 'detail' ? 'selected' : ''}>Tout montrer</option>
                        <option value="name" ${privacyOf(e.id) === 'name' ? 'selected' : ''}>Nom seulement</option>
                        <option value="hidden" ${privacyOf(e.id) === 'hidden' ? 'selected' : ''}>Masqué</option>
                      </select></div>`
                  )
                  .join('')}
                <p class="muted small">« Masqué » : le logiciel n'apparaît nulle part (activité, fil, bibliothèque, profil).</p>
              </details>`
            : ''
        }`;
    return `
      <div class="card"><h3>Compte</h3>
        <div class="row">${avatar(S.me.id, 36, false)}<span style="flex:1">Connecté en tant que <b>${esc(nameOf(S.me.id))}</b> (@${esc(S.me.username)})</span>
        <button class="secondary" data-sact="logout">Se déconnecter</button></div>
      </div>
      <div class="card"><h3>Confidentialité</h3>
        <div class="priv-title" style="margin-top:0">Bibliothèque</div>
        ${radio('ef-vis', 'visibility', 'friends', vis, 'Mes amis peuvent voir ma bibliothèque')}
        ${radio('ef-vis', 'visibility', 'private', vis, 'Ma bibliothèque est privée')}
        ${community}
        <p class="muted small">Seuls le nom, la version et le temps d'utilisation de tes logiciels sont partagés, jamais l'emplacement des fichiers sur ton PC.</p>
        ${extraPrivacy ? `<div style="margin-top:16px">${extraPrivacy}</div>` : ''}
      </div>
      ${notifCard}`;
  }

  /* ------------------------------ Liens ednid-factory:// ------------------------------ */
  async function handleLink(link) {
    if (!link) return;
    if (link.action === 'app') return S.hooks.navigate({ view: 'app', appId: link.target });
    if (!S.me) {
      S.hooks.toast && S.hooks.toast('Connecte-toi pour ouvrir ce lien.', true);
      return S.hooks.navigate({ view: 'friends', friendId: null });
    }
    if (!/^[0-9a-f-]{36}$/i.test(link.target)) return;
    if (link.action === 'profile') {
      await ensureProfiles([link.target]).catch(() => {});
      return S.hooks.navigate({ view: 'friends', friendId: link.target });
    }
    if (link.action === 'join') {
      await ensureProfiles([link.target]).catch(() => {});
      return run(() => joinFriend(link.target, link.app || undefined));
    }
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

  async function addById(id) {
    const { error } = await S.sb.from('friendships').insert({ requester: S.me.id, addressee: id });
    if (error) throw error;
    await loadFriends();
    S.hooks.toast && S.hooks.toast(`Demande envoyée à ${nameOf(id)} !`);
  }

  document.addEventListener('click', (ev) => {
    // clic à côté de la fenêtre « Partager » : on la ferme
    if (ev.target && ev.target.id === 'ef-modal') {
      S.share = null;
      return renderShareModal();
    }
    const el = ev.target.closest('[data-sact]');
    if (!el) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = el.dataset.sact;
    if (act === 'open-friends') return S.hooks.navigate({ view: 'friends', friendId: null });
    if (act === 'open-friend') return S.hooks.navigate({ view: 'friends', friendId: el.dataset.id });
    if (act === 'open-app') {
      S.share = null;
      renderShareModal();
      return S.hooks.navigate({ view: 'app', appId: el.dataset.id });
    }
    if (act === 'auth-mode') {
      S.authMode = el.dataset.mode;
      S.authError = S.authInfo = '';
      return changed();
    }
    if (act === 'logout') return run(logout);
    if (act === 'accept') return run(() => acceptFriend(el.dataset.fid));
    if (act === 'add-by-id') return run(() => addById(el.dataset.id));
    if (act === 'join') return run(() => joinFriend(el.dataset.uid, el.dataset.app));
    if (act === 'share-send') return run(() => sendShare(el.dataset.uid));
    if (act === 'share-close') {
      S.share = null;
      return renderShareModal();
    }
    if (act === 'share-seen') return run(() => markShareSeen(el.dataset.share));
    if (act === 'share-open-app') {
      run(() => markShareSeen(el.dataset.share));
      return S.hooks.navigate({ view: 'app', appId: el.dataset.id });
    }
    if (act === 'showcase-edit') {
      const cur = showcaseOf(S.myLProfile).map((a) => a.key);
      S.editShowcase = new Set(Array.isArray(S.myLProfile.showcase) && S.myLProfile.showcase.length ? cur : []);
      return changed();
    }
    if (act === 'showcase-toggle') {
      const k = el.dataset.key;
      if (S.editShowcase.has(k)) S.editShowcase.delete(k);
      else if (S.editShowcase.size < 6) S.editShowcase.add(k);
      else S.hooks.toast && S.hooks.toast('6 succès au maximum dans la vitrine.');
      return changed();
    }
    if (act === 'showcase-cancel') {
      S.editShowcase = null;
      return changed();
    }
    if (act === 'showcase-save') {
      const showcase = [...S.editShowcase];
      S.editShowcase = null;
      return run(() => saveLProfile({ showcase }));
    }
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
    const kind = el.dataset.schange;
    if (kind === 'visibility') return run(() => setVisibility(el.value));
    if (kind === 'profile-vis') return run(() => saveLProfile({ profile_visibility: el.value }));
    if (kind === 'feed') return run(() => saveLProfile({ feed_visibility: el.checked ? 'friends' : 'private' }));
    if (kind === 'activity' || kind === 'details') {
      if (kind === 'activity') settings.shareActivity = el.checked;
      else settings.shareDetails = el.checked;
      saveSettings();
      publishActivity();
      if (kind === 'activity' && S.myLProfile && !S.communityError) {
        return run(() => saveLProfile({ activity_visibility: settings.shareActivity ? 'friends' : 'private' }));
      }
      return changed();
    }
    if (kind === 'app-privacy') {
      if (el.value === 'detail') delete settings.appPrivacy[el.dataset.id];
      else settings.appPrivacy[el.dataset.id] = el.value;
      saveSettings();
      S.lastSynced = null; // la bibliothèque et le profil sont renvoyés sans ce logiciel
      S.lastProfile = null;
      S.pendingProfile = null;
      publishActivity();
      return changed();
    }
    if (kind === 'notif') {
      settings.notif[el.dataset.kind] = el.checked;
      saveSettings();
      return changed();
    }
  });

  window.Social = {
    init,
    chipHtml,
    authHtml,
    friendsHtml,
    friendProfileHtml,
    feedHtml,
    settingsHtml,
    syncLibrary,
    syncProfile,
    setRunning,
    postEvent,
    notify,
    notifyUpdates,
    openShare,
    handleLink,
    unseenCount,
    get signedIn() {
      return !!S.me;
    },
    get ready() {
      return S.ready;
    },
    get unavailable() {
      return S.unavailable;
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
