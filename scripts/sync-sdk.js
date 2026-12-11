// sync-sdk.js : recopie les fichiers de sdk/ dans les logiciels, selon sdk/copies.json.
//
//   npm run sdk            recopie ce qui a changé
//   npm run sdk -- --check montre seulement ce qui n'est plus à jour (ne touche à rien)
//   npm run sdk -- --force écrase aussi les copies modifiées à la main
//
// sdk/ est la source unique. Pour ne jamais perdre un correctif fait par erreur dans une copie,
// sdk/copies-etat.json garde l'empreinte de chaque copie écrite : si une copie a été modifiée
// depuis, elle n'est pas écrasée. Reporte alors le correctif dans sdk/, puis relance avec --force.
// Les fichiers sont écrits en UTF-8 avec des fins de ligne CRLF ; les fins de ligne sont ignorées
// dans les comparaisons. Les dépôts absents de ce PC sont sautés.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SDK = path.join(__dirname, '..', 'sdk');
const ROOT = path.join(__dirname, '..', '..'); // Documents\GitHub
const STATE = path.join(SDK, 'copies-etat.json');
const check = process.argv.includes('--check');
const force = process.argv.includes('--force');

const norm = (t) => t.replace(/^﻿/, '').replace(/\r\n/g, '\n');
const crlf = (t) => norm(t).replace(/\n/g, '\r\n');
const hash = (t) => crypto.createHash('sha256').update(norm(t)).digest('hex').slice(0, 16);
const readJson = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);

const targets = readJson(path.join(SDK, 'copies.json'), {});
const state = readJson(STATE, {});
const counts = { ajour: 0, ecrit: 0, aecrire: 0, protege: 0, absent: 0 };

for (const [file, dests] of Object.entries(targets)) {
  if (file.startsWith('_')) continue;
  const src = fs.readFileSync(path.join(SDK, file), 'utf8');
  const srcHash = hash(src);
  for (const rel of dests) {
    const repo = rel.split('/')[0];
    const dest = path.join(ROOT, ...rel.split('/'));
    if (!fs.existsSync(path.join(ROOT, repo))) {
      counts.absent++;
      console.log(`  -   ${rel}  (dépôt absent, sauté)`);
      continue;
    }
    const cur = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    const curHash = cur === null ? null : hash(cur);
    if (curHash === srcHash) {
      counts.ajour++;
      state[rel] = srcHash;
      continue;
    }
    // Copie modifiée à la main depuis la dernière synchro (ou jamais synchronisée) : on protège.
    const touched = cur !== null && state[rel] !== curHash;
    if (touched && !force) {
      counts.protege++;
      console.log(`  !   ${rel}  modifiée dans le logiciel : reporte le correctif dans sdk/${file}, puis relance avec --force`);
      continue;
    }
    if (check) {
      counts.aecrire++;
      console.log(`  ~   ${rel}  pas à jour`);
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, crlf(src));
    state[rel] = srcHash;
    counts.ecrit++;
    console.log(`  ok  ${rel}`);
  }
}

if (!check) fs.writeFileSync(STATE, crlf(JSON.stringify(state, null, 2) + '\n'));
console.log(
  `\n${counts.ajour} à jour, ${check ? counts.aecrire + ' à recopier' : counts.ecrit + ' recopiées'}` +
    `, ${counts.protege} protégées, ${counts.absent} dépôts absents.`
);
if (counts.protege) process.exitCode = 1;
