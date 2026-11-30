#!/usr/bin/env node
// Vérifie catalog.json. Utilisé par .github/workflows/catalogue.yml à chaque envoi.
//   node scripts/verifier-catalogue.js              (contrôles complets, avec Internet)
//   node scripts/verifier-catalogue.js --hors-ligne (format seulement)
'use strict';
const fs = require('fs');
const path = require('path');
const { parseReleaseUrl, findAsset, sha256Of } = require('./catalogue-lib');

const FILE = path.join(__dirname, '..', 'catalog.json');
const REL = 'catalog.json';
const offline = process.argv.includes('--hors-ligne');
const inCI = !!process.env.GITHUB_ACTIONS;

const errors = [];
const warnings = [];
let raw = '';

function lineOf(needle) {
  const i = raw.indexOf(needle);
  return i < 0 ? 1 : raw.slice(0, i).split('\n').length;
}
function report(list, level, msg, line = 1) {
  list.push({ msg, line });
  if (inCI) console.log(`::${level} file=${REL},line=${line}::${msg.replace(/\n/g, ' ')}`);
}
const err = (m, l) => report(errors, 'error', m, l);
const warn = (m, l) => report(warnings, 'warning', m, l);

const REQUIRED = ['id', 'kind', 'name', 'version', 'download', 'executable', 'sha256'];
const KINDS = ['software', 'game'];
const SEMVER = /^\d+\.\d+\.\d+$/;

const badEntries = new Set(); // entrées qui ont déjà une erreur de format

function checkFormat(apps) {
  const seenIds = new Map();
  const seenNames = new Map();
  apps.forEach((a, i) => {
    const before = errors.length;
    checkEntry(a, i, seenIds, seenNames);
    if (errors.length > before) badEntries.add(i);
  });
}

function checkEntry(a, i, seenIds, seenNames) {
  {
    const where = a && typeof a.id === 'string' ? `« ${a.id} »` : `n°${i + 1}`;
    const line = a && typeof a.id === 'string' ? lineOf(`"id": "${a.id}"`) : 1;
    if (!a || typeof a !== 'object' || Array.isArray(a)) return err(`Entrée ${where} : ce n'est pas un objet`, line);
    for (const k of REQUIRED) {
      if (typeof a[k] !== 'string' || !a[k].trim()) err(`Entrée ${where} : champ obligatoire « ${k} » absent ou vide`, line);
    }
    if (typeof a.id === 'string') {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(a.id)) err(`Entrée ${where} : l'identifiant ne doit contenir que des minuscules, chiffres et tirets`, line);
      if (seenIds.has(a.id)) err(`Identifiant « ${a.id} » en double (entrées n°${seenIds.get(a.id)} et n°${i + 1})`, line);
      seenIds.set(a.id, i + 1);
    }
    if (typeof a.name === 'string') {
      const n = a.name.trim().toLowerCase();
      if (seenNames.has(n)) warn(`Nom « ${a.name} » utilisé deux fois`, line);
      seenNames.set(n, i + 1);
    }
    if (a.kind && !KINDS.includes(a.kind)) err(`Entrée ${where} : kind doit être ${KINDS.join(' ou ')} (trouvé « ${a.kind} »)`, line);
    if (typeof a.version === 'string' && !SEMVER.test(a.version)) err(`Entrée ${where} : version « ${a.version} » incorrecte (format attendu : 1.2.3)`, line);
    if (typeof a.sha256 === 'string' && !/^[a-f0-9]{64}$/.test(a.sha256)) err(`Entrée ${where} : sha256 doit faire 64 caractères hexadécimaux en minuscules`, line);
    if (typeof a.executable === 'string' && (!/\.exe$/i.test(a.executable) || /[\\/]/.test(a.executable))) {
      err(`Entrée ${where} : executable doit être un nom de fichier .exe (sans dossier)`, line);
    }
    if (a.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(a.color)) warn(`Entrée ${where} : couleur « ${a.color} » incorrecte (format #rrggbb)`, line);
    if (typeof a.download === 'string') {
      const r = parseReleaseUrl(a.download);
      if (!/^https:\/\//.test(a.download)) err(`Entrée ${where} : le lien de téléchargement doit commencer par https://`, line);
      else if (!/\.zip$/i.test(a.download)) err(`Entrée ${where} : le lien doit pointer vers le .zip publié par modeles/release.yml`, line);
      else if (!r) err(`Entrée ${where} : le lien doit être un fichier de Release GitHub (…/releases/download/vX.Y.Z/Nom-win.zip)`, line);
      else if (r.latest) err(`Entrée ${where} : utilise un lien de version fixe (…/releases/download/v${a.version}/${r.asset}) et non « latest », sinon l'empreinte ne correspond plus dès la version suivante`, line);
      else if (a.version && r.tag !== `v${a.version}`) err(`Entrée ${where} : le lien pointe vers ${r.tag} alors que la version indiquée est ${a.version}`, line);
    }
  }
}

async function checkOnline(apps) {
  await Promise.all(
    apps.map(async (a, i) => {
      if (!a || typeof a.download !== 'string' || typeof a.id !== 'string') return;
      const r = parseReleaseUrl(a.download);
      if (!r || r.latest) return; // déjà signalé
      const line = lineOf(`"id": "${a.id}"`);
      const where = `« ${a.id} »`;
      try {
        const { rel, asset } = await findAsset(r);
        if (!rel) return err(`Entrée ${where} : la Release ${r.tag} n'existe pas dans ${r.owner}/${r.repo}`, line);
        if (rel.draft) return err(`Entrée ${where} : la Release ${r.tag} est encore un brouillon`, line);
        if (!asset) {
          const names = (rel.assets || []).map((x) => x.name).join(', ') || 'aucun fichier';
          return err(`Entrée ${where} : ${r.asset} absent de la Release ${r.tag} (fichiers : ${names})`, line);
        }
        // Premier octet seulement (les liens signés de GitHub refusent parfois HEAD)
        const probe = await fetch(a.download, { headers: { Range: 'bytes=0-0', 'User-Agent': 'ednid-factory-catalogue' } });
        if (probe.body) await probe.body.cancel().catch(() => {});
        if (!probe.ok) return err(`Entrée ${where} : le lien de téléchargement répond HTTP ${probe.status}`, line);
        if (/^[a-f0-9]{64}$/.test(a.sha256 || '')) {
          const real = await sha256Of(a.download, asset);
          if (real !== a.sha256) err(`Entrée ${where} : sha256 ne correspond pas au fichier publié (attendu ${real})`, line);
        }
        if (!badEntries.has(i)) console.log(`✓ ${a.id} ${a.version} : ${r.asset} (${(asset.size / 1048576).toFixed(1)} Mo)`);
      } catch (e) {
        err(`Entrée ${where} : vérification impossible (${e.message})`, line);
      }
    }),
  );
}

async function main() {
  raw = fs.readFileSync(FILE, 'utf8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    const m = /position (\d+)/.exec(e.message);
    const line = m ? raw.slice(0, Number(m[1])).split('\n').length : 1;
    err(`JSON invalide : ${e.message}`, line);
    return finish();
  }
  if (!data || !Array.isArray(data.apps)) {
    err('Le fichier doit contenir { "apps": [ … ] }');
    return finish();
  }
  checkFormat(data.apps);
  if (!offline) await checkOnline(data.apps);
  return finish(data.apps.length);
}

function finish(count = 0) {
  const lines = [];
  for (const w of warnings) lines.push(`⚠ ligne ${w.line} : ${w.msg}`);
  for (const e of errors) lines.push(`✗ ligne ${e.line} : ${e.msg}`);
  lines.forEach((l) => console.log(l));
  const verdict = errors.length
    ? `✗ catalog.json : ${errors.length} erreur(s)`
    : `✓ catalog.json correct (${count} logiciel(s)${offline ? ', contrôles hors ligne' : ''})`;
  console.log(verdict);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${verdict}\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`);
  }
  process.exitCode = errors.length ? 1 : 0;
}

main();
