// Copie la version navigateur de supabase-js dans src/vendor après "npm install"
// (même méthode qu'Ednid Chat).
const fs = require('fs');
const path = require('path');

const pkgDir = path.dirname(require.resolve('@supabase/supabase-js/package.json'));
const candidates = ['dist/umd/supabase.js', 'dist/umd/supabase.min.js'].map((p) => path.join(pkgDir, p));
const src = candidates.find((p) => fs.existsSync(p));
if (!src) {
  console.error('supabase-js : fichier navigateur introuvable dans', pkgDir);
  process.exit(1);
}
const outDir = path.join(__dirname, '..', 'src', 'vendor');
fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(src, path.join(outDir, 'supabase.js'));
console.log('supabase-js copié dans src/vendor/supabase.js');
