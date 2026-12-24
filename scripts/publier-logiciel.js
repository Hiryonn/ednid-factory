#!/usr/bin/env node
// Publie une nouvelle version d'un logiciel en une commande.
// Lancé par publier-logiciel.bat, depuis le dossier du logiciel (PhotoEditor, ednid-music…) :
//   1. monte la version (package.json ou VERSION) ;
//   2. enregistre et envoie le tag vX.Y.Z -> GitHub construit le zip (release.yml) ;
//   3. attend la Release ;
//   4. met à jour l'entrée du catalogue (version, lien, SHA-256), la vérifie et l'envoie.
//
//   publier-logiciel.bat                     questions pas à pas
//   publier-logiciel.bat 1.2.0 "Ce qui change"
//   publier-logiciel.bat correction "Ce qui change"   (ou nouveautes, majeure)
//   publier-logiciel.bat test "Ce qui change"         (version de test 1.3.0-beta.1 : seuls ceux
//                                                     qui ont coché « Recevoir les versions de test » la reçoivent)
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const readline = require('readline/promises');
const { nomFichier, ghApi, parseReleaseUrl, updateEntry, addNews, readNotes, resetNotes } = require('./catalogue-lib');
const V = require('../src/version');

const EF_DIR = path.join(__dirname, '..');
const CATALOG = path.join(EF_DIR, 'catalog.json');
const NEWS = path.join(EF_DIR, 'news.json');
const APP_DIR = process.cwd();

const c = { g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m` };
class Stop extends Error {}
const fail = (msg) => {
  throw new Stop(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * (Number(process.env.EDNID_TEST_SPEED) || 1)));

// ---------------------------------------------------------------------------
// Git (celui du PATH, sinon celui fourni avec GitHub Desktop)
// ---------------------------------------------------------------------------
function findGit() {
  if (spawnSync('git', ['--version']).status === 0) return 'git';
  const base = path.join(process.env.LOCALAPPDATA || '', 'GitHubDesktop');
  try {
    for (const d of fs.readdirSync(base).filter((n) => n.startsWith('app-')).sort().reverse()) {
      const exe = path.join(base, d, 'resources', 'app', 'git', 'cmd', 'git.exe');
      if (fs.existsSync(exe)) return exe;
    }
  } catch {
    /* pas de GitHub Desktop */
  }
  return null;
}
let GIT = null;
function git(cwd, args, { allowFail = false } = {}) {
  const r = spawnSync(GIT, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) {
    fail(`git ${args.join(' ')} a échoué dans ${path.basename(cwd)} :\n${(r.stderr || r.stdout || '').trim()}`);
  }
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// ---------------------------------------------------------------------------
// Logiciel : nom, version, dépôt GitHub, entrée du catalogue
// ---------------------------------------------------------------------------
function readApp() {
  const wf = path.join(APP_DIR, '.github', 'workflows', 'release.yml');
  if (!fs.existsSync(wf)) fail(`Ce dossier n'a pas le workflow commun (.github/workflows/release.yml).\nCopie ${path.join(EF_DIR, 'modeles', 'release.yml')} dedans d'abord.`);
  const pkgFile = path.join(APP_DIR, 'package.json');
  const verFile = path.join(APP_DIR, 'VERSION');
  let name = (/^\s*APP_NAME:\s*['"]?([^'"\n]*?)['"]?\s*$/m.exec(fs.readFileSync(wf, 'utf8')) || [])[1] || '';
  let version = null;
  let source = null;
  let executable = null; // logiciels electron-builder : « <productName>.exe »
  if (fs.existsSync(pkgFile)) {
    const p = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    version = p.version;
    source = 'package.json';
    if (!name) name = p.productName || p.name;
    if (p.build && (p.build.productName || p.productName)) executable = `${p.build.productName || p.productName}.exe`;
  } else if (fs.existsSync(verFile)) {
    version = fs.readFileSync(verFile, 'utf8').trim();
    source = 'VERSION';
  }
  if (!name) fail('Nom du logiciel introuvable (productName dans package.json, ou APP_NAME dans release.yml).');
  if (!V.ANY.test(version || '')) fail(`Version actuelle introuvable ou incorrecte : « ${version} ».`);

  const url = git(APP_DIR, ['remote', 'get-url', 'origin']).out;
  const m = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url);
  if (!m) fail(`Le dépôt n'est pas relié à GitHub (origin = ${url || 'aucun'}).`);
  // Job « mac » du workflow (modeles/release.yml), activé par MAC: 'oui'
  const mac = /^\s*MAC:\s*['"]?oui['"]?\s*$/m.test(fs.readFileSync(wf, 'utf8'));
  return { name, version, source, executable, mac, owner: m[1], repo: m[2] };
}

function findEntry(appInfo) {
  const data = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const entry = data.apps.find((a) => {
    const r = parseReleaseUrl(a.download);
    return r && same(r.owner, appInfo.owner) && same(r.repo, appInfo.repo);
  });
  if (!entry) {
    fail(
      `Aucune entrée du catalogue ne pointe vers ${appInfo.owner}/${appInfo.repo}.\n` +
        `Ajoute-la une première fois dans ${CATALOG} (voir le README d'ednid-factory), puis relance.`
    );
  }
  return entry;
}

function bump(v, kind) {
  const { n: [a, b, p], pre } = V.parse(v);
  if (kind === 'test') {
    // 1.2.0 -> 1.3.0-beta.1 ; 1.3.0-beta.1 -> 1.3.0-beta.2
    if (pre && pre[0] === 'beta' && /^\d+$/.test(pre[1] || '')) return `${a}.${b}.${p}-beta.${Number(pre[1]) + 1}`;
    return pre ? `${a}.${b}.${p}-beta.1` : `${a}.${b + 1}.0-beta.1`;
  }
  if (kind === 'majeure') return `${a + 1}.0.0`;
  if (kind === 'nouveautes') return pre && p === 0 ? `${a}.${b}.0` : `${a}.${b + 1}.0`;
  return pre ? `${a}.${b}.${p}` : `${a}.${b}.${p + 1}`; // après une version de test : la version finale
}
const newer = (x, y) => V.compare(x, y) > 0;

// Écrit la nouvelle version sans reformater les fichiers
function writeVersion(appInfo, next) {
  if (appInfo.source === 'VERSION') {
    fs.writeFileSync(path.join(APP_DIR, 'VERSION'), next + '\n');
    return;
  }
  const re = new RegExp(`("version"\\s*:\\s*")${appInfo.version.replace(/\./g, '\\.')}(")`);
  const pkgFile = path.join(APP_DIR, 'package.json');
  const pkg = fs.readFileSync(pkgFile, 'utf8');
  fs.writeFileSync(pkgFile, pkg.replace(re, `$1${next}$2`));
  if (JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version !== next) fail('Impossible de modifier la version dans package.json.');
  // package-lock.json : version du projet = les deux premiers champs "version" (racine et packages[""])
  const lockFile = path.join(APP_DIR, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    const before = fs.readFileSync(lockFile, 'utf8');
    let n = 0;
    const after = before.replace(/("version"\s*:\s*")[^"]*(")/g, (m, a, b) => (n++ < 2 ? a + next + b : m));
    const j0 = JSON.parse(before);
    const j1 = JSON.parse(after);
    j0.version = next;
    if (j0.packages && j0.packages['']) j0.packages[''].version = next;
    if (JSON.stringify(j0) === JSON.stringify(j1)) fs.writeFileSync(lockFile, after);
  }
}

// ---------------------------------------------------------------------------
// Attente de la Release
// ---------------------------------------------------------------------------
// Fichier de Release déjà téléchargeable ? Hors API : l'API est limitée à 60 lectures par heure.
async function assetReady({ owner, repo }, tag, name) {
  const res = await fetch(`https://github.com/${owner}/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`, { method: 'HEAD', redirect: 'manual' });
  return res.status === 302 || res.status === 200;
}

async function waitForRelease(appInfo, tag, zipName) {
  const { owner, repo } = appInfo;
  const actions = `https://github.com/${owner}/${repo}/actions`;
  const start = Date.now();
  const LIMIT = 30 * 60 * 1000;
  let n = 0;
  process.stdout.write('  GitHub construit le logiciel (3 à 6 minutes en général) ');
  await sleep(45000);
  while (Date.now() - start < LIMIT) {
    try {
      if (await assetReady(appInfo, tag, zipName)) {
        process.stdout.write(c.g(' prêt\n'));
        return;
      }
      if (n % 10 === 9) {
        const runs = await ghApi(`/repos/${owner}/${repo}/actions/runs?branch=${encodeURIComponent(tag)}&event=push&per_page=5`);
        const run = runs && (runs.workflow_runs || []).find((r) => r.name === 'Release');
        if (run && run.status === 'completed' && run.conclusion !== 'success') {
          process.stdout.write('\n');
          fail(`La construction a échoué (${run.conclusion}). Détails : ${run.html_url}\nLe tag ${tag} est publié : corrige le problème, puis relance avec une nouvelle version.`);
        }
      }
    } catch (e) {
      if (e instanceof Stop) throw e;
      if (/HTTP 403|HTTP 429/.test(e.message)) {
        process.stdout.write(c.y(' (limite de l\'API GitHub atteinte, pause de 5 min) '));
        await sleep(5 * 60000);
        continue;
      }
      process.stdout.write(c.y(' ?'));
    }
    n++;
    process.stdout.write('.');
    await sleep(30000);
  }
  process.stdout.write('\n');
  fail(`La Release n'est pas arrivée après 30 minutes. Suivi : ${actions}\nQuand elle sera prête : node "${path.join(EF_DIR, 'scripts', 'maj-catalogue.js')}" <id> ${tag}`);
}

// Zips Mac : construits après le zip Windows. S'ils n'arrivent pas, la version Windows est publiée quand même.
async function waitForMac(appInfo, tag, zipName) {
  const { owner, repo } = appInfo;
  const wanted = ['arm64', 'x64'].map((a) => zipName.replace(/-win\.zip$/, `-mac-${a}.zip`));
  process.stdout.write('  Version Mac ');
  for (let i = 0; i < 40; i++) {
    try {
      if ((await Promise.all(wanted.map((w) => assetReady(appInfo, tag, w)))).every(Boolean)) {
        process.stdout.write(c.g(' prête\n'));
        return true;
      }
      const runs = i % 10 === 9 && (await ghApi(`/repos/${owner}/${repo}/actions/runs?branch=${encodeURIComponent(tag)}&event=push&per_page=5`));
      const run = runs && (runs.workflow_runs || []).find((r) => r.name === 'Release');
      if (run && run.status === 'completed' && run.conclusion !== 'success') break;
    } catch {
      process.stdout.write(c.y(' ?'));
    }
    process.stdout.write('.');
    await sleep(30000);
  }
  process.stdout.write(c.y(` absente : seule la version Windows est mise à jour.\n  Suivi : https://github.com/${owner}/${repo}/actions\n`));
  return false;
}

// Plusieurs publications en même temps : une seule à la fois écrit dans le catalogue.
const LOCK = path.join(EF_DIR, '.git', 'ednid-catalogue.verrou');
async function lockCatalog() {
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(LOCK);
      process.on('exit', () => fs.rmSync(LOCK, { recursive: true, force: true }));
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // Verrou oublié par une publication interrompue
      if (Date.now() - fs.statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs > 15 * 60000) fs.rmSync(LOCK, { recursive: true, force: true });
      if (i === 0) console.log("  Une autre publication met à jour le catalogue, j'attends…");
      await sleep(3000);
    }
  }
}

// ---------------------------------------------------------------------------
async function main() {
  console.log(c.b('\n  Ednid Factory — publier une version\n'));
  GIT = findGit();
  if (!GIT) fail('Git est introuvable. Installe Git (https://git-scm.com) ou GitHub Desktop.');
  if (!fs.existsSync(path.join(APP_DIR, '.git'))) fail(`${APP_DIR} n'est pas un dépôt Git.`);

  const appInfo = readApp();
  const entry = findEntry(appInfo);
  const zipName = `${appInfo.name.replace(/\s+/g, '-')}-win.zip`;
  console.log(`  Logiciel  : ${c.b(appInfo.name)} (${appInfo.owner}/${appInfo.repo})`);
  console.log(`  Version   : ${appInfo.version}  ·  catalogue : ${entry.version} (id « ${entry.id} »)\n`);
  if (nomFichier(entry.name) !== appInfo.name) console.log(c.y(`  Nouveau nom : « ${entry.name} » devient « ${appInfo.name} » dans le catalogue (id inchangé).\n`));

  // Les deux dépôts doivent être sur main et à jour
  for (const [dir, label] of [[APP_DIR, appInfo.name], [EF_DIR, 'ednid-factory']]) {
    const br = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
    if (br !== 'main') fail(`${label} est sur la branche « ${br} » : repasse sur main.`);
  }
  if (git(EF_DIR, ['status', '--porcelain', '--', 'catalog.json', 'news.json']).out) {
    fail('catalog.json ou news.json a des modifications non envoyées dans ednid-factory : envoie-les ou annule-les d\'abord.');
  }
  console.log('  Récupération des dernières modifications…');
  for (const [dir, label] of [[APP_DIR, appInfo.name], [EF_DIR, 'ednid-factory']]) {
    const r = git(dir, ['pull', '--ff-only', '--quiet', 'origin', 'main'], { allowFail: true });
    if (!r.ok) fail(`Impossible de mettre ${label} à jour (git pull) :\n${r.err}\nOuvre-le dans GitHub Desktop pour régler le problème.`);
  }

  // Version et nouveautés : arguments, sinon questions
  const args = process.argv.slice(2);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let next = args[0];
  let changelog = args[1];
  try {
    if (!next) {
      console.log(`\n  Nouvelle version :`);
      console.log(`    1 = correction   (${bump(appInfo.version, 'correction')})`);
      console.log(`    2 = nouveautés   (${bump(appInfo.version, 'nouveautes')})`);
      console.log(`    3 = grosse version (${bump(appInfo.version, 'majeure')})`);
      console.log(`    4 = version de test (${bump(appInfo.version, 'test')}) : seulement pour ceux qui reçoivent les versions de test`);
      next = (await rl.question('  Ton choix [1], ou un numéro précis : ')).trim() || '1';
    }
    next = { 1: 'correction', 2: 'nouveautes', 3: 'majeure', 4: 'test' }[next] || next;
    if (['correction', 'nouveautes', 'majeure', 'test'].includes(next)) next = bump(appInfo.version, next);
    next = next.replace(/^v/, '');
    if (!V.ANY.test(next)) fail(`« ${next} » n'est pas un numéro de version (format 1.2.3, ou 1.3.0-beta.1 pour une version de test).`);
    const isTest = V.isPrerelease(next);
    if (!newer(next, appInfo.version)) fail(`${next} doit être plus grand que la version actuelle (${appInfo.version}).`);
    const tag = `v${next}`;
    if (git(APP_DIR, ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]).out) fail(`Le tag ${tag} existe déjà sur GitHub.`);

    // Notes riches : notes-de-version.md du dépôt (Markdown, captures du dossier notes/)
    const notes = changelog ? null : readNotes(APP_DIR, { owner: appInfo.owner, repo: appInfo.repo, tag });
    if (notes) {
      changelog = notes.text;
      console.log(`  Notes de version lues dans ${path.basename(notes.file)} (${notes.text.split('\n').length} lignes).`);
    }
    if (!changelog) changelog = (await rl.question('  Qu\'est-ce qui change ? : ')).trim();
    if (!changelog) changelog = 'Corrections et améliorations.';
    // Une ligne pour le commit, le tag et la console
    const summary = notes ? notes.summary : changelog.split('\n')[0].slice(0, 120);

    const dirty = git(APP_DIR, ['status', '--porcelain']).out;
    console.log(`\n  ${c.b(appInfo.name + ' ' + appInfo.version + ' -> ' + next)}${isTest ? c.y(' (version de test)') : ''}  « ${summary} »`);
    if (dirty) {
      console.log(c.y(`  Ces modifications non enregistrées seront incluses dans la version :`));
      console.log(dirty.split('\n').slice(0, 12).map((l) => '    ' + l).join('\n') + (dirty.split('\n').length > 12 ? '\n    …' : ''));
    }
    if (!args.includes('--oui')) {
      const ok = (await rl.question('  Publier ? [O/n] : ')).trim().toLowerCase();
      if (ok && !['o', 'oui', 'y', 'yes'].includes(ok)) fail('Publication annulée, rien n\'a été modifié.');
    }
    rl.close();

    // 1. Version + tag
    console.log(`\n  [1/4] Version ${next}…`);
    // Préparation propre au logiciel (ex. AniQuizz : liste des illustrations téléchargées à la demande)
    const before = path.join(APP_DIR, 'scripts', 'avant-publication.js');
    if (fs.existsSync(before)) {
      const pre = spawnSync(process.execPath, [before, next], { cwd: APP_DIR, stdio: 'inherit' });
      if (pre.status !== 0) fail(`scripts/avant-publication.js a échoué : rien n'a été publié.`);
    }
    writeVersion(appInfo, next);
    if (notes) resetNotes(notes.file); // les images du dossier notes/ restent dans le tag
    git(APP_DIR, ['add', '-A']);
    git(APP_DIR, ['commit', '--quiet', '-m', `${appInfo.name} ${next} : ${summary}`]);
    git(APP_DIR, ['tag', '-a', tag, '-m', summary]);

    // 2. Envoi (branche et tag ensemble : tout ou rien)
    console.log('  [2/4] Envoi sur GitHub…');
    const push = git(APP_DIR, ['push', '--atomic', 'origin', 'HEAD:main', `refs/tags/${tag}`], { allowFail: true });
    if (!push.ok) {
      git(APP_DIR, ['tag', '-d', tag], { allowFail: true });
      git(APP_DIR, ['reset', '--soft', 'HEAD~1'], { allowFail: true });
      if (notes) fs.writeFileSync(notes.file, fs.readFileSync(notes.file, 'utf8') + '\n' + notes.text.replace(/https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/v[^/]+\//g, '') + '\n');
      fail(`L'envoi sur GitHub a échoué :\n${push.err}\nRien n'a été publié ; la nouvelle version reste préparée dans tes fichiers. Vérifie ta connexion à GitHub (GitHub Desktop) et relance.`);
    }

    // Publication groupée : le catalogue est mis à jour ensuite, en une fois, par maj-catalogue-lot.js
    if (args.includes('--sans-catalogue')) {
      console.log(`  Envoyé : ${entry.id} ${tag}`);
      return;
    }

    // 3. Attente de la Release
    console.log(`  [3/4] Attente de la Release ${tag}`);
    await waitForRelease(appInfo, tag, zipName);
    if (appInfo.mac) await waitForMac(appInfo, tag, zipName);

    // 4. Catalogue
    console.log('  [4/4] Mise à jour du catalogue…');
    await lockCatalog();
    git(EF_DIR, ['pull', '--ff-only', '--quiet', 'origin', 'main'], { allowFail: true });
    // Logiciel renommé : le catalogue prend le nouveau nom et le nouveau .exe avec cette version
    const { entry: upd } = await updateEntry(CATALOG, entry.id, tag, changelog, { beta: isTest, name: appInfo.name, executable: appInfo.executable });
    // Actualité dans le launcher (les versions de test restent discrètes)
    const hadNews = fs.existsSync(NEWS);
    if (!isTest) addNews(NEWS, { type: 'update', app: upd.id, version: upd.version, title: `${upd.name} ${next}`, text: changelog, date: upd.date });
    const pr = isTest ? upd.beta && upd.beta.patch : upd.patch;
    if (pr) console.log(`    Mise à jour légère depuis ${pr.from} : ${pr.size} au lieu de ${upd.size || 'tout le logiciel'}`);
    const check = spawnSync(process.execPath, [path.join(__dirname, 'verifier-catalogue.js')], { cwd: EF_DIR, encoding: 'utf8' });
    if (check.status !== 0) {
      git(EF_DIR, ['checkout', '--', 'catalog.json'], { allowFail: true });
      if (hadNews) git(EF_DIR, ['checkout', '--', 'news.json'], { allowFail: true });
      fail(`Le catalogue mis à jour ne passe pas le contrôle, il n'a pas été envoyé :\n${check.stdout}`);
    }
    git(EF_DIR, ['add', 'catalog.json', ...(fs.existsSync(NEWS) ? ['news.json'] : [])]);
    git(EF_DIR, ['commit', '--quiet', '-m', `Catalogue : ${upd.name} ${next}${isTest ? ' (version de test)' : ''}`]);
    const push2 = git(EF_DIR, ['push', 'origin', 'HEAD:main'], { allowFail: true });
    if (!push2.ok) fail(`Le catalogue est prêt mais n'a pas pu être envoyé :\n${push2.err}\nEnvoie-le avec GitHub Desktop (dépôt ednid-factory, bouton Push).`);

    const r = isTest ? upd.beta : upd;
    console.log(c.g(`\n  ✓ ${upd.name} ${r.version} est publié${isTest ? ' en version de test' : ''}.`));
    console.log(`    Zip       : ${r.download}`);
    console.log(`    SHA-256   : ${r.sha256}`);
    console.log(
      isTest
        ? '    Seuls les launchers avec « Recevoir les versions de test » coché pour ce logiciel la reçoivent.\n'
        : '    Les launchers l\'installent automatiquement (ou la proposent) dans l\'heure.\n'
    );
  } finally {
    rl.close();
  }
}

main().catch((e) => {
  console.error('\n  ' + c.r('✗ ' + (e instanceof Stop ? e.message : e.stack || e.message)).replace(/\n/g, '\n    '));
  process.exitCode = 1;
});
