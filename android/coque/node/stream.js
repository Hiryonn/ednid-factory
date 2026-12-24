// stream : seulement ce dont les logiciels se servent (relier une réponse d'Internet à un fichier).
'use strict';
class Readable {}
Readable.toWeb = (s) => s;
Readable.fromWeb = (s) => s;
module.exports = { Readable };
