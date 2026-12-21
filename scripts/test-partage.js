// Banc d'essai : node scripts/test-partage.js (Linux/macOS, nécessite zip et unzip)
// Connexion GitHub, partage d'un jeu (zip + Release), liens de partage, réception,
// SDK des jeux (succès, présence), sauvegardes cloud — avec de faux serveurs.
const Module = require('module');
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os'), crypto = require('crypto');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'efpart-'));
const handlers = {};
const appEvents = {};
const sent = [];
const electron = {
  app: {
    getPath: (k) => path.join(ROOT, k), getAppPath: () => ROOT, whenReady: () => Promise.resolve(), isPackaged: false, getVersion: () => '1.5.0',
    on: (n, f) => (appEvents[n] = f), requestSingleInstanceLock: () => true, quit() {}, exit() {}, setLoginItemSettings() {}, setAppUserModelId() {}, setAsDefaultProtocolClient() {},
  },
  ipcMain: { handle: (n, f) => (handlers[n] = f), on() {} },
  BrowserWindow: class { constructor() { this.webContents = { send: (c, p) => sent.push([c, p]) }; } loadFile() {} on() {} isDestroyed() { return false; } isMinimized() { return false; } show() {} focus() {} },
  Notification: class { static isSupported() { return false; } },
  dialog: {}, shell: { openExternal: (u) => sent.push(['openExternal', u]) }, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
};
const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return electron; return orig.call(this, req, ...a); };
const partage = require('../partage');

// --- Jeu exporté par un éditeur (avec le SDK)
process.env.APPDATA = path.join(ROOT, 'appdata');
const GAMES = require('../plateforme').defaultDirs({ home: path.join(ROOT, 'home'), documents: path.join(ROOT, 'documents') }).games;
const gameDir = path.join(GAMES, 'Mon-Fangame');
fs.mkdirSync(path.join(gameDir, 'data'), { recursive: true });
const SDK = path.join(__dirname, '..', 'sdk', 'ednid-game.js');
fs.writeFileSync(path.join(gameDir, 'Game.exe'), `#!/bin/sh
node -e "const g=require(process.argv[1]); g.unlock('chap1'); g.unlock('chap1'); g.setPresence('Chapitre 3 — Le pont');" "${SDK}"
mkdir -p "$EDNID_SAVE_DIR" && printf "partie-$GAME_TAG" > "$EDNID_SAVE_DIR/slot1.sav"
sleep \${GAME_SLEEP:-0}
`);
fs.chmodSync(path.join(gameDir, 'Game.exe'), 0o755);
fs.writeFileSync(path.join(gameDir, 'data', 'map.bin'), crypto.randomBytes(50000));
fs.writeFileSync(path.join(gameDir, 'cover.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
fs.writeFileSync(path.join(gameDir, 'ednid-game.json'), JSON.stringify({
  name: 'Mon Fangame', executable: 'Game.exe', madeWith: 'ednid-emblem-studio', version: '1.0.0', author: 'Melio', description: 'Un fangame.',
  cover: 'cover.png', saves: '%APPDATA%/MonFangame/Save',
  achievements: [{ id: 'chap1', name: 'Premier chapitre' }, { id: 'bad id!', name: 'x' }, { id: 'fin', name: 'Fin', hidden: true }],
}));

// --- Faux GitHub + faux Supabase Storage
const gh = { repo: null, releases: [], assets: {}, polls: 0 };
const store = {}; // chemin -> { body, updatedAt }
function json(r, code, o) { r.statusCode = code; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(o)); }
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  const chunks = [];
  q.on('data', (c) => chunks.push(c));
  q.on('end', () => {
    const body = Buffer.concat(chunks);
    const p = u.pathname;
    if (p === '/catalog.json') return json(r, 200, { apps: [] });
    if (p === '/news.json') return json(r, 200, { items: [] });
    if (p === '/login/device/code') return json(r, 200, { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 60 });
    if (p === '/login/oauth/access_token') return json(r, 200, ++gh.polls < 2 ? { error: 'authorization_pending' } : { access_token: 'tok-123' });
    if (q.headers.authorization === 'Bearer tok-123') {
      if (p === '/user') return json(r, 200, { login: 'melio' });
      if (p === '/repos/melio/ednid-jeux') return gh.repo ? json(r, 200, gh.repo) : json(r, 404, { message: 'Not Found' });
      if (p === '/user/repos' && q.method === 'POST') { gh.repo = { name: 'ednid-jeux', ...JSON.parse(body) }; return json(r, 201, gh.repo); }
      let m = /^\/repos\/melio\/ednid-jeux\/releases\/tags\/(.+)$/.exec(p);
      if (m) { const rel = gh.releases.find((x) => x.tag_name === decodeURIComponent(m[1])); return rel ? json(r, 200, rel) : json(r, 404, {}); }
      if (p === '/repos/melio/ednid-jeux/releases' && q.method === 'POST') { const rel = { id: gh.releases.length + 1, assets: [], ...JSON.parse(body) }; gh.releases.push(rel); return json(r, 201, rel); }
      m = /^\/repos\/melio\/ednid-jeux\/releases\/(\d+)\/assets$/.exec(p);
      if (m && q.method === 'POST') {
        const rel = gh.releases.find((x) => x.id === Number(m[1]));
        const name = u.searchParams.get('name');
        const a = { id: Object.keys(gh.assets).length + 1, name, browser_download_url: `https://github.com/melio/ednid-jeux/releases/download/${rel.tag_name}/${name}` };
        gh.assets[name] = body; rel.assets.push(a);
        return json(r, 201, a);
      }
      return json(r, 404, { message: 'Not Found ' + p });
    }
    if (p.startsWith('/storage/v1/')) {
      if (q.headers.authorization !== 'Bearer jeton-supabase' || q.headers.apikey !== 'anon') return json(r, 401, {});
      if (p === '/storage/v1/object/list/saves') {
        const { prefix, search } = JSON.parse(body);
        const out = Object.entries(store).filter(([k]) => k.startsWith('saves/' + prefix) && k.endsWith(search)).map(([k, v]) => ({ name: k.split('/').pop(), updated_at: new Date(v.updatedAt).toISOString(), metadata: { size: v.body.length } }));
        return json(r, 200, out);
      }
      let m = /^\/storage\/v1\/object\/authenticated\/(.+)$/.exec(p);
      if (m && q.method === 'GET') { const o = store[decodeURIComponent(m[1])]; if (!o) return json(r, 404, {}); r.setHeader('content-length', o.body.length); return r.end(o.body); }
      m = /^\/storage\/v1\/object\/(saves\/.+)$/.exec(p);
      if (m && q.method === 'POST') { store[decodeURIComponent(m[1])] = { body, updatedAt: Date.now() }; return json(r, 200, { Key: m[1] }); }
    }
    json(r, 404, { message: 'inconnu ' + p });
  });
});

const ok = (c, m) => { if (!c) { console.log('✗ ' + m); process.exitCode = 1; } else console.log('✓ ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(100); } return false; }
const UID = '22222222-2222-2222-2222-222222222222';

srv.listen(0, async () => {
  const base = `http://127.0.0.1:${srv.address().port}`;
  Object.assign(process.env, {
    EDNID_CATALOG_URL: base + '/catalog.json', EDNID_NEWS_URL: base + '/news.json',
    EDNID_GITHUB_WEB: base, EDNID_GITHUB_API: base, EDNID_GITHUB_UPLOADS: base, EDNID_GITHUB_CLIENT_ID: 'client-test',
  });
  require(path.join(__dirname, '..', 'main.js'));
  await sleep(400);
  const get = () => handlers['get-state']();
  let s = await get();
  const game = s.exportedGames.find((g) => g.name === 'Mon Fangame');
  ok(game && game.achievements.length === 2 && game.saves, 'jeu exporté lu (succès valides seulement, sauvegardes déclarées)');

  // --- Connexion GitHub
  let r = await handlers['share-game'](null, game.id);
  ok(!r.ok && r.code === 'GITHUB', 'partage sans compte GitHub : demandé');
  r = await handlers['github-connect']();
  ok(r.ok && r.userCode === 'ABCD-1234', 'connexion GitHub : code affiché');
  ok(sent.some(([c, u]) => c === 'openExternal' && /login\/device/.test(u)), 'page github.com/login/device ouverte');
  ok(await until(async () => (await handlers['github-status']()).login === 'melio'), 'compte GitHub connecté (après « authorization_pending »)');
  const saved = fs.readFileSync(path.join(ROOT, 'userData', 'github.json'), 'utf8');
  ok(/melio/.test(saved), 'compte mémorisé');

  // --- Partage
  r = await handlers['share-game'](null, game.id);
  ok(r.ok, 'jeu partagé ' + (r.error || ''));
  ok(gh.repo && gh.repo.auto_init, 'dépôt « ednid-jeux » créé');
  ok(gh.releases[0] && gh.releases[0].tag_name === 'mon-fangame-v1.0.0', 'Release mon-fangame-v1.0.0');
  const zip = gh.assets['mon-fangame-win.zip'];
  ok(zip && crypto.createHash('sha256').update(zip).digest('hex') === r.info.sha256, 'zip envoyé, empreinte identique');
  ok(gh.assets['mon-fangame-cover.png'] && r.info.cover, 'image de couverture envoyée');
  ok(r.link.startsWith('https://hiryonn.github.io/ednid-factory/jeu.html#') && r.direct.startsWith('ednidfactory://jeu/'), 'liens de partage : ' + r.link.slice(0, 60) + '…');
  const zf = path.join(ROOT, 'check.zip'); fs.writeFileSync(zf, zip);
  const list = require('child_process').execSync(`unzip -Z1 "${zf}"`).toString();
  ok(/^(\.\/)?Game\.exe$/m.test(list) && /ednid-game\.json/.test(list), "le .exe est à la racine du zip");
  s = await get();
  ok(s.published[game.id] && s.published[game.id].link === r.link, 'partage mémorisé (lien à recopier plus tard)');
  ok(sent.some(([c, p]) => c === 'share-progress' && p.step === 'upload' && p.sent > 0), "progression de l'envoi");
  // republier la même version : fichiers remplacés, pas de seconde Release
  const r2 = await handlers['share-game'](null, game.id);
  ok(r2.ok && gh.releases.length === 1, 'republier la même version : même Release');

  // --- Liens : lecture et refus
  const e = partage.decodeShare(r.link);
  ok(e.id === 'shared-melio-mon-fangame' && e.name === 'Mon Fangame' && e.sha256 === r.info.sha256, 'lien relu : ' + e.id);
  const evil = (patch) => { try { partage.decodeShare(partage.encodeShare({ ...r.info, ...patch }).data); return null; } catch (x) { return x.message; } };
  ok(/GitHub/.test(evil({ download: 'https://evil.example/x.zip' }) || ''), 'lien vers un autre site que GitHub refusé');
  ok(/programme/.test(evil({ executable: '..\\..\\Windows\\cmd.exe' }) || ''), 'exécutable avec dossier refusé');
  ok(/empreinte/.test(evil({ sha256: 'abc' }) || ''), 'empreinte absente refusée');
  ok(/coupé/.test((() => { try { partage.decodeShare('https://hiryonn.github.io/ednid-factory/jeu.html#!!'); } catch (x) { return x.message; } })() || ''), 'lien abîmé : message clair');
  ok(partage.decodeShare(partage.encodeShare({ ...r.info, cover: 'https://evil.example/x.png' }).data).cover === null, 'image hors GitHub ignorée');

  // --- Réception d'un lien (clic sur ednidfactory://… pendant que le launcher tourne)
  sent.length = 0;
  await appEvents['second-instance']({}, ['Ednid Factory.exe', r.direct]);
  s = await get();
  ok(s.shared.some((x) => x.id === 'shared-melio-mon-fangame' && x.origin === 'link'), 'jeu ajouté à la bibliothèque');
  ok(sent.some(([c, p]) => c === 'open-entry' && p.id === 'shared-melio-mon-fangame'), 'fiche du jeu ouverte');
  r = await handlers['open-share-link'](null, 'ednidfactory://jeu/xxx');
  ok(!r.ok && sent.some(([c, p]) => c === 'notice' && p.error), 'lien invalide : erreur affichée');
  r = await handlers['shared-upsert'](null, r2.info, '9b2c1a4e-0000-4000-8000-000000000001');
  ok(r.ok && r.entry.id === 'atelier-9b2c1a4e-0000-4000-8000-000000000001' && r.entry.atelierId, "fiche de l'Atelier enregistrée");
  r = await handlers['shared-upsert'](null, r2.info, 'pas-un-uuid');
  ok(!r.ok, "id d'Atelier invalide refusé");

  // --- Sauvegardes : chemins refusés
  ok(partage.resolveSaveDir('%APPDATA%/../../Windows', gameDir) === null, 'dossier de sauvegarde hors AppData refusé');
  ok(partage.resolveSaveDir('C:/Windows', gameDir) === null && partage.resolveSaveDir('/etc', gameDir) === null, 'chemin absolu refusé');
  ok(partage.resolveSaveDir('save', gameDir) === path.join(gameDir, 'save'), 'dossier relatif au jeu accepté');

  // --- Partie : succès, présence, sauvegarde envoyée
  r = await handlers['cloud-session'](null, { url: 'http://evil.example', anonKey: 'anon', token: 'x', userId: UID });
  ok(!(await get()).cloudConnected, 'session cloud sans https refusée');
  await handlers['cloud-session'](null, { url: base, anonKey: 'anon', token: 'jeton-supabase', userId: UID });
  ok((await get()).cloudConnected, 'session cloud active');
  process.env.GAME_SLEEP = '6';
  process.env.GAME_TAG = 'pc1';
  sent.length = 0;
  r = await handlers.launch(null, game.id);
  ok(r.ok, 'partie lancée');
  ok(await until(() => sent.some(([c, p]) => c === 'presence' && p[game.id] === 'Chapitre 3 — Le pont'), 9000), 'présence lue pendant la partie : « Chapitre 3 — Le pont »');
  ok(sent.filter(([c]) => c === 'achievement').length === 1 && sent.find(([c]) => c === 'achievement')[1].name === 'Premier chapitre', 'succès « Premier chapitre » débloqué une seule fois');
  const key = 'melio-mon-fangame';
  ok(await until(() => !!store[`saves/${UID}/${key}.zip`], 12000), 'fin de partie : sauvegarde envoyée en ligne');
  s = await get();
  ok(s.achievements[game.id] && s.achievements[game.id].chap1, 'succès mémorisé');
  ok(!s.presence[game.id], 'présence effacée à la fermeture');

  // --- « Autre PC » : sauvegarde plus récente en ligne -> récupérée avant de jouer
  const saveFile = path.join(process.env.APPDATA, 'MonFangame', 'Save', 'slot1.sav');
  ok(fs.readFileSync(saveFile, 'utf8') === 'partie-pc1', 'sauvegarde locale écrite par le jeu');
  const zf2 = path.join(ROOT, 'pc2'); fs.mkdirSync(zf2); fs.writeFileSync(path.join(zf2, 'slot1.sav'), 'partie-pc2');
  const z2 = path.join(ROOT, 'pc2.zip'); await partage.zipDir(zf2, z2);
  fs.utimesSync(saveFile, new Date(Date.now() - 60000), new Date(Date.now() - 60000)); // partie locale plus ancienne
  store[`saves/${UID}/${key}.zip`] = { body: fs.readFileSync(z2), updatedAt: Date.now() + 5000 };
  process.env.GAME_SLEEP = '0';
  process.env.GAME_TAG = 'pc1-bis';
  // le jeu réécrit slot1.sav : on lit la valeur juste avant, au moment où il démarre
  fs.writeFileSync(path.join(gameDir, 'Game.exe'), `#!/bin/sh\ncp "$EDNID_SAVE_DIR/slot1.sav" "${ROOT}/vu-par-le-jeu.txt"\n`);
  r = await handlers.launch(null, game.id);
  await until(() => fs.existsSync(path.join(ROOT, 'vu-par-le-jeu.txt')));
  ok(fs.readFileSync(path.join(ROOT, 'vu-par-le-jeu.txt'), 'utf8') === 'partie-pc2', 'sauvegarde de « l\'autre PC » récupérée avant le lancement');
  const backups = fs.readdirSync(path.join(ROOT, 'userData', 'sauvegardes'));
  ok(backups.some((f) => f.startsWith(key)), 'ancienne sauvegarde de ce PC gardée : ' + backups[0]);
  s = await get();
  ok(s.journal[game.id].some((j) => /récupérée en ligne/.test(j.message)), 'journal : « récupérée en ligne »');

  // --- Déconnexion GitHub
  await handlers['github-disconnect']();
  ok(!(await handlers['github-status']()).login && !fs.existsSync(path.join(ROOT, 'userData', 'github.json')), 'compte GitHub oublié');

  srv.close();
  process.exit();
});
