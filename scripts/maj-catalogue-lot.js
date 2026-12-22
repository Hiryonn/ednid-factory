#!/usr/bin/env node
// Met plusieurs logiciels à jour dans le catalogue en un seul envoi, une fois leurs zips Windows et Mac publiés.
//   node scripts/maj-catalogue-lot.js "Texte des nouveautés" ednid-notes@v1.1.0 anirate@v1.5.0 …
// Les versions sont envoyées avant par publier-logiciel.js --sans-catalogue.
// Un logiciel sans version Mac est laissé de côté. Catalogue vérifié avant l'envoi.
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');
const { updateEntry, addNews } = require('./catalogue-lib');

const EF = path.join(__dirname, '..');
const CATALOG = path.join(EF, 'catalog.json');
const NEWS = path.join(EF, 'news.json');
const GIT = process.env.GIT || 'git';
const git = (...a) => {
  const r = spawnSync(GIT, ['-C', EF, ...a], { encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error(`git ${a[0]} : ${r.error ? r.error.message : r.stderr}`);
  return r.stdout.trim();
};

async function main() {
  const [text, ...items] = process.argv.slice(2);
  if (!text || !items.length || items.some((i) => !/^[a-z0-9-]+@v\d+\.\d+\.\d+$/.test(i))) throw new Error('Usage : node scripts/maj-catalogue-lot.js "texte" <id>@v1.2.3 …');
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') throw new Error('ednid-factory doit être sur main.');
  if (git('status', '--porcelain', '--', 'catalog.json', 'news.json')) throw new Error('catalog.json ou news.json a des modifications non envoyées.');
  git('pull', '--ff-only', '--quiet', 'origin', 'main');
  const names = [];
  try {
    for (const item of items) {
      const [id, tag] = item.split('@');
      const fs = require('fs');
      const before = fs.readFileSync(CATALOG, 'utf8');
      const { entry } = await updateEntry(CATALOG, id, tag, text, {});
      const v = tag.slice(1);
      if (!entry.mac || entry.mac.version !== v || !entry.mac.arm64 || !entry.mac.x64) {
        fs.writeFileSync(CATALOG, before);
        console.log(`✗ ${entry.name} ${v} : version Mac absente, laissé de côté`);
        continue;
      }
      addNews(NEWS, { type: 'update', app: id, version: v, title: `${entry.name} ${v}`, text, date: entry.date });
      names.push(`${entry.name} ${v}`);
      console.log(`✓ ${entry.name} ${v}`);
    }
    if (!names.length) return;
    const check = spawnSync(process.execPath, [path.join(__dirname, 'verifier-catalogue.js')], { cwd: EF, encoding: 'utf8' });
    if (check.status !== 0) throw new Error('Le catalogue ne passe pas le contrôle :\n' + check.stdout);
  } catch (e) {
    git('checkout', '--', 'catalog.json', 'news.json');
    throw e;
  }
  git('add', 'catalog.json', 'news.json');
  git('commit', '--quiet', '-m', 'Catalogue : ' + names.join(', '));
  git('push', '--quiet', 'origin', 'HEAD:main');
  console.log('Catalogue envoyé.');
}

main().catch((e) => {
  console.error('✗ ' + e.message);
  process.exitCode = 1;
});
