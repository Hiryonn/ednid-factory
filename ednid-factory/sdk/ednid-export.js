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
//   });

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

function defaultGamesDir() {
  // Même dossier par défaut que le launcher. S'il a été changé dans les paramètres
  // du launcher, on le lit dans library.json.
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  for (const folder of ['Ednid Factory', 'ednid-factory']) {
    try {
      const lib = JSON.parse(fs.readFileSync(path.join(appData, folder, 'library.json'), 'utf8'));
      if (lib.gamesDir) return lib.gamesDir;
    } catch {}
  }
  return path.join(os.homedir(), 'Documents', 'Ednid Factory', 'Jeux');
}

function slug(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'jeu';
}

async function exportToLauncher(opts) {
  const gamesDir = opts.gamesDir || defaultGamesDir();
  const dest = path.join(gamesDir, slug(opts.name));

  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.mkdir(dest, { recursive: true });
  await fsp.cp(opts.buildDir, dest, { recursive: true });

  const manifest = {
    name: opts.name,
    executable: opts.executable || 'Game.exe',
    madeWith: opts.madeWith,
    version: opts.version || '1.0.0',
    author: opts.author || '',
    description: opts.description || '',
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
