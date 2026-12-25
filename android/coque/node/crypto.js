'use strict';
const { Buffer } = require('buffer');
const { direct, natif } = require('./natif.js');
const randomBytes = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)));

module.exports = {
  webcrypto: crypto,
  randomBytes,
  randomUUID: () => crypto.randomUUID(),
  randomInt(min, max) {
    if (max === undefined) [min, max] = [0, min];
    const range = max - min;
    const limit = 2 ** 48 - (2 ** 48 % range); // sans favoriser certaines valeurs
    for (;;) {
      const v = randomBytes(6).readUIntBE(0, 6);
      if (v < limit) return min + (v % range);
    }
  },
  // Fichier entier, lu par Android sans passer par la page
  empreinteFichier: async (name, p) => Buffer.from(await natif('empreinteFichier', { nom: name, p }), 'base64').toString('hex'),
  createHash(name) {
    const parts = [];
    return {
      update(d, enc) {
        parts.push(Buffer.from(d, enc));
        return this;
      },
      digest(enc) {
        const b = Buffer.from(direct('empreinte', { nom: name, d: Buffer.concat(parts).toString('base64') }), 'base64');
        return enc ? b.toString(enc) : b;
      },
    };
  },
};
