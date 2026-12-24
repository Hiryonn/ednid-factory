// Commun à tous les logiciels, dans la page : touche Retour et couleur des barres d'Android.
'use strict';
(() => {
  const { natif } = require('../node/natif.js');
  const conf = window.__ednidConfig || {};
  document.documentElement.classList.add('android');

  // Chaque logiciel peut définir window.ednidRetour() (renvoie true s'il a fermé ou remonté quelque chose)
  window.__ednidRetour = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
      return true;
    }
    return !!(window.ednidRetour && window.ednidRetour());
  };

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
