// Prépare l'interface de la version Android : node scripts/android-web.js [dossier de sortie]
// Copie src/ (la même interface que sur PC) dans les fichiers de l'application Android, et y ajoute
// le pont vers Android (android/web/pont.js) et la mise en page du téléphone (mobile.css, mobile.js).
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'www'));
const copy = (from, to = from) => {
  fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true });
  fs.cpSync(path.join(ROOT, from), path.join(out, to), { recursive: true });
};

if (!fs.existsSync(path.join(ROOT, 'src', 'vendor', 'supabase.js'))) {
  console.error('src/vendor/supabase.js absent : lance « npm install » d\'abord.');
  process.exit(1);
}
fs.rmSync(out, { recursive: true, force: true });
for (const f of ['src', 'sdk/ednid-whatsnew.js', 'build/icon.png', 'catalog.json', 'news.json', 'challenges.json']) copy(f);
for (const f of ['pont.js', 'mobile.js', 'mobile.css']) copy(`android/web/${f}`, `src/${f}`);
// Atelier et mode développeur : gestion de programmes Windows, seulement sur PC
for (const f of ['atelier.js', 'developpeur.js']) fs.rmSync(path.join(out, 'src', f));

let html = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
function replace(from, to) {
  if (html.split(from).length !== 2) throw new Error(`src/index.html a changé : « ${from} » introuvable. Adapte scripts/android-web.js.`);
  html = html.replace(from, () => to);
}
replace("connect-src 'self'", "connect-src 'self' https://raw.githubusercontent.com");
replace('<meta charset="UTF-8" />', '<meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <meta name="ednid-jeton" content="__JETON__" />');
replace('<link rel="stylesheet" href="styles.css" />', '<link rel="stylesheet" href="styles.css" />\n  <link rel="stylesheet" href="mobile.css" />');
replace('<script src="version.js"></script>', '<script src="version.js"></script>\n  <script src="pont.js"></script>');
replace('  <script src="atelier.js"></script>\n', '');
replace('  <script src="developpeur.js"></script>\n', '');
replace('<script src="renderer.js"></script>', '<script src="renderer.js"></script>\n  <script src="mobile.js"></script>');
fs.writeFileSync(path.join(out, 'src', 'index.html'), html);
console.log('Interface Android prête dans', out);
