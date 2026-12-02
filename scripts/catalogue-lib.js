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

// Release (par tag, ou la dernière) et l'asset demandé
async function findAsset({ owner, repo, tag, asset }) {
  const rel = await ghApi(`/repos/${owner}/${repo}/releases/${tag ? `tags/${encodeURIComponent(tag)}` : 'latest'}`);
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

async function updateEntry(catalogFile, id, tag, changelog, opts = {}) {
  const fs = require('fs');
  const data = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  const entry = data.apps.find((a) => a.id === id);
  if (!entry) throw new Error(`« ${id} » n'est pas dans le catalogue (${data.apps.map((a) => a.id).join(', ')})`);
  const cur = parseReleaseUrl(entry.download);
  if (!cur) throw new Error(`Le lien actuel de « ${id} » n'est pas une Release GitHub : corrige-le à la main une première fois.`);

  // Fichier à chercher : <Nom>-win.zip (modèle release.yml), sinon le nom actuel
  const zipName = `${(entry.name || '').trim().replace(/\s+/g, '-')}-win.zip`;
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
  // date ET heure de publication (affichées dans la Boutique et les Actualités)
  const date = isoSeconds(rel.published_at || rel.created_at || new Date());
  const isBeta = !!opts.beta || V.isPrerelease(version);

  let before;
  if (isBeta) {
    before = entry.beta ? entry.beta.version : entry.version;
    entry.beta = { version, download, sha256, changelog: changelog || (entry.beta && entry.beta.changelog) || '', date };
  } else {
    before = entry.version;
    if (entry.version && entry.version !== version) {
      const history = Array.isArray(entry.history) ? entry.history.filter((h) => h && h.version !== entry.version) : [];
      const old = { version: entry.version };
      if (entry.date) old.date = entry.date;
      if (entry.changelog) old.changelog = entry.changelog;
      entry.history = [old, ...history].slice(0, 30);
    }
    entry.version = version;
    entry.download = download;
    entry.sha256 = sha256;
    entry.date = date;
    if (asset.size) entry.size = asset.size >= 1073741824 ? (asset.size / 1073741824).toFixed(1).replace('.', ',') + ' Go' : Math.max(1, Math.round(asset.size / 1048576)) + ' Mo';
    if (changelog) entry.changelog = changelog;
    if (entry.beta && V.compare(entry.beta.version, version) <= 0) delete entry.beta; // la version normale l'a rattrapée
  }
  fs.writeFileSync(catalogFile, JSON.stringify(data, null, 2) + '\n');
  return { entry, before, asset, beta: isBeta };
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

module.exports = { parseReleaseUrl, ghApi, findAsset, sha256Of, updateEntry, addNews };
