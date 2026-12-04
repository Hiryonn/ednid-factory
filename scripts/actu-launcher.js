#!/usr/bin/env node
// Ajoute la nouvelle version du launcher dans l'onglet Actualités (news.json).
//   node scripts/actu-launcher.js "Ce qui change"
// Appelé par publier-mise-a-jour.bat juste après « npm version ».
// Si notes-de-version.md contient des notes (Markdown, captures du dossier notes/),
// elles remplacent le texte d'une ligne : c'est ce qu'affiche le bandeau
// « Mise à jour installée » au premier lancement de la nouvelle version. Le fichier est ensuite vidé.
'use strict';
const path = require('path');
const { addNews, readNotes, resetNotes } = require('./catalogue-lib');

const root = path.join(__dirname, '..');
const { version } = require(path.join(root, 'package.json'));
const line = (process.argv.slice(2).join(' ') || '').trim();
const notes = readNotes(root, { owner: 'Hiryonn', repo: 'ednid-factory', tag: `v${version}` });
const text = notes ? notes.text : line && line !== 'Mise à jour' ? line : 'Améliorations et corrections.';
const n = addNews(path.join(root, 'news.json'), {
  type: 'update',
  app: 'launcher',
  version,
  title: `Ednid Factory ${version}`,
  text,
});
if (notes) {
  resetNotes(notes.file);
  console.log(`  Notes de version lues dans ${path.basename(notes.file)}.`);
}
console.log(`  Actualité ajoutée : ${n.title} (${n.date})`);
