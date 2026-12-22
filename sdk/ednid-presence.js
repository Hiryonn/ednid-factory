// ednid-presence.js — à copier dans tes logiciels (Electron / Node).
// Dit au launcher Ednid Factory ce que fait l'utilisateur, pour ses amis :
// « Édite la carte 3 », « Écoute Shadow is the Light », « Regarde Frieren S1 É4 ».
// Le launcher affiche ça dans la liste d'amis, dans le fil et dans Midcord.
//
//   const presence = require('./ednid-presence');
//   presence.setActivity({ details: 'Édite la carte 3', state: 'Projet : Mon fangame' });
//   presence.setActivity({ details: 'Écoute Shadow is the Light', state: 'Album : …', startedAt: Date.now() });
//   // Jeu multijoueur : bouton « Rejoindre » chez les amis
//   presence.setActivity({ details: 'Partie en ligne', state: '2 / 4 joueurs', join: { secret: 'salon-8f2a', label: 'Rejoindre' } });
//   presence.clearActivity();
//   presence.unlockAchievement({ id: 'premiere-carte', name: 'Cartographe', description: 'Créer sa première carte' });
//
// Rejoindre : quand un ami clique sur « Rejoindre », son launcher lance ton jeu avec
// l'argument --ednid-join=<secret>. Lis-le avec presence.joinSecret(process.argv)
// (au démarrage, et dans app.on('second-instance', (_e, argv) => …) si le jeu est déjà ouvert).
//
// Sans launcher (ou launcher fermé), les appels ne font rien et ne lèvent jamais d'erreur.
// Autre langage (Go, C#…) : envoie le même JSON en POST sur http://127.0.0.1:<port>/v1/activity
// avec "Content-Type: application/json" et le champ "exe" = chemin complet de ton .exe ;
// le port est dans %APPDATA%\Ednid Factory\presence.json (47615 par défaut).
// Source unique : ednid-factory/sdk. Ne modifie pas les copies dans les logiciels :
// corrige ici puis lance « npm run sdk » dans ednid-factory (voir sdk/README.md).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const DEFAULT_PORT = 47615;
const HEARTBEAT = 30 * 1000; // le launcher efface une activité sans nouvelles

function readPort() {
  const appData = process.env.APPDATA || path.join(os.homedir(), ...(process.platform === 'darwin' ? ['Library', 'Application Support'] : ['AppData', 'Roaming']));
  for (const folder of ['Ednid Factory', 'ednid-factory']) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(appData, folder, 'presence.json'), 'utf8'));
      if (Number.isInteger(j.port)) return j.port;
    } catch {
      /* launcher jamais lancé */
    }
  }
  return DEFAULT_PORT;
}

function post(route, body) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify({ exe: process.execPath, ...body }), 'utf8');
    const port = readPort();
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: route,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, Host: `127.0.0.1:${port}` },
        timeout: 2000,
      },
      (res) => {
        let out = '';
        res.on('data', (c) => (out += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(out));
          } catch {
            resolve({ ok: false });
          }
        });
      }
    );
    req.on('error', () => resolve({ ok: false, error: 'launcher-absent' }));
    req.on('timeout', () => req.destroy());
    req.end(data);
  });
}

let current = null;
let timer = null;

/**
 * activity : { details, state, startedAt, join: { secret, label } }
 *   details   : ce que fait l'utilisateur (« Édite la carte 3 »), 128 caractères max
 *   state     : précision (« Projet : Mon fangame »), facultatif
 *   startedAt : début (ms ou s) pour afficher « depuis 12 min », facultatif
 *   join      : pour un jeu, invitation que les amis peuvent rejoindre, facultatif
 *               (secret : lettres, chiffres et . _ : ~ - uniquement)
 * options.app : id du logiciel dans le catalogue, si l'exécutable n'est pas dans le dossier du launcher
 */
function setActivity(activity, options = {}) {
  current = { ...(activity || {}), ...(options.app ? { app: options.app } : {}) };
  clearInterval(timer);
  timer = setInterval(() => current && post('/v1/activity', current), HEARTBEAT);
  if (timer.unref) timer.unref();
  return post('/v1/activity', current);
}

function clearActivity(options = {}) {
  current = null;
  clearInterval(timer);
  timer = null;
  return post('/v1/activity/clear', options.app ? { app: options.app } : {});
}

/** achievement : { id, name, description } — id : lettres, chiffres, . _ - (64 max) */
function unlockAchievement(achievement, options = {}) {
  return post('/v1/achievement', { ...(achievement || {}), ...(options.app ? { app: options.app } : {}) });
}

/** Secret reçu quand un ami a cliqué sur « Rejoindre » (ou null) */
function joinSecret(argv = process.argv) {
  const a = (argv || []).find((x) => String(x).startsWith('--ednid-join='));
  return a ? String(a).slice('--ednid-join='.length) : null;
}

module.exports = { setActivity, clearActivity, unlockAchievement, joinSecret };
