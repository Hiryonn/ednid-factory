#!/usr/bin/env node
// Vérifie catalog.json. Utilisé par .github/workflows/catalogue.yml à chaque envoi.
//   node scripts/verifier-catalogue.js              (contrôles complets, avec Internet)
//   node scripts/verifier-catalogue.js --hors-ligne (format seulement)
'use strict';
const fs = require('fs');
const path = require('path');
const { parseReleaseUrl, findAsset, sha256Of } = require('./catalogue-lib');
const V = require('../src/version');

const FILE = path.join(__dirname, '..', 'catalog.json');
const NEWS_FILE = path.join(__dirname, '..', 'news.json');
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
    if (a.timeTrophies !== undefined && typeof a.timeTrophies !== 'boolean') err(`Entrée ${where} : timeTrophies doit être true ou false`, line);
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
    checkExtras(a, where, line);
  }
}

// Champs facultatifs des pages boutique et du canal bêta
const isHttps = (u) => typeof u === 'string' && /^https:\/\/\S+$/.test(u);
const isDate = (d) => typeof d === 'string' && !Number.isNaN(Date.parse(d));
// Captures des notes de version : ["https://…", { "src": "https://…", "caption": "…" }]
function checkMedia(list, where, line, report2 = err) {
  if (list === undefined) return;
  if (!Array.isArray(list)) return report2(`${where} : media doit être une liste d'images`, line);
  list.forEach((x, i) => {
    const src = typeof x === 'string' ? x : x && x.src;
    if (!isHttps(src)) report2(`${where} : media n°${i + 1} : lien https:// attendu`, line);
  });
}

// Paquet léger : { from, download, sha256, size } — fichiers modifiés depuis la version « from »
function checkPatch(p, version, where, line) {
  if (p === undefined) return;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return err(`Entrée ${where} : patch doit être un objet`, line);
  if (!V.ANY.test(String(p.from || ''))) err(`Entrée ${where} : patch.from « ${p.from} » incorrect`, line);
  else if (version && V.compare(p.from, version) >= 0) err(`Entrée ${where} : patch.from (${p.from}) doit être plus ancien que ${version}`, line);
  if (typeof p.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(p.sha256)) err(`Entrée ${where} : patch.sha256 doit faire 64 caractères hexadécimaux`, line);
  const r = parseReleaseUrl(p.download);
  if (!r || r.latest || !/\.zip$/i.test(p.download)) err(`Entrée ${where} : patch.download doit être un .zip d'une Release GitHub`, line);
  else if (version && r.tag !== `v${version}`) err(`Entrée ${where} : patch.download pointe vers ${r.tag} alors que la version est ${version}`, line);
}

// Version Mac : { version, executable: "Nom.app", arm64: { download, sha256, size }, x64: { … } }
function checkMac(m, where, line) {
  if (m === undefined) return;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return err(`Entrée ${where} : mac doit être un objet`, line);
  if (!V.ANY.test(String(m.version || ''))) err(`Entrée ${where} : mac.version « ${m.version} » incorrecte`, line);
  if (!/^[^\\/]+\.app$/.test(String(m.executable || ''))) err(`Entrée ${where} : mac.executable doit être un nom « Nom.app » (sans dossier)`, line);
  if (!m.arm64 && !m.x64) err(`Entrée ${where} : mac doit contenir arm64 et/ou x64`, line);
  for (const arch of ['arm64', 'x64']) {
    const p = m[arch];
    if (p === undefined) continue;
    if (!p || typeof p !== 'object') { err(`Entrée ${where} : mac.${arch} doit être un objet`, line); continue; }
    if (!/^[a-f0-9]{64}$/.test(String(p.sha256 || ''))) err(`Entrée ${where} : mac.${arch}.sha256 doit faire 64 caractères hexadécimaux`, line);
    const r = parseReleaseUrl(p.download);
    if (!r || r.latest || !/\.zip$/i.test(p.download)) err(`Entrée ${where} : mac.${arch}.download doit être un .zip d'une Release GitHub`, line);
    else if (r.tag !== `v${m.version}`) err(`Entrée ${where} : mac.${arch}.download pointe vers ${r.tag} alors que mac.version est ${m.version}`, line);
  }
}

// Version Android : { version, package: "com.ednidfactory.nom", download: "….apk", sha256, size }
function checkAndroid(m, where, line) {
  if (m === undefined) return;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return err(`Entrée ${where} : android doit être un objet`, line);
  if (!V.ANY.test(String(m.version || ''))) err(`Entrée ${where} : android.version « ${m.version} » incorrecte`, line);
  if (!/^com\.ednidfactory\.[a-z][a-z0-9_]*$/.test(String(m.package || ''))) err(`Entrée ${where} : android.package doit être « com.ednidfactory.nom »`, line);
  if (!/^[a-f0-9]{64}$/.test(String(m.sha256 || ''))) err(`Entrée ${where} : android.sha256 doit faire 64 caractères hexadécimaux`, line);
  const r = parseReleaseUrl(m.download);
  if (!r || r.latest || !/\.apk$/i.test(m.download)) err(`Entrée ${where} : android.download doit être un .apk d'une Release GitHub`, line);
  else if (r.tag !== `v${m.version}`) err(`Entrée ${where} : android.download pointe vers ${r.tag} alors que android.version est ${m.version}`, line);
}

function checkExtras(a, where, line) {
  checkAndroid(a.android, where, line);
  checkMedia(a.media, `Entrée ${where}`, line);
  checkPatch(a.patch, a.version, where, line);
  checkMac(a.mac, where, line);
  for (const k of ['tagline', 'description', 'changelog', 'size', 'diskSpace']) {
    if (a[k] !== undefined && typeof a[k] !== 'string') err(`Entrée ${where} : « ${k} » doit être un texte`, line);
  }
  if (a.date !== undefined && !isDate(a.date)) err(`Entrée ${where} : date « ${a.date} » incorrecte (format 2026-11-30)`, line);
  if (a.screenshots !== undefined) {
    if (!Array.isArray(a.screenshots)) err(`Entrée ${where} : screenshots doit être une liste d'images`, line);
    else
      a.screenshots.forEach((x, i) => {
        const src = typeof x === 'string' ? x : x && x.src;
        if (!isHttps(src)) err(`Entrée ${where} : capture n°${i + 1} : lien https:// attendu (texte, ou { "src": …, "caption": … })`, line);
      });
  }
  if (a.video !== undefined && !isHttps(a.video)) err(`Entrée ${where} : video doit être un lien https:// (YouTube ou fichier .mp4 / .webm)`, line);
  if (a.history !== undefined) {
    if (!Array.isArray(a.history)) err(`Entrée ${where} : history doit être une liste`, line);
    else
      a.history.forEach((h, i) => {
        if (!h || !V.ANY.test(String(h.version || ''))) err(`Entrée ${where} : history n°${i + 1} : version incorrecte`, line);
        else if (h.date !== undefined && h.date !== null && !isDate(h.date)) err(`Entrée ${where} : history ${h.version} : date incorrecte`, line);
        if (h) checkMedia(h.media, `Entrée ${where} : history ${h.version}`, line);
      });
  }
  const r = a.requirements;
  if (r !== undefined) {
    const ok = typeof r === 'string' || (Array.isArray(r) && r.every((x) => typeof x === 'string')) ||
      (r && typeof r === 'object' && !Array.isArray(r) && Object.values(r).every((x) => typeof x === 'string'));
    if (!ok) err(`Entrée ${where} : requirements doit être un texte, une liste de textes ou { "os": …, "ram": … }`, line);
  }
  if (a.beta !== undefined) {
    const b = a.beta;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return err(`Entrée ${where} : beta doit être un objet`, line);
    if (!V.ANY.test(String(b.version || ''))) err(`Entrée ${where} : version de test « ${b.version} » incorrecte (ex. 1.3.0-beta.1)`, line);
    else if (typeof a.version === 'string' && V.compare(b.version, a.version) <= 0) {
      warn(`Entrée ${where} : la version de test ${b.version} n'est pas plus récente que ${a.version} : elle est ignorée (tu peux retirer « beta »)`, line);
    }
    if (typeof b.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(b.sha256)) err(`Entrée ${where} : beta.sha256 doit faire 64 caractères hexadécimaux`, line);
    const rb = parseReleaseUrl(b.download);
    if (!rb || rb.latest || !/\.zip$/i.test(b.download)) err(`Entrée ${where} : beta.download doit être le .zip d'une Release GitHub (…/releases/download/v${b.version}/…)`, line);
    else if (rb.tag !== `v${b.version}`) err(`Entrée ${where} : beta.download pointe vers ${rb.tag} alors que la version de test est ${b.version}`, line);
    if (b.executable !== undefined && !/^[^\\/]+\.exe$/i.test(b.executable)) err(`Entrée ${where} : beta.executable doit être un nom de fichier .exe`, line);
    if (b.date !== undefined && !isDate(b.date)) err(`Entrée ${where} : beta.date incorrecte`, line);
    checkMedia(b.media, `Entrée ${where} : beta`, line);
    checkPatch(b.patch, b.version, `${where} (version de test)`, line);
    checkMac(b.mac, `${where} (version de test)`, line);
  }
}

// « À venir » : { "upcoming": [ { id, kind, name, tagline?, description?, expected?, screenshots?, video?, requirements? } ] }
// Pas de téléchargement : quand le logiciel sort, on retire son entrée d'ici et on l'ajoute à "apps" avec le même id.
function checkUpcoming(list, apps) {
  if (list === undefined) return;
  if (!Array.isArray(list)) return err('« upcoming » doit être une liste', lineOf('"upcoming"'));
  const released = new Set(apps.map((a) => a && a.id));
  const seen = new Set();
  list.forEach((u, i) => {
    const where = u && typeof u.id === 'string' ? `à venir « ${u.id} »` : `à venir n°${i + 1}`;
    const line = u && typeof u.id === 'string' ? lineOf(`"id": "${u.id}"`) : lineOf('"upcoming"');
    if (!u || typeof u !== 'object' || Array.isArray(u)) return err(`Entrée ${where} : ce n'est pas un objet`, line);
    for (const k of ['id', 'name']) if (typeof u[k] !== 'string' || !u[k].trim()) err(`Entrée ${where} : champ obligatoire « ${k} » absent ou vide`, line);
    if (typeof u.id === 'string') {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(u.id)) err(`Entrée ${where} : l'identifiant ne doit contenir que des minuscules, chiffres et tirets`, line);
      if (seen.has(u.id)) err(`Identifiant « ${u.id} » en double dans « upcoming »`, line);
      if (released.has(u.id)) warn(`Entrée ${where} : déjà dans « apps » (sorti) : retire-la de « upcoming »`, line);
      seen.add(u.id);
    }
    if (u.kind !== undefined && !KINDS.includes(u.kind)) err(`Entrée ${where} : kind doit être ${KINDS.join(' ou ')}`, line);
    if (u.expected !== undefined && typeof u.expected !== 'string') err(`Entrée ${where} : expected doit être un texte (2027-03-01, 2027-03 ou « Printemps 2027 »)`, line);
    if (u.download !== undefined) warn(`Entrée ${where} : « download » est ignoré pour un logiciel à venir`, line);
    checkExtras(u, where, line);
  });
}

// news.json : actualités affichées en haut de la Boutique
function checkNews(apps) {
  if (!fs.existsSync(NEWS_FILE)) return;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(NEWS_FILE, 'utf8'));
  } catch (e) {
    return report(errors, 'error', `news.json : JSON invalide (${e.message})`);
  }
  if (!data || !Array.isArray(data.items)) return report(errors, 'error', 'news.json doit contenir { "items": [ … ] }');
  const ids = new Set(apps.map((a) => a && a.id));
  data.items.forEach((n, i) => {
    const where = `news.json, actualité n°${i + 1}`;
    if (!n || typeof n.title !== 'string' || !n.title.trim()) report(errors, 'error', `${where} : titre manquant`);
    if (!isDate(n && n.date)) report(errors, 'error', `${where} : date manquante ou incorrecte (format 2026-11-30)`);
    if (n && n.type !== undefined && !['update', 'new', 'announce', 'beta'].includes(n.type)) report(errors, 'error', `${where} : type doit être update, new, announce ou beta`);
    if (n && n.app !== undefined && n.app !== 'launcher' && !ids.has(n.app)) report(warnings, 'warning', `${where} : le logiciel « ${n.app} » n'est pas dans le catalogue`);
    if (n && n.version !== undefined && !V.ANY.test(String(n.version))) report(errors, 'error', `${where} : version « ${n.version} » incorrecte`);
    if (n && n.link !== undefined && !isHttps(n.link)) report(errors, 'error', `${where} : link doit commencer par https://`);
    if (n) checkMedia(n.media, where, 1, (m) => report(errors, 'error', m));
  });
}

async function checkOnline(apps) {
  const targets = [];
  apps.forEach((a, i) => {
    if (!a || typeof a.id !== 'string') return;
    targets.push({ a, i, label: '', version: a.version, download: a.download, sha256: a.sha256 });
    if (a.beta && typeof a.beta === 'object') targets.push({ a, i, label: ' (version de test)', ...a.beta });
    // Paquets légers : même contrôle (lien qui répond, empreinte identique)
    if (a.patch && typeof a.patch === 'object') targets.push({ a, i, label: ` (mise à jour légère depuis ${a.patch.from})`, version: a.version, download: a.patch.download, sha256: a.patch.sha256 });
    if (a.beta && a.beta.patch && typeof a.beta.patch === 'object') targets.push({ a, i, label: ` (version de test, légère depuis ${a.beta.patch.from})`, version: a.beta.version, download: a.beta.patch.download, sha256: a.beta.patch.sha256 });
    if (a.android && typeof a.android === 'object') targets.push({ a, i, label: ' (Android)', version: a.android.version, download: a.android.download, sha256: a.android.sha256 });
    for (const [m, label] of [[a.mac, ''], [a.beta && a.beta.mac, 'version de test, ']]) {
      for (const arch of ['arm64', 'x64']) if (m && m[arch]) targets.push({ a, i, label: ` (${label}Mac ${arch})`, version: m.version, download: m[arch].download, sha256: m[arch].sha256 });
    }
  });
  await Promise.all(
    targets.map(async (t) => {
      const a = { ...t.a, version: t.version, download: t.download, sha256: t.sha256 };
      const i = t.i;
      if (typeof a.download !== 'string') return;
      const r = parseReleaseUrl(a.download);
      if (!r || r.latest) return; // déjà signalé
      const line = lineOf(`"id": "${a.id}"`);
      const where = `« ${a.id} »${t.label}`;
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
  checkUpcoming(data.upcoming, data.apps);
  checkNews(data.apps);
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
