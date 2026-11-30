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

module.exports = { parseReleaseUrl, ghApi, findAsset, sha256Of };
