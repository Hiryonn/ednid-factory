'use strict';
// historique.js : annuler / rétablir (Ctrl+Z, Ctrl+Y, Ctrl+Maj+Z) fait maison.
//
// Pourquoi : l'annulation native de Chromium ne fonctionne bien que si la page ne touche à rien
// pendant la frappe. Dès qu'on met à jour autre chose à chaque touche (compteur de mots, aperçu,
// liste des pages, barre de formule…), elle n'annule plus qu'une lettre à la fois, et elle oublie
// tout dès qu'on change la valeur d'un champ par le code (ouverture d'un fichier, d'une page…).
//
//   const h = EdnidHistorique.create({ read: () => etat, write: (etat) => { … } });
//   h.reset();          // point de départ (ex. après avoir ouvert un document)
//   h.record('frappe'); // après chaque modification ('frappe' = regroupée avec les touches voisines)
//   h.undo(); h.redo();
//
//   EdnidHistorique.bindField(textarea, { onChange }) : prêt à l'emploi pour un <input>/<textarea>.
//   EdnidHistorique.bindEditable(div, { onChange })   : prêt à l'emploi pour un contenteditable.
// Source unique : ednid-factory/sdk. Ne modifie pas les copies dans les logiciels :
// corrige ici puis lance « npm run sdk » dans ednid-factory (voir sdk/README.md).
(function () {
  const GROUP_MS = 1000; // les frappes rapprochées forment une seule étape d'annulation
  const LIMIT = 300;

  // read() renvoie l'état complet, write(état, sélection) le remet. getSel() (facultatif) donne la
  // sélection actuelle : celle d'avant une modification sert à replacer le curseur quand on l'annule.
  function create({ read, write, getSel = null, limit = LIMIT, same = (a, b) => JSON.stringify(a) === JSON.stringify(b) }) {
    let states = [];
    let index = -1;
    let lastKind = null;
    let lastAt = 0;
    let applying = false;
    let selBefore = null;

    const h = {
      reset() {
        states = [read()];
        index = 0;
        lastKind = null;
        selBefore = null;
      },
      // kind 'frappe' (ou tout autre nom sauf 'autre') : fusionné avec l'étape précédente du même
      // type si elle est récente. breakAfter : l'étape suivante en commencera une nouvelle (fin de mot).
      record(kind = 'autre', { breakAfter = false } = {}) {
        if (applying) return;
        if (index < 0) h.reset();
        const now = read();
        if (same(now, states[index])) { selBefore = null; return; }
        const merge = kind !== 'autre' && kind === lastKind && Date.now() - lastAt < GROUP_MS && index > 0;
        states.length = index + 1; // une nouvelle modification efface ce qu'on pouvait rétablir
        if (merge) { now.before = states[index].before; states[index] = now; }
        else { now.before = selBefore; states.push(now); index++; }
        selBefore = null;
        if (states.length > limit) { states.shift(); index--; }
        lastKind = breakAfter ? null : kind;
        lastAt = Date.now();
      },
      // Coupe le regroupement (ex. après un clic ou un déplacement du curseur)
      cut() { lastKind = null; },
      // À appeler juste avant une modification (beforeinput) pour mémoriser la sélection
      before() { if (getSel && !applying && selBefore === null) selBefore = getSel(); },
      canUndo: () => index > 0,
      canRedo: () => index >= 0 && index < states.length - 1,
      undo() {
        if (!h.canUndo()) return false;
        h.record(); // garde une saisie pas encore notée
        if (!h.canUndo()) return false;
        index--;
        const undone = states[index + 1];
        apply(states[index], undone.before || states[index].sel);
        return true;
      },
      redo() {
        if (!h.canRedo()) return false;
        index++;
        apply(states[index], states[index].sel);
        return true;
      },
    };
    function apply(state, sel) {
      applying = true;
      try { write(state, sel); } finally { applying = false; }
      lastKind = null;
      selBefore = null;
    }
    return h;
  }

  // Raccourci clavier : 'undo', 'redo' ou null
  function shortcut(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
    const k = (e.key || '').toLowerCase(); // e.key suit la disposition du clavier (AZERTY compris)
    if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (k === 'y' && !e.shiftKey) return 'redo';
    return null;
  }

  // Type d'étape pour un évènement input : les lettres d'un même mot (et l'espace qui le suit)
  // forment une étape ; un choix de couleur glissé dans la palette aussi.
  function kindOf(e) {
    if ((e.inputType === 'insertText' || e.inputType === 'insertCompositionText') && e.data) return 'frappe';
    if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') return 'effacement';
    if (e.inputType === 'formatFontColor' || e.inputType === 'formatBackColor') return e.inputType;
    return 'autre';
  }
  const endsWord = (e) => !!(e.data && /\s$/.test(e.data));
  // Enregistre l'étape correspondant à un évènement input
  const recordInput = (h, e) => h.record(kindOf(e), { breakAfter: endsWord(e) });

  // Branche l'historique sur un élément : raccourcis, menu Édition / clic droit (beforeinput historyUndo)
  function wire(el, h, after) {
    const run = (what) => { const done = what === 'undo' ? h.undo() : h.redo(); if (done && after) after(what); };
    el.addEventListener('keydown', (e) => {
      const s = shortcut(e);
      if (!s) return;
      e.preventDefault();
      e.stopPropagation();
      run(s);
    });
    el.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        e.preventDefault();
        run(e.inputType === 'historyUndo' ? 'undo' : 'redo');
      } else {
        h.before();
      }
    });
    el.addEventListener('input', (e) => recordInput(h, e));
    // Déplacer le curseur ou cliquer termine le groupe de frappe en cours
    el.addEventListener('mousedown', () => h.cut());
    el.addEventListener('keydown', (e) => { if (/^(Arrow|Home|End|Page|Enter|Tab)/.test(e.key)) h.cut(); });
  }

  // <input> / <textarea>
  function bindField(el, { onChange } = {}) {
    const h = create({
      read: () => ({ v: el.value, sel: [el.selectionStart, el.selectionEnd] }),
      getSel: () => [el.selectionStart, el.selectionEnd],
      write: (st, sel) => {
        el.value = st.v;
        try { el.setSelectionRange(...(sel || st.sel)); } catch { /* */ }
        if (onChange) onChange(st.v);
      },
      same: (a, b) => a.v === b.v,
    });
    wire(el, h);
    h.reset();
    return h;
  }

  // Sélection d'un contenteditable : chemin d'indices depuis la racine + décalage
  function pathOf(root, node) {
    const p = [];
    while (node && node !== root) {
      const parent = node.parentNode;
      if (!parent) return null;
      p.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
      node = parent;
    }
    return node === root ? p : null;
  }
  function nodeAt(root, p) {
    let n = root;
    for (const i of p) { if (!n.childNodes[i]) return null; n = n.childNodes[i]; }
    return n;
  }
  function saveSelection(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!root.contains(r.startContainer)) return null;
    const sp = pathOf(root, r.startContainer);
    const ep = pathOf(root, r.endContainer);
    return sp && ep ? { sp, so: r.startOffset, ep, eo: r.endOffset } : null;
  }
  function restoreSelection(root, s) {
    const sel = window.getSelection();
    try {
      const sn = s && nodeAt(root, s.sp);
      const en = s && nodeAt(root, s.ep);
      const r = document.createRange();
      if (sn && en) {
        r.setStart(sn, Math.min(s.so, sn.nodeType === 3 ? sn.length : sn.childNodes.length));
        r.setEnd(en, Math.min(s.eo, en.nodeType === 3 ? en.length : en.childNodes.length));
      } else {
        r.selectNodeContents(root);
        r.collapse(false);
      }
      sel.removeAllRanges();
      sel.addRange(r);
    } catch { /* */ }
  }

  function bindEditable(el, { onChange } = {}) {
    const h = create({
      read: () => ({ html: el.innerHTML, sel: saveSelection(el) }),
      getSel: () => saveSelection(el),
      write: (st, sel) => {
        el.innerHTML = st.html;
        el.focus();
        restoreSelection(el, sel || st.sel);
        if (onChange) onChange();
      },
      same: (a, b) => a.html === b.html,
    });
    wire(el, h);
    h.reset();
    return h;
  }

  window.EdnidHistorique = { create, bindField, bindEditable, shortcut, recordInput };
})();
