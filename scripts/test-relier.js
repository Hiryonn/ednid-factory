// Banc d'essai : node scripts/test-relier.js (Linux/macOS, nécessite zip)
// Logiciels reliés au launcher : clé du compte, apparence, « Reprendre », compteurs.
const Module = require('module');
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os'), crypto = require('crypto');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'efrel-'));
process.env.APPDATA = path.join(ROOT, 'appdata');
const handlers = {}; const sent = [];
const electron = {
  app: { getPath: (k) => path.join(ROOT, k), whenReady: () => Promise.resolve(), isPackaged: false, getVersion: () => '1.6.0', on() {}, requestSingleInstanceLock: () => true, setAppUserModelId() {}, setAsDefaultProtocolClient() {}, quit() {}, exit() {} },
  ipcMain: { handle: (n, f) => (handlers[n] = f), on() {} },
  BrowserWindow: class { constructor() { this.webContents = { send: (c, p) => sent.push([c, p]) }; } loadFile() {} on() {} isDestroyed() { return false; } },
  Notification: class { static isSupported() { return false; } },
  dialog: {}, shell: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
};
const orig = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return electron; return orig.call(this, req, ...a); };
const { execSync } = require('child_process');
// Le faux logiciel écrit son environnement et ses arguments
const script = '#!/bin/sh\nenv > "$(dirname "$0")/env.txt"\necho "$@" > "$(dirname "$0")/args.txt"\nsleep 1\n';
function mkzip(name, files) {
  const d = path.join(ROOT, 'src-' + name); fs.mkdirSync(d, { recursive: true });
  for (const [f, c] of Object.entries(files)) { const p = path.join(d, f); fs.writeFileSync(p, c); fs.chmodSync(p, 0o755); }
  const z = path.join(ROOT, name + '.zip'); execSync(`cd "${d}" && zip -qr "${z}" .`);
  return { file: z, sha: crypto.createHash('sha256').update(fs.readFileSync(z)).digest('hex') };
}
const pkg = mkzip('app', { 'App.exe': script });
const srv = http.createServer((q, r) => { const f = path.join(ROOT, path.basename(q.url)); if (!fs.existsSync(f)) { r.statusCode = 404; return r.end(); } r.end(fs.readFileSync(f)); });
const ok = (c, m) => { if (!c) { console.log('✗ ' + m); process.exitCode = 1; } else console.log('✓ ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function call(port, method, route, body, headers = {}) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const q = http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let o = ''; res.on('data', (c) => (o += c)); res.on('end', () => resolve({ code: res.statusCode, body: JSON.parse(o || '{}') }));
    });
    q.end(data || undefined);
  });
}
const envOf = (dir) => Object.fromEntries(fs.readFileSync(path.join(dir, 'env.txt'), 'utf8').split('\n').filter((l) => l.startsWith('EDNID_')).map((l) => l.split(/=(.*)/s).slice(0, 2)));

srv.listen(0, async () => {
  const base = `http://127.0.0.1:${srv.address().port}/`;
  require(path.join(__dirname, '..', 'main.js'));
  await sleep(400);
  const info = (id) => ({ id, name: id, download: base + 'app.zip', executable: 'App.exe', version: '1.0.0', kind: 'software', sha256: pkg.sha });
  for (const id of ['ednid-music', 'game-x']) ok((await handlers.install(null, info(id))).ok, 'installation ' + id);
  const s = await handlers['get-state']();
  const port = JSON.parse(fs.readFileSync(path.join(ROOT, 'userData', 'presence.json'), 'utf8')).port;

  // Apparence transmise au lancement, clé seulement pour un logiciel officiel
  await handlers['set-appearance'](null, { theme: 'light', accent: '#22c55e' });
  await handlers.launch(null, 'ednid-music'); await handlers.launch(null, 'game-x'); await sleep(600);
  const eMusic = envOf(path.join(s.installDir, 'ednid-music'));
  const eGame = envOf(path.join(s.installDir, 'game-x'));
  ok(eMusic.EDNID_THEME === 'light' && eMusic.EDNID_ACCENT === '#22c55e', 'thème et accent passés au logiciel');
  ok(/^[0-9a-f]{48}$/.test(eMusic.EDNID_LAUNCHER_KEY || ''), 'clé du compte donnée au logiciel officiel');
  ok(!eGame.EDNID_LAUNCHER_KEY, 'pas de clé pour un jeu');
  ok(String(eMusic.EDNID_API_PORT) === String(port), 'port de l\'API transmis');

  // Compte : refusé sans clé, donné avec
  await handlers['cloud-session'](null, { url: 'https://x.supabase.co', anonKey: 'anon', token: 'aaa.' + Buffer.from(JSON.stringify({ exp: 2000000000 })).toString('base64url') + '.sig', userId: '11111111-1111-1111-1111-111111111111' });
  await handlers['account-profile'](null, { id: '11111111-1111-1111-1111-111111111111', username: 'hiryonn', displayName: 'Hiryonn', avatarUrl: 'javascript:alert(1)' });
  let r = await call(port, 'GET', '/v1/account');
  ok(r.code === 401, 'compte refusé sans clé');
  r = await call(port, 'GET', '/v1/account', null, { 'X-Ednid-Key': eMusic.EDNID_LAUNCHER_KEY });
  ok(r.code === 200 && r.body.signedIn && r.body.user.displayName === 'Hiryonn' && r.body.supabase.expiresAt === 2000000000000, 'compte donné avec la clé');
  ok(r.body.user.avatarUrl === null, 'avatar non https ignoré');
  r = await call(port, 'GET', '/v1/account', null, { Origin: 'https://evil.example', 'X-Ednid-Key': eMusic.EDNID_LAUNCHER_KEY });
  ok(r.code === 403, 'refus depuis une page web');
  r = await call(port, 'GET', '/v1/preferences');
  ok(r.body.theme === 'light' && r.body.accent === '#22c55e', 'préférences lues');

  // Reprendre
  r = await call(port, 'POST', '/v1/resume', { app: 'ednid-music', title: 'Ma playlist', subtitle: 'Playlist', resume: 'playlist:42' });
  ok(r.body.ok, 'élément « Reprendre » reçu');
  let st = await handlers['get-state']();
  ok(st.resume['ednid-music'] && st.resume['ednid-music'].title === 'Ma playlist', 'élément gardé');
  await sleep(1300);
  r = await handlers['resume-open'](null, 'ednid-music'); await sleep(600);
  ok(r.ok && fs.readFileSync(path.join(s.installDir, 'ednid-music', 'args.txt'), 'utf8').trim() === '--ednid-resume=playlist:42', 'reprise : logiciel lancé avec --ednid-resume');
  await handlers['resume-remove'](null, 'ednid-music');
  st = await handlers['get-state']();
  ok(!st.resume['ednid-music'], 'élément retiré');

  // Compteurs
  await call(port, 'POST', '/v1/stat', { app: 'ednid-music', key: 'music_seconds', add: 30 });
  r = await call(port, 'POST', '/v1/stat', { app: 'ednid-music', key: 'music_seconds', add: 15.5 });
  ok(r.body.value === 45.5, 'compteur additionné : ' + r.body.value);
  r = await call(port, 'POST', '/v1/stat', { app: 'inconnu', key: 'music_seconds', add: 1 });
  ok(r.code === 404, 'logiciel inconnu refusé');
  st = await handlers['get-state']();
  ok(st.appStats['ednid-music'].music_seconds === 45.5, 'compteur dans l\'état');

  srv.close();
  process.exit(process.exitCode || 0);
});
