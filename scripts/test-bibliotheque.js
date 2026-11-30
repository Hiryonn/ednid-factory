// Banc d'essai : node scripts/test-bibliotheque.js (Linux/macOS, nécessite zip et unzip)
// Favoris, collections, tri, options de lancement, raccourci (--lancer), démarrage.
const Module = require('module');
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os'), crypto = require('crypto');
const { execSync } = require('child_process');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'efbib-'));
const handlers = {};
const appEvents = {};
const electron = {
  app: {
    getPath: (k) => path.join(ROOT, k), getAppPath: () => ROOT, whenReady: () => Promise.resolve(), isPackaged: false, getVersion: () => '1.4.0',
    on: (n, f) => (appEvents[n] = f), requestSingleInstanceLock: () => true, setAppUserModelId() {}, setAsDefaultProtocolClient() {}, quit() {}, exit() {}, setLoginItemSettings() {},
  },
  ipcMain: { handle: (n, f) => (handlers[n] = f), on() {} },
  BrowserWindow: class { constructor() { this.webContents = { send() {} }; } loadFile() {} on() {} isDestroyed() { return false; } isMinimized() { return false; } show() {} focus() {} },
  Notification: class { static isSupported() { return false; } },
  dialog: {}, shell: { openExternal() {} }, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
};
const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return electron; return orig.call(this, req, ...a); };

const OUT = path.join(ROOT, 'args.txt');
process.env.EDNID_TEST_OUT = OUT;
const d = path.join(ROOT, 'src-foo');
fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(d, 'Foo.exe'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$EDNID_TEST_OUT"\n');
fs.chmodSync(path.join(d, 'Foo.exe'), 0o755);
const zip = path.join(ROOT, 'foo.zip');
execSync(`cd "${d}" && zip -qr "${zip}" .`);
const sha = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
const srv = http.createServer((q, r) => {
  if (q.url.endsWith('catalog.json')) return r.end('{"apps":[]}');
  if (q.url.endsWith('news.json')) return r.end('{"items":[]}');
  const b = fs.readFileSync(zip);
  r.setHeader('content-length', b.length);
  r.end(b);
});

const ok = (c, m) => { if (!c) { console.log('✗ ' + m); process.exitCode = 1; } else console.log('✓ ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readArgs = async () => {
  for (let i = 0; i < 40 && !fs.existsSync(OUT); i++) await sleep(50);
  await sleep(100);
  const t = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : null;
  fs.rmSync(OUT, { force: true });
  return t === null ? null : t.split('\n').filter((x, i, a) => i < a.length - 1);
};

srv.listen(0, async () => {
  const base = `http://127.0.0.1:${srv.address().port}/`;
  process.env.EDNID_CATALOG_URL = base + 'catalog.json';
  process.env.EDNID_NEWS_URL = base + 'news.json';
  require(path.join(__dirname, '..', 'main.js'));
  await sleep(300);
  const get = () => handlers['get-state']();
  const foo = { id: 'foo', name: 'Foo', kind: 'game', version: '1.0.0', download: base + 'foo.zip', executable: 'Foo.exe', sha256: sha };
  let r = await handlers.install(null, foo);
  ok(r.ok, 'installation');

  // --- Options de lancement
  r = await handlers.launch(null, 'foo');
  ok(r.ok && (await readArgs()).join('') === '', 'lancement sans options'); // printf écrit une ligne vide
  await handlers['set-app-pref'](null, 'foo', 'args', '  --projet "C:\\Mes jeux\\a b.pforge" -v --nom=""  ');
  let s = await get();
  ok(s.appPrefs.foo.args === '--projet "C:\\Mes jeux\\a b.pforge" -v --nom=""', 'options enregistrées (espaces retirés)');
  await handlers.launch(null, 'foo');
  let a = await readArgs();
  ok(JSON.stringify(a) === JSON.stringify(['--projet', 'C:\\Mes jeux\\a b.pforge', '-v', '--nom=']), 'guillemets respectés : ' + JSON.stringify(a));

  // --- Raccourci : le launcher déjà ouvert reçoit --lancer=foo
  appEvents['second-instance']({}, ['Ednid Factory.exe', '--lancer=foo']);
  a = await readArgs();
  ok(a && a[0] === '--projet', 'raccourci (--lancer=foo) : lancé avec ses options');
  r = await handlers.shortcut(null, 'foo', 'Foo', true);
  ok(!r.ok && /Windows/.test(r.error), 'raccourci bureau hors Windows : message clair');

  // --- Démarrage de Windows
  await handlers['set-app-pref'](null, 'foo', 'startup', true);
  s = await get();
  ok(s.appPrefs.foo.startup === true, 'lancement au démarrage enregistré');
  await handlers['set-app-pref'](null, 'foo', 'args', '');
  s = await get();
  ok(!('args' in s.appPrefs.foo) && s.appPrefs.foo.startup, 'options effacées, le reste est gardé');
  await handlers['set-app-pref'](null, 'foo', 'startup', false);
  ok(!(await get()).appPrefs.foo, 'préférences vides retirées');
  s = await handlers['set-setting'](null, 'launchAtStartup', true);
  ok(s.launchAtStartup === true, 'Ednid Factory au démarrage');

  // --- Tri et vue : valeurs inconnues refusées
  s = await handlers['set-setting'](null, 'librarySort', 'playtime');
  ok(s.librarySort === 'playtime', 'tri par temps passé');
  s = await handlers['set-setting'](null, 'librarySort', 'n_importe_quoi');
  ok(s.librarySort === 'playtime', 'tri inconnu refusé');
  s = await handlers['set-setting'](null, 'libraryView', 'grid');
  ok(s.libraryView === 'grid', 'vue grille');

  // --- Favoris et collections
  let m = await handlers['library-meta'](null, 'favorite', 'foo', true);
  m = await handlers['library-meta'](null, 'favorite', 'foo', true);
  ok(m.favorites.length === 1 && m.favorites[0] === 'foo', 'favori (sans doublon)');
  m = await handlers['library-meta'](null, 'collection-create', '  Jeux   Fire Emblem ', 'foo');
  const col = m.collections[0];
  ok(col && col.name === 'Jeux Fire Emblem' && col.items[0] === 'foo', 'collection créée avec le jeu');
  m = await handlers['library-meta'](null, 'collection-create', 'jeux fire emblem', 'bar');
  ok(m.collections.length === 1 && m.collections[0].items.join() === 'foo,bar', 'même nom : ajouté à la collection existante');
  m = await handlers['library-meta'](null, 'collection-toggle', col.id, 'bar', false);
  ok(m.collections[0].items.join() === 'foo', 'retiré de la collection');
  m = await handlers['library-meta'](null, 'collection-rename', col.id, 'Fire Emblem');
  ok(m.collections[0].name === 'Fire Emblem', 'collection renommée');
  m = await handlers['library-meta'](null, 'collection-create', '   ');
  ok(!m.ok, 'nom vide refusé');
  m = await handlers['library-meta'](null, 'collection-delete', col.id);
  ok(m.collections.length === 0 && m.favorites.length === 1, 'collection supprimée, favori gardé');

  // --- Désinstallation : plus de lancement au démarrage
  await handlers['set-app-pref'](null, 'foo', 'startup', true);
  await handlers.uninstall(null, 'foo', {});
  s = await get();
  ok(!s.appPrefs.foo, 'désinstallé : plus de lancement au démarrage');
  r = await appEvents['second-instance']({}, ['x', '--lancer=foo']);
  ok(r && !r.ok, 'raccourci d\'un logiciel désinstallé : erreur (fenêtre affichée)');

  srv.close();
  process.exit();
});
