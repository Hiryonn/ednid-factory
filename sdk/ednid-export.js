// ednid-export.js — à copier dans tes éditeurs (Ednid Emblem Studio, Ednid Monster Studio…)
// Exporte un jeu compilé vers le dossier surveillé par le launcher Ednid Factory.
//
// Utilisation (dans le processus principal Electron de l'éditeur) :
//   const { exportToLauncher } = require('./ednid-export');
//   await exportToLauncher({
//     buildDir: 'C:/chemin/vers/le/build',  // dossier contenant Game.exe et ses fichiers
//     name: 'Mon fangame',
//     executable: 'Game.exe',
//     madeWith: 'ednid-pokemon-studio',      // id du logiciel dans catalog.json
//     version: '0.1.0',
//     author: 'Ednid',
//     description: 'Mon premier jeu',
//     cover: 'C:/…/cover.png',               // optionnel (image carrée/portrait)
//     banner: 'C:/…/banner.png',             // optionnel (image large)
//
//     // Facultatif, pour profiter du launcher sans code en plus :
//     saves: '%APPDATA%/MonFangame/Save',    // dossier des sauvegardes -> synchronisées en ligne
//                                            // (ou relatif au dossier du jeu, ex. 'save')
//     achievements: [                         // succès (débloqués par le jeu avec sdk/ednid-game.js)
//       { id: 'chap1', name: 'Premier chapitre', description: 'Terminer le chapitre 1' },
//       { id: 'secret', name: '???', description: '', hidden: true },
//     ],
//     atelier: true,                          // proposer de publier le jeu dans l'Atelier
//   });
//
// Le temps de jeu et « joue à … » pour les amis fonctionnent tout seuls dès que le
// jeu est lancé depuis Ednid Factory (ou son raccourci). Pour les succès et un texte
// de présence (« Chapitre 3 »), le jeu appelle sdk/ednid-game.js : à intégrer une seule
// fois dans le moteur de l'éditeur, tous les jeux exportés en profitent ensuite.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

function defaultGamesDir() {
  // Même dossier par défaut que le launcher. S'il a été changé dans les paramètres
  // du launcher, on le lit dans library.json.
  const appData = process.env.APPDATA || path.join(os.homedir(), ...(process.platform === 'darwin' ? ['Library', 'Application Support'] : ['AppData', 'Roaming']));
  for (const folder of ['Ednid Factory', 'ednid-factory']) {
    try {
      const lib = JSON.parse(fs.readFileSync(path.join(appData, folder, 'library.json'), 'utf8'));
      if (lib.gamesDir) return lib.gamesDir;
    } catch {}
  }
  return path.join(os.homedir(), ...(process.platform === 'darwin' ? [] : ['Documents']), 'Ednid Factory', 'Jeux');
}

function slug(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'jeu';
}

function cleanAchievements(list) {
  if (!Array.isArray(list)) return undefined;
  const seen = new Set();
  const out = [];
  for (const a of list) {
    if (!a || typeof a.id !== 'string' || !/^[\w.-]{1,64}$/.test(a.id) || seen.has(a.id)) {
      throw new Error(`Succès incorrect : ${JSON.stringify(a)} (id : lettres, chiffres, . _ -, unique)`);
    }
    seen.add(a.id);
    out.push({ id: a.id, name: String(a.name || a.id), description: String(a.description || ''), ...(a.hidden ? { hidden: true } : {}) });
  }
  return out;
}

async function exportToLauncher(opts) {
  const gamesDir = opts.gamesDir || defaultGamesDir();
  const dest = path.join(gamesDir, slug(opts.name));
  const achievements = cleanAchievements(opts.achievements);

  // Sauvegardes rangées DANS le dossier du jeu : gardées d'un export à l'autre
  const keepSaves = opts.saves && !/^%/.test(opts.saves) && !path.isAbsolute(opts.saves) ? path.join(dest, opts.saves) : null;
  const parked = keepSaves && fs.existsSync(keepSaves) ? path.join(gamesDir, `.${slug(opts.name)}-saves-${Date.now()}`) : null;
  if (parked) await fsp.rename(keepSaves, parked);

  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.mkdir(dest, { recursive: true });
  await fsp.cp(opts.buildDir, dest, { recursive: true });
  if (parked) {
    await fsp.rm(keepSaves, { recursive: true, force: true });
    await fsp.mkdir(path.dirname(keepSaves), { recursive: true });
    await fsp.rename(parked, keepSaves);
  }

  const manifest = {
    name: opts.name,
    executable: opts.executable || 'Game.exe',
    madeWith: opts.madeWith,
    version: opts.version || '1.0.0',
    author: opts.author || '',
    description: opts.description || '',
    ...(opts.saves ? { saves: String(opts.saves) } : {}),
    ...(achievements && achievements.length ? { achievements } : {}),
    ...(opts.atelier ? { atelier: true } : {}),
  };
  for (const key of ['cover', 'banner']) {
    if (opts[key]) {
      const file = key + path.extname(opts[key]);
      await fsp.copyFile(opts[key], path.join(dest, file));
      manifest[key] = file;
    }
  }
  await fsp.writeFile(path.join(dest, 'ednid-game.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return dest; // le launcher détecte le jeu tout seul
}

module.exports = { exportToLauncher, defaultGamesDir };
