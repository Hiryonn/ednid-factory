// Banc d'essai de la version Mac : node scripts/test-mac.js
// Sous Windows ou Linux : catalogue, dossiers, lecture des processus, messages, contrôle du catalogue.
// Sur un Mac (GitHub Actions) : en plus, installe, lance, met à jour, répare et désinstalle un vrai .app.
'use strict';
const path = require('path'), fs = require('fs'), os = require('os'), crypto = require('crypto'), http = require('http');
const { execFileSync } = require('child_process');
const P = require('../plateforme');
const V = require('../src/version');

const ok = (c, m) => { if (!c) { console.log('✗ ' + m); process.exitCode = 1; } else console.log('✓ ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return true; await sleep(100); }
  return false;
}

// --- Catalogue
const sha = 'a'.repeat(64);
const both = {
  id: 'foo', name: 'Foo', version: '2.0.0', download: 'https://x/Foo-win.zip', sha256: sha, executable: 'Foo.exe', size: '90 Mo', diskSpace: '300 Mo',
  patch: { from: '1.0.0', download: 'https://x/p.zip', sha256: sha }, requirements: { os: 'Windows 10', ram: '4 Go' },
  mac: { version: '1.9.0', executable: 'Foo.app', arm64: { download: 'https://x/Foo-mac-arm64.zip', sha256: 'b'.repeat(64), size: '110 Mo' }, x64: { download: 'https://x/Foo-mac-x64.zip', sha256: 'c'.repeat(64) } },
  beta: { version: '2.1.0-beta.1', download: 'https://x/b.zip', sha256: sha },
};
const winOnly = { id: 'bar', name: 'Bar', version: '1.0.0', download: 'https://x/Bar-win.zip', sha256: sha, executable: 'Bar.exe' };
const apps = [both, winOnly];
ok(P.forPlatform(apps, 'win32', 'x64') === apps, 'Windows : catalogue inchangé');
const [mFoo, mBar] = P.forPlatform(apps, 'darwin', 'arm64');
ok(mFoo.version === '1.9.0' && /arm64/.test(mFoo.download) && mFoo.executable === 'Foo.app' && mFoo.sha256[0] === 'b' && mFoo.size === '110 Mo', 'Mac Apple Silicon : paquet arm64, version Mac');
ok(!mFoo.patch && !mFoo.beta && !mFoo.diskSpace && /macOS/.test(mFoo.requirements.os) && mFoo.requirements.ram === '4 Go', 'Mac : ni paquet léger, ni version de test Windows');
ok(/x64/.test(P.forPlatform(apps, 'darwin', 'x64')[0].download), 'Mac Intel : paquet x64');
ok(mBar.unavailable && !mBar.download && V.updateTarget(mBar, { version: '0.1.0' }) === null, 'logiciel sans version Mac : affiché, ni installable ni mis à jour');
const armOnly = { ...both, mac: { ...both.mac, x64: undefined } };
const intelOnly = { ...both, mac: { ...both.mac, arm64: undefined } };
ok(P.forPlatform([armOnly], 'darwin', 'x64')[0].unavailable && /x64/.test(P.forPlatform([intelOnly], 'darwin', 'arm64')[0].download), 'Intel seul : ouvert par Rosetta sur Apple Silicon, jamais l\'inverse');
ok(P.forPlatform([{ ...both, beta: { ...both.beta, mac: { ...both.mac, version: '2.1.0-beta.1' } } }], 'darwin', 'arm64')[0].beta.executable === 'Foo.app', 'version de test Mac prise en compte');
ok(both.patch && both.mac.version === '1.9.0', 'catalogue d\'origine non modifié');

// --- Dossiers
const w = P.defaultDirs({ home: 'H', documents: 'D' }, 'win32');
const m = P.defaultDirs({ home: 'H', documents: 'D' }, 'darwin');
ok(w.install === path.join('D', 'Ednid Factory', 'Logiciels') && w.games === path.join('D', 'Ednid Factory', 'Jeux'), 'Windows : dossiers inchangés');
ok(m.install === path.join('H', 'Applications', 'Ednid Factory') && !m.games.startsWith('D'), 'Mac : hors de Documents');

// --- Processus
const ps = P.parsePs('  12 /sbin/launchd\n 345 /Users/a b/Applications/Ednid Factory/foo/Foo Bar.app/Contents/MacOS/Foo Bar\n 346 /Users/a b/Applications/Ednid Factory/foo/Foo Bar.app/Contents/Frameworks/Foo Bar Helper.app/Contents/MacOS/Foo Bar Helper\n 9 -zsh\n 400 /Users/a b/Applications/Ednid Factory/foo2/X.app/Contents/MacOS/X\n');
ok(ps.length === 4 && ps[1].path.endsWith('MacOS/Foo Bar'), 'liste des processus lue (espaces compris)');
const under = P.processesUnder(ps, '/Users/a b/Applications/Ednid Factory/foo');
ok(under.length === 2 && under.every((p) => p.name === 'Foo Bar') && !under[0].helper && under[1].helper, 'processus d\'un logiciel : nom du .app, « Helper » reconnus, dossier voisin ignoré');

// --- Divers
ok(P.isBundle('/x/Foo.app') && !P.isBundle('/x/Foo.exe') && !P.isBundle('C:\\x\\Foo.exe'), '.app reconnu');
ok(P.plistValue('<key>CFBundleIconFile</key>\n\t<string>a &amp; b.icns</string>', 'CFBundleIconFile') === 'a & b.icns', 'Info.plist lu');
ok(P.teamFromCodesign('Signature=adhoc\nTeamIdentifier=not set\n') === null && P.teamFromCodesign('x\nTeamIdentifier=ABCDE12345\n') === 'ABCDE12345', 'signature locale distinguée d\'un compte Apple');
ok(P.versionFromYml('version: 1.13.0\r\nfiles:\r\n') === '1.13.0' && P.versionFromYml('Not Found') === null, 'latest-mac.yml lu');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'efmac-'));
fs.writeFileSync(path.join(tmp, 'Jeu.exe'), 'MZ\0\0');
ok(/programme Windows/.test(P.explainMacFailure(path.join(tmp, 'Jeu.exe'), new Error('EACCES'))), 'jeu Windows : message clair');
ok(/Ouvrir quand même/.test(P.explainMacFailure(tmp, new Error('x'))) && /a disparu/.test(P.explainMacFailure(path.join(tmp, 'non.app'))), 'refus de macOS et logiciel absent expliqués');
const pkg = require('../package.json').build;
ok(P.launcherDmg('R', '1.2.3', 'arm64').endsWith(pkg.mac.artifactName.replace(/\$\{version\}/g, '1.2.3').replace('${arch}', 'arm64').replace('${ext}', 'dmg')), 'lien du .dmg = nom du fichier construit');
ok(pkg.files.includes('plateforme.js'), 'plateforme.js embarqué dans le launcher');

if (process.platform !== 'darwin') {
  console.log('\n(Pas sur un Mac : installation et lancement d\'un vrai .app non testés ici.)');
} else realMac().catch((e) => { console.log('✗ ' + e.stack); process.exit(1); });

// ---------------------------------------------------------------------------
// Sur un vrai Mac : petit programme C dans un .app, avec un lien symbolique comme ceux d'Electron
// ---------------------------------------------------------------------------
async function realMac() {
  const ROOT = fs.realpathSync(tmp);
  const handlers = {}, sent = [];
  const Module = require('module');
  const electron = {
    app: { getPath: (k) => path.join(ROOT, k), whenReady: () => Promise.resolve(), isPackaged: false, getVersion: () => '1.2.0', on() {}, requestSingleInstanceLock: () => true, setAsDefaultProtocolClient() {}, quit() {}, exit() {}, getFileIcon: async () => ({ isEmpty: () => true }) },
    ipcMain: { handle: (n, f) => (handlers[n] = f), on() {} },
    BrowserWindow: class { constructor() { this.webContents = { send: (c, p) => sent.push([c, p]) }; } loadFile() {} on() {} isDestroyed() { return false; } },
    Notification: class { static isSupported() { return false; } },
    dialog: {}, shell: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  };
  const orig = Module._load;
  Module._load = function (req, ...a) { return req === 'electron' ? electron : orig.call(this, req, ...a); };

  const trace = path.join(ROOT, 'trace.txt');
  function build(version) {
    const d = path.join(ROOT, 'src-' + version);
    const app = path.join(d, 'Foo.app');
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(app, 'Contents', 'Resources', 'A'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents', 'Resources', 'A', 'v.txt'), version);
    fs.symlinkSync('A', path.join(app, 'Contents', 'Resources', 'Current'));
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Foo</string><key>CFBundleIdentifier</key><string>com.ednidfactory.essai</string>
<key>CFBundleName</key><string>Foo</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>${version}</string><key>LSUIElement</key><true/></dict></plist>`);
    const c = path.join(d, 'foo.c');
    fs.writeFileSync(c, `#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(int n, char **v) { FILE *f = fopen("${trace}", "w"); const char *id = getenv("EDNID_GAME_ID"), *ad = getenv("APPDATA");
fprintf(f, "%s|%s|%s", id ? id : "", ad ? ad : "", n > 1 ? v[n - 1] : ""); fclose(f); sleep(30); return 0; }`);
    execFileSync('cc', [c, '-o', path.join(app, 'Contents', 'MacOS', 'Foo')]);
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'ignore' });
    const zip = path.join(ROOT, `foo-${version}.zip`);
    execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip]);
    return { name: path.basename(zip), sha: crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex') };
  }
  const z = { '1.0.0': build('1.0.0'), '2.0.0': build('2.0.0') };
  const srv = http.createServer((q, r) => { const f = path.join(ROOT, path.basename(q.url)); if (!fs.existsSync(f)) { r.statusCode = 404; return r.end(); } r.end(fs.readFileSync(f)); });
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}/`;
  process.env.EDNID_CATALOG_URL = base + 'aucun.json';
  require('../main.js');
  await sleep(500);
  const get = () => handlers['get-state']();
  const info = (v) => ({ id: 'foo', name: 'Foo', version: v, download: base + z[v].name, sha256: z[v].sha, executable: 'Foo.app', kind: 'software' });
  const signed = (p) => { try { execFileSync('codesign', ['--verify', '--deep', '--strict', p], { stdio: 'pipe' }); return true; } catch { return false; } };

  let r = await handlers.install(null, info('1.0.0'));
  let s = await get();
  const dir = s.installDir + '/foo', app = dir + '/Foo.app';
  ok(r.ok && fs.lstatSync(app + '/Contents/Resources/Current').isSymbolicLink() && signed(app), 'installé, liens et signature intacts ' + (r.error || ''));

  r = await handlers.launch(null, 'foo', { join: 'abc' });
  ok(r.ok, 'lancé ' + (r.error || ''));
  await until(() => fs.existsSync(trace) && fs.readFileSync(trace, 'utf8').includes('|'));
  const [id, appData, arg] = (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '').split('|');
  ok(id === 'foo' && appData === path.join(ROOT, 'appData'), `variables d'environnement reçues par le logiciel (${id} ; ${appData})`);
  ok(arg === '--ednid-join=abc', `option de lancement reçue (${arg})`);
  await until(async () => (await get()).running.includes('foo'));
  await sleep(5000); // passage du suivi des processus
  ok((await get()).running.includes('foo'), 'vu comme ouvert');

  r = await handlers.install(null, info('2.0.0'));
  ok(r.code === 'RUNNING' && r.names[0] === 'Foo', 'mise à jour refusée tant qu\'il est ouvert : ' + JSON.stringify(r));
  r = await handlers.install(null, { ...info('2.0.0'), closeRunning: true });
  s = await get();
  ok(r.ok && s.installed.foo.version === '2.0.0' && s.installed.foo.previous.version === '1.0.0' && fs.readFileSync(app + '/Contents/Resources/Current/v.txt', 'utf8') === '2.0.0', 'fermé puis mis à jour ' + (r.error || ''));
  ok(await until(async () => !(await get()).running.includes('foo'), 30000), 'fermeture détectée');

  r = await handlers.repair(null, info('2.0.0'), {});
  ok(r.ok && r.intact, 'vérification : intact ' + JSON.stringify(r));
  fs.rmSync(app + '/Contents/Resources/Current');
  r = await handlers.repair(null, info('2.0.0'), {});
  ok(r.ok && r.repaired === 1 && signed(app), 'lien manquant détecté, logiciel réinstallé ' + JSON.stringify(r));

  r = await handlers.rollback(null, 'foo', {});
  ok(r.ok && signed(app) && fs.readFileSync(app + '/Contents/Resources/A/v.txt', 'utf8') === '1.0.0', 'retour à la version précédente');
  r = await handlers.uninstall(null, 'foo', {});
  ok(r.ok && !fs.existsSync(app), 'désinstallé');
  srv.close();
  process.exit();
}
