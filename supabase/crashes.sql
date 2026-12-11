-- =====================================================================
--  Ednid Factory — Rapports de plantage des logiciels (sdk/ednid-crash.js).
--  À coller dans le MÊME projet Supabase, APRÈS developpeur.sql
--  (il utilise launcher_is_developer()) :
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Le script peut être relancé sans risque.
--
--  Le launcher envoie les rapports sans être connecté (rôle anon) : une ligne
--  n'est reliée à aucun compte. install_id est un identifiant tiré au hasard à
--  l'installation du launcher, seulement pour compter les personnes touchées.
--  Lecture et suppression : réservées au mode développeur.
-- =====================================================================

create table if not exists public.launcher_crashes (
  id               bigint generated always as identity primary key,
  app_id           text not null check (app_id ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  app_version      text not null default '' check (char_length(app_version) <= 40),
  kind             text not null default 'main' check (kind in ('main', 'page', 'renderer', 'launch', 'exit')),
  message          text not null check (char_length(message) between 1 and 500),
  stack            text not null default '' check (char_length(stack) <= 4000),
  os               text not null default '' check (char_length(os) <= 80),
  launcher_version text not null default '' check (char_length(launcher_version) <= 40),
  install_id       uuid not null,
  created_at       timestamptz not null default now()
);
create index if not exists launcher_crashes_group_idx on public.launcher_crashes (app_id, message);
create index if not exists launcher_crashes_created_idx on public.launcher_crashes (created_at desc);

alter table public.launcher_crashes enable row level security;

-- Envoi : tout le monde (le launcher, sans compte). Seules les colonnes du rapport
-- sont accessibles : id et created_at sont fixés par le serveur.
drop policy if exists launcher_crashes_insert on public.launcher_crashes;
create policy launcher_crashes_insert on public.launcher_crashes for insert to anon, authenticated
  with check (true);
-- Lecture et nettoyage (« Résolu ») : développeur seulement
drop policy if exists launcher_crashes_select on public.launcher_crashes;
create policy launcher_crashes_select on public.launcher_crashes for select to authenticated
  using (public.launcher_is_developer());
drop policy if exists launcher_crashes_delete on public.launcher_crashes;
create policy launcher_crashes_delete on public.launcher_crashes for delete to authenticated
  using (public.launcher_is_developer());

revoke all on public.launcher_crashes from anon, authenticated;
grant insert (app_id, app_version, kind, message, stack, os, launcher_version, install_id)
  on public.launcher_crashes to anon, authenticated;
grant select, delete on public.launcher_crashes to authenticated;

-- ---------------------------------------------------------------------
-- Erreurs regroupées par logiciel et message, pour l'onglet Développeur.
-- security invoker : la règle de lecture s'applique, un non-développeur ne voit rien.
-- versions : [{ version, people, count }], people = installations différentes touchées.
-- ---------------------------------------------------------------------
create or replace function public.launcher_crash_groups(p_days int default 30)
returns table (
  app_id     text,
  message    text,
  kind       text,
  total      bigint,
  people     bigint,
  first_seen timestamptz,
  last_seen  timestamptz,
  versions   jsonb,
  stack      text,
  os         text
)
language sql stable security invoker set search_path = public as $$
  with c as (
    select * from launcher_crashes
    where created_at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
  ),
  v as (
    select c.app_id, c.message, c.app_version, count(*) as n, count(distinct c.install_id) as p
    from c group by c.app_id, c.message, c.app_version
  ),
  last_row as (
    select distinct on (c.app_id, c.message) c.app_id, c.message, c.kind, c.stack, c.os
    from c order by c.app_id, c.message, c.created_at desc
  )
  select g.app_id, g.message, l.kind, g.total, g.people, g.first_seen, g.last_seen,
    (select jsonb_agg(jsonb_build_object('version', v.app_version, 'people', v.p, 'count', v.n) order by v.app_version desc)
       from v where v.app_id = g.app_id and v.message = g.message) as versions,
    l.stack, l.os
  from (
    select c.app_id, c.message, count(*) as total, count(distinct c.install_id) as people,
      min(c.created_at) as first_seen, max(c.created_at) as last_seen
    from c group by c.app_id, c.message
  ) g
  join last_row l on l.app_id = g.app_id and l.message = g.message
  order by g.last_seen desc
  limit 300;
$$;
revoke all on function public.launcher_crash_groups(int) from public;
grant execute on function public.launcher_crash_groups(int) to authenticated;

-- Rapports de plus de 180 jours : effacés à chaque exécution de ce script
-- (ou à la main : delete from public.launcher_crashes where created_at < now() - interval '180 days').
delete from public.launcher_crashes where created_at < now() - interval '180 days';
