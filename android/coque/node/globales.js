// Ajouté par esbuild au code du processus principal : ce que Node fournit d'office.
import { Buffer } from 'buffer';
import electron from 'electron';
import { direct } from './natif.js';
import { Response } from './reponse.js';

const infos = direct('infos');
const env = { EDNID_LAUNCHER_KEY: 'android', EDNID_LANG: 'fr' };
try {
  // Dernière apparence donnée par le launcher : la bonne couleur dès l'ouverture
  const p = JSON.parse(localStorage.getItem('ednid-apparence') || '{}');
  if (p.theme) Object.assign(env, { EDNID_THEME: p.theme, EDNID_ACCENT: p.accent || '' });
} catch {
  /* rien de gardé */
}
export const process = {
  platform: 'android',
  arch: 'arm64',
  env,
  argv: ['android', ...infos.arguments],
  execPath: '/app/' + infos.package,
  resourcesPath: '/app',
  pid: 1,
  versions: { node: '20.0.0', chrome: (navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || '' },
  cwd: () => '/app',
  on: () => process,
  once: () => process,
  exit: () => electron.app.quit(),
  nextTick: (f, ...a) => queueMicrotask(() => f(...a)),
  uptime: () => performance.now() / 1000,
  memoryUsage: () => ({ rss: 0, heapUsed: 0 }),
};
const fetch = electron.net.fetch; // sans les limites des pages web (CORS)
const setImmediate = (f, ...a) => setTimeout(f, 0, ...a);
export { Buffer, Response, fetch, setImmediate };
