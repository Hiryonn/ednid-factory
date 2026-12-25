// electron, pour Android : le « processus principal » et la page vivent dans la même WebView.
'use strict';
const EventEmitter = require('events');
const path = require('path');
const { Buffer } = require('buffer');
const { Response } = require('./reponse.js');
const { natif, direct, on } = require('./natif.js');

const quiet = () => {};
const later = (f) => setTimeout(f, 0);
const loaded = new Promise((r) => (document.readyState === 'complete' ? r() : window.addEventListener('load', () => r())));

/* ------------------------------- Messages ------------------------------- */
const handlers = new Map();
const main = new EventEmitter(); // messages reçus par le processus principal
const page = new EventEmitter(); // messages reçus par la page
main.setMaxListeners(0);
page.setMaxListeners(0);
const copy = (v) => (v === undefined ? undefined : structuredClone(v));
const eventFrom = () => ({ sender: mainWindow && mainWindow.webContents, senderFrame: { url: location.href }, reply: (ch, ...a) => page.emit(ch, {}, ...a.map(copy)) });

const ipcMain = Object.assign(main, {
  handle: (ch, f) => void handlers.set(ch, f),
  handleOnce: (ch, f) => void handlers.set(ch, f),
  removeHandler: (ch) => void handlers.delete(ch),
});
const ipcRenderer = Object.assign(page, {
  async invoke(ch, ...args) {
    args = args.map(copy);
    await app.whenReady();
    const f = handlers.get(ch);
    if (!f) throw new Error(`No handler registered for '${ch}'`);
    try {
      return copy(await f(eventFrom(), ...args));
    } catch (e) {
      console.warn(ch, e);
      throw new Error(`Error invoking remote method '${ch}': ${e}`);
    }
  },
  send: (ch, ...args) => {
    args = args.map(copy);
    later(() => main.emit(ch, eventFrom(), ...args));
  },
  sendSync(ch, ...args) {
    const e = eventFrom();
    main.emit(ch, e, ...args.map(copy));
    return copy(e.returnValue);
  },
});
const contextBridge = { exposeInMainWorld: (name, api) => void (window[name] = api) };

/* ------------------------------ Application ------------------------------ */
const infos = direct('infos');
let paused = false;
const app = Object.assign(new EventEmitter(), {
  name: infos.nom,
  isPackaged: true,
  commandLine: { appendSwitch: quiet },
  dock: null,
  getName: () => app.name,
  setName: (n) => void (app.name = n),
  getVersion: () => infos.version,
  getLocale: () => 'fr',
  getAppPath: () => '/app',
  getPath: (n) => (n === 'userData' ? '/data' : n === 'temp' ? '/data/tmp' : `/data/${n}`),
  setPath: quiet,
  whenReady: () => Promise.resolve(),
  isReady: () => true,
  requestSingleInstanceLock: () => true,
  setAppUserModelId: quiet,
  setAsDefaultProtocolClient: quiet,
  setLoginItemSettings: quiet,
  getLoginItemSettings: () => ({ openAtLogin: false }),
  disableHardwareAcceleration: quiet,
  getAppMetrics: () => [],
  relaunch: () => location.reload(),
  // « Quitter » pendant une mise en pause : Android s'en charge
  quit: () => void (paused || natif('quitter')),
  exit: () => void (paused || natif('quitter')),
});
// L'utilisateur quitte l'écran : le logiciel enregistre comme s'il se fermait, car Android peut l'arrêter ensuite
on('pause', () => {
  paused = true;
  app.emit('before-quit', { preventDefault: quiet });
  if (mainWindow) mainWindow.emit('blur');
});
on('retour', () => {
  paused = false;
  if (mainWindow) mainWindow.emit('focus');
});
on('arguments', (list) => app.emit('second-instance', {}, ['android', ...list]));

/* -------------------------------- Fenêtres -------------------------------- */
let mainWindow = null;
class WebContents extends EventEmitter {
  constructor(win) {
    super();
    this.win = win;
    this.session = session.defaultSession;
  }
  send(ch, ...args) {
    if (this.win !== mainWindow) return;
    args = args.map(copy);
    later(() => page.emit(ch, {}, ...args));
  }
  isDestroyed() {
    return this.win.isDestroyed();
  }
  getURL() {
    return location.href;
  }
  async capturePage(rect) {
    const r = rect || { x: 0, y: 0, width: innerWidth, height: innerHeight };
    const k = devicePixelRatio;
    return nativeImage.createFromBuffer(Buffer.from(await natif('capturer', { x: Math.round(r.x * k), y: Math.round(r.y * k), l: Math.round(r.width * k), h: Math.round(r.height * k) }), 'base64'));
  }
  async printToPDF(o = {}) {
    const m = o.margins || {};
    const mils = (inches) => Math.round((inches ?? 0.4) * 1000);
    return Buffer.from(await natif('pdf', { html: this.win.html || '', paysage: !!o.landscape, format: String(o.pageSize || 'A4'), marges: [m.left, m.top, m.right, m.bottom].map(mils) }), 'base64');
  }
  print(o, cb) {
    natif('imprimer', { html: this.win.html || '', nom: document.title }).then(() => cb && cb(true), (e) => cb && cb(false, e.message));
  }
}
for (const m of ['setWindowOpenHandler', 'openDevTools', 'setZoomFactor', 'setAudioMuted', 'setBackgroundThrottling', 'replaceMisspelling']) WebContents.prototype[m] = quiet;

class BrowserWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.destroyed = false;
    this.webContents = new WebContents(this);
    if (options.show === false) return; // fenêtre cachée : sert à fabriquer un PDF
    mainWindow = this;
    loaded.then(() => {
      this.emit('ready-to-show');
      this.webContents.emit('did-finish-load');
    });
  }
  static getAllWindows() {
    return mainWindow ? [mainWindow] : [];
  }
  static getFocusedWindow() {
    return mainWindow;
  }
  static fromWebContents() {
    return mainWindow;
  }
  async loadURL(url) {
    if (/^http:\/\/127\.0\.0\.1[:/]/.test(url)) return void require('./http.js').open(url);
    const m = /^data:text\/html[^,]*?(;base64)?,(.*)$/s.exec(url);
    if (m) this.html = m[1] ? Buffer.from(m[2], 'base64').toString('utf8') : decodeURIComponent(m[2]);
  }
  async loadFile(p) {
    if (this !== mainWindow) this.html = require('./fs.js').readFileSync(p, 'utf8');
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
  }
  close() {
    if (this === mainWindow) app.quit();
    else this.destroy();
  }
  isMinimized() {
    return paused;
  }
  isFocused() {
    return !paused;
  }
  isVisible() {
    return !paused;
  }
  isMaximized() {
    return true;
  }
  isFullScreen() {
    return !!document.fullscreenElement;
  }
  setFullScreen(v) {
    natif('pleinEcran', { actif: !!v });
  }
  getContentSize() {
    return [innerWidth, innerHeight];
  }
  getSize() {
    return [innerWidth, innerHeight];
  }
  getBounds() {
    return { x: 0, y: 0, width: innerWidth, height: innerHeight };
  }
  setTitle(t) {
    document.title = t;
  }
  reload() {
    location.reload();
  }
}
for (const m of ['show', 'hide', 'focus', 'restore', 'minimize', 'maximize', 'unmaximize', 'removeMenu', 'setMenu', 'setMenuBarVisibility', 'setIcon', 'setOverlayIcon', 'setBackgroundColor', 'setTitleBarOverlay', 'flashFrame', 'setProgressBar', 'setBounds', 'setSize', 'setMinimumSize', 'center', 'setAlwaysOnTop', 'setSkipTaskbar']) BrowserWindow.prototype[m] = quiet;

/* -------------------------------- Réseau -------------------------------- */
// Grosse réponse : la suite reste côté Android et arrive par morceaux, ou va droit dans un fichier (stream-promises.js)
function streamOf(res, signal) {
  const close = () => natif('fluxFermer', { flux: res.flux }).catch(quiet);
  if (signal) signal.addEventListener('abort', close, { once: true });
  const s = new ReadableStream(
    {
      async pull(c) {
        if (signal && signal.aborted) return c.error(signal.reason || new DOMException('Aborted', 'AbortError'));
        const d = await natif('fluxLire', { flux: res.flux });
        if (d) c.enqueue(new Uint8Array(Buffer.from(d, 'base64')));
        else c.close();
      },
      cancel: close,
    },
    { highWaterMark: 0 },
  );
  s.flux = res.flux;
  s.recu = res.entetes;
  return s;
}
async function netFetch(input, init = {}) {
  const r = new Request(input, { ...init, signal: undefined });
  const signal = init.signal;
  const stop = () => {
    if (signal && signal.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
  };
  stop();
  const headers = {};
  new Headers(init.headers || r.headers).forEach((v, k) => (headers[k] = v));
  // Le navigateur interdit certains en-têtes dans Request ; ici ils partent quand même
  if (init.headers && !(init.headers instanceof Headers)) for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = String(v);
  const type = r.headers.get('content-type');
  if (type && !headers['content-type']) headers['content-type'] = type;
  if (!headers['user-agent']) headers['user-agent'] = navigator.userAgent;
  const body = init.body == null ? null : Buffer.from(await r.arrayBuffer()).toString('base64');
  const call = natif('requete', { url: r.url, methode: (init.method || 'GET').toUpperCase(), entetes: headers, corps: body, redirection: init.redirect || 'follow' });
  const res = await (signal ? Promise.race([call, new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason || new DOMException('Aborted', 'AbortError')), { once: true }))]) : call).catch((e) => {
    stop();
    throw e instanceof DOMException ? e : new TypeError('net::' + e.message);
  });
  const empty = [204, 205, 304].includes(res.status);
  const out = new Response(empty ? null : res.flux ? streamOf(res, signal) : Buffer.from(res.corps, 'base64'), { status: res.status, headers: res.entetes });
  Object.defineProperty(out, 'url', { value: res.url });
  return out;
}
/* ------------------- Adresses propres au logiciel (media://, aqart://) ------------------- */
// À l'assemblage, media://hôte/chemin devient /__p/media/hôte/chemin. Ecran.java sert seul les fichiers
// (media://local) et demande le reste ici, au même code que sur PC.
const protocols = new Map();
on('protocole', async ({ id, scheme, suite, entetes }) => {
  let r;
  try {
    r = await protocols.get(scheme)({ url: `${scheme}://${suite}`, method: 'GET', headers: new Headers(entetes) });
  } catch (e) {
    r = new Response(String(e), { status: 502 });
  }
  const source = r.source || {};
  const out = { id, status: r.status, entetes: Object.fromEntries(r.headers) };
  if (source.fichier) Object.assign(out, { fichier: source.fichier });
  else if (source.flux && !source.locked) Object.assign(out, { flux: source.flux });
  else out.corps = Buffer.from(await r.arrayBuffer()).toString('base64');
  natif('protocole', out);
});
const net = { fetch: netFetch, isOnline: () => navigator.onLine };

/* --------------------------------- Fichiers --------------------------------- */
const extensions = (o) => [...new Set((o.filters || []).flatMap((f) => f.extensions || []))].filter((e) => e !== '*');
const dialog = {
  async showOpenDialog(...a) {
    const o = a[a.length - 1] || {};
    const props = o.properties || [];
    if (props.includes('openDirectory')) {
      const p = await natif('ouvrirDossier', { ecriture: props.includes('createDirectory') });
      return { canceled: !p, filePaths: p ? [p] : [] };
    }
    const list = await natif('ouvrirDocument', { extensions: extensions(o), plusieurs: props.includes('multiSelections') });
    return { canceled: !list.length, filePaths: list };
  },
  async showSaveDialog(...a) {
    const o = a[a.length - 1] || {};
    let name = path.basename(String(o.defaultPath || 'Sans titre').replace(/\\/g, '/'));
    const ext = extensions(o);
    if (ext.length && !ext.some((e) => name.toLowerCase().endsWith('.' + e.toLowerCase()))) name += '.' + ext[0];
    const p = await natif('creerDocument', { nom: name });
    return { canceled: !p, filePath: p || '' };
  },
  async showMessageBox(...a) {
    const o = a[a.length - 1] || {};
    const buttons = o.buttons && o.buttons.length ? o.buttons : ['OK'];
    const n = await natif('message', { titre: o.title || '', texte: [o.message, o.detail].filter(Boolean).join('\n\n'), boutons: buttons });
    return { response: n < 0 ? (o.cancelId ?? buttons.length - 1) : n, checkboxChecked: false };
  },
  showErrorBox: (titre, texte) => void natif('message', { titre, texte, boutons: ['OK'] }),
};
const shell = {
  // Seulement sur Android : ouvrir un fichier dans un autre logiciel Ednid (false s'il n'est pas installé)
  ouvrirAvec: (logiciel, p, id) => natif('ouvrirAvec', { package: logiciel, p: String(p), id: String(id || '') }),
  openExternal: async (url) => void (await natif('ouvrirLien', { url: String(url) })),
  openPath: async (p) => natif('ouvrirFichier', { p: String(p) }).then(() => '', (e) => e.message),
  showItemInFolder: (p) => void natif('ouvrirFichier', { p: String(p) }).catch(quiet),
  trashItem: async (p) => {
    // Les dossiers choisis par l'utilisateur sont ouverts en lecture seule (Dossiers.java)
    if (String(p).startsWith('/documents/')) throw new Error("supprime-le depuis l'application Fichiers du téléphone");
    require('./fs.js').unlinkSync(p);
  },
};

/* ------------------------------- Images, texte ------------------------------- */
function image(buffer) {
  return {
    isEmpty: () => !buffer,
    toPNG: () => buffer || Buffer.alloc(0),
    toJPEG: () => buffer || Buffer.alloc(0),
    toDataURL: () => (buffer ? 'data:image/png;base64,' + buffer.toString('base64') : ''),
    getSize: () => ({ width: 0, height: 0 }),
    resize() {
      return this;
    },
    crop() {
      return this;
    },
  };
}
const nativeImage = {
  createEmpty: () => image(null),
  createFromPath: () => image(null),
  createFromBuffer: (b) => image(Buffer.from(b)),
  createFromDataURL: (u) => image(Buffer.from(String(u).split(',')[1] || '', 'base64')),
};
const clipboard = {
  readText: () => direct('coller'),
  writeText: (t) => void direct('copier', { texte: String(t) }),
  // Coller une image est rare sur téléphone : on ouvre le menu « Partager » d'Android
  writeImage: (img) => void natif('partagerImage', { d: img.toPNG().toString('base64') }),
};
class Notification extends EventEmitter {
  constructor(o) {
    super();
    this.o = o;
  }
  static isSupported() {
    return true;
  }
  show() {
    natif('notifier', { titre: this.o.title || app.name, texte: this.o.body || '' });
  }
  close() {}
}

/* --------------------------------- Le reste --------------------------------- */
const session = { defaultSession: { setPermissionRequestHandler: quiet, setPermissionCheckHandler: quiet, setDisplayMediaRequestHandler: quiet, setSpellCheckerLanguages: quiet, availableSpellCheckerLanguages: [], clearStorageData: async () => {}, on: quiet, webRequest: { onBeforeSendHeaders: quiet, onHeadersReceived: quiet } } };
// Menu clic droit : une liste d'Android. Couper, copier et coller sont déjà dans le menu de sélection du téléphone.
const Menu = {
  setApplicationMenu: quiet,
  buildFromTemplate: (template) => ({
    items: template,
    async popup() {
      let items = template;
      while (items) {
        const list = items.filter((i) => i.type !== 'separator' && !i.role && i.enabled !== false && i.visible !== false);
        if (!list.length) return;
        const n = await natif('message', { titre: '', texte: '', boutons: list.map((i) => i.label), liste: true });
        const item = list[n];
        items = item && item.submenu;
        if (item && !items && item.click) item.click(item, mainWindow, {});
      }
    },
  }),
};
// android/mobile.js peut demander ce menu en envoyant lui-même un « contextmenu » (un appui long, lui, sélectionne du texte)
window.addEventListener('contextmenu', (e) => {
  if (e.isTrusted || !mainWindow) return;
  const none = { canCut: false, canCopy: false, canPaste: false };
  mainWindow.webContents.emit('context-menu', {}, { x: e.clientX, y: e.clientY, isEditable: !!(e.target.isContentEditable), selectionText: '', misspelledWord: '', editFlags: none });
});
const powerSaveBlocker = { start: () => (natif('garderEcran', { actif: true }), 1), stop: () => void natif('garderEcran', { actif: false }), isStarted: () => false };

module.exports = {
  app, BrowserWindow, ipcMain, ipcRenderer, contextBridge, dialog, shell, net, nativeImage, clipboard, Notification, session, Menu, powerSaveBlocker,
  MenuItem: class {},
  Tray: class extends EventEmitter { setToolTip() {} setContextMenu() {} destroy() {} },
  protocol: { registerSchemesAsPrivileged: quiet, handle: (scheme, f) => void protocols.set(scheme, f) },
  globalShortcut: { register: () => false, unregisterAll: quiet },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: screen.width, height: screen.height }, scaleFactor: devicePixelRatio }) },
  systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: async () => true },
  desktopCapturer: { getSources: async () => [] },
  safeStorage: { isEncryptionAvailable: () => false },
  webFrame: { setZoomFactor: quiet },
  webUtils: { getPathForFile: () => '' },
  webContents: { getAllWebContents: () => (mainWindow ? [mainWindow.webContents] : []) },
  nativeTheme: { shouldUseDarkColors: true, on: quiet },
};
