#!/usr/bin/env node
// Ajoute la nouvelle version du launcher dans l'onglet Actualités (news.json).
//   node scripts/actu-launcher.js "Ce qui change"
// Appelé par publier-mise-a-jour.bat juste après « npm version ».
'use strict';
const path = require('path');
const { addNews } = require('./catalogue-lib');

const root = path.join(__dirname, '..');
const { version } = require(path.join(root, 'package.json'));
const text = (process.argv.slice(2).join(' ') || '').trim();
const n = addNews(path.join(root, 'news.json'), {
  type: 'update',
  app: 'launcher',
  version,
  title: `Ednid Factory ${version}`,
  text: text && text !== 'Mise à jour' ? text : 'Améliorations et corrections.',
});
console.log(`  Actualité ajoutée : ${n.title} (${n.date})`);
