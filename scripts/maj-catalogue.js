#!/usr/bin/env node
// Met une entrée de catalog.json à jour depuis la Release GitHub du logiciel :
// version, lien de téléchargement (version fixe) et empreinte SHA-256.
//   node scripts/maj-catalogue.js ednid-chat              (dernière Release)
//   node scripts/maj-catalogue.js ednid-chat v1.1.3       (Release précise)
//   node scripts/maj-catalogue.js ednid-chat --changelog "Nouvelle icône"
'use strict';
const fs = require('fs');
const path = require('path');
const { parseReleaseUrl, findAsset, sha256Of } = require('./catalogue-lib');

const FILE = path.join(__dirname, '..', 'catalog.json');

async function main() {
  const args = process.argv.slice(2);
  const ci = args.indexOf('--changelog');
  const changelog = ci >= 0 ? args.splice(ci, 2)[1] : null;
  const [id, tagArg] = args;
  const raw = fs.readFileSync(FILE, 'utf8');
  const data = JSON.parse(raw);
  if (!id) {
    console.log('Usage : node scripts/maj-catalogue.js <id> [vX.Y.Z] [--changelog "texte"]');
    console.log('Identifiants : ' + data.apps.map((a) => a.id).join(', '));
    process.exit(1);
  }
  const entry = data.apps.find((a) => a.id === id);
  if (!entry) throw new Error(`« ${id} » n'est pas dans le catalogue (${data.apps.map((a) => a.id).join(', ')})`);
  const cur = parseReleaseUrl(entry.download);
  if (!cur) throw new Error(`Le lien actuel de « ${id} » n'est pas une Release GitHub : corrige-le à la main une première fois.`);

  // Fichier à chercher : <Nom>-win.zip (modèle release.yml), sinon le nom actuel
  const zipName = `${(entry.name || '').trim().replace(/\s+/g, '-')}-win.zip`;
  const tag = tagArg || null;
  let { rel, asset } = await findAsset({ ...cur, tag, asset: zipName });
  if (!rel) throw new Error(`Release ${tag || 'la plus récente'} introuvable dans ${cur.owner}/${cur.repo}`);
  if (!asset) asset = (rel.assets || []).find((a) => a.name === cur.asset) || null;
  if (!asset) {
    const zips = (rel.assets || []).filter((a) => /\.zip$/i.test(a.name));
    if (zips.length === 1) asset = zips[0];
  }
  if (!asset) throw new Error(`Aucun ${zipName} dans la Release ${rel.tag_name} (le build est peut-être encore en cours)`);

  const version = rel.tag_name.replace(/^v/, '');
  const download = `https://github.com/${cur.owner}/${cur.repo}/releases/download/${rel.tag_name}/${encodeURIComponent(asset.name)}`;
  console.log(`Empreinte de ${asset.name}…`);
  const sha256 = await sha256Of(download, asset);

  const before = `${entry.version}`;
  entry.version = version;
  entry.download = download;
  entry.sha256 = sha256;
  if (changelog) entry.changelog = changelog;
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2) + '\n');
  console.log(`✓ ${entry.name} : ${before} -> ${version}`);
  console.log(`  ${download}`);
  console.log(`  sha256 ${sha256}`);
  console.log('Vérifie avec : node scripts/verifier-catalogue.js');
}

main().catch((e) => {
  console.error('✗ ' + e.message);
  process.exit(1);
});
