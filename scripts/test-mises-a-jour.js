// Banc d'essai : node scripts/test-mises-a-jour.js (Linux/macOS, nécessite zip et unzip)
// File de téléchargements, reprise après coupure, débit limité, mises à jour
// automatiques (logiciel fermé / ouvert), canal bêta, place disque, actualités.
const Module = require('module');
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os'), crypto = require('crypto');
const { execSync } = require('child_process');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'efmaj-'));
const handlers = {};
const sent = [];
const electron = {
  app: { getPath: (k) => path.join(ROOT, k), whenReady: () => Promise.resolve(), isPackaged: false, getVersion: () => '1.3.0', on() {}, requestSingleInstanceLock: () => true, setAppUserModelId() {}, setAsDefaultProtocolClient() {}, quit() {}, exit() {} },
  ipcMain: { handle: (n, f) => (handlers[n] = f), on() {} },
  BrowserWindow: class { constructor() { this.webContents = { send: (c, p) => sent.push([c, p, Date.now()]) }; } loadFile() {} on() {} isDestroyed() { return false; } },
  Notification: class { static isSupported() { return false; } },
  dialog: {}, shell: { openExternal() {} }, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
};
const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return electron; return orig.call(this, req, ...a); };

function mkzip(name, files) {
  const d = path.join(ROOT, 'src-' + name);
  fs.mkdirSync(d, { recursive: true });
  for (const [f, c] of Object.entries(files)) {
    const p = path.join(d, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c);
    fs.chmodSync(p, 0o755);
  }
  const z = path.join(ROOT, name + '.zip');
  execSync(`cd "${d}" && zip -qr -0 "${z}" .`);
  return { name: name + '.zip', sha: crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex'), size: fs.statSync(z).size };
}
const big = (n) => crypto.randomBytes(n); // contenu incompressible
const foo1 = mkzip('foo1', { 'Foo.exe': '#!/bin/sh\nsleep ${FOO_SLEEP:-0}\n', 'resources/app.asar': big(600 * 1024) });
const foo2 = mkzip('foo2', { 'Foo.exe': '#!/bin/sh\nexit 0\n', 'resources/app.asar': big(300 * 1024), 'v2.txt': '2' });
const foo3b = mkzip('foo3b', { 'Foo.exe': '#!/bin/sh\nexit 0\n', 'resources/app.asar': 'beta', 'beta.txt': 'b' });
const bar1 = mkzip('bar1', { 'Bar.exe': '#!/bin/sh\nexit 0\n', 'data.bin': big(200 * 1024) });

// Catalogue servi par le faux serveur (modifiable pendant le test)
let catalog = { apps: [] };
const news = { items: [{ date: '2026-11-01', type: 'update', app: 'foo', title: 'Foo 2.0.0', text: 'Nouveau' }, { date: 'pas une date', title: 'ignorée' }, { date: '2026-11-20', type: 'zzz', title: 'Annonce', link: 'javascript:alert(1)' }] };
let cutOnce = new Set(); // fichiers dont la première réponse est coupée à mi-chemin
const rangeSeen = [];
const srv = http.createServer((q, r) => {
  const name = path.basename(q.url.split('?')[0]);
  if (name === 'catalog.json') return r.end(JSON.stringify(catalog));
  if (name === 'news.json') return r.end(JSON.stringify(news));
  const f = path.join(ROOT, name);
  if (!fs.existsSync(f)) { r.statusCode = 404; return r.end(); }
  const b = fs.readFileSync(f);
  const m = /bytes=(\d+)-/.exec(q.headers.range || '');
  if (m) {
    rangeSeen.push(name);
    const start = Number(m[1]);
    if (start >= b.length) { r.statusCode = 416; return r.end(); }
    r.statusCode = 206;
    r.setHeader('content-range', `bytes ${start}-${b.length - 1}/${b.length}`);
    r.setHeader('content-length', b.length - start);
    return r.end(b.subarray(start));
  }
  r.setHeader('content-length', b.length);
  if (cutOnce.has(name)) {
    cutOnce.delete(name);
    r.write(b.subarray(0, Math.floor(b.length / 2)));
    return setTimeout(() => r.destroy(), 50); // connexion coupée
  }
  r.end(b);
});

const ok = (c, m) => { if (!c) { console.log('✗ ' + m); process.exitCode = 1; } else console.log('✓ ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 100) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return true; await sleep(step); }
  return false;
}

srv.listen(0, async () => {
  const base = `http://127.0.0.1:${srv.address().port}/`;
  process.env.EDNID_CATALOG_URL = base + 'catalog.json';
  process.env.EDNID_NEWS_URL = base + 'news.json';
  require(path.join(__dirname, '..', 'main.js'));
  await sleep(300);
  const get = () => handlers['get-state']();
  const entry = (id, exe, version, z, extra = {}) => ({ id, name: id[0].toUpperCase() + id.slice(1), kind: 'software', version, download: base + z.name, executable: exe, sha256: z.sha, ...extra });
  const progress = (id) => sent.filter(([c, p]) => c === 'install-progress' && p.id === id).map(([, p, t]) => ({ ...p, t }));

  // --- Actualités : entrées invalides écartées, liens non https retirés, tri par date
  const n = await handlers['get-news']();
  ok(n.source === 'online' && n.items.length === 2 && n.items[0].title === 'Annonce' && n.items[0].link === null && n.items[0].type === 'announce', 'actualités lues et nettoyées');

  // --- Reprise après coupure
  cutOnce.add(foo1.name);
  let r = await handlers.install(null, entry('foo', 'Foo.exe', '1.0.0', foo1));
  let s = await get();
  ok(r.ok && s.installed.foo.version === '1.0.0', 'installation malgré une connexion coupée ' + (r.error || ''));
  ok(rangeSeen.includes(foo1.name), 'téléchargement repris avec un en-tête Range (pas recommencé de zéro)');
  ok(progress('foo').some((p) => p.retrying) && progress('foo').some((p) => p.resumed), 'progression : « reprise » signalée');
  ok(s.installed.foo.installedSize > 600 * 1024, 'espace utilisé enregistré : ' + s.installed.foo.installedSize);

  // --- Morceau gardé après annulation, repris à l'essai suivant
  const fooBar = entry('bar', 'Bar.exe', '1.0.0', bar1);
  rangeSeen.length = 0;
  cutOnce.add(bar1.name);
  const p1 = handlers.install(null, fooBar);
  await until(() => progress('bar').some((p) => p.retrying));
  await handlers['cancel-install'](null, 'bar');
  r = await p1;
  ok(!r.ok && r.error === 'Annulé', 'annulation pendant la reprise');
  const parts = fs.readdirSync(path.join(ROOT, 'temp', 'ednid-telechargements'));
  ok(parts.some((f) => f.startsWith('bar-')), 'morceau téléchargé gardé : ' + parts.join(', '));
  r = await handlers.install(null, fooBar);
  ok(r.ok && rangeSeen.includes(bar1.name), 'réinstallation : reprise du morceau gardé');
  await handlers.uninstall(null, 'bar', {});

  // --- File : deux installations demandées en même temps -> l'une après l'autre
  sent.length = 0;
  const a = handlers.install(null, entry('bar', 'Bar.exe', '1.0.0', bar1));
  const b = handlers.install(null, entry('baz', 'Bar.exe', '1.0.0', bar1));
  const [ra, rb] = await Promise.all([a, b]);
  ok(ra.ok && rb.ok, 'deux installations à la suite');
  const doneBar = progress('bar').find((p) => p.phase === 'done').t;
  const firstBazDl = progress('baz').find((p) => p.phase === 'download').t;
  ok(progress('baz').some((p) => p.phase === 'queued' && p.position === 2), 'la seconde attend dans la file (n° 2)');
  ok(firstBazDl >= doneBar, 'la seconde ne commence qu\'après la première');
  ok(sent.some(([c, q]) => c === 'queue' && q.length === 2), 'file publiée à l\'interface');
  await handlers.uninstall(null, 'bar', {});
  await handlers.uninstall(null, 'baz', {});

  // --- Retirer un logiciel de la file avant son tour
  const c1 = handlers.install(null, entry('bar', 'Bar.exe', '1.0.0', bar1));
  const c2 = handlers.install(null, entry('baz', 'Bar.exe', '1.0.0', bar1));
  await handlers['cancel-install'](null, 'baz');
  const [rc1, rc2] = await Promise.all([c1, c2]);
  ok(rc1.ok && !rc2.ok && rc2.error === 'Annulé' && !(await get()).installed.baz, 'retiré de la file avant son tour');
  await handlers.uninstall(null, 'bar', {});

  // --- Place disque insuffisante
  r = await handlers.install(null, entry('bar', 'Bar.exe', '1.0.0', bar1, { diskSpace: '900000 Go' }));
  ok(!r.ok && /Pas assez de place/.test(r.error), 'place disque vérifiée : ' + r.error);

  // --- Mise à jour automatique, logiciel fermé : installée tout de suite
  catalog = { apps: [entry('foo', 'Foo.exe', '2.0.0', foo2)] };
  sent.length = 0;
  await handlers['auto-update-check']();
  await until(async () => (await get()).installed.foo.version === '2.0.0');
  s = await get();
  ok(s.installed.foo.version === '2.0.0' && s.installed.foo.previous?.version === '1.0.0', 'mise à jour automatique installée (1.0.0 gardée de côté)');
  ok(sent.some(([c, p]) => c === 'auto-updated' && p.version === '2.0.0'), 'interface prévenue de la mise à jour automatique');
  ok(progress('foo').some((p) => p.background), 'téléchargement marqué « arrière-plan »');
  ok(!Object.keys(s.pendingUpdates).length, 'plus rien en attente');
  ok(s.journal.foo.some((j) => /automatiquement/.test(j.message)), 'journal : « mis à jour automatiquement »');

  // --- Désactivée pour ce logiciel : rien ne se passe
  catalog = { apps: [entry('foo', 'Foo.exe', '2.1.0', foo1)] };
  await handlers['set-app-pref'](null, 'foo', 'autoUpdate', false);
  await handlers['auto-update-check']();
  await sleep(600);
  ok((await get()).installed.foo.version === '2.0.0', 'mise à jour automatique désactivée pour ce logiciel : rien installé');
  await handlers['set-app-pref'](null, 'foo', 'autoUpdate', null);
  s = await get();
  ok(!s.appPrefs.foo, 'retour au réglage général');

  // --- Logiciel ouvert : téléchargée, installée à sa fermeture
  // Foo 2.1.0 = paquet foo1 (Foo.exe dort FOO_SLEEP secondes) ; on installe d'abord 2.1.0 à la main
  await sleep(1500); // laisse partir le contrôle automatique programmé par set-app-pref
  await until(async () => !(await get()).queue.length);
  s = await get();
  if (s.installed.foo.version !== '2.1.0') await handlers.install(null, entry('foo', 'Foo.exe', '2.1.0', foo1));
  catalog = { apps: [entry('foo', 'Foo.exe', '2.2.0', foo2)] };
  process.env.FOO_SLEEP = '3';
  r = await handlers.launch(null, 'foo');
  ok(r.ok, 'Foo lancé');
  await handlers['auto-update-check']();
  await until(async () => !!(await get()).pendingUpdates.foo);
  s = await get();
  ok(s.pendingUpdates.foo?.version === '2.2.0' && s.installed.foo.version === '2.1.0', 'logiciel ouvert : mise à jour téléchargée, pas installée');
  ok(fs.existsSync(s.pendingUpdates.foo.localZip), 'zip gardé en attente : ' + path.basename(s.pendingUpdates.foo.localZip));
  ok(s.journal.foo.some((j) => /s'installera à la fermeture/.test(j.message)), 'journal : « s\'installera à la fermeture »');
  const installedNow = await until(async () => (await get()).installed.foo.version === '2.2.0', 12000);
  s = await get();
  ok(installedNow && !s.pendingUpdates.foo, 'installée à la fermeture du logiciel');
  delete process.env.FOO_SLEEP;

  // --- Canal bêta
  catalog = { apps: [{ ...entry('foo', 'Foo.exe', '2.2.0', foo2), beta: { version: '2.3.0-beta.1', download: base + foo3b.name, sha256: foo3b.sha, changelog: 'Test' } }] };
  await handlers['auto-update-check']();
  await sleep(500);
  ok((await get()).installed.foo.version === '2.2.0', 'version de test ignorée sans la case cochée');
  await handlers['set-app-pref'](null, 'foo', 'beta', true);
  ok(await until(async () => (await get()).installed.foo.version === '2.3.0-beta.1'), 'case cochée : version de test installée automatiquement');
  // la version normale 2.3.0 rattrape la bêta
  catalog = { apps: [entry('foo', 'Foo.exe', '2.3.0', foo2)] };
  await handlers['auto-update-check']();
  ok(await until(async () => (await get()).installed.foo.version === '2.3.0'), '2.3.0 (normale) remplace 2.3.0-beta.1');

  // --- Retour en arrière : la version écartée ne revient pas toute seule
  r = await handlers.rollback(null, 'foo', {});
  await handlers['auto-update-check']();
  await sleep(600);
  s = await get();
  ok(r.ok && s.installed.foo.version === '2.3.0-beta.1' && s.installed.foo.skippedVersion === '2.3.0', 'retour en arrière respecté par les mises à jour automatiques');

  // --- Débit limité pendant qu'un logiciel tourne
  await handlers['set-setting'](null, 'throttleMBps', 0.25);
  await handlers['set-setting'](null, 'autoUpdate', false);
  process.env.FOO_SLEEP = '6';
  await handlers.install(null, entry('qux', 'Foo.exe', '1.0.0', foo1)); // Foo.exe qui reste ouvert
  await handlers.launch(null, 'qux');
  const t0 = Date.now();
  r = await handlers.install(null, entry('bar', 'Bar.exe', '1.0.0', bar1)); // ~200 Ko -> ~0,8 s à 0,25 Mo/s
  const dt = Date.now() - t0;
  ok(r.ok && dt > 600, `débit limité pendant qu'un logiciel tourne (${dt} ms)`);
  ok(progress('bar').some((p) => p.throttled), 'progression : « débit limité » signalé');
  await handlers['set-setting'](null, 'throttleWhilePlaying', false);
  await handlers.uninstall(null, 'bar', {});
  const t1 = Date.now();
  r = await handlers.install(null, entry('bar', 'Bar.exe', '1.0.0', bar1));
  ok(r.ok && Date.now() - t1 < dt, `sans limite : plus rapide (${Date.now() - t1} ms)`);

  srv.close();
  process.exit();
});
