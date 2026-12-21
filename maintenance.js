// Ednid Factory — journal, vérification des fichiers et réparation.
// Module Node pur (pas d'Electron) : testé par scripts/test-maintenance.js.
'use strict';
// Dans Electron, « fs » ouvre les archives .asar comme des dossiers (app.asar…).
// Ici on veut les fichiers tels qu'ils sont sur le disque : « original-fs ».
let fs;
try {
  fs = require('original-fs');
} catch {
  fs = require('fs'); // hors Electron (tests)
}
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

// ---------------------------------------------------------------------------
// Journal : erreurs et événements d'installation / de lancement, par logiciel
// ---------------------------------------------------------------------------
const JOURNAL_MAX = 40; // entrées gardées par logiciel

function createJournal(file) {
  let data = {};
  let timer = null;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    data = {};
  }
  function save() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      fsp.mkdir(path.dirname(file), { recursive: true })
        .then(() => fsp.writeFile(file, JSON.stringify(data, null, 1), 'utf8'))
        .catch(() => {});
    }, 300);
  }
  return {
    /** level : 'error' | 'warn' | 'info' ; type : install, update, launch, crash, repair, rollback… */
    add(id, { level = 'info', type, message, code = null, version = null }) {
      const list = (data[id] = data[id] || []);
      list.unshift({ at: new Date().toISOString(), level, type, message: String(message || ''), code, version });
      if (list.length > JOURNAL_MAX) list.length = JOURNAL_MAX;
      save();
      return list[0];
    },
    get: (id) => data[id] || [],
    all: () => data,
    clear(id) {
      delete data[id];
      save();
    },
    flush() {
      clearTimeout(timer);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 1), 'utf8');
    },
  };
}

// Codes de sortie Windows fréquents -> explication lisible
const EXIT_CODES = {
  0xc0000005: "accès mémoire interdit (le logiciel a planté)",
  0xc0000135: 'un fichier DLL est introuvable (installation incomplète : essaie « Réparer »)',
  0xc000007b: 'un fichier du logiciel est abîmé ou incompatible (essaie « Réparer »)',
  0xc0000142: "le logiciel n'a pas pu démarrer (DLL qui refuse de s'initialiser)",
  0xc0000409: 'arrêt de sécurité du logiciel (dépassement de mémoire détecté)',
  0xc00000fd: 'dépassement de pile (le logiciel a planté)',
  0xe0434352: 'erreur .NET non gérée',
  0x40010004: 'fermé de force (Gestionnaire des tâches ou arrêt de Windows)',
  1: 'le logiciel signale une erreur (code 1)',
};

function describeExitCode(code, signal) {
  if (signal) return `arrêté par le signal ${signal}`;
  if (code === null || code === undefined) return 'arrêt inconnu';
  const u = code >>> 0;
  const hex = '0x' + u.toString(16).toUpperCase().padStart(8, '0');
  const known = EXIT_CODES[u];
  return known ? `${known} [${u > 255 ? hex : code}]` : `code de sortie ${code}${u > 255 ? ` (${hex})` : ''}`;
}

// ---------------------------------------------------------------------------
// Manifeste : liste des fichiers livrés avec leur taille et leur empreinte
// ---------------------------------------------------------------------------
const MANIFEST = '.ednid-manifest.json';

// Liens symboliques (les .app en contiennent ; aucun dans les paquets Windows) : { chemin: cible }
async function walkLinks(dir, base = dir, out = {}) {
  for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) out[path.relative(base, full).split(path.sep).join('/')] = await fsp.readlink(full);
    else if (ent.isDirectory()) await walkLinks(full, base, out);
  }
  return out;
}

async function walk(dir, base = dir, out = []) {
  for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full, base, out);
    else if (ent.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * Calcule le manifeste de dir et l'écrit dans dir/.ednid-manifest.json.
 * known : liste déjà vérifiée (mise à jour légère), pour ne pas tout recalculer.
 */
async function writeManifest(dir, meta = {}, known = null) {
  let files = {};
  if (known) files = { ...known };
  else {
    for (const rel of (await walk(dir)).sort()) {
      if (rel === MANIFEST) continue;
      const full = path.join(dir, rel);
      files[rel] = { size: (await fsp.stat(full)).size, sha256: await hashFile(full) };
    }
  }
  const links = process.platform === 'win32' ? {} : await walkLinks(dir);
  const manifest = { ...meta, createdAt: new Date().toISOString(), files, ...(Object.keys(links).length ? { links } : {}) };
  await fsp.writeFile(path.join(dir, MANIFEST), JSON.stringify(manifest), 'utf8');
  return manifest;
}

async function readManifest(dir) {
  try {
    return JSON.parse(await fsp.readFile(path.join(dir, MANIFEST), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Compare les fichiers de dir au manifeste. Les fichiers en plus (réglages,
 * données créées par le logiciel) sont ignorés : on ne touche qu'aux fichiers livrés.
 */
async function verifyDir(dir, manifest, onProgress) {
  const missing = [];
  const changed = [];
  const names = Object.keys(manifest.files);
  let i = 0;
  for (const rel of names) {
    const want = manifest.files[rel];
    const full = path.join(dir, ...rel.split('/'));
    let st = null;
    try {
      st = await fsp.stat(full);
    } catch {
      /* absent */
    }
    if (!st || !st.isFile()) missing.push(rel);
    else if (st.size !== want.size || (await hashFile(full)) !== want.sha256) changed.push(rel);
    if (onProgress) onProgress(++i, names.length);
  }
  for (const [rel, target] of Object.entries(manifest.links || {})) {
    const cur = await fsp.readlink(path.join(dir, ...rel.split('/'))).catch(() => null);
    if (cur === null) missing.push(rel);
    else if (cur !== target) changed.push(rel);
  }
  return { ok: !missing.length && !changed.length, missing, changed, total: names.length };
}

/** Recopie depuis srcDir les fichiers listés (et seulement eux) dans dstDir. */
async function restoreFiles(srcDir, dstDir, rels) {
  for (const rel of rels) {
    const parts = rel.split('/');
    const from = path.join(srcDir, ...parts);
    const to = path.join(dstDir, ...parts);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
  }
}

// ---------------------------------------------------------------------------
// Mise à jour légère : le paquet ne contient que les fichiers modifiés ou ajoutés,
// plus .ednid-patch.json = { from, to, files: { chemin: { size, sha256 } } } (TOUS les
// fichiers de la nouvelle version). Les fichiers inchangés sont recopiés depuis la
// version installée ; ceux qui ne sont plus dans la liste disparaissent.
// ---------------------------------------------------------------------------
const PATCH_INFO = '.ednid-patch.json';

// Chemin relatif sûr (pas de « .. », pas de chemin absolu ni de lecteur)
const safeRel = (rel) => typeof rel === 'string' && rel.length > 0 && rel.length < 400 && !/(^|\/)\.\.(\/|$)|^[/\\]|^[a-zA-Z]:|\\|\0/.test(rel);

/**
 * Construit newDir = version installée (curDir) + paquet léger extrait (patchDir).
 * Vérifie chaque fichier (taille et SHA-256) : en cas d'écart, lève une erreur
 * (le launcher retombe alors sur le téléchargement complet). Renvoie les infos du paquet.
 */
async function applyPatch(curDir, patchDir, newDir, { from } = {}) {
  let info;
  try {
    info = JSON.parse(await fsp.readFile(path.join(patchDir, PATCH_INFO), 'utf8'));
  } catch {
    throw new Error('paquet de mise à jour légère illisible');
  }
  if (!info || !info.files || typeof info.files !== 'object' || !Object.keys(info.files).length) throw new Error('paquet de mise à jour légère vide');
  if (from && info.from && info.from !== from) throw new Error(`paquet prévu pour la version ${info.from}, pas ${from}`);
  await fsp.mkdir(newDir, { recursive: true });
  let fromPatch = 0;
  for (const [rel, want] of Object.entries(info.files)) {
    if (!safeRel(rel) || rel === MANIFEST || rel === PATCH_INFO) throw new Error(`chemin refusé dans le paquet : ${rel}`);
    if (!want || !Number.isFinite(want.size) || !/^[a-f0-9]{64}$/.test(String(want.sha256))) throw new Error(`liste incorrecte pour ${rel}`);
    const parts = rel.split('/');
    const inPatch = path.join(patchDir, ...parts);
    const st = await fsp.stat(inPatch).catch(() => null);
    const src = st && st.isFile() ? inPatch : path.join(curDir, ...parts);
    if (src === inPatch) fromPatch++;
    const dst = path.join(newDir, ...parts);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    try {
      await fsp.copyFile(src, dst);
    } catch (e) {
      throw new Error(`fichier ${rel} introuvable (${e.code || e.message})`);
    }
  }
  const check = await verifyDir(newDir, { files: info.files });
  if (!check.ok) {
    const bad = [...check.missing, ...check.changed];
    throw new Error(`${bad.length} fichier(s) ne correspondent pas à la nouvelle version (${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''})`);
  }
  return { ...info, fromPatch, total: Object.keys(info.files).length };
}

module.exports = {
  createJournal,
  describeExitCode,
  MANIFEST,
  PATCH_INFO,
  applyPatch,
  writeManifest,
  readManifest,
  verifyDir,
  restoreFiles,
  hashFile,
};
