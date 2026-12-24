// Aucun programme extérieur sur Android.
'use strict';
const no = () => {
  throw new Error("Cette fonction n'existe pas sur Android.");
};
module.exports = { spawn: no, exec: no, execFile: no, fork: no };
