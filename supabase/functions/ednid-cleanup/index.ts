// Ednid Factory — nettoyage des pièces jointes Midcord périmées.
// Supabase interdit d'effacer un fichier en SQL (il resterait sur le disque) :
// cette fonction demande la liste à la base (launcher_expired_attachments, voir
// supabase/sante.sql), efface les fichiers par l'API Storage, puis marque les
// pièces jointes « expired » dans les messages (launcher_attachments_purged).
//
// Appel autorisé :
//   - par pg_cron, avec l'en-tête x-cleanup-key = secret CLEANUP_KEY ;
//   - par le compte développeur (jeton de session), depuis l'onglet Développeur.
// Déploiement : Edge Functions > Deploy a new function > Via Editor,
// nom « ednid-cleanup », « Verify JWT » désactivé (la fonction vérifie elle-même).
import { createClient } from 'npm:@supabase/supabase-js@2';

const URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const KEY = Deno.env.get('CLEANUP_KEY') || '';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cleanup-key',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// Comparaison à temps constant de la clé partagée
function sameKey(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function isDeveloper(req: Request) {
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const user = createClient(URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await user.rpc('launcher_is_developer');
  return !error && data === true;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'POST attendu' });

  const byCron = sameKey(req.headers.get('x-cleanup-key') || '', KEY);
  if (!byCron && !(await isDeveloper(req))) return reply(401, { error: 'Non autorisé' });
  const source = byCron ? 'cron' : 'manuel';

  const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });

  // Rien n'est effacé tant que le nettoyage n'est pas activé
  const { data: settings, error: sErr } = await admin.from('launcher_cleanup_settings').select('enabled').maybeSingle();
  if (sErr) return reply(500, { error: sErr.message });
  if (!settings?.enabled) return reply(200, { enabled: false, files: 0, bytes: 0 });

  let files = 0;
  let bytes = 0;
  const started = Date.now();
  // Par lots de 100, au plus ~100 s (la fonction gratuite est coupée à 150 s)
  while (Date.now() - started < 100_000) {
    const { data: list, error } = await admin.rpc('launcher_expired_attachments', { p_limit: 100 });
    if (error) return reply(500, { error: error.message, files, bytes });
    if (!list || !list.length) break;
    const paths = list.map((r: { path: string }) => r.path);
    const { data: removed, error: rErr } = await admin.storage.from('attachments').remove(paths);
    if (rErr) return reply(500, { error: rErr.message, files, bytes });
    const gone = new Set((removed || []).map((o: { name: string }) => o.name));
    const done = list.filter((r: { path: string }) => gone.has(r.path));
    if (!done.length) break; // rien n'a pu être effacé : on s'arrête pour ne pas boucler
    const freed = done.reduce((n: number, r: { bytes: number }) => n + Number(r.bytes || 0), 0);
    await admin.rpc('launcher_attachments_purged', {
      p_paths: done.map((r: { path: string }) => r.path),
      p_bytes: freed,
      p_source: source,
    });
    files += done.length;
    bytes += freed;
  }
  return reply(200, { enabled: true, files, bytes });
});
