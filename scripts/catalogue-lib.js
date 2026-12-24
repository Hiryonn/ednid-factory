// Outils communs à verifier-catalogue.js et maj-catalogue.js (Node 18+, sans dépendance).
'use strict';
const crypto = require('crypto');
const V = require('../src/version');

const GH_RELEASE = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/(latest\/download|download\/([^/]+))\/([^/?#]+)$/;

function parseReleaseUrl(url) {
  const m = GH_RELEASE.exec(url || '');
  if (!m) return null;
  return { owner: m[1], repo: m[2], latest: m[3] === 'latest/download', tag: m[4] || null, asset: decodeURIComponent(m[5]) };
}

function ghHeaders() {
  const h = { 'User-Agent': 'ednid-factory-catalogue', Accept: 'application/vnd.github+json' };
  const t = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (t) h.Authorization = `Bearer ${t}`;
  return h;
}

async function ghApi(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers: ghHeaders() });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API GitHub ${path} : HTTP ${res.status}`);
  return res.json();
}

// Release (par tag, ou la dernière) et l'asset demandé. Une Release n'est lue qu'une fois par
// exécution : Windows, Mac Intel et Apple Silicon sont dans la même.
const releases = new Map();
async function findAsset({ owner, repo, tag, asset }) {
  const url = `/repos/${owner}/${repo}/releases/${tag ? `tags/${encodeURIComponent(tag)}` : 'latest'}`;
  if (!releases.has(url)) releases.set(url, ghApi(url));
  const rel = await releases.get(url);
  if (!rel) return { rel: null, asset: null };
  return { rel, asset: (rel.assets || []).find((a) => a.name === asset) || null };
}

// Empreinte SHA-256 : celle que GitHub calcule, sinon on télécharge le fichier
async function sha256Of(url, assetInfo) {
  const d = assetInfo && assetInfo.digest;
  if (d && d.startsWith('sha256:')) return d.slice(7).toLowerCase();
  const res = await fetch(url, { headers: { 'User-Agent': 'ednid-factory-catalogue' } });
  if (!res.ok) throw new Error(`téléchargement impossible (HTTP ${res.status})`);
  const hash = crypto.createHash('sha256');
  for await (const chunk of res.body) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Met une entrée du catalogue à jour depuis une Release : version, lien fixe, sha256,
 * date et taille. L'ancienne version passe dans « history » (historique de la boutique).
 * Une pré-version (tag v1.3.0-beta.1, ou opts.beta) va dans « beta » sans toucher la
 * version normale ; une version normale au moins aussi récente retire la pré-version.
 * tag = null -> dernière Release. Renvoie { entry, before, asset, beta } ; écrit le fichier.
 */
/** « 2026-12-02T17:42:10Z » : date et heure, sans les millisecondes. */
const isoSeconds = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Nom tel qu'il est écrit dans les fichiers : « Virtual GBA / DS » -> « Virtual GBA DS ». */
const nomFichier = (nom) => String(nom || '').replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim();

async function updateEntry(catalogFile, id, tag, changelog, opts = {}) {
  const fs = require('fs');
  const data = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  const entry = data.apps.find((a) => a.id === id);
  if (!entry) throw new Error(`« ${id} » n'est pas dans le catalogue (${data.apps.map((a) => a.id).join(', ')})`);
  const cur = parseReleaseUrl(entry.download);
  if (!cur) throw new Error(`Le lien actuel de « ${id} » n'est pas une Release GitHub : corrige-le à la main une première fois.`);

  // Logiciel renommé (ex. Ednid Anime -> AniWatch) : nom et .exe suivent le nouveau paquet.
  // opts.name / opts.executable viennent du package.json du logiciel (publier-logiciel.js).
  const newName = opts.name && opts.name !== nomFichier(entry.name) ? opts.name : null;
  const newExe = opts.executable && opts.executable !== entry.executable ? opts.executable : null;
  // Fichier à chercher : <Nom>-win.zip (modèle release.yml), sinon le nom actuel
  const zipName = `${nomFichier(opts.name || entry.name).replace(/\s+/g, '-')}-win.zip`;
  let { rel, asset } = await findAsset({ ...cur, tag: tag || null, asset: zipName });
  if (!rel) throw new Error(`Release ${tag || 'la plus récente'} introuvable dans ${cur.owner}/${cur.repo}`);
  if (!asset) asset = (rel.assets || []).find((a) => a.name === cur.asset) || null;
  if (!asset) {
    const zips = (rel.assets || []).filter((a) => /\.zip$/i.test(a.name));
    if (zips.length === 1) asset = zips[0];
  }
  if (!asset) throw new Error(`Aucun ${zipName} dans la Release ${rel.tag_name} (le build est peut-être encore en cours)`);

  const version = rel.tag_name.replace(/^v/, '');
  const download = `https://github.com/${cur.owner}/${cur.repo}/releases/download/${rel.tag_name}/${encodeURIComponent(asset.name)}`;
  const sha256 = await sha256Of(download, asset);
  // Paquet léger (modeles/release.yml) : seulement les fichiers modifiés depuis la version précédente
  const patch = await patchOf(cur, rel, asset);
  // Version Mac de la même Release (job « mac » de modeles/release.yml), s'il y en a une
  const mac = await macOf(cur, rel, asset, nomFichier(opts.name || entry.name));
  // date ET heure de publication (affichées dans la Boutique et les Actualités)
  const date = isoSeconds(rel.published_at || rel.created_at || new Date());
  const isBeta = !!opts.beta || V.isPrerelease(version);

  let before;
  if (isBeta) {
    before = entry.beta ? entry.beta.version : entry.version;
    entry.beta = { version, download, sha256, changelog: changelog || (entry.beta && entry.beta.changelog) || '', date };
    if (opts.media && opts.media.length) entry.beta.media = opts.media;
    if (patch) entry.beta.patch = patch;
    if (mac) entry.beta.mac = mac;
    // la version normale garde son .exe ; seule la version de test change de nom
    if (newExe) entry.beta.executable = newExe;
  } else {
    before = entry.version;
    if (entry.version && entry.version !== version) {
      const history = Array.isArray(entry.history) ? entry.history.filter((h) => h && h.version !== entry.version) : [];
      const old = { version: entry.version };
      if (entry.date) old.date = entry.date;
      if (entry.changelog) old.changelog = entry.changelog;
      if (Array.isArray(entry.media) && entry.media.length) old.media = entry.media;
      entry.history = [old, ...history].slice(0, 30);
    }
    entry.version = version;
    entry.download = download;
    entry.sha256 = sha256;
    entry.date = date;
    if (asset.size) entry.size = asset.size >= 1073741824 ? (asset.size / 1073741824).toFixed(1).replace('.', ',') + ' Go' : Math.max(1, Math.round(asset.size / 1048576)) + ' Mo';
    if (changelog) entry.changelog = changelog;
    if (opts.media && opts.media.length) entry.media = opts.media;
    else if (changelog) delete entry.media; // captures de la version précédente : restées dans history
    if (patch) entry.patch = patch;
    else delete entry.patch;
    if (mac) entry.mac = mac; // sinon la dernière version Mac publiée reste proposée
    if (newName) entry.name = newName;
    if (newExe) entry.executable = newExe;
    if (entry.beta && V.compare(entry.beta.version, version) <= 0) delete entry.beta; // la version normale l'a rattrapée
  }
  fs.writeFileSync(catalogFile, JSON.stringify(data, null, 2) + '\n');
  return { entry, before, asset, beta: isBeta };
}

const fmtMo = (n) => (n >= 1073741824 ? (n / 1073741824).toFixed(1).replace('.', ',') + ' Go' : Math.max(1, Math.round(n / 1048576)) + ' Mo');

/**
 * Paquet léger d'une Release : <Nom>-patch-<version de départ>.zip, publié par
 * modeles/release.yml quand peu de fichiers changent. null s'il n'y en a pas.
 */
async function patchOf(cur, rel, fullAsset) {
  const base = fullAsset.name.replace(/-win\.zip$/i, '');
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-patch-(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.]+)?)\\.zip$`);
  const p = (rel.assets || []).find((a) => re.test(a.name));
  if (!p) return null;
  const from = re.exec(p.name)[1];
  const download = `https://github.com/${cur.owner}/${cur.repo}/releases/download/${rel.tag_name}/${encodeURIComponent(p.name)}`;
  return { from, download, sha256: await sha256Of(download, p), size: fmtMo(p.size || 0) };
}

/**
 * Paquets Mac d'une Release : <Nom>-mac-arm64.zip (Apple Silicon) et <Nom>-mac-x64.zip (Intel),
 * qui contiennent « <Nom du logiciel>.app ». null s'il n'y en a pas.
 */
async function macOf(cur, rel, fullAsset, name) {
  const base = fullAsset.name.replace(/-win\.zip$/i, '');
  const mac = { version: rel.tag_name.replace(/^v/, ''), executable: `${name}.app` };
  let found = false;
  for (const arch of ['arm64', 'x64']) {
    const a = (rel.assets || []).find((x) => x.name === `${base}-mac-${arch}.zip`);
    if (!a) continue;
    const download = `https://github.com/${cur.owner}/${cur.repo}/releases/download/${rel.tag_name}/${encodeURIComponent(a.name)}`;
    mac[arch] = { download, sha256: await sha256Of(download, a), size: fmtMo(a.size || 0) };
    found = true;
  }
  return found ? mac : null;
}

// ---------------------------------------------------------------------------
// Notes de version riches : fichier notes-de-version.md du dépôt (Markdown)
// ---------------------------------------------------------------------------
const NOTES_FILES = ['notes-de-version.md', 'NOTES.md'];
const NOTES_TEMPLATE = `<!--
  Notes de la prochaine version, en Markdown. Elles sont publiées avec la version
  (bandeau « Mise à jour installée », Boutique, Actualités), puis ce fichier est vidé.

  ## Titre        **gras**   *italique*   - élément de liste   [lien](https://…)
  ![Légende de la capture](notes/capture.png)   <- image du dossier notes/ de ce dépôt

  Laisse ce fichier vide (seulement ce commentaire) pour écrire les nouveautés en une ligne.
-->
`;

/**
 * Lit les notes de version du dossier dir. Les images relatives (notes/capture.png)
 * deviennent des liens fixes vers le tag publié : raw.githubusercontent.com/<owner>/<repo>/<tag>/…
 * Renvoie null si le fichier est absent ou vide, sinon { file, text, summary, media }.
 */
function readNotes(dir, { owner, repo, tag }) {
  const fs = require('fs');
  const path = require('path');
  for (const name of NOTES_FILES) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    let text = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n?/g, '\n').trim();
    if (!text) return null;
    const raw = (rel) =>
      `https://raw.githubusercontent.com/${owner}/${repo}/${tag}/` +
      rel.replace(/^\.?\//, '').split('/').map(encodeURIComponent).join('/');
    text = text.replace(/(!?\[[^\]]*\]\()([^)\n]+?)(\))/g, (m, a, url, b) => (/^[a-z]+:/i.test(url) || url.startsWith('#') ? m : a + raw(url.trim()) + b));
    const summary =
      text
        .split('\n')
        .map((l) => l.replace(/^\s*(#{1,4}|[-*•]|\d+[.)])\s+/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim())
        .find(Boolean) || 'Nouvelle version';
    return { file, text, summary: summary.slice(0, 120) };
  }
  return null;
}

/** Remet le fichier de notes à zéro (après publication). */
function resetNotes(file) {
  require('fs').writeFileSync(file, NOTES_TEMPLATE);
}

/** Ajoute une actualité en tête de news.json (40 gardées). */
function addNews(newsFile, item) {
  const fs = require('fs');
  let data = { items: [] };
  try {
    data = JSON.parse(fs.readFileSync(newsFile, 'utf8'));
    if (!Array.isArray(data.items)) data.items = [];
  } catch {
    /* fichier absent : créé */
  }
  const n = { date: isoSeconds(new Date()), type: 'announce', ...item };
  data.items = [n, ...data.items.filter((x) => !(x && x.app && x.app === n.app && x.title === n.title))].slice(0, 40);
  fs.writeFileSync(newsFile, JSON.stringify(data, null, 2) + '\n');
  return n;
}

module.exports = { nomFichier, parseReleaseUrl, ghApi, findAsset, sha256Of, updateEntry, addNews, patchOf, macOf, readNotes, resetNotes, NOTES_TEMPLATE };
