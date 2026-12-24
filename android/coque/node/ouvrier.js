// fs et worker_threads à l'intérieur d'un Worker : pas de pont vers Android, les fichiers se lisent
// par morceaux à l'adresse /__p/media/local/<chemin> (Ecran.java).
'use strict';
const { Buffer } = require('buffer');
const EventEmitter = require('events');
const MORCEAU = 1 << 20;

const parentPort = Object.assign(new EventEmitter(), { postMessage: (m) => self.postMessage(m) });
self.onmessage = (e) => parentPort.emit('message', e.data);

const files = new Map();
let next = 3;
function get(url, from, to) {
  const x = new XMLHttpRequest();
  x.open('GET', url, false);
  x.responseType = 'arraybuffer';
  x.setRequestHeader('Range', `bytes=${from}-${to}`);
  x.send();
  if (x.status !== 206) throw Object.assign(new Error('ENOENT: fichier illisible'), { code: 'ENOENT' });
  return x;
}
module.exports = {
  parentPort,
  openSync(p) {
    const url = '/__p/media/local/' + encodeURIComponent(p);
    const size = +get(url, 0, 0).getResponseHeader('Content-Range').split('/')[1];
    files.set(next, { url, size, at: -1, data: null });
    return next++;
  },
  fstatSync: (fd) => ({ size: files.get(fd).size }),
  readSync(fd, target, offset, length, position) {
    const f = files.get(fd);
    let done = 0;
    while (done < length && position + done < f.size) {
      const block = Math.floor((position + done) / MORCEAU);
      if (f.at !== block) {
        f.data = Buffer.from(get(f.url, block * MORCEAU, Math.min(f.size, (block + 1) * MORCEAU) - 1).response);
        f.at = block;
      }
      const start = position + done - block * MORCEAU;
      const n = f.data.copy(target, offset + done, start, Math.min(f.data.length, start + length - done));
      if (!n) break;
      done += n;
    }
    return done;
  },
  closeSync: (fd) => void files.delete(fd),
};
