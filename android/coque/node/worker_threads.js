// Travail en arrière-plan : un « Worker » de la page, compilé à part (config.json « ouvriers »).
'use strict';
const EventEmitter = require('events');

class Worker extends EventEmitter {
  constructor(file) {
    super();
    this.w = new window.Worker(file.replace(/^\/app/, '').replace(/\.js$/, '.ouvrier.js'));
    this.w.onmessage = (e) => this.emit('message', e.data);
    this.w.onerror = (e) => this.emit('error', new Error(e.message || 'Erreur du travail en arrière-plan'));
  }
  postMessage(m) {
    this.w.postMessage(m);
  }
  terminate() {
    this.w.terminate();
    this.emit('exit', 0);
  }
}
module.exports = { Worker };
