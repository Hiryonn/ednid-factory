// Ednid Factory — numéros de version et canal bêta.
// Partagé par l'interface (balise <script>), le processus principal et les scripts
// (require). Versions acceptées : 1.2.3 et 1.3.0-beta.1 (pré-version).
(function (root) {
  'use strict';

  function parse(v) {
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(String(v == null ? '' : v).trim());
    if (!m) return { n: [0, 0, 0], pre: null };
    return { n: [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)], pre: m[4] ? m[4].split('.') : null };
  }

  /** < 0 si a est plus ancienne que b, 0 si égales, > 0 si plus récente. 1.3.0-beta.1 < 1.3.0. */
  function compare(a, b) {
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) if (pa.n[i] !== pb.n[i]) return pa.n[i] - pb.n[i];
    if (!pa.pre && !pb.pre) return 0;
    if (!pa.pre) return 1;
    if (!pb.pre) return -1;
    for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
      const x = pa.pre[i];
      const y = pb.pre[i];
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      const nx = /^\d+$/.test(x);
      const ny = /^\d+$/.test(y);
      if (nx && ny && Number(x) !== Number(y)) return Number(x) - Number(y);
      if (nx !== ny) return nx ? -1 : 1;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }

  const isPrerelease = (v) => !!parse(v).pre;
  const STABLE = /^\d+\.\d+\.\d+$/;
  const ANY = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

  /** La pré-version du catalogue est-elle plus récente que la version stable ? */
  function hasBeta(app) {
    const b = app && app.beta;
    return !!(b && b.version && b.download && compare(b.version, app.version) > 0);
  }

  /** Version proposée pour un logiciel du catalogue, selon que l'on reçoit les versions de test. */
  function effectiveRelease(app, betaOn) {
    if (betaOn && hasBeta(app)) {
      const b = app.beta;
      return {
        version: b.version,
        download: b.download,
        sha256: b.sha256,
        executable: b.executable || app.executable,
        changelog: b.changelog || '',
        media: Array.isArray(b.media) ? b.media : [],
        date: b.date || null,
        patch: b.patch || null, // paquet léger (fichiers modifiés seulement), voir main.js
        isBeta: true,
      };
    }
    return {
      version: app.version,
      download: app.download,
      sha256: app.sha256,
      executable: app.executable,
      changelog: app.changelog || '',
      media: Array.isArray(app.media) ? app.media : [],
      date: app.date || null,
      patch: app.patch || null,
      isBeta: false,
    };
  }

  /** Mise à jour à proposer pour un logiciel installé, ou null (déjà à jour, version écartée…). */
  function updateTarget(app, installed, betaOn) {
    if (!installed) return null;
    const rel = effectiveRelease(app, betaOn);
    if (!rel.download) return null; // pas (ou plus) publié pour ce système
    if (compare(rel.version, installed.version) <= 0) return null;
    if (rel.version === installed.skippedVersion) return null; // abandonnée par un retour en arrière
    return rel;
  }

  const api = { parse, compare, isPrerelease, hasBeta, effectiveRelease, updateTarget, STABLE, ANY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EdnidVersion = api;
})(typeof self !== 'undefined' ? self : this);
