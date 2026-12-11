// Ednid Factory — envoi des rapports de plantage.
//
// Les logiciels (sdk/ednid-crash.js) et le launcher lui-même écrivent chaque rapport dans
// <userData>/crashes. Ce module les envoie à la table Supabase launcher_crashes
// (supabase/crashes.sql), sans compte (clé anon), si la case des Paramètres est cochée ;
// décochée, les rapports en attente sont effacés sans être envoyés.
'use strict';
const fs = require('fs');
const path = require('path');

const MAX_AGE = 30 * 24 * 3600 * 1000; // un rapport jamais envoyé est oublié au bout de 30 jours
const MAX_KEEP = 100; // fichiers gardés au plus
const PER_FLUSH = 25;
const APP_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const KINDS = ['main', 'page', 'renderer', 'launch', 'exit'];

const str = (v, max) => String(v == null ? '' : v).slice(0, max);

/**
 * opts : dir, supabaseUrl, anonKey, installId(), launcherVersion, enabled() -> bool
 */
function createCrashReporter(opts) {
  let busy = false;
  let again = false;
  let timer = null;

  function list() {
    try {
      return fs
        .readdirSync(opts.dir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    } catch {
      return [];
    }
  }
  const remove = (f) => fs.promises.unlink(path.join(opts.dir, f)).catch(() => {});

  function clear() {
    return Promise.all(list().map(remove));
  }

  function toRow(r) {
    if (!r || typeof r !== 'object' || !APP_RE.test(String(r.app || ''))) return null;
    const message = str(r.message, 500).trim();
    if (!message) return null;
    return {
      app_id: r.app,
      app_version: str(r.version, 40),
      kind: KINDS.includes(r.kind) ? r.kind : 'main',
      message,
      stack: str(r.stack, 4000),
      os: str(r.os, 80),
      launcher_version: str(opts.launcherVersion, 40),
      install_id: opts.installId(),
    };
  }

  async function send(row) {
    const res = await fetch(`${opts.supabaseUrl}/rest/v1/launcher_crashes`, {
      method: 'POST',
      headers: {
        apikey: opts.anonKey,
        Authorization: `Bearer ${opts.anonKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(15000),
    });
    return res.status;
  }

  async function flush() {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      let files = list();
      if (!files.length) return;
      if (!opts.enabled()) return void (await clear());
      // Trop de fichiers (serveur injoignable depuis longtemps) : on garde les plus récents
      if (files.length > MAX_KEEP) {
        await Promise.all(files.slice(0, files.length - MAX_KEEP).map(remove));
        files = files.slice(-MAX_KEEP);
      }
      for (const f of files.slice(0, PER_FLUSH)) {
        let rec = null;
        try {
          rec = JSON.parse(fs.readFileSync(path.join(opts.dir, f), 'utf8'));
        } catch {
          /* illisible */
        }
        const row = toRow(rec);
        const at = Date.parse((rec && rec.at) || '') || Number(f.split('-')[0]) || 0;
        if (!row || Date.now() - at > MAX_AGE) {
          await remove(f);
          continue;
        }
        let status;
        try {
          status = await send(row);
        } catch {
          break; // hors ligne : on réessaiera plus tard
        }
        // Envoyé, ou refusé pour de bon (rapport invalide) : on l'efface.
        // Table absente (404), accès refusé (401/403) ou serveur occupé : on le garde pour plus tard.
        if ((status >= 200 && status < 300) || status === 400 || status === 409 || status === 413 || status === 422) await remove(f);
        else break;
      }
    } finally {
      busy = false;
      if (again) {
        again = false;
        flushSoon();
      }
    }
  }

  function flushSoon(delay = 3000) {
    clearTimeout(timer);
    timer = setTimeout(() => flush().catch(() => {}), delay);
    if (timer.unref) timer.unref();
  }

  return { flush, flushSoon, clear };
}

module.exports = { createCrashReporter };
