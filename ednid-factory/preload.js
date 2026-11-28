const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ednid', {
  getCatalog: () => ipcRenderer.invoke('get-catalog'),
  getState: () => ipcRenderer.invoke('get-state'),
  install: (appInfo) => ipcRenderer.invoke('install', appInfo),
  cancelInstall: (id) => ipcRenderer.invoke('cancel-install', id),
  uninstall: (id) => ipcRenderer.invoke('uninstall', id),
  launch: (id) => ipcRenderer.invoke('launch', id),
  openFolder: (id) => ipcRenderer.invoke('open-folder', id),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  chooseInstallDir: () => ipcRenderer.invoke('choose-install-dir'),
  chooseGamesDir: () => ipcRenderer.invoke('choose-games-dir'),
  addCustom: (kind) => ipcRenderer.invoke('add-custom', kind),
  removeCustom: (id) => ipcRenderer.invoke('remove-custom', id),
  onProgress: (cb) => ipcRenderer.on('install-progress', (_e, p) => cb(p)),
  onStatus: (cb) => ipcRenderer.on('app-status', (_e, p) => cb(p)),
  onGamesChanged: (cb) => ipcRenderer.on('games-changed', (_e, g) => cb(g)),
});
