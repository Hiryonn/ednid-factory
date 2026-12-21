// Ednid Factory — ce qui change d'un système à l'autre (Windows, Mac).
// Module Node pur (pas d'Electron) : testé par scripts/test-mac.js, aussi sous Windows
// (le système et le processeur sont des paramètres).
//
// Sur Mac, un logiciel est un dossier « Nom.app » : le catalogue le décrit dans « mac » :
//   "mac": {
//     "version": "1.3.0",                       // peut être en retard sur la version Windows
//     "executable": "AniDeck.app",
//     "arm64": { "download": "…-mac-arm64.zip", "sha256": "…", "size": "110 Mo" },   // Apple Silicon
//     "x64":   { "download": "…-mac-x64.zip",   "sha256": "…", "size": "115 Mo" }    // Intel
//   }
// Les launchers Windows ne lisent pas ce champ.
'use strict';
let fs;
try {
  fs = require('original-fs');
} catch {
  fs = require('fs'); // hors Electron (tests)
}
const path = require('path');
const { spawn } = require('child_process');

const MAC_OS = 'macOS 11 ou plus récent';

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------
/** Paquet Mac d'une version (stable ou de test) pour ce processeur, ou null. */
function macRelease(mac, arch) {
  if (!mac || typeof mac !== 'object' || !mac.version || !mac.executable) return null;
  // Un Mac Apple Silicon sait ouvrir un logiciel Intel (Rosetta), pas l'inverse
  const pkg = mac[arch] || (arch === 'arm64' ? mac.x64 : null);
  if (!pkg || !pkg.download) return null;
  return { version: mac.version, executable: mac.executable, download: pkg.download, sha256: pkg.sha256, ...(pkg.size ? { size: pkg.size } : {}) };
}

/** Catalogue vu depuis ce système. Inchangé sous Windows. */
function forPlatform(apps, platform = process.platform, arch = process.arch) {
  if (platform !== 'darwin') return apps;
  return apps.map((a) => {
    if (!a || typeof a !== 'object') return a;
    const { mac, beta, patch, download, sha256, size, diskSpace, ...rest } = a;
    const rel = macRelease(mac, arch);
    const macBeta = beta && macRelease(beta.mac, arch);
    const out = { ...rest };
    if (a.requirements && typeof a.requirements === 'object' && !Array.isArray(a.requirements)) out.requirements = { ...a.requirements, os: MAC_OS };
    if (!rel) return { ...out, unavailable: true }; // affiché, mais pas installable
    Object.assign(out, rel);
    if (macBeta) {
      const { mac: _m, patch: _p, ...b } = beta;
      out.beta = { ...b, ...macBeta };
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// Dossiers
// ---------------------------------------------------------------------------
/**
 * Dossiers par défaut. Sur Mac, « Documents » est à éviter : macOS demande une autorisation
 * pour y lire, et iCloud y synchronise (et décharge) les fichiers.
 */
function defaultDirs({ home, documents }, platform = process.platform) {
  if (platform === 'darwin') {
    return { install: path.join(home, 'Applications', 'Ednid Factory'), games: path.join(home, 'Ednid Factory', 'Jeux') };
  }
  return { install: path.join(documents, 'Ednid Factory', 'Logiciels'), games: path.join(documents, 'Ednid Factory', 'Jeux') };
}

// ---------------------------------------------------------------------------
// Logiciels Mac (.app)
// ---------------------------------------------------------------------------
const isBundle = (exe) => /\.app[\\/]?$/i.test(String(exe || ''));

/** Valeur texte d'un Info.plist (format XML, celui d'electron-builder). */
function plistValue(xml, key) {
  const m = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(String(xml || ''));
  return m ? m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null;
}

/** Fichier .icns d'un .app, ou null. */
function bundleIcon(app) {
  try {
    const name = plistValue(fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8'), 'CFBundleIconFile');
    if (!name || /[\\/]/.test(name)) return null;
    const file = path.join(app, 'Contents', 'Resources', /\.icns$/i.test(name) ? name : `${name}.icns`);
    return fs.existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/**
 * Ouvre un .app par LaunchServices (« open »), comme un double clic : le logiciel demande
 * ses propres autorisations (micro, caméra) au lieu de celles du launcher.
 *   -n : nouvelle instance (un logiciel à instance unique réaffiche sa fenêtre et reçoit les options)
 *   -W : « open » reste ouvert jusqu'à la fermeture du logiciel, on sait donc quand il se ferme
 * Le logiciel reçoit les variables d'environnement de « open ».
 * Renvoie { proc }, { done: true } (déjà refermé) ou { error }.
 */
function openBundle(app, args, env, wait = 1500) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn('/usr/bin/open', ['-n', '-W', '-a', app, ...(args.length ? ['--args', ...args] : [])], {
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
        env,
      });
    } catch (e) {
      return resolve({ error: e });
    }
    let err = '';
    let settled = false;
    const settle = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => settle({ proc: p }), wait);
    p.stderr.on('data', (d) => (err = (err + d).slice(0, 2000)));
    p.on('error', (e) => settle({ error: e }));
    p.on('close', (code) => settle(code ? { error: Object.assign(new Error(err.trim() || `open : code ${code}`), { code: 'EOPEN' }) } : { done: true }));
  });
}

// ---------------------------------------------------------------------------
// Processus en cours (Mac)
// ---------------------------------------------------------------------------
/** Sortie de « ps -axww -o pid=,comm= » -> [{ pid, path }] (comm = chemin complet sur Mac). */
function parsePs(out) {
  const list = [];
  for (const line of String(out || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\/.*?)\s*$/.exec(line);
    if (m) list.push({ pid: Number(m[1]), path: m[2] });
  }
  return list;
}

/** Processus en cours, ou null si « ps » échoue. */
function listMacProcesses() {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn('/bin/ps', ['-axww', '-o', 'pid=,comm=']);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => resolve(null));
    p.on('close', (code) => resolve(code ? null : parsePs(out)));
  });
}

/** Processus dont le programme est dans dir ; name = nom du .app principal, pas de ses « Helper ». */
function processesUnder(list, dir) {
  const prefix = dir.replace(/\/+$/, '') + '/';
  return (list || [])
    .filter((p) => p.path.toLowerCase().startsWith(prefix.toLowerCase()))
    .map((p) => {
      const rel = p.path.slice(prefix.length);
      const m = /(?:^|\/)([^/]+)\.app\//i.exec(rel);
      return { pid: p.pid, name: m ? m[1] : path.posix.basename(rel), helper: /\.app\/.*\.app\//i.test(rel) };
    });
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Demande au logiciel de se fermer (il peut enregistrer), puis force après 5 s. */
async function stopMacProcesses(list) {
  const kill = (pid, sig) => {
    try {
      process.kill(pid, sig);
    } catch {
      /* déjà fermé */
    }
  };
  for (const p of list) if (!p.helper) kill(p.pid, 'SIGTERM');
  for (let i = 0; i < 25 && list.some((p) => alive(p.pid)); i++) await new Promise((r) => setTimeout(r, 200));
  for (const p of list) if (alive(p.pid)) kill(p.pid, 'SIGKILL');
}

// ---------------------------------------------------------------------------
// Messages et mise à jour du launcher (Mac)
// ---------------------------------------------------------------------------
/** Pourquoi macOS n'a pas ouvert ce logiciel. */
function explainMacFailure(exe, err, { repairable = false } = {}) {
  const name = path.basename(exe).replace(/\.app$/i, '');
  const repair = repairable ? ' Clique sur « 🔧 Réparer ».' : '';
  if (!fs.existsSync(exe)) return `${name} a disparu du dossier d'installation.${repair}`;
  if (!isBundle(exe)) {
    try {
      const fd = fs.openSync(exe, 'r');
      const buf = Buffer.alloc(2);
      fs.readSync(fd, buf, 0, 2, 0);
      fs.closeSync(fd);
      if (buf.toString('latin1') === 'MZ') return `${name} est un programme Windows : il ne peut pas s'ouvrir sur un Mac.`;
    } catch {
      /* illisible : message général */
    }
  }
  const detail = (err && err.message) || 'raison inconnue';
  return `macOS a refusé d'ouvrir ${name}. Regarde dans Réglages Système > Confidentialité et sécurité si un bouton « Ouvrir quand même » est proposé, puis réessaie.${repair} (Détail technique : ${detail})`;
}

/** Équipe Apple qui a signé l'app, d'après « codesign -dv ». null : signature locale ou absente. */
function teamFromCodesign(out) {
  const m = /^TeamIdentifier=(\S+)$/m.exec(String(out || ''));
  return m && /^[A-Z0-9]{10}$/.test(m[1]) ? m[1] : null;
}

/**
 * Le launcher est-il signé avec un compte développeur Apple ? Sans cela, macOS refuse les mises
 * à jour automatiques (Squirrel.Mac) : le launcher propose alors de télécharger la nouvelle version.
 */
function signedByTeam(execPath) {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn('/usr/bin/codesign', ['-dv', path.resolve(execPath, '..', '..', '..')]);
    p.stderr.on('data', (d) => (out += d));
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => resolve(false));
    p.on('close', () => resolve(!!teamFromCodesign(out)));
  });
}

const versionFromYml = (yml) => (/^version:\s*['"]?(\d+\.\d+\.\d+[0-9A-Za-z.-]*)['"]?\s*$/m.exec(String(yml || '')) || [])[1] || null;
const launcherDmg = (repoUrl, version, arch) => `${repoUrl}/releases/download/v${version}/Ednid-Factory-${version}-mac-${arch}.dmg`;

module.exports = {
  forPlatform,
  macRelease,
  defaultDirs,
  isBundle,
  plistValue,
  bundleIcon,
  openBundle,
  parsePs,
  listMacProcesses,
  processesUnder,
  stopMacProcesses,
  explainMacFailure,
  teamFromCodesign,
  signedByTeam,
  versionFromYml,
  launcherDmg,
};
