// Appels à la partie Android (Natif.java) : natif() répond plus tard, direct() tout de suite.
'use strict';
const TOKEN = document.querySelector('meta[name="ednid-jeton"]').content;
const waiting = new Map();
const listeners = {};
let nextId = 1;

function natif(method, args = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    window.EdnidNatif.appeler(TOKEN, id, method, JSON.stringify(args));
  });
}
function direct(method, args = {}) {
  const r = JSON.parse(window.EdnidNatif.direct(TOKEN, method, JSON.stringify(args)));
  if (!r.erreur) return r.valeur;
  throw Object.assign(new Error(r.erreur), r.code ? { code: r.code } : {});
}
window.__ednidReponse = (id, ok, value) => {
  const w = waiting.get(id);
  waiting.delete(id);
  if (!w) return;
  if (ok) w.resolve(value);
  else w.reject(new Error(value || 'Erreur Android'));
};
window.__ednidEvenement = (name, payload) => (listeners[name] || []).forEach((cb) => cb(payload));
const on = (name, cb) => (listeners[name] = listeners[name] || []).push(cb);

module.exports = { natif, direct, on };
