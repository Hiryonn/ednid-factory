// Commun à tous les logiciels, dans la page : touche Retour et couleur des barres d'Android.
'use strict';
(() => {
  const { natif } = require('../node/natif.js');
  const conf = window.__ednidConfig || {};
  document.documentElement.classList.add('android');

  // Chaque logiciel peut définir window.ednidRetour() (renvoie true s'il a fermé ou remonté quelque chose)
  window.__ednidRetour = () => {
    if (document.fullscreenElement && !window.ednidRetourPleinEcran) { // sinon le logiciel s'en charge
      document.exitFullscreen();
      return true;
    }
    return !!(window.ednidRetour && window.ednidRetour());
  };

  // Musique : notification avec les commandes, et lecture qui continue écran éteint (Lecture.java)
  if (conf.service === 'lecture') {
    const { on } = require('../node/natif.js');
    const handlers = {};
    let meta = null;
    let player = null;
    let art = { url: '', data: '' };
    let timer = 0;
    const picture = async (url) => {
      if (url === art.url) return;
      art = { url, data: '' };
      if (!url) return;
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        const k = Math.min(1, 400 / Math.max(img.width, img.height));
        [c.width, c.height] = [img.width * k, img.height * k];
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        if (art.url === url) art.data = c.toDataURL('image/jpeg', 0.85).split(',')[1];
      } catch {
        /* sans image */
      }
    };
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!player || !meta) return;
        const list = meta.artwork || [];
        await picture(list.length ? list[list.length - 1].src : '');
        natif('activite', { actif: true, titre: meta.title || document.title, texte: meta.artist || '', image: art.data, lecture: !player.paused, duree: Number.isFinite(player.duration) ? player.duration : 0, position: player.currentTime });
      }, 150);
    };
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        get metadata() {
          return meta;
        },
        set metadata(m) {
          meta = m;
          update();
        },
        playbackState: 'none',
        setActionHandler: (a, f) => void (handlers[a] = f),
        setPositionState() {},
      },
    });
    window.MediaMetadata = class {
      constructor(o) {
        Object.assign(this, { title: '', artist: '', album: '', artwork: [] }, o);
      }
    };
    for (const e of ['play', 'pause', 'seeked', 'durationchange', 'ended']) {
      document.addEventListener(
        e,
        (ev) => {
          if (ev.target.muted) return; // aperçus et vignettes
          player = ev.target;
          update();
        },
        true,
      );
    }
    on('media', (a) => {
      const [name, value] = a.split(':');
      if (name === 'seekto') {
        if (player) player.currentTime = +value;
      } else if (handlers[name]) handlers[name]({ action: name });
    });
  }

  // Fichier fabriqué par la page (<a download> vers blob: ou data:) : on demande où l'enregistrer
  const save = async (a) => {
    const data = Buffer.from(await (await window.fetch(a.href)).arrayBuffer());
    const path = await natif('creerDocument', { nom: a.download || 'fichier' });
    if (path) require('../node/fs.js').writeFileSync(path, data);
  };
  const click = HTMLAnchorElement.prototype.click;
  const isFile = (a) => a.hasAttribute('download') && /^(blob|data):/.test(a.href);
  HTMLAnchorElement.prototype.click = function () {
    if (isFile(this)) save(this).catch(console.error);
    else click.call(this);
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[download]');
    if (!a || !isFile(a)) return;
    e.preventDefault();
    save(a).catch(console.error);
  });

  const hex = (css) => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    c.fillStyle = css;
    c.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
    return a < 200 ? null : { hex: '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join(''), clair: r * 0.3 + g * 0.6 + b * 0.1 > 140 };
  };
  let last = '';
  function bars() {
    const el = (conf.barre && document.querySelector(conf.barre)) || document.body;
    const c = hex(getComputedStyle(el).backgroundColor) || hex(getComputedStyle(document.body).backgroundColor);
    if (!c || c.hex === last) return;
    last = c.hex;
    natif('barres', { fond: c.hex, clair: c.clair });
  }
  window.addEventListener('load', bars);
  new MutationObserver(() => setTimeout(bars, 250)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
})();
