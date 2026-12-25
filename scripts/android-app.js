// Construit la version Android d'un logiciel Ednid :
//   node scripts/android-app.js <dossier du logiciel> [--sans-apk]
// Le code du logiciel n'est pas modifié : main.js et preload.js tournent dans une WebView grâce à
// android/coque (remplaçants d'electron, fs, http…). Le logiciel fournit un dossier android/ :
//   config.json  { "package", "nom", "fond" (couleur derrière l'icône), "barre" (élément qui donne sa
//                couleur aux barres du téléphone), "fichiers" (en plus de ceux de package.json),
//                "sans" (à ne pas embarquer), "remplace" { "module": "fichier de android/" },
//                "permissions" [], "paysage", "http" (serveurs sans https), "adresses" ["media"] (protocol.handle),
//                "programme" { "jar", "classe" } (programme Java lancé par natif('programme'), voir Programme.java),
//                "avant" (script node à lancer d'abord),
//                "service" ("lecture" ou "appel" : continue écran éteint), "ouvriers" [fichiers worker_threads],
//                "page" (si ce n'est pas renderer/index.html), "copies" { "dossier": "nom servi" },
//                "local" [adresses auxquelles répond le serveur http du logiciel], "textes" { "à remplacer": "par" }
//   mobile.css, mobile.js  mise en page du téléphone (facultatifs)
// Signature : variables EDNID_CLE et EDNID_CLE_MOT_DE_PASSE, comme le launcher (android/app/build.gradle).
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const COQUE = path.join(__dirname, '..', 'android', 'coque');
const { build } = require(path.join(COQUE, 'node_modules', 'esbuild'));
const APP = path.resolve(process.argv[2] || '.');
const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
const conf = JSON.parse(fs.readFileSync(path.join(APP, 'android', 'config.json'), 'utf8'));
const OUT = path.join(APP, 'android', 'build');
const WWW = path.join(OUT, 'assets', 'www');
const shim = (f) => path.join(COQUE, 'node', f);

if (!/^com\.ednidfactory\.[a-z][a-z0-9_]*$/.test(conf.package)) throw new Error('config.json : « package » doit être com.ednidfactory.<nom>');

if (conf.avant && spawnSync(process.execPath, [path.join(APP, conf.avant)], { stdio: 'inherit' }).status !== 0) throw new Error(`${conf.avant} a échoué`);

// --- Fichiers du logiciel -----------------------------------------------------
fs.rmSync(path.join(OUT, 'assets'), { recursive: true, force: true });
fs.rmSync(path.join(OUT, 'res'), { recursive: true, force: true });
const skip = new Set(['main.js', 'preload.js', ...(conf.sans || [])]);
const wanted = [...pkg.build.files, ...(conf.fichiers || [])].filter((f) => typeof f === 'string' && !f.startsWith('!') && !f.startsWith('node_modules')).map((f) => f.replace(/\/\*\*(\/\*(\.\w+)?)?$/, ''));
for (const f of new Set(wanted)) {
  const from = path.join(APP, f);
  if (skip.has(f) || !fs.existsSync(from)) continue;
  fs.cpSync(from, path.join(WWW, f), { recursive: true, filter: (s) => !skip.has(path.relative(APP, s).split(path.sep).join('/')) });
}

// Page rangée ailleurs que dans renderer/, et dossiers servis sous un autre nom (PokeBank)
for (const [from, to] of Object.entries(conf.copies || {})) fs.cpSync(path.join(APP, from), path.join(WWW, to), { recursive: true });
if (conf.page) {
  fs.mkdirSync(path.join(WWW, 'renderer'), { recursive: true });
  fs.copyFileSync(path.join(APP, conf.page), path.join(WWW, 'renderer', 'index.html'));
}

// --- Code du processus principal ------------------------------------------------
const nodeModules = { 'ednid-natif': 'natif.js', electron: 'electron.js', fs: 'fs.js', os: 'os.js', crypto: 'crypto.js', http: 'http.js', stream: 'stream.js', 'stream/promises': 'stream-promises.js', zlib: 'zlib.js', dns: 'dns.js', net: 'net.js', child_process: 'child_process.js', worker_threads: 'worker_threads.js' };
const alias = Object.fromEntries(Object.entries(conf.remplace || {}).map(([m, f]) => [m, path.join(APP, 'android', f)]));
const makePlugin = (modules) => ({
  name: 'ednid',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => {
      const name = a.path.replace(/^node:/, '');
      if (alias[name]) return { path: alias[name] };
      if (modules[name]) return { path: shim(modules[name]) };
      if (name === 'fflate') return { path: require.resolve('fflate/browser', { paths: [COQUE] }) };
      if (/(^|\/)ednid-crash(\.js)?$/.test(name)) return { path: shim('ednid-crash.js') };
      if (name === 'fs/promises') return { path: 'fs-promises', namespace: 'ednid' };
      if (['path', 'buffer', 'events'].includes(name)) return { path: require.resolve(name === 'path' ? 'path-browserify' : name + '/', { paths: [COQUE] }) };
      return undefined;
    });
    b.onLoad({ filter: /^fs-promises$/, namespace: 'ednid' }, () => ({ contents: "module.exports = require('fs').promises;", resolveDir: COQUE }));
    b.onLoad({ filter: /\.js$/ }, (a) => {
      if (!a.path.startsWith(APP + path.sep) || a.path.includes(`${path.sep}node_modules${path.sep}`)) return undefined;
      const rel = '/app/' + path.relative(APP, a.path).split(path.sep).join('/');
      const src = fs.readFileSync(a.path, 'utf8').replace(/^\uFEFF/, '').replace(/^#!.*/, '');
      return { contents: `var __filename = ${JSON.stringify(rel)}, __dirname = ${JSON.stringify(path.posix.dirname(rel))}; ${src}`, loader: 'js' };
    });
    // Gros fichiers JSON : lus à l'ouverture (bien plus rapide que compilés avec le code)
    b.onLoad({ filter: /\.json$/ }, (a) => {
      const rel = path.relative(APP, a.path).split(path.sep).join('/');
      if (rel.startsWith('..') || fs.statSync(a.path).size < 50000 || !fs.existsSync(path.join(WWW, rel))) return undefined;
      return { contents: `module.exports = JSON.parse(require('fs').readFileSync(${JSON.stringify('/app/' + rel)}, 'utf8'));`, loader: 'js', resolveDir: COQUE };
    });
  },
});
// media://… devient une adresse de l'application (Medias.java)
const addresses = (text) => (conf.adresses || []).reduce((t, n) => t.replaceAll(`${n}://`, `/__p/${n}/`), text);

async function main() {
  await build({
    stdin: {
      contents: `require('./web/commun.js'); require(${JSON.stringify(path.join(APP, 'preload.js'))}); require(${JSON.stringify(path.join(APP, 'main.js'))});`,
      resolveDir: COQUE,
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome100',
    outfile: path.join(WWW, 'renderer', 'coque.js'),
    inject: [shim('globales.js')],
    define: { global: 'globalThis' },
    legalComments: 'none',
    minifySyntax: true,
    plugins: [makePlugin(nodeModules)],
    logLevel: 'warning',
  });

  for (const f of conf.ouvriers || []) {
    await build({
      entryPoints: [path.join(APP, f)],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'chrome100',
      outfile: path.join(WWW, f.replace(/\.js$/, '.ouvrier.js')),
      inject: [shim('tampon.js')],
      define: { global: 'globalThis' },
      plugins: [makePlugin({ ...nodeModules, fs: 'ouvrier.js', worker_threads: 'ouvrier.js' })],
      logLevel: 'warning',
    });
  }

  // --- Page ----------------------------------------------------------------------
  const page = path.join(WWW, 'renderer', 'index.html');
  let html = fs.readFileSync(page, 'utf8').replace(/\r\n/g, '\n');
  const replace = (from, to) => {
    if (!from.test(html)) throw new Error(`renderer/index.html : ${from} introuvable. Adapte scripts/android-app.js.`);
    html = html.replace(from, to);
  };
  const extra = (f) => fs.existsSync(path.join(APP, 'android', f));
  fs.copyFileSync(path.join(COQUE, 'web', 'commun.css'), path.join(WWW, 'renderer', 'coque.css'));
  for (const f of ['mobile.css', 'mobile.js']) if (extra(f)) fs.copyFileSync(path.join(APP, 'android', f), path.join(WWW, 'renderer', f));
  html = html.replace(/<meta name="viewport"[^>]*>/, '');
  replace(/<meta charset="[^"]*"\s*\/?>/i, (m) => `${m}
  <meta name="viewport" content="width=device-width, initial-scale=1${conf.zoom === false ? ', user-scalable=no' : ''}">
  <meta name="ednid-jeton" content="__JETON__">
  <script src="fichiers.js"></script>`);
  html = html.replace(/ (img-src|media-src) /g, " $1 'self' ");
  // Le logiciel lit ses propres fichiers par des requêtes à lui-même
  if (/connect-src /.test(html)) html = html.replace(/connect-src /, "connect-src 'self' ");
  replace(/<\/head>/i, `  <link rel="stylesheet" href="coque.css">\n${extra('mobile.css') ? '  <link rel="stylesheet" href="mobile.css">\n' : ''}</head>`);
  replace(/<body([^>]*)>/i, (m) => `${m}\n  <script src="coque.js"></script>`);
  if (extra('mobile.js')) replace(/<\/body>/i, '  <script src="mobile.js"></script>\n</body>');
  fs.writeFileSync(page, html);

  // « sur ce PC » n'a pas de sens ici
  const PHONE = [[/\bce PC\b/g, 'ce téléphone'], [/\bun autre PC\b/g, 'un autre appareil'], [/\b([Tt])on PC\b/g, '$1on téléphone'], [/\btes PC\b/g, 'tes appareils'], [/\ble PC\b/g, 'le téléphone'], [/\bdu PC\b/g, 'du téléphone']];
  const files = {};
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      if (/renderer.*\.(js|html)$/.test(p) && !/[\\/]vendor[\\/]/.test(p)) {
        const text = fs.readFileSync(p, 'utf8');
        const own = (t) => Object.entries(conf.textes || {}).reduce((x, [a, b]) => x.replaceAll(a, b), t);
        const phone = addresses(own(PHONE.reduce((t, [a, b]) => t.replace(a, b), text)));
        if (phone !== text) fs.writeFileSync(p, phone);
      }
      files[path.relative(WWW, p).split(path.sep).join('/')] = fs.statSync(p).size;
    }
  })(WWW);
  fs.writeFileSync(path.join(WWW, 'renderer', 'fichiers.js'), `window.__ednidFichiers = ${JSON.stringify(files)};\nwindow.__ednidConfig = ${JSON.stringify({ barre: conf.barre || '', service: conf.service || '', local: conf.local || [] })};\n`);

  // --- Icône ------------------------------------------------------------------------
  const res = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(OUT, 'res', f)), { recursive: true });
    fs.writeFileSync(path.join(OUT, 'res', f), text);
  };
  res('values/couleurs.xml', `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="icone_fond">${conf.fond}</color>\n</resources>\n`);
  fs.mkdirSync(path.join(OUT, 'res', 'drawable-nodpi'), { recursive: true });
  fs.copyFileSync(path.join(APP, conf.icone || 'build/icon.png'), path.join(OUT, 'res', 'drawable-nodpi', 'icone.png'));

  const nom = conf.nom || pkg.productName;
  fs.writeFileSync(path.join(OUT, 'app.json'), JSON.stringify({ package: conf.package, nom, version: pkg.version, fond: conf.fond, permissions: conf.permissions || [], paysage: !!conf.paysage, http: !!conf.http, service: conf.service || '', programme: conf.programme && { ...conf.programme, jar: path.join(APP, conf.programme.jar) } }, null, 2));
  console.log(`${nom} ${pkg.version} : fichiers Android prêts (${(Object.values(files).reduce((a, b) => a + b, 0) / 1e6).toFixed(1)} Mo)`);
  if (process.argv.includes('--sans-apk')) return;

  // --- APK ----------------------------------------------------------------------------
  const extraArgs = process.env.EDNID_GRADLE_ARGS ? process.env.EDNID_GRADLE_ARGS.split(' ') : [];
  const r = spawnSync('gradle', ['-q', ...extraArgs, `-Pednid=${OUT}`, 'assembleRelease'], {
    cwd: COQUE, stdio: 'inherit', shell: process.platform === 'win32',
    env: process.platform === 'linux' ? { ...process.env, LC_ALL: 'C.UTF-8' } : process.env, // noms de fichiers avec accents
  });
  if (r.status !== 0) process.exit(r.status || 1);
  const signed = path.join(OUT, 'gradle', 'app', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!fs.existsSync(signed)) throw new Error('APK non signé : renseigne EDNID_CLE et EDNID_CLE_MOT_DE_PASSE.');
  const apk = path.join(OUT, `${nom.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9]+/g, '-')}-${pkg.version}.apk`);
  fs.copyFileSync(signed, apk);
  console.log(apk, (fs.statSync(apk).size / 1e6).toFixed(1) + ' Mo');
}
main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
