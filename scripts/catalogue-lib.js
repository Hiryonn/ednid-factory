// Outils communs à verifier-catalogue.js et maj-catalogue.js (Node 18+, sans dépendance).
'use strict';
const crypto = require('crypto');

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
 * Met une entrée du catalogue à jour depuis une Release : version, lien fixe, sha256.
 * tag = null -> dernière Release. Renvoie { entry, before, asset } ; écrit le fichier.
 */
async function updateEntry(catalogFile, id, tag, changelog) {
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

  const before = entry.version;
  entry.version = rel.tag_name.replace(/^v/, '');
  entry.download = `https://github.com/${cur.owner}/${cur.repo}/releases/download/${rel.tag_name}/${encodeURIComponent(asset.name)}`;
  entry.sha256 = await sha256Of(entry.download, asset);
  if (changelog) entry.changelog = changelog;
  fs.writeFileSync(catalogFile, JSON.stringify(data, null, 2) + '\n');
  return { entry, before, asset };
}

module.exports = { parseReleaseUrl, ghApi, findAsset, sha256Of, updateEntry };
