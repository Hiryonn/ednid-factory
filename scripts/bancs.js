// Lance tous les bancs d'essai, l'un après l'autre : node scripts/bancs.js [nom …]
// (Linux ou Mac, nécessite zip et unzip ; seul « mac » tourne aussi sous Windows)
// Un banc bloqué est arrêté après 4 minutes. Sur GitHub Actions, la sortie des bancs ratés
// est reprise en annotation, lisible sur la page du run.
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const LIMIT = 4 * 60000;
const names = process.argv.slice(2).length ? process.argv.slice(2) : ['mac', 'launcher', 'bibliotheque', 'mises-a-jour', 'partage', 'relier'];

function run(name) {
  return new Promise((resolve) => {
    const t = Date.now();
    let out = '';
    let late = false;
    let ended = false;
    // Un rejet non géré arrête le banc au lieu de le laisser attendre
    const p = spawn(process.execPath, ['--unhandled-rejections=strict', path.join(__dirname, `test-${name}.js`)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const add = (d) => {
      out += d;
      process.stdout.write(d);
    };
    p.stdout.on('data', add);
    p.stderr.on('data', add);
    const timer = setTimeout(() => {
      late = true;
      p.kill('SIGKILL');
    }, LIMIT);
    const end = (code) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      resolve({ name, ok: code === 0 && !late, late, out, seconds: Math.round((Date.now() - t) / 1000) });
    };
    p.on('error', () => end(1));
    // « exit » et non « close » : un logiciel lancé par le banc peut garder la sortie ouverte
    p.on('exit', (code) => setTimeout(() => end(code), 200));
  });
}

(async () => {
  let failed = 0;
  for (const n of names) {
    console.log(`\n=== test-${n}`);
    const r = await run(n);
    console.log(`=== test-${n} : ${r.ok ? 'réussi' : r.late ? 'bloqué' : 'raté'} (${r.seconds} s)`);
    if (r.ok) continue;
    failed++;
    if (process.env.GITHUB_ACTIONS) {
      const lines = r.out.trim().split('\n');
      const text = [`test-${n} ${r.late ? 'bloqué' : 'raté'} (${r.seconds} s)`, ...lines.filter((l) => l.startsWith('✗')), '--- fin de la sortie', ...lines.slice(-25)].join('\n');
      console.log(`::error title=test-${n}::${text.replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A')}`);
    }
  }
  process.exit(failed ? 1 : 0);
})();
