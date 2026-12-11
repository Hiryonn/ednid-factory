-- =====================================================================
--  Ednid Factory — Santé du serveur et nettoyage automatique.
--  À coller dans le MÊME projet Supabase, APRÈS developpeur.sql
--  (il utilise launcher_is_developer()) et après le schéma de Midcord :
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Le script peut être relancé sans risque.
--
--  Un seul projet gratuit porte Midcord, le launcher, AniRate, AniQuizz et
--  l'Atelier. Plafonds de l'offre gratuite (vérifiés en décembre 2026) :
--  base 500 Mo, fichiers 1 Go, bande passante 5 Go par mois, 200 connexions
--  temps réel simultanées, 2 millions de messages temps réel par mois,
--  50 000 utilisateurs actifs par mois, pause après 7 jours sans activité.
--
--  RIEN N'EST SUPPRIMÉ tant que le nettoyage n'est pas activé
--  (launcher_cleanup_settings.enabled, case de l'onglet Développeur).
--  Règles proposées (modifiables dans l'onglet Développeur) :
--    - fil d'activité (launcher_events) de plus de 30 jours ;
--    - présences (launcher_activity) sans nouvelles depuis 24 h ;
--    - rapports de plantage de plus de 180 jours ;
--    - pièces jointes Midcord de plus de 365 jours, seulement si tous les
--      messages qui les citent ont plus de 365 jours et ne sont pas épinglés,
--      et si aucun avatar, icône, bannière, émoji, autocollant, son ou cadre
--      ne les utilise. Le message reste, la pièce jointe est marquée
--      « expired » dans messages.attachments.
--
--  Les fichiers ne peuvent pas être effacés en SQL (Supabase l'interdit :
--  le fichier resterait sur le disque). L'Edge Function ednid-cleanup
--  (supabase/functions/ednid-cleanup/index.ts) s'en charge, appelée chaque
--  semaine par pg_cron. Voir la fin de ce fichier.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Réglages (une seule ligne) et journal des nettoyages
-- ---------------------------------------------------------------------
create table if not exists public.launcher_cleanup_settings (
  id               boolean primary key default true check (id),
  enabled          boolean not null default false,
  events_days      int not null default 30  check (events_days between 7 and 365),
  activity_hours   int not null default 24  check (activity_hours between 1 and 720),
  crashes_days     int not null default 180 check (crashes_days between 30 and 730),
  attachments_days int not null default 365 check (attachments_days between 90 and 3650),
  updated_at       timestamptz not null default now()
);
insert into public.launcher_cleanup_settings (id) values (true) on conflict do nothing;

create table if not exists public.launcher_cleanup_log (
  id          bigint generated always as identity primary key,
  ran_at      timestamptz not null default now(),
  source      text not null default 'cron' check (source in ('cron', 'manuel')),
  events      int not null default 0,
  activity    int not null default 0,
  crashes     int not null default 0,
  files       int not null default 0,
  freed_bytes bigint not null default 0,
  error       text
);
create index if not exists launcher_cleanup_log_time on public.launcher_cleanup_log (ran_at desc);

alter table public.launcher_cleanup_settings enable row level security;
alter table public.launcher_cleanup_log enable row level security;
revoke all on public.launcher_cleanup_settings from anon, authenticated;
revoke all on public.launcher_cleanup_log from anon, authenticated;
-- Lecture et écriture uniquement par les fonctions ci-dessous.

-- Qui peut lancer le nettoyage : le développeur, l'Edge Function (service_role)
-- ou pg_cron / l'éditeur SQL (aucun jeton : connexion directe à la base).
create or replace function public.launcher_cleanup_allowed() returns boolean
language sql stable security definer set search_path = public as $$
  select public.launcher_is_developer()
      or coalesce(nullif(auth.role(), ''), 'postgres') in ('service_role', 'postgres');
$$;
revoke all on function public.launcher_cleanup_allowed() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Pièces jointes Midcord périmées (chemins dans le bucket « attachments »)
-- ---------------------------------------------------------------------
create or replace function public.launcher_expired_attachments(p_limit int default 500)
returns table (path text, bytes bigint, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  days int;
  rel  regclass;
  part text[];
  refs text[] := '{}';
begin
  if not public.launcher_cleanup_allowed() then
    raise exception 'Réservé au mode développeur' using errcode = '42501';
  end if;
  select s.attachments_days into days from launcher_cleanup_settings s where s.id;
  days := coalesce(days, 365);

  -- Fichiers utilisés ailleurs que dans les messages : toutes les tables de
  -- public sont parcourues (avatars, bannières, icônes, émojis, autocollants,
  -- sons, cadres, webhooks, publications...), y compris celles ajoutées plus tard.
  for rel in
    select c.oid::regclass from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'messages'
  loop
    execute format(
      'select coalesce(array_agg(distinct m[1]), ''{}'') from %s x, regexp_matches(row_to_json(x)::text, ''/object/public/attachments/([^"?\\]+)'', ''g'') m',
      rel) into part;
    refs := refs || part;
  end loop;

  return query
  with used as (
    select substring(a->>'url' from '/object/public/attachments/([^?]+)') as p,
           max(m.created_at) as last_msg,
           bool_or(coalesce(m.pinned, false)) as pinned
      from messages m,
           jsonb_array_elements(case when jsonb_typeof(m.attachments) = 'array' then m.attachments else '[]'::jsonb end) a
     group by 1
  )
  select o.name, coalesce((o.metadata->>'size')::bigint, 0), o.created_at
    from storage.objects o
    join used u on u.p = o.name
   where o.bucket_id = 'attachments'
     and o.created_at < now() - make_interval(days => days)
     and u.last_msg < now() - make_interval(days => days)
     and not u.pinned
     and not (o.name = any (refs))
   order by o.created_at
   limit greatest(1, least(coalesce(p_limit, 500), 100000));
end $$;
revoke all on function public.launcher_expired_attachments(int) from public, anon;
grant execute on function public.launcher_expired_attachments(int) to authenticated, service_role;

-- Après suppression des fichiers par l'Edge Function : marque les pièces
-- jointes « expired » dans les messages et écrit le journal.
create or replace function public.launcher_attachments_purged(p_paths text[], p_bytes bigint, p_source text default 'cron')
returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.launcher_cleanup_allowed() then
    raise exception 'Réservé au mode développeur' using errcode = '42501';
  end if;
  if coalesce(array_length(p_paths, 1), 0) = 0 then return 0; end if;
  update messages m
     set attachments = (
       select jsonb_agg(case
                when substring(a->>'url' from '/object/public/attachments/([^?]+)') = any (p_paths)
                then a || '{"expired": true}'::jsonb else a end order by i)
         from jsonb_array_elements(m.attachments) with ordinality as t(a, i))
   where jsonb_typeof(m.attachments) = 'array'
     and exists (select 1 from jsonb_array_elements(m.attachments) a
                  where substring(a->>'url' from '/object/public/attachments/([^?]+)') = any (p_paths));
  get diagnostics n = row_count;
  insert into launcher_cleanup_log (source, files, freed_bytes)
    values (case when p_source = 'manuel' then 'manuel' else 'cron' end, array_length(p_paths, 1), coalesce(p_bytes, 0));
  return n;
end $$;
revoke all on function public.launcher_attachments_purged(text[], bigint, text) from public, anon;
grant execute on function public.launcher_attachments_purged(text[], bigint, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Nettoyage des tables (sans réseau : lancé directement par pg_cron)
-- ---------------------------------------------------------------------
create or replace function public.launcher_cleanup_run(p_source text default 'cron')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s  launcher_cleanup_settings;
  ne int := 0; na int := 0; nc int := 0;
begin
  if not public.launcher_cleanup_allowed() then
    raise exception 'Réservé au mode développeur' using errcode = '42501';
  end if;
  select * into s from launcher_cleanup_settings where id;
  if s is null or not s.enabled then
    return jsonb_build_object('enabled', false);
  end if;

  delete from launcher_events where created_at < now() - make_interval(days => s.events_days);
  get diagnostics ne = row_count;
  delete from launcher_activity where updated_at < now() - make_interval(hours => s.activity_hours);
  get diagnostics na = row_count;
  if to_regclass('public.launcher_crashes') is not null then
    execute 'delete from public.launcher_crashes where created_at < now() - make_interval(days => $1)' using s.crashes_days;
    get diagnostics nc = row_count;
  end if;

  insert into launcher_cleanup_log (source, events, activity, crashes)
    values (case when p_source = 'manuel' then 'manuel' else 'cron' end, ne, na, nc);
  delete from launcher_cleanup_log where ran_at < now() - interval '1 year';
  return jsonb_build_object('enabled', true, 'events', ne, 'activity', na, 'crashes', nc);
end $$;
revoke all on function public.launcher_cleanup_run(text) from public, anon;
grant execute on function public.launcher_cleanup_run(text) to authenticated, service_role;

-- Réglages depuis l'onglet Développeur (null = inchangé)
create or replace function public.launcher_cleanup_configure(
  p_enabled boolean default null, p_events_days int default null, p_activity_hours int default null,
  p_crashes_days int default null, p_attachments_days int default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.launcher_is_developer() then
    raise exception 'Réservé au mode développeur' using errcode = '42501';
  end if;
  update launcher_cleanup_settings set
    enabled          = coalesce(p_enabled, enabled),
    events_days      = coalesce(p_events_days, events_days),
    activity_hours   = coalesce(p_activity_hours, activity_hours),
    crashes_days     = coalesce(p_crashes_days, crashes_days),
    attachments_days = coalesce(p_attachments_days, attachments_days),
    updated_at       = now()
  where id;
end $$;
revoke all on function public.launcher_cleanup_configure(boolean, int, int, int, int) from public, anon;
grant execute on function public.launcher_cleanup_configure(boolean, int, int, int, int) to authenticated;

-- ---------------------------------------------------------------------
-- Carte « Santé du serveur » : tout en un appel, réservé au développeur
-- ---------------------------------------------------------------------
create or replace function public.launcher_server_health()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  s   launcher_cleanup_settings;
  res jsonb;
  att jsonb;
  crashes_old bigint := 0;
begin
  if not public.launcher_is_developer() then
    raise exception 'Réservé au mode développeur' using errcode = '42501';
  end if;
  select * into s from launcher_cleanup_settings where id;

  select jsonb_build_object('count', count(*), 'bytes', coalesce(sum(e.bytes), 0))
    into att from public.launcher_expired_attachments(100000) e;
  if to_regclass('public.launcher_crashes') is not null then
    execute 'select count(*) from public.launcher_crashes where created_at < now() - make_interval(days => $1)'
      into crashes_old using s.crashes_days;
  end if;

  select jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'storage_bytes', (select coalesce(sum((o.metadata->>'size')::bigint), 0) from storage.objects o),
    'tables', (
      select coalesce(jsonb_agg(t), '[]'::jsonb) from (
        select n.nspname as schema, c.relname as name,
               pg_total_relation_size(c.oid) as bytes, greatest(c.reltuples, 0)::bigint as rows
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
         order by pg_total_relation_size(c.oid) desc
         limit 12) t),
    'buckets', (
      select coalesce(jsonb_agg(b order by b.bytes desc), '[]'::jsonb) from (
        select o.bucket_id as name, count(*) as files, coalesce(sum((o.metadata->>'size')::bigint), 0) as bytes
          from storage.objects o group by o.bucket_id) b),
    'files', (
      select coalesce(jsonb_agg(f), '[]'::jsonb) from (
        select o.name, coalesce((o.metadata->>'size')::bigint, 0) as bytes, o.created_at,
               coalesce(p.display_name, p.username) as owner
          from storage.objects o left join profiles p on p.id = o.owner
         where o.bucket_id = 'attachments'
         order by coalesce((o.metadata->>'size')::bigint, 0) desc
         limit 10) f),
    'users', jsonb_build_object(
      'total', (select count(*) from auth.users),
      'day',   (select count(distinct u) from (
                  select user_id as u from auth.sessions where coalesce(updated_at, created_at) > now() - interval '1 day'
                  union all select author_id from messages where created_at > now() - interval '1 day') x),
      'week',  (select count(distinct u) from (
                  select user_id as u from auth.sessions where coalesce(updated_at, created_at) > now() - interval '7 days'
                  union all select author_id from messages where created_at > now() - interval '7 days') x),
      'month', (select count(distinct u) from (
                  select user_id as u from auth.sessions where coalesce(updated_at, created_at) > now() - interval '30 days'
                  union all select author_id from messages where created_at > now() - interval '30 days') x),
      'online', (select count(*) from launcher_activity where updated_at > now() - interval '10 minutes')),
    'messages', jsonb_build_object(
      'total', (select greatest(c.reltuples, 0)::bigint from pg_class c where c.oid = 'public.messages'::regclass),
      'last', (select max(created_at) from messages)),
    'cleanup', jsonb_build_object(
      'enabled', s.enabled,
      'events_days', s.events_days, 'activity_hours', s.activity_hours,
      'crashes_days', s.crashes_days, 'attachments_days', s.attachments_days,
      'cron', (select to_regclass('cron.job') is not null),
      'preview', jsonb_build_object(
        'events',   (select count(*) from launcher_events where created_at < now() - make_interval(days => s.events_days)),
        'activity', (select count(*) from launcher_activity where updated_at < now() - make_interval(hours => s.activity_hours)),
        'crashes',  crashes_old,
        'files',    att->'count',
        'file_bytes', att->'bytes'),
      'log', (select coalesce(jsonb_agg(l), '[]'::jsonb) from (
                select ran_at, source, events, activity, crashes, files, freed_bytes, error
                  from launcher_cleanup_log order by ran_at desc limit 5) l))
  ) into res;
  return res;
end $$;
revoke all on function public.launcher_server_health() from public, anon;
grant execute on function public.launcher_server_health() to authenticated;

-- ---------------------------------------------------------------------
-- Tâches planifiées (pg_cron, disponible sur l'offre gratuite).
-- Elles tournent dès maintenant mais ne suppriment rien tant que
-- enabled = false : c'est la case de l'onglet Développeur qui décide.
-- ---------------------------------------------------------------------
do $$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise notice 'pg_cron indisponible : activez « Cron » dans Supabase > Integrations, puis relancez ce script.';
    return;
  end;
  -- Tables : chaque nuit à 4 h (UTC)
  perform cron.schedule('ednid-nettoyage', '0 4 * * *', $job$select public.launcher_cleanup_run('cron')$job$);
end $$;

-- Fichiers : chaque dimanche à 4 h 30 (UTC), par l'Edge Function ednid-cleanup.
-- Prérequis (une seule fois) :
--   1. Déployer supabase/functions/ednid-cleanup (Edge Functions > Deploy a new
--      function > Via Editor), avec « Verify JWT » DÉSACTIVÉ.
--   2. Choisir une longue clé au hasard et l'enregistrer deux fois :
--        - Edge Functions > Secrets : CLEANUP_KEY = <clé>
--        - ici : select vault.create_secret('<clé>', 'ednid_cleanup_key');
--   Sans la clé, l'appel est refusé (401) : rien n'est effacé.
do $$
begin
  if to_regclass('cron.job') is null then return; end if;
  begin
    create extension if not exists pg_net;
  exception when others then
    raise notice 'pg_net indisponible : le nettoyage des fichiers ne sera pas planifié.';
    return;
  end;
  perform cron.schedule('ednid-nettoyage-fichiers', '30 4 * * 0', $job$
    select net.http_post(
      url := 'https://waldhuqnmvgswzvljzgg.supabase.co/functions/v1/ednid-cleanup',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cleanup-key', coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'ednid_cleanup_key'), '')),
      body := '{"source":"cron"}'::jsonb,
      timeout_milliseconds := 120000)
  $job$);
end $$;
