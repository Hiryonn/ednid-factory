// Ednid Factory — notes de version riches et bandeau « Mise à jour installée ».
//
// Script de page (sans dépendance), utilisé par le launcher et par les logiciels :
// copie-le dans le dossier de la page du logiciel, charge-le avec <script>, puis :
//
//   EdnidWhatsNew.show({ appId: 'ednid-chat', appName: 'Midcord', version: '1.8.4' });
//
// Au premier lancement d'une nouvelle version, un bandeau « Mise à jour installée »
// apparaît en haut de la fenêtre ; « Voir les nouveautés » ouvre les notes de toutes
// les versions depuis la dernière ouverte (texte mis en forme et captures), lues
// dans le catalogue d'Ednid Factory. Au tout premier lancement, rien ne s'affiche.
//
// Format des notes (champ « changelog » du catalogue) : texte simple ou Markdown léger
//   ## Titre            **gras**  *italique*  `code`  [lien](https://…)
//   - élément de liste  1. liste numérotée
//   ![légende](https://…/capture.png)   (image seule sur sa ligne : affichée en grand)
// Captures en plus : champ « media » de la version : ["https://…", { "src": "https://…", "caption": "…" }]
// Source unique : ednid-factory/sdk. Ne modifie pas les copies dans les logiciels :
// corrige ici puis lance « npm run sdk » dans ednid-factory (voir sdk/README.md).
(function (root) {
  'use strict';

  const CATALOG_URL = 'https://raw.githubusercontent.com/Hiryonn/ednid-factory/main/catalog.json';
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = (u) => (/^https:\/\/[^\s"'<>]+$/i.test(String(u || '')) ? String(u) : null);

  // ---------------------------------------------------------------------------
  // Markdown léger -> HTML sûr (tout est échappé, seuls les liens https passent)
  // ---------------------------------------------------------------------------
  function inline(text) {
    const slots = [];
    const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
    let s = String(text);
    s = s.replace(/`([^`\n]+)`/g, (_m, c) => keep(`<code>${esc(c)}</code>`));
    s = s.replace(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
      const u = safeUrl(url);
      return u ? keep(`<img class="ewn-inline-img" src="${esc(u)}" alt="${esc(alt)}" loading="lazy" />`) : m;
    });
    s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      const u = safeUrl(url);
      return u ? keep(`<a href="${esc(u)}" data-ewn-link="${esc(u)}" target="_blank" rel="noopener">${esc(label)}</a>`) : m;
    });
    s = esc(s);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => slots[Number(i)]);
  }

  function markdown(text) {
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let para = [];
    let list = null; // { type: 'ul' | 'ol', items: [] }
    const flushPara = () => {
      if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      para = [];
    };
    const flushList = () => {
      if (list) out.push(`<${list.type}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.type}>`);
      list = null;
    };
    for (const raw of lines) {
      const line = raw.trimEnd();
      let m;
      if (!line.trim()) {
        flushPara();
        flushList();
      } else if ((m = /^\s*(#{1,4})\s+(.+)$/.exec(line))) {
        flushPara();
        flushList();
        const lvl = Math.min(4, m[1].length + 2); // # -> h3 : reste sous le titre de la fenêtre
        out.push(`<h${lvl}>${inline(m[2])}</h${lvl}>`);
      } else if ((m = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line)) && safeUrl(m[2])) {
        flushPara();
        flushList();
        out.push(figure({ src: m[2], caption: m[1] }));
      } else if ((m = /^\s*[-*•]\s+(.+)$/.exec(line))) {
        flushPara();
        if (!list || list.type !== 'ul') {
          flushList();
          list = { type: 'ul', items: [] };
        }
        list.items.push(m[1]);
      } else if ((m = /^\s*\d+[.)]\s+(.+)$/.exec(line))) {
        flushPara();
        if (!list || list.type !== 'ol') {
          flushList();
          list = { type: 'ol', items: [] };
        }
        list.items.push(m[1]);
      } else if (list && /^\s{2,}\S/.test(raw)) {
        list.items[list.items.length - 1] += ' ' + line.trim(); // suite d'un élément de liste
      } else {
        flushList();
        para.push(line.trim());
      }
    }
    flushPara();
    flushList();
    return out.join('');
  }

  // Texte brut (aperçus d'une ligne : actualités, notifications)
  function plain(text) {
    return String(text == null ? '' : text)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*#{1,4}\s+/gm, '')
      .replace(/^\s*[-*•]\s+/gm, '• ')
      .replace(/\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g, (_m, a, b, c) => a || b || c)
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  function mediaList(media) {
    return (Array.isArray(media) ? media : [])
      .map((m) => (typeof m === 'string' ? { src: m, caption: '' } : m && typeof m === 'object' ? { src: m.src, caption: m.caption || '' } : null))
      .filter((m) => m && safeUrl(m.src))
      .slice(0, 12);
  }

  function figure(m) {
    const src = safeUrl(m.src);
    if (!src) return '';
    return `<figure class="ewn-shot"><img src="${esc(src)}" alt="${esc(m.caption || '')}" loading="lazy" data-ewn-zoom="${esc(src)}" />${
      m.caption ? `<figcaption>${esc(m.caption)}</figcaption>` : ''
    }</figure>`;
  }

  /** Notes d'une version : texte mis en forme + captures. */
  function releaseHtml(rel) {
    const shots = mediaList(rel && rel.media);
    return `<div class="ewn-md">${markdown(rel && rel.changelog)}</div>${shots.length ? `<div class="ewn-shots">${shots.map(figure).join('')}</div>` : ''}`;
  }

  // ---------------------------------------------------------------------------
  // Versions entre deux numéros (même règle que src/version.js)
  // ---------------------------------------------------------------------------
  function parse(v) {
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(String(v == null ? '' : v).trim());
    if (!m) return { n: [0, 0, 0], pre: null };
    return { n: [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)], pre: m[4] ? m[4].split('.') : null };
  }
  function compare(a, b) {
    if (root.EdnidVersion) return root.EdnidVersion.compare(a, b);
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) if (pa.n[i] !== pb.n[i]) return pa.n[i] - pb.n[i];
    if (!pa.pre && !pb.pre) return 0;
    if (!pa.pre) return 1;
    if (!pb.pre) return -1;
    return pa.pre.join('.') < pb.pre.join('.') ? -1 : pa.pre.join('.') > pb.pre.join('.') ? 1 : 0;
  }

  /** Toutes les versions connues d'une entrée du catalogue (actuelle, test, historique). */
  function releasesOf(entry) {
    if (!entry) return [];
    const all = [];
    const seen = new Set();
    const add = (r, beta) => {
      if (!r || !r.version || seen.has(r.version)) return;
      seen.add(r.version);
      all.push({ version: r.version, date: r.date || null, changelog: r.changelog || '', media: r.media || [], beta: !!beta });
    };
    if (entry.beta) add(entry.beta, true);
    add(entry, false);
    for (const h of Array.isArray(entry.history) ? entry.history : []) add(h, false);
    return all.sort((x, y) => compare(y.version, x.version));
  }

  /** Versions dans ]from, to], de la plus récente à la plus ancienne (5 au plus). */
  function notesBetween(entry, from, to, max = 5) {
    return releasesOf(entry)
      .filter((r) => compare(r.version, to) <= 0 && (!from || compare(r.version, from) > 0))
      .filter((r) => r.changelog || (r.media && r.media.length))
      .slice(0, max);
  }

  // ---------------------------------------------------------------------------
  // Affichage : bandeau + fenêtre des nouveautés (styles intégrés)
  // ---------------------------------------------------------------------------
  const CSS = `
.ewn-bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;align-items:center;gap:10px;
  max-width:calc(100vw - 32px);padding:9px 10px 9px 14px;border-radius:12px;background:var(--ewn-bg,#1e2230);color:var(--ewn-fg,#e8ebf3);
  border:1px solid var(--ewn-line,rgba(255,255,255,.12));box-shadow:0 10px 30px rgba(0,0,0,.35);font:14px/1.35 system-ui,'Segoe UI',sans-serif;animation:ewn-in .25s ease}
.ewn-bar b{font-weight:600}.ewn-bar .ewn-txt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ewn-btn{border:0;border-radius:8px;padding:6px 12px;font:inherit;font-weight:600;cursor:pointer;background:var(--ewn-accent,#5865f2);color:#fff}
.ewn-x{border:0;background:transparent;color:inherit;opacity:.6;cursor:pointer;font-size:16px;padding:4px 6px}.ewn-x:hover{opacity:1}
.ewn-modal{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:24px;animation:ewn-fade .2s ease}
.ewn-box{width:min(640px,100%);max-height:min(80vh,760px);overflow:auto;border-radius:16px;background:var(--ewn-bg,#1e2230);color:var(--ewn-fg,#e8ebf3);
  border:1px solid var(--ewn-line,rgba(255,255,255,.12));box-shadow:0 20px 60px rgba(0,0,0,.5);font:14px/1.55 system-ui,'Segoe UI',sans-serif}
.ewn-head{position:sticky;top:0;display:flex;align-items:center;gap:10px;padding:18px 20px 12px;background:inherit;border-bottom:1px solid var(--ewn-line,rgba(255,255,255,.1))}
.ewn-head h2{margin:0;font-size:18px;flex:1}.ewn-body{padding:6px 20px 20px}
.ewn-rel{padding:14px 0;border-bottom:1px solid var(--ewn-line,rgba(255,255,255,.08))}.ewn-rel:last-child{border-bottom:0}
.ewn-ver{display:flex;align-items:baseline;gap:8px;margin-bottom:4px}.ewn-ver b{font-size:15px}.ewn-ver span{opacity:.6;font-size:12px}
.ewn-tag{font-size:11px;padding:1px 6px;border-radius:6px;background:rgba(250,166,26,.2);color:#faa61a}
.ewn-md h3,.ewn-md h4{margin:12px 0 4px;font-size:15px}.ewn-md p{margin:6px 0}.ewn-md ul,.ewn-md ol{margin:6px 0;padding-left:22px}.ewn-md li{margin:2px 0}
.ewn-md code{padding:1px 5px;border-radius:5px;background:rgba(127,127,127,.2);font-size:.92em}.ewn-md a{color:var(--ewn-accent,#7983f5)}
.ewn-inline-img{max-width:100%;border-radius:8px}
.ewn-shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;margin-top:10px}
.ewn-shot{margin:8px 0}.ewn-shots .ewn-shot{margin:0}
.ewn-shot img{display:block;width:100%;max-height:320px;object-fit:contain;border-radius:10px;cursor:zoom-in;border:1px solid var(--ewn-line,rgba(255,255,255,.08))}
.ewn-shot figcaption{font-size:12px;opacity:.7;margin-top:4px}
.ewn-zoom{position:fixed;inset:0;z-index:100001;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.85);cursor:zoom-out}
.ewn-zoom img{max-width:94vw;max-height:92vh;border-radius:8px}
html[data-theme="light"] .ewn-bar,html[data-theme="light"] .ewn-box{--ewn-bg:#fff;--ewn-fg:#1c1e26;--ewn-line:rgba(0,0,0,.12)}
@keyframes ewn-in{from{opacity:0;transform:translate(-50%,-8px)}}@keyframes ewn-fade{from{opacity:0}}`;

  function injectCss() {
    if (typeof document === 'undefined' || document.getElementById('ewn-css')) return;
    const st = document.createElement('style');
    st.id = 'ewn-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // Capture en grand (clic pour fermer)
  function zoom(src) {
    const u = safeUrl(src);
    if (!u) return;
    injectCss();
    const z = document.createElement('div');
    z.className = 'ewn-zoom';
    z.innerHTML = `<img src="${esc(u)}" alt="" />`;
    z.addEventListener('click', () => z.remove());
    document.body.appendChild(z);
  }

  // Liens : le logiciel peut fournir openExternal (Electron), sinon le lien s'ouvre normalement
  let openExternal = null;
  function wire(el) {
    el.addEventListener('click', (ev) => {
      const z = ev.target.closest('[data-ewn-zoom]');
      if (z) return zoom(z.dataset.ewnZoom);
      const a = ev.target.closest('[data-ewn-link]');
      if (a && openExternal) {
        ev.preventDefault();
        openExternal(a.dataset.ewnLink);
      }
    });
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso + 'T12:00:00' : iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  /** Fenêtre des nouveautés. releases : [{ version, date, changelog, media, beta }] */
  function openNotes({ appName, releases, title }) {
    injectCss();
    closeNotes();
    const m = document.createElement('div');
    m.className = 'ewn-modal';
    m.id = 'ewn-modal';
    const body = (releases || []).length
      ? releases
          .map(
            (r) => `<section class="ewn-rel"><div class="ewn-ver"><b>Version ${esc(r.version)}</b>${r.beta ? '<span class="ewn-tag">Test</span>' : ''}<span>${esc(fmtDate(r.date))}</span></div>${releaseHtml(r)}</section>`
          )
          .join('')
      : '<p style="opacity:.7">Pas de notes pour cette version.</p>';
    m.innerHTML = `<div class="ewn-box" role="dialog" aria-modal="true">
      <div class="ewn-head"><h2>${esc(title || `Nouveautés de ${appName || 'la mise à jour'}`)}</h2><button class="ewn-x" data-ewn-close title="Fermer">✕</button></div>
      <div class="ewn-body">${body}</div></div>`;
    m.addEventListener('click', (ev) => {
      if (ev.target === m || ev.target.closest('[data-ewn-close]')) closeNotes();
    });
    wire(m);
    document.body.appendChild(m);
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeNotes();
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);
  }
  function closeNotes() {
    const m = typeof document !== 'undefined' && document.getElementById('ewn-modal');
    if (m) m.remove();
  }

  /** Bandeau « Mise à jour installée ». onOpen : clic sur « Voir les nouveautés ». */
  function banner({ appName, version, onOpen, onClose, autoHideMs = 30000 }) {
    injectCss();
    const old = document.getElementById('ewn-bar');
    if (old) old.remove();
    const bar = document.createElement('div');
    bar.className = 'ewn-bar';
    bar.id = 'ewn-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = `<span>✨</span><span class="ewn-txt"><b>Mise à jour installée</b> · ${esc(appName || '')} ${esc(version || '')}</span>
      <button class="ewn-btn" data-ewn-open>Voir les nouveautés</button><button class="ewn-x" data-ewn-close title="Fermer">✕</button>`;
    let timer = null;
    const close = () => {
      clearTimeout(timer);
      bar.remove();
      if (onClose) onClose();
    };
    bar.querySelector('[data-ewn-open]').addEventListener('click', () => {
      close();
      if (onOpen) onOpen();
    });
    bar.querySelector('[data-ewn-close]').addEventListener('click', close);
    bar.addEventListener('mouseenter', () => clearTimeout(timer));
    if (autoHideMs) timer = setTimeout(close, autoHideMs);
    document.body.appendChild(bar);
    return { close };
  }

  // ---------------------------------------------------------------------------
  // Pour les logiciels : tout-en-un
  // ---------------------------------------------------------------------------
  const store = {
    get(k) {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v);
      } catch {
        /* stockage indisponible */
      }
    },
  };

  async function fetchEntry(appId, catalogUrl) {
    const url = catalogUrl || CATALOG_URL;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), 10000) : null;
    try {
      const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
      if (!res.ok) return null;
      const data = await res.json();
      return (data.apps || []).find((a) => a && a.id === appId) || null;
    } finally {
      if (t) clearTimeout(t);
    }
  }

  /**
   * opts : { appId, appName, version, catalogUrl?, openExternal?(url), force? }
   * Renvoie 'first-run' | 'same' | 'shown' | 'no-notes' | 'offline'
   */
  async function show(opts) {
    const o = opts || {};
    if (!o.appId || !o.version) return 'same';
    if (typeof o.openExternal === 'function') openExternal = o.openExternal;
    const key = `ednid-whatsnew:${o.appId}`;
    const seen = store.get(key);
    if (!seen && !o.force) {
      store.set(key, o.version); // première installation : pas de bandeau
      return 'first-run';
    }
    if (seen === o.version && !o.force) return 'same';
    let entry = null;
    try {
      entry = await fetchEntry(o.appId, o.catalogUrl);
    } catch {
      return 'offline'; // on réessaiera au prochain lancement
    }
    store.set(key, o.version);
    const from = o.force ? null : seen && compare(seen, o.version) < 0 ? seen : null;
    const releases = notesBetween(entry, from, o.version);
    if (!releases.length) return 'no-notes';
    const name = o.appName || (entry && entry.name) || '';
    banner({ appName: name, version: o.version, onOpen: () => openNotes({ appName: name, releases }) });
    return 'shown';
  }

  const api = { markdown, plain, releaseHtml, releasesOf, notesBetween, openNotes, closeNotes, banner, show, mediaList, compare, injectCss, zoom };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EdnidWhatsNew = api;
})(typeof self !== 'undefined' ? self : this);
