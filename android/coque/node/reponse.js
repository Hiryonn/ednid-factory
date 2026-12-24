// Response du navigateur, qui retient en plus d'où vient son contenu : un fichier (fs.createReadStream)
// ou un téléchargement en cours. La partie Android le lit alors elle-même.
'use strict';
class Response extends window.Response {
  constructor(body, init) {
    super(body && body.fichier ? null : body, init);
    this.source = body && typeof body === 'object' ? body : null;
  }
  get body() {
    return this.source instanceof ReadableStream ? this.source : super.body;
  }
}
module.exports = { Response };
