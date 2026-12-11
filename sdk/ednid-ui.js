// ednid-ui.js — à charger dans la page (renderer) de tes logiciels, après le preload qui expose
// window.ednid (voir le README du launcher, « Relier un logiciel au launcher »).
//
//   EdnidUI.init({
//     accentVars: ['--accent'],        // variables CSS qui prennent la couleur d'accent choisie
//     softVar: '--accent-soft',         // facultatif : version transparente de l'accent
//     softAlpha: 0.16,
//     accountEl: document.getElementById('ednidAccount'), // facultatif : où afficher « connecté en tant que »
//     onAccount: (acc) => …,            // facultatif : compte reçu (ou null)
//   });
//
// Thème : met <html data-theme="light|dark">. À toi de prévoir, dans ton CSS,
// html[data-theme="light"] { --bg: …; --text: …; } (le sombre reste le défaut).
// Source unique : ednid-factory/sdk. Ne modifie pas les copies dans les logiciels :
// corrige ici puis lance « npm run sdk » dans ednid-factory (voir sdk/README.md).
(function () {
  'use strict';
  const api = () => window.ednid;
  let options = {};
  let account = null;

  function hexToRgb(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
  }

  function applyPreferences(p) {
    if (!p) return;
    const root = document.documentElement;
    root.dataset.theme = p.theme === 'light' ? 'light' : 'dark';
    root.style.colorScheme = p.theme === 'light' ? 'light' : 'dark';
    const rgb = hexToRgb(p.accent);
    for (const v of options.accentVars || ['--accent']) {
      if (rgb) root.style.setProperty(v, p.accent);
      else root.style.removeProperty(v);
    }
    if (options.softVar) {
      if (rgb) root.style.setProperty(options.softVar, `rgba(${rgb.join(', ')}, ${options.softAlpha || 0.16})`);
      else root.style.removeProperty(options.softVar);
    }
    if (p.language) root.lang = p.language;
    if (options.onPreferences) options.onPreferences(p);
  }

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function renderAccount() {
    const el = options.accountEl;
    if (!el) return;
    const u = account && account.signedIn && account.user;
    el.classList.toggle('hidden', !u);
    if (!u) {
      el.innerHTML = '';
      return;
    }
    const name = u.displayName || u.username || 'Ednid';
    let h = 0;
    for (const c of String(u.id)) h = (h * 31 + c.charCodeAt(0)) % 360;
    const avatar = u.avatarUrl
      ? `<img src="${esc(u.avatarUrl)}" alt="" />`
      : `<span style="background:hsl(${h} 45% 42%)">${esc(name[0].toUpperCase())}</span>`;
    el.innerHTML = `<span class="ednid-avatar">${avatar}</span><span class="ednid-name" title="Compte Ednid (via le launcher)">${esc(name)}</span>`;
  }

  async function init(opts) {
    options = opts || {};
    const e = api();
    if (!e) return null;
    try {
      applyPreferences(await e.prefs());
    } catch {
      /* launcher absent */
    }
    e.on('prefs', applyPreferences);
    try {
      account = await e.account();
    } catch {
      account = null;
    }
    renderAccount();
    if (options.onAccount) options.onAccount(account);
    e.on('account', (a) => {
      account = a;
      renderAccount();
      if (options.onAccount) options.onAccount(a);
    });
    return account;
  }

  window.EdnidUI = {
    init,
    applyPreferences,
    get account() {
      return account;
    },
  };
})();
