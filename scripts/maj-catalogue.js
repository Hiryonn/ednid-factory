#!/usr/bin/env node
// Met une entrée de catalog.json à jour depuis la Release GitHub du logiciel :
// version, lien de téléchargement (version fixe) et empreinte SHA-256.
//   node scripts/maj-catalogue.js ednid-chat              (dernière Release)
//   node scripts/maj-catalogue.js ednid-chat v1.1.3       (Release précise)
//   node scripts/maj-catalogue.js ednid-chat --changelog "Nouvelle icône"
// Pour publier une nouvelle version d'un logiciel, utilise plutôt publier-logiciel.bat
// dans le dépôt du logiciel : il fait tout, y compris cette étape.
'use strict';
const fs = require('fs');
const path = require('path');
const { updateEntry } = require('./catalogue-lib');

const FILE = path.join(__dirname, '..', 'catalog.json');

async function main() {
  const args = process.argv.slice(2);
  const ci = args.indexOf('--changelog');
  const changelog = ci >= 0 ? args.splice(ci, 2)[1] : null;
  const [id, tag] = args;
  if (!id) {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    console.log('Usage : node scripts/maj-catalogue.js <id> [vX.Y.Z] [--changelog "texte"]');
    console.log('Identifiants : ' + data.apps.map((a) => a.id).join(', '));
    process.exit(1);
  }
  console.log('Recherche de la Release et calcul de l\'empreinte…');
  const { entry, before } = await updateEntry(FILE, id, tag, changelog);
  console.log(`✓ ${entry.name} : ${before} -> ${entry.version}`);
  console.log(`  ${entry.download}`);
  console.log(`  sha256 ${entry.sha256}`);
  console.log('Vérifie avec : node scripts/verifier-catalogue.js');
}

main().catch((e) => {
  console.error('✗ ' + e.message);
  process.exit(1);
});
