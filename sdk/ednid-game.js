// ednid-game.js — à intégrer UNE fois dans le moteur de tes éditeurs (le code commun
// à tous les jeux exportés). Fonctionne dans un jeu Node, Electron ou NW.js.
// Sans Ednid Factory (jeu lancé autrement), toutes les fonctions ne font rien.
//
//   const ednid = require('./ednid-game');
//   ednid.unlock('chap1');                 // succès déclaré dans ednid-game.json
//   ednid.setPresence('Chapitre 3 — Le pont'); // vu par les amis : « joue à Mon jeu — Chapitre 3 »
//   ednid.saveDir();                       // dossier de sauvegarde synchronisé (ou null)
//
// Le launcher lance le jeu avec EDNID_GAME_ID et EDNID_DATA_DIR : ce fichier y écrit
// succes.json et presence.json, que le launcher lit toutes les 5 secondes.
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = process.env.EDNID_DATA_DIR || null;
const available = !!(DIR && process.env.EDNID_GAME_ID);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(name, data) {
  if (!available) return false;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, name);
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file); // jamais de fichier à moitié écrit
    return true;
  } catch {
    return false;
  }
}

/** Débloque un succès (une seule fois). Renvoie true s'il vient d'être débloqué. */
function unlock(id) {
  if (!available || typeof id !== 'string' || !/^[\w.-]{1,64}$/.test(id)) return false;
  const data = readJson(path.join(DIR, 'succes.json'), { unlocked: {} });
  data.unlocked = data.unlocked && typeof data.unlocked === 'object' && !Array.isArray(data.unlocked) ? data.unlocked : {};
  if (data.unlocked[id]) return false;
  data.unlocked[id] = new Date().toISOString();
  return writeJson('succes.json', data);
}

function isUnlocked(id) {
  if (!available) return false;
  const data = readJson(path.join(DIR, 'succes.json'), {});
  return !!(data.unlocked && data.unlocked[id]);
}

/** Texte de présence montré aux amis (80 caractères max). Vide pour l'effacer. */
function setPresence(text) {
  return writeJson('presence.json', { text: String(text || '').slice(0, 80), at: Date.now() });
}
const clearPresence = () => setPresence('');

/** Dossier de sauvegarde déclaré dans ednid-game.json (synchronisé en ligne par le launcher). */
const saveDir = () => process.env.EDNID_SAVE_DIR || null;

module.exports = { available, unlock, isUnlocked, setPresence, clearPresence, saveDir };
