// Ednid Factory sur Android : bouton « Retour » et détails du téléphone.
// Chargé après src/renderer.js (utilise ui, render, closeDialog, closeLightbox).
(function () {
  'use strict';
  const shown = (sel, hidden = 'hidden-bar') => {
    const el = document.querySelector(sel);
    return el && !el.classList.contains(hidden);
  };

  /** Bouton « Retour » : true si l'interface l'a utilisé, sinon Android met l'application en arrière-plan. */
  window.__ednidRetour = () => {
    if (shown('#lightbox')) return closeLightbox(), true;
    if (shown('#dialog')) return closeDialog(), true;
    const modal = document.querySelector('.ewn-modal, .modal-back');
    if (modal) {
      const close = modal.querySelector('[data-ewn-close], [data-sact="share-close"], .ewn-close');
      if (close) close.click();
      else modal.remove();
      return true;
    }
    if (shown('#onboarding')) {
      const back = document.querySelector('[data-oact="back"]');
      if (back) return back.click(), true;
      return false;
    }
    if (ui.view === 'friends' && ui.friendId) return (ui.friendId = null), render(), true;
    if (ui.view !== 'library' || !ui.libraryHome) {
      ui.view = 'library';
      ui.libraryHome = true;
      document.querySelector('#content').scrollTop = 0;
      return render(), true;
    }
    return false;
  };

  // Couleur des barres du système assortie au thème
  const tell = () => {
    const cs = getComputedStyle(document.documentElement);
    window.EdnidNatif.appeler(document.querySelector('meta[name="ednid-jeton"]').content, 0, 'barres', JSON.stringify({ fond: cs.getPropertyValue('--panel').trim(), clair: document.documentElement.dataset.theme === 'light' }));
  };
  new MutationObserver(tell).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  tell();
})();
