// fs de Node, pour trois dossiers :
//   /app        fichiers fournis avec le logiciel (lecture seule)
//   /data       données du logiciel, gardées par Android
//   /documents  fichiers choisis par l'utilisateur (/documents/<numéro>/<nom>)
'use strict';
const { Buffer } = require('buffer');
const EventEmitter = require('events');
const path = require('path');
const { direct, natif } = require('./natif.js');

const err = (code, p) => Object.assign(new Error(`${code}: ${p}`), { code, path: p });
const norm = (p) => path.normalize(String(p));
const inApp = (p) => p === '/app' || p.startsWith('/app/');
const isDoc = (p) => p.startsWith('/documents/');
const encodingOf = (o) => (typeof o === 'string' ? o : o && o.encoding) || null;
// « fichier.tmp » écrit à côté d'un document puis renommé : gardé en mémoire jusque-là
const pending = new Map();

function readApp(p) {
  const x = new XMLHttpRequest();
  x.open('GET', p.slice(4).split('/').map(encodeURIComponent).join('/'), false);
  x.overrideMimeType('text/plain; charset=x-user-defined');
  try {
    x.send();
  } catch {
    throw err('ENOENT', p);
  }
  if (x.status !== 200) throw err('ENOENT', p);
  const s = x.responseText;
  const b = Buffer.alloc(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255;
  return b;
}

function readFileSync(p, options) {
  p = norm(p);
  const enc = encodingOf(options);
  if (pending.has(p)) return enc ? pending.get(p).toString(enc) : pending.get(p);
  if (inApp(p)) return enc ? readApp(p).toString(enc) : readApp(p);
  if (enc && /^utf-?8$/i.test(enc)) return direct('fsLire', { p, texte: true });
  const b = Buffer.from(direct('fsLire', { p, texte: false }), 'base64');
  return enc ? b.toString(enc) : b;
}
function write(p, data, options, ajouter) {
  p = norm(p);
  if (inApp(p)) throw err('EROFS', p);
  if (options && options.flag === 'wx' && existsSync(p)) throw err('EEXIST', p);
  const enc = encodingOf(options) || 'utf8';
  const text = typeof data === 'string' && /^utf-?8$/i.test(enc);
  if (isDoc(p) && !existsSync(p)) {
    pending.set(p, Buffer.from(data, enc));
    return;
  }
  direct('fsEcrire', { p, texte: text, ajouter, d: text ? data : Buffer.from(data, typeof data === 'string' ? enc : undefined).toString('base64') });
}
const writeFileSync = (p, data, options) => write(p, data, options, false);
const appendFileSync = (p, data, options) => write(p, data, options, true);

function info(p) {
  p = norm(p);
  if (inApp(p)) {
    const rel = p.slice(5);
    const files = window.__ednidFichiers || {};
    if (rel in files) return { fichier: true, taille: files[rel], date: 0 };
    return Object.keys(files).some((f) => !rel || f.startsWith(rel + '/')) ? { fichier: false, taille: 0, date: 0 } : null;
  }
  return direct('fsInfos', { p });
}
const existsSync = (p) => {
  try {
    return pending.has(norm(p)) || !!info(p);
  } catch {
    return false;
  }
};
const stats = (i) => ({
  size: i.taille,
  mtimeMs: i.date,
  mtime: new Date(i.date),
  ctimeMs: i.date,
  birthtimeMs: i.date,
  isFile: () => i.fichier,
  isDirectory: () => !i.fichier,
  isSymbolicLink: () => false,
});
function statSync(p, options) {
  const i = info(p);
  if (i) return stats(i);
  if (options && options.throwIfNoEntry === false) return undefined;
  throw err('ENOENT', p);
}
function readdirSync(p, options) {
  p = norm(p);
  let names;
  if (inApp(p)) {
    const rel = p === '/app' ? '' : p.slice(5) + '/';
    names = [...new Set(Object.keys(window.__ednidFichiers || {}).filter((f) => f.startsWith(rel)).map((f) => f.slice(rel.length).split('/')[0]))];
  } else names = direct('fsListe', { p });
  return options && options.withFileTypes ? names.map((name) => ({ ...stats(info(path.join(p, name))), name })) : names;
}
function renameSync(a, b) {
  a = norm(a);
  b = norm(b);
  if (pending.has(a)) {
    writeFileSync(b, pending.get(a));
    pending.delete(a);
  } else direct('fsRenommer', { a, b });
}
const mkdirSync = (p) => void direct('fsDossier', { p: norm(p) });
function rmSync(p, options) {
  p = norm(p);
  if (pending.delete(p)) return;
  if (!direct('fsSupprimer', { p }) && !(options && options.force)) throw err('ENOENT', p);
}
const unlinkSync = (p) => rmSync(p);
const copyFileSync = (a, b) => (inApp(norm(a)) || pending.has(norm(a)) || isDoc(norm(b)) ? writeFileSync(b, readFileSync(a)) : direct('fsCopier', { a: norm(a), b: norm(b) }));
const accessSync = (p) => {
  if (!existsSync(p)) throw err('ENOENT', p);
};

/* Lecture par morceaux et écriture au fil de l'eau (musique, vidéos) */
const open = new Map();
let nextFd = 3;
function openSync(p) {
  p = norm(p);
  if (!existsSync(p)) throw err('ENOENT', p);
  open.set(nextFd, p);
  return nextFd++;
}
function readSync(fd, target, offset, length, position) {
  return Buffer.from(direct('fsMorceau', { p: open.get(fd), de: position, n: length }), 'base64').copy(target, offset);
}
const fstatSync = (fd) => statSync(open.get(fd));
const closeSync = (fd) => void open.delete(fd);

// Réponse à une demande media:// : la partie Android lira elle-même le fichier (voir protocol dans electron.js)
const createReadStream = (p, o = {}) => ({ fichier: norm(p), start: o.start || 0, end: o.end });
class WriteStream extends EventEmitter {
  constructor(p) {
    super();
    this.path = norm(p);
    this.vide = true;
    writeFileSync(this.path, '');
  }
  write(d) {
    this.vide = false;
    try {
      appendFileSync(this.path, d);
    } catch (e) {
      queueMicrotask(() => this.emit('error', e));
    }
    return true;
  }
  end(...a) {
    const cb = a.pop();
    if (a[0] && typeof a[0] !== 'string') this.write(a[0]);
    queueMicrotask(() => {
      if (typeof cb === 'function') cb();
      this.emit('finish');
      this.emit('close');
    });
  }
}
const createWriteStream = (p) => new WriteStream(p);
function mkdtempSync(prefix) {
  const p = norm(prefix) + Math.random().toString(36).slice(2, 8);
  mkdirSync(p);
  return p;
}

const sync = { readFile: readFileSync, writeFile: writeFileSync, appendFile: appendFileSync, stat: statSync, lstat: statSync, readdir: readdirSync, rename: renameSync, mkdir: mkdirSync, rm: rmSync, unlink: unlinkSync, copyFile: copyFileSync, access: accessSync, mkdtemp: mkdtempSync };
const promises = {};
promises.open = async (p) => {
  const fd = openSync(p);
  return {
    fd,
    read: async (target, offset, length, position) => ({ bytesRead: readSync(fd, target, offset, length, position), buffer: target }),
    stat: async () => fstatSync(fd),
    close: async () => closeSync(fd),
  };
};
// Copie d'un gros fichier : la page reste vivante (copyFileSync la bloquerait)
promises.copyFile = async (a, b) => {
  [a, b] = [norm(a), norm(b)];
  if (inApp(a) || pending.has(a) || (isDoc(b) && !existsSync(b))) copyFileSync(a, b);
  else await natif('fsCopier', { a, b });
};
module.exports = { existsSync, promises, openSync, readSync, fstatSync, closeSync, createReadStream, createWriteStream, constants: { F_OK: 0, R_OK: 4, W_OK: 2 }, watch: () => ({ close() {}, on() {} }) };
for (const [name, f] of Object.entries(sync)) {
  module.exports[name + 'Sync'] = f;
  promises[name] ||= async (...a) => f(...a);
  module.exports[name] = (...a) => {
    const cb = a.pop();
    promises[name](...a).then((v) => cb(null, v), cb);
  };
}
