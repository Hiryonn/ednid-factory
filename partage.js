// Ednid Factory — partage des jeux (GitHub), liens de partage, sauvegardes cloud.
// Module Node pur (pas d'Electron) : testé par scripts/test-partage.js.
'use strict';
let fs;
try {
  fs = require('original-fs'); // les jeux peuvent contenir des .asar
} catch {
  fs = require('fs');
}
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

// Adresses (remplaçables pour les tests)
const GH_WEB = () => process.env.EDNID_GITHUB_WEB || 'https://github.com';
const GH_API = () => process.env.EDNID_GITHUB_API || 'https://api.github.com';
const GH_UPLOADS = () => process.env.EDNID_GITHUB_UPLOADS || 'https://uploads.github.com';
const SHARE_PAGE = 'https://hiryonn.github.io/ednid-factory/jeu.html';
const PROTOCOL = 'ednidfactory';
const REPO = 'ednid-jeux';

const slug = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'jeu';

// ---------------------------------------------------------------------------
// Connexion GitHub sans mot de passe (« device flow ») : l'utilisateur tape un
// code sur github.com, le launcher reçoit un jeton limité aux dépôts publics.
// ---------------------------------------------------------------------------
async function form(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Ednid-Factory' },
    body: new URLSearchParams(body).toString(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok && !j.error) throw new Error(`GitHub a répondu HTTP ${res.status}`);
  return j;
}

async function deviceStart(clientId) {
  const j = await form(`${GH_WEB()}/login/device/code`, { client_id: clientId, scope: 'public_repo' });
  if (j.error) throw new Error(j.error_description || j.error);
  return { deviceCode: j.device_code, userCode: j.user_code, url: j.verification_uri, interval: j.interval || 5, expiresIn: j.expires_in || 900 };
}

/** Attend que l'utilisateur ait saisi le code. Renvoie le jeton. */
async function devicePoll(clientId, start, { signal, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let wait = start.interval * 1000;
  const end = Date.now() + start.expiresIn * 1000;
  while (Date.now() < end) {
    await sleep(wait);
    if (signal && signal.aborted) throw new Error('Annulé');
    const j = await form(`${GH_WEB()}/login/oauth/access_token`, {
      client_id: clientId,
      device_code: start.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    if (j.access_token) return j.access_token;
    if (j.error === 'authorization_pending') continue;
    if (j.error === 'slow_down') {
      wait += 5000;
      continue;
    }
    if (j.error === 'access_denied') throw new Error('Connexion refusée sur GitHub.');
    if (j.error === 'expired_token') break;
    throw new Error(j.error_description || j.error || 'Connexion GitHub impossible');
  }
  throw new Error('Le code a expiré : recommence la connexion à GitHub.');
}

async function gh(token, method, url, body) {
  const res = await fetch(url.startsWith('http') ? url : GH_API() + url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Ednid-Factory',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const j = await res.json().catch(() => null);
  if (res.status === 404) return null;
  if (res.status === 401) throw Object.assign(new Error('Connexion GitHub expirée : reconnecte ton compte GitHub.'), { code: 'GITHUB_AUTH' });
  if (!res.ok) throw new Error(`GitHub : ${(j && j.message) || 'HTTP ' + res.status}`);
  return j;
}

const githubUser = (token) => gh(token, 'GET', '/user');

/** Dépôt public « ednid-jeux » du créateur (créé s'il n'existe pas). */
async function ensureRepo(token, login) {
  const repo = await gh(token, 'GET', `/repos/${login}/${REPO}`);
  if (repo) return repo;
  return gh(token, 'POST', '/user/repos', {
    name: REPO,
    description: 'Jeux partagés avec Ednid Factory',
    auto_init: true, // une Release a besoin d'au moins un commit
    has_issues: false,
    has_wiki: false,
    has_projects: false,
  });
}

// ---------------------------------------------------------------------------
// Zip du dossier d'un jeu (le .exe à la racine, comme les logiciels du catalogue)
// ---------------------------------------------------------------------------
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, ...opts });
    let err = '';
    if (p.stderr) p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `${cmd} a échoué`))));
  });
}

async function zipDir(dir, zipPath) {
  await fsp.rm(zipPath, { force: true });
  const attempts =
    process.platform === 'win32'
      ? [
          ['tar', ['-a', '-c', '-f', zipPath, '-C', dir, '.']], // bsdtar de Windows 10/11
          ['powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(dir, '*').replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`]],
        ]
      : [['zip', ['-q', '-r', zipPath, '.'], { cwd: dir }]];
  let last;
  for (const [cmd, args, opts] of attempts) {
    try {
      await run(cmd, args, opts);
      if (fs.existsSync(zipPath)) return zipPath;
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error('Impossible de créer le zip');
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Envoie un fichier (corps brut) avec suivi de progression. Renvoie le JSON de la réponse. */
function uploadFile(url, file, headers, onProgress) {
  return new Promise((resolve, reject) => {
    const size = fs.statSync(file).size;
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request(u, { method: 'POST', headers: { ...headers, 'Content-Length': size } }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        let j = null;
        try {
          j = JSON.parse(body);
        } catch {
          /* réponse vide */
        }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(j);
        else reject(new Error(`Envoi refusé (HTTP ${res.statusCode}${j && j.message ? ' : ' + j.message : ''})`));
      });
    });
    req.on('error', reject);
    let sent = 0;
    const rs = fs.createReadStream(file);
    rs.on('data', (c) => {
      sent += c.length;
      if (onProgress) onProgress(sent, size);
    });
    rs.on('error', reject);
    rs.pipe(req);
  });
}

/**
 * Publie le dossier d'un jeu en Release GitHub (dépôt ednid-jeux du créateur).
 * game : { folder, name, version, executable, author, description, madeWith, cover?, kind? }
 * Renvoie les infos de partage { name, version, download, sha256, executable, size, cover, … }.
 */
async function publishGame(token, game, { tmpDir, onProgress = () => {} } = {}) {
  if (!/^\d+\.\d+\.\d+([-.][0-9A-Za-z.]+)?$/.test(game.version || '')) throw new Error(`Version « ${game.version} » incorrecte (format 1.0.0).`);
  if (!fs.existsSync(path.join(game.folder, game.executable))) throw new Error(`${game.executable} est introuvable dans le dossier du jeu.`);
  const user = await githubUser(token);
  if (!user || !user.login) throw new Error('Compte GitHub introuvable.');
  const login = user.login;
  onProgress({ step: 'zip' });
  const s = slug(game.name);
  const zipName = `${s}-win.zip`;
  const zip = path.join(tmpDir, `${s}-${Date.now()}.zip`);
  await fsp.mkdir(tmpDir, { recursive: true });
  try {
    await zipDir(game.folder, zip);
    const sha256 = await sha256File(zip);
    const size = (await fsp.stat(zip)).size;

    onProgress({ step: 'release' });
    await ensureRepo(token, login);
    const tag = `${s}-v${game.version}`;
    let rel = await gh(token, 'GET', `/repos/${login}/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
    if (!rel) {
      try {
        rel = await gh(token, 'POST', `/repos/${login}/${REPO}/releases`, {
          tag_name: tag,
          name: `${game.name} ${game.version}`,
          body: (game.description || '').slice(0, 2000) + '\n\nPartagé avec Ednid Factory.',
        });
      } catch (e) {
        // dépôt tout juste créé : GitHub peut mettre quelques secondes à l'initialiser
        await new Promise((r) => setTimeout(r, 3000));
        rel = await gh(token, 'POST', `/repos/${login}/${REPO}/releases`, { tag_name: tag, name: `${game.name} ${game.version}` });
      }
    }
    // Même version republiée : on remplace les fichiers
    for (const a of rel.assets || []) {
      if (a.name === zipName || a.name === `${s}-cover.png` || a.name === `${s}-cover.jpg`) await gh(token, 'DELETE', `/repos/${login}/${REPO}/releases/assets/${a.id}`);
    }
    const uploadUrl = `${GH_UPLOADS()}/repos/${login}/${REPO}/releases/${rel.id}/assets`;
    const auth = { Authorization: `Bearer ${token}`, 'User-Agent': 'Ednid-Factory', Accept: 'application/vnd.github+json' };
    onProgress({ step: 'upload', sent: 0, total: size });
    const asset = await uploadFile(`${uploadUrl}?name=${encodeURIComponent(zipName)}`, zip, { ...auth, 'Content-Type': 'application/zip' }, (sent, total) =>
      onProgress({ step: 'upload', sent, total })
    );
    let cover = null;
    if (game.cover && fs.existsSync(game.cover) && fs.statSync(game.cover).size < 8 * 1048576) {
      const ext = /\.jpe?g$/i.test(game.cover) ? 'jpg' : 'png';
      const c = await uploadFile(`${uploadUrl}?name=${encodeURIComponent(`${s}-cover.${ext}`)}`, game.cover, {
        ...auth,
        'Content-Type': ext === 'jpg' ? 'image/jpeg' : 'image/png',
      }).catch(() => null);
      cover = c && c.browser_download_url;
    }
    const download = (asset && asset.browser_download_url) || `${GH_WEB()}/${login}/${REPO}/releases/download/${tag}/${zipName}`;
    return {
      name: game.name,
      version: game.version,
      download,
      sha256,
      size,
      executable: game.executable,
      author: game.author || login,
      description: (game.description || '').slice(0, 600),
      madeWith: game.madeWith || null,
      kind: game.kind === 'software' ? 'software' : 'game',
      cover,
      slug: s,
      githubLogin: login,
    };
  } finally {
    fsp.rm(zip, { force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Liens de partage : https://hiryonn.github.io/ednid-factory/jeu.html#<données>
// (la page ouvre ednidfactory://jeu/<données> dans le launcher)
// ---------------------------------------------------------------------------
const SHARE_KEYS = { n: 'name', v: 'version', d: 'download', s: 'sha256', e: 'executable', a: 'author', t: 'description', m: 'madeWith', c: 'cover', z: 'size', k: 'kind' };

function encodeShare(info) {
  const o = {};
  for (const [k, long] of Object.entries(SHARE_KEYS)) if (info[long] != null && info[long] !== '') o[k] = info[long];
  const data = Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');
  return { data, link: `${SHARE_PAGE}#${data}`, direct: `${PROTOCOL}://jeu/${data}` };
}

const GH_DOWNLOAD = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/releases\/download\/([^/?#]+)\/([^/?#]+\.zip)$/;
const clean = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

/**
 * Lit un lien de partage (page, ednidfactory:// ou données seules) et le vérifie :
 * seulement des fichiers de Releases GitHub, une empreinte, un .exe sans dossier.
 * Renvoie l'entrée à ajouter à la bibliothèque, ou lève une erreur lisible.
 */
function decodeShare(input) {
  let data = String(input || '').trim();
  const m = /(?:#|ednidfactory:\/\/jeu\/?)([A-Za-z0-9_-]+)\/?$/.exec(data);
  if (m) data = m[1];
  let o;
  try {
    o = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    throw new Error("Ce lien de partage n'est pas valide (il est peut-être coupé).");
  }
  const info = {};
  for (const [k, long] of Object.entries(SHARE_KEYS)) if (o[k] !== undefined) info[long] = o[k];
  const dl = GH_DOWNLOAD.exec(info.download || '');
  if (!dl) throw new Error('Ce lien ne pointe pas vers un jeu publié sur GitHub : il a été refusé.');
  if (!/^[a-f0-9]{64}$/.test(info.sha256 || '')) throw new Error("Ce lien n'a pas d'empreinte valide : il a été refusé.");
  if (!/^[^\\/:*?"<>|]+\.exe$/i.test(info.executable || '')) throw new Error("Ce lien n'indique pas un programme valide : il a été refusé.");
  if (!/^\d+\.\d+\.\d+([-.][0-9A-Za-z.]+)?$/.test(info.version || '')) throw new Error("Ce lien n'a pas de numéro de version valide.");
  const name = clean(info.name, 80);
  if (!name) throw new Error("Ce lien n'a pas de nom de jeu.");
  const [, owner, , tag] = dl;
  const gameSlug = tag.replace(/-v\d+\.\d+\.\d+.*$/, '') || slug(name);
  return {
    id: `shared-${slug(owner)}-${slug(gameSlug)}`.slice(0, 80),
    kind: info.kind === 'software' ? 'software' : 'game', // jeu ou logiciel
    name,
    version: info.version,
    download: info.download,
    sha256: info.sha256,
    executable: info.executable,
    author: clean(info.author, 60),
    description: clean(info.description, 600),
    madeWith: /^[a-z0-9-]{1,64}$/.test(info.madeWith || '') ? info.madeWith : null,
    cover: typeof info.cover === 'string' && /^https:\/\/(github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//.test(info.cover) ? info.cover : null,
    size: Number.isFinite(info.size) && info.size > 0 ? info.size : null,
    githubOwner: owner,
  };
}

/** Lien de partage trouvé dans une ligne de commande (protocole ednidfactory://) */
const shareFromArgv = (argv) => (argv || []).find((a) => typeof a === 'string' && a.toLowerCase().startsWith(`${PROTOCOL}://`)) || null;

// ---------------------------------------------------------------------------
// Sauvegardes cloud (Supabase Storage, bucket « saves », dossier <id du joueur>/)
// ---------------------------------------------------------------------------
function cloudHeaders(cloud, extra = {}) {
  return { Authorization: `Bearer ${cloud.token}`, apikey: cloud.anonKey, ...extra };
}
const saveObject = (cloud, key) => `saves/${cloud.userId}/${encodeURIComponent(key)}.zip`;

/** Date de la dernière sauvegarde en ligne (ms) ou null */
async function cloudInfo(cloud, key) {
  const res = await fetch(`${cloud.url}/storage/v1/object/list/saves`, {
    method: 'POST',
    headers: cloudHeaders(cloud, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefix: `${cloud.userId}/`, search: `${key}.zip`, limit: 10 }),
  });
  if (!res.ok) throw new Error(`Sauvegardes en ligne : HTTP ${res.status}`);
  const list = await res.json();
  const f = (list || []).find((x) => x.name === `${key}.zip`);
  if (!f) return null;
  return { updatedAt: Date.parse(f.updated_at || f.created_at) || 0, size: (f.metadata && f.metadata.size) || 0 };
}

async function cloudUpload(cloud, key, zip) {
  const body = await fsp.readFile(zip);
  const res = await fetch(`${cloud.url}/storage/v1/object/${saveObject(cloud, key)}`, {
    method: 'POST',
    headers: cloudHeaders(cloud, { 'Content-Type': 'application/zip', 'x-upsert': 'true' }),
    body,
  });
  if (!res.ok) throw new Error(`Envoi de la sauvegarde impossible (HTTP ${res.status})`);
  return true;
}

async function cloudDownload(cloud, key, dest) {
  const res = await fetch(`${cloud.url}/storage/v1/object/authenticated/${saveObject(cloud, key)}`, { headers: cloudHeaders(cloud) });
  if (!res.ok) throw new Error(`Téléchargement de la sauvegarde impossible (HTTP ${res.status})`);
  await fsp.writeFile(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

/** Date de modification la plus récente dans un dossier (ms), 0 s'il est vide */
async function newestMtime(dir) {
  let max = 0;
  async function walk(d) {
    let ents = [];
    try {
      ents = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) max = Math.max(max, (await fsp.stat(full)).mtimeMs);
    }
  }
  await walk(dir);
  return max;
}

/**
 * Dossier de sauvegarde déclaré par le jeu (champ « saves » de ednid-game.json) :
 * relatif au dossier du jeu, ou avec %APPDATA%, %LOCALAPPDATA%, %USERPROFILE%, %DOCUMENTS%.
 * Refuse tout ce qui sortirait de ces dossiers.
 */
function resolveSaveDir(spec, gameDir, env = process.env, documents = null) {
  if (typeof spec !== 'string' || !spec.trim()) return null;
  const home = env.USERPROFILE || env.HOME || '';
  const mac = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : null;
  const roots = {
    APPDATA: env.APPDATA || mac || path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: env.LOCALAPPDATA || mac || path.join(home, 'AppData', 'Local'),
    USERPROFILE: home,
    DOCUMENTS: documents || path.join(home, 'Documents'),
  };
  const m = /^%([A-Z]+)%[\\/]?(.*)$/i.exec(spec.trim());
  const base = m ? roots[m[1].toUpperCase()] : gameDir;
  if (!base) return null;
  const rest = m ? m[2] : spec.trim();
  if (path.isAbsolute(rest) || /^[a-z]:/i.test(rest) || /^[\\/]{2}/.test(rest)) return null; // C:\…, \\serveur\…
  const full = path.resolve(base, rest);
  const rel = path.relative(base, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null; // ni la racine, ni au-dessus
  return full;
}

module.exports = {
  slug,
  deviceStart,
  devicePoll,
  githubUser,
  ensureRepo,
  zipDir,
  sha256File,
  publishGame,
  encodeShare,
  decodeShare,
  shareFromArgv,
  cloudInfo,
  cloudUpload,
  cloudDownload,
  newestMtime,
  resolveSaveDir,
  PROTOCOL,
  REPO,
  SHARE_PAGE,
};
