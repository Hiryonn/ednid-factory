-- =====================================================================
--  Ednid Factory — Mode développeur (réservé à Xarrin / Hiryonn) et succès ajoutés
--  depuis le launcher.
--  À coller dans le MÊME projet Supabase, APRÈS launcher.sql et AVANT atelier.sql :
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Le script peut être relancé sans risque.
--
--  Le mode développeur est vérifié ICI, par le serveur : cocher la case dans
--  le launcher ne suffit pas. Seuls les comptes de launcher_developers peuvent
--  ajouter des succès et valider les publications de l'Atelier.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Développeurs : seulement le compte Ednid de Xarrin (GitHub Hiryonn), désigné par
-- son identifiant pour qu'un changement de pseudo ne donne jamais l'accès à quelqu'un
-- d'autre. Personne ne peut lire ni modifier cette table depuis le launcher (aucune
-- règle d'accès) : seul ce script la remplit.
-- ---------------------------------------------------------------------
create table if not exists public.launcher_developers (
  user_id uuid primary key references public.profiles (id) on delete cascade
);
insert into public.launcher_developers (user_id)
  select id from public.profiles where id = '0ac5d832-b49a-4a30-97f5-2468f667af3f' -- Xarrin
  on conflict do nothing;
alter table public.launcher_developers enable row level security;
revoke all on public.launcher_developers from anon, authenticated;

create or replace function public.launcher_is_developer() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from launcher_developers where user_id = auth.uid());
$$;
revoke all on function public.launcher_is_developer() from public;
grant execute on function public.launcher_is_developer() to anon, authenticated;

-- ---------------------------------------------------------------------
-- Succès ajoutés depuis le mode développeur. Tout le monde les lit (ils
-- s'affichent sur la page du logiciel ou du jeu), seul un développeur les écrit.
--   rule = 'time'  : temps d'utilisation, goal en secondes
--   rule = 'stat'  : compteur envoyé par le logiciel (POST /v1/stat), goal = valeur à atteindre
--   rule = 'event' : débloqué quand le logiciel ou le jeu envoie ce succès (ach_id)
-- Le platine reste automatique (tous les autres succès).
-- ---------------------------------------------------------------------
create table if not exists public.launcher_achievements (
  id          uuid primary key default gen_random_uuid(),
  app_id      text not null check (app_id ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  ach_id      text not null check (ach_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  tier        text not null default 'bronze' check (tier in ('bronze', 'argent', 'or')),
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 200),
  rule        text not null check (rule in ('time', 'stat', 'event')),
  stat        text check (stat is null or stat ~ '^[A-Za-z0-9_.-]{1,64}$'),
  goal        numeric check (goal is null or goal > 0),
  hidden      boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (app_id, ach_id),
  check (rule = 'event' or goal is not null),
  check (rule <> 'stat' or stat is not null)
);

alter table public.launcher_achievements enable row level security;
drop policy if exists launcher_achievements_select on public.launcher_achievements;
create policy launcher_achievements_select on public.launcher_achievements for select to anon, authenticated using (true);
drop policy if exists launcher_achievements_insert on public.launcher_achievements;
create policy launcher_achievements_insert on public.launcher_achievements for insert to authenticated
  with check (public.launcher_is_developer());
drop policy if exists launcher_achievements_update on public.launcher_achievements;
create policy launcher_achievements_update on public.launcher_achievements for update to authenticated
  using (public.launcher_is_developer()) with check (public.launcher_is_developer());
drop policy if exists launcher_achievements_delete on public.launcher_achievements;
create policy launcher_achievements_delete on public.launcher_achievements for delete to authenticated
  using (public.launcher_is_developer());
revoke all on public.launcher_achievements from anon, authenticated;
grant select on public.launcher_achievements to anon, authenticated;
grant insert, update, delete on public.launcher_achievements to authenticated;
