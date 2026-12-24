'use strict';
const { natif } = require('./natif.js');

module.exports = {
  /** Écrit une réponse d'Internet dans un fichier. Un gros téléchargement va directement sur le disque, sans passer par la page. */
  async pipeline(source, file) {
    if (source.flux && !source.locked && file.vide) return natif('fluxVersFichier', { flux: source.flux, p: file.path });
    const reader = source.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      file.write(value);
    }
    return new Promise((ok, no) => file.end((e) => (e ? no(e) : ok())));
  },
};
