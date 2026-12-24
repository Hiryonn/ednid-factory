'use strict';
const { natif } = require('./natif.js');
module.exports = { promises: { lookup: async (name) => (await natif('resoudre', { nom: name })).map((address) => ({ address, family: address.includes(':') ? 6 : 4 })) } };
