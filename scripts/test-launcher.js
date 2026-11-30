// Banc d’essai : node scripts/test-launcher.js (Linux/macOS, nécessite zip et unzip)
// Banc d'essai du launcher hors Electron
const Module = require('module');
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os'), crypto = require('crypto');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'eflt-'));
const handlers = {}; const sent = [];
const electron = {
  app: { getPath: (k) => path.join(ROOT, k), whenReady: () => Promise.resolve(), isPackaged: false, getVersion: () => '1.2.0', on() {}, requestSingleInstanceLock: () => true, setAppUserModelId() {}, setAsDefaultProtocolClient() {}, quit() {}, exit() {} },
  ipcMain: { handle: (n, f) => (handlers[n] = f), on() {} },
  BrowserWindow: class { constructor() { this.webContents = { send: (c, p) => sent.push([c, p]) }; } loadFile() {} on() {} isDestroyed() { return false; } },
  Notification: class { static isSupported() { return false; } },
  dialog: {}, shell: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
};
const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return electron; return orig.call(this, req, ...a); };

// paquets de test
const { execSync } = require('child_process');
function mkzip(name, files) {
  const d = path.join(ROOT, 'src-' + name); fs.mkdirSync(d, { recursive: true });
  for (const [f, c] of Object.entries(files)) { const p = path.join(d, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); fs.chmodSync(p, 0o755); }
  const z = path.join(ROOT, name + '.zip'); execSync(`cd "${d}" && zip -qr "${z}" .`);
  return { file: z, sha: crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex') };
}
const v1 = mkzip('v1', { 'Foo.exe': '#!/bin/sh\nexit 0\n', 'resources/app.asar': 'v1-app', 'ffmpeg.dll': 'dll-1' });
const v2 = mkzip('v2', { 'Foo.exe': '#!/bin/sh\nexit 3\n', 'resources/app.asar': 'v2-app', 'ffmpeg.dll': 'dll-2' });
const srv = http.createServer((q, r) => { const f = path.join(ROOT, path.basename(q.url)); if (!fs.existsSync(f)) { r.statusCode = 404; return r.end(); } const b = fs.readFileSync(f); r.setHeader('content-length', b.length); r.end(b); });

const ok = (c, m) => { if (!c) { console.log('✗ ' + m); process.exitCode = 1; } else console.log('✓ ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

srv.listen(0, async () => {
  const base = `http://127.0.0.1:${srv.address().port}/`;
  require(path.join(__dirname, '..', 'main.js'));
  await sleep(300);
  const get = () => handlers['get-state']();
  const info = (v, z) => ({ id: 'foo', name: 'Foo', download: base + z, executable: 'Foo.exe', version: v, kind: 'software', sha256: (z === 'v1.zip' ? v1 : v2).sha });
  let s = await get(); const dir = path.join(s.installDir, 'foo');

  let r = await handlers.install(null, info('1.0.0', 'v1.zip'));
  ok(r.ok, 'installation 1.0.0 ' + (r.error || ''));
  ok(fs.existsSync(path.join(dir, '.ednid-manifest.json')), 'manifeste écrit');

  r = await handlers.install(null, { ...info('1.0.0', 'v1.zip'), executable: 'Absent.exe' });
  ok(!r.ok && /ne contient pas Absent.exe/.test(r.error), 'paquet sans l\'exe refusé : ' + r.error);
  ok(fs.readFileSync(path.join(dir, 'ffmpeg.dll'), 'utf8') === 'dll-1', 'ancienne version intacte après refus');

  r = await handlers.install(null, { ...info('1.0.0', 'v1.zip'), download: base + 'x.exe' });
  ok(!r.ok && /format/.test(r.error), 'lien .exe refusé');

  r = await handlers.install(null, info('2.0.0', 'v2.zip'));
  s = await get();
  ok(r.ok && s.installed.foo.version === '2.0.0', 'mise à jour 2.0.0');
  ok(s.installed.foo.previous && s.installed.foo.previous.version === '1.0.0' && fs.existsSync(s.installed.foo.previous.path), '1.0.0 gardée de côté : ' + s.installed.foo.previous?.path);

  // dégâts + données utilisateur
  fs.rmSync(path.join(dir, 'ffmpeg.dll'));
  fs.writeFileSync(path.join(dir, 'resources/app.asar'), 'abime');
  fs.writeFileSync(path.join(dir, 'mes-donnees.json'), '{"perso":1}');
  r = await handlers.repair(null, info('2.0.0', 'v2.zip'), {});
  ok(r.ok && r.repaired === 2, 'réparation : ' + JSON.stringify(r));
  ok(fs.readFileSync(path.join(dir, 'ffmpeg.dll'), 'utf8') === 'dll-2' && fs.readFileSync(path.join(dir, 'resources/app.asar'), 'utf8') === 'v2-app', 'fichiers restaurés');
  ok(fs.readFileSync(path.join(dir, 'mes-donnees.json'), 'utf8') === '{"perso":1}', 'données utilisateur intactes');
  r = await handlers.repair(null, info('2.0.0', 'v2.zip'), {});
  ok(r.ok && r.intact && r.total === 3, 'seconde vérification : intact (' + r.total + ' fichiers)');

  // plantage au lancement (Foo.exe 2.0.0 sort avec le code 3)
  r = await handlers.launch(null, 'foo');
  await sleep(500);
  s = await get();
  ok(s.journal.foo.some((j) => j.type === 'crash' && /code de sortie 3/.test(j.message)), 'plantage journalisé : ' + s.journal.foo[0].message);
  ok(sent.some(([c]) => c === 'app-crash'), 'alerte de plantage envoyée');

  r = await handlers.rollback(null, 'foo', {});
  s = await get();
  ok(r.ok && s.installed.foo.version === '1.0.0' && s.installed.foo.skippedVersion === '2.0.0' && !s.installed.foo.previous, 'retour à 1.0.0, 2.0.0 ignorée');
  ok(fs.readFileSync(path.join(dir, 'ffmpeg.dll'), 'utf8') === 'dll-1', 'fichiers de 1.0.0 en place');
  r = await handlers.repair(null, info('1.0.0', 'v1.zip'), {});
  ok(r.ok && r.intact, 'version restaurée vérifiée intacte');
  r = await handlers.rollback(null, 'foo', {});
  ok(!r.ok, 'pas de second retour en arrière : ' + r.error);

  // réinstallation de la même version : ne crée pas de « précédente »
  r = await handlers.install(null, info('1.0.0', 'v1.zip'));
  s = await get();
  ok(r.ok && !s.installed.foo.previous, 'réinstallation même version sans version précédente');

  // installation ancienne (sans manifeste) -> réinstallation complète
  fs.rmSync(path.join(dir, '.ednid-manifest.json'));
  r = await handlers.repair(null, info('1.0.0', 'v1.zip'), {});
  ok(r.ok && fs.existsSync(path.join(dir, '.ednid-manifest.json')), 'installation ancienne : réinstallée avec manifeste');

  // empreinte fausse
  r = await handlers.install(null, { ...info('2.0.0', 'v2.zip'), sha256: '0'.repeat(64) });
  ok(!r.ok && /abîmé/.test(r.error), 'empreinte fausse refusée');

  r = await handlers.uninstall(null, 'foo', {});
  s = await get();
  ok(r.ok && !s.installed.foo, 'désinstallation');
  console.log('\nJournal :'); for (const j of s.journal.foo) console.log(`  ${j.level.padEnd(5)} ${j.type.padEnd(9)} ${j.version || ''}  ${j.message}`);
  srv.close(); process.exit();
});
