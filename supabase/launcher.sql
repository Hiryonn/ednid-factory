-- =====================================================================
--  Ednid Factory (launcher) — ajout à la base Supabase de Midcord
--  À coller dans le MÊME projet Supabase que Midcord :
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Le script peut être relancé sans risque. Il ne modifie rien de Midcord :
--  il réutilise ses comptes (profiles) et ses amis (friendships).
-- =====================================================================

-- Bibliothèque de chaque utilisateur, envoyée par le launcher.
-- Seuls le nom, le type, la version et le temps d'utilisation sont envoyés :
-- jamais de chemin de fichier.
create table if not exists public.launcher_libraries (
  user_id    uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  visibility text not null default 'friends' check (visibility in ('friends', 'private')),
  apps       jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

-- Vrai si a et b sont amis (demande acceptée), dans un sens ou dans l'autre
create or replace function public.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from friendships
     where status = 'accepted'
       and least(requester, addressee) = least(a, b)
       and greatest(requester, addressee) = greatest(a, b)
  );
$$;
grant execute on function public.are_friends(uuid, uuid) to authenticated;

alter table public.launcher_libraries enable row level security;

-- Lecture : sa propre bibliothèque, ou celle d'un ami qui l'a laissée visible
drop policy if exists libraries_select on public.launcher_libraries;
create policy libraries_select on public.launcher_libraries for select to authenticated using (
  user_id = auth.uid()
  or (visibility = 'friends' and public.are_friends(auth.uid(), user_id))
);

-- Écriture : uniquement sa propre bibliothèque
drop policy if exists libraries_insert on public.launcher_libraries;
create policy libraries_insert on public.launcher_libraries for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists libraries_update on public.launcher_libraries;
create policy libraries_update on public.launcher_libraries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists libraries_delete on public.launcher_libraries;
create policy libraries_delete on public.launcher_libraries for delete to authenticated
  using (user_id = auth.uid());

grant select, insert, update, delete on public.launcher_libraries to authenticated;

-- Temps réel : la bibliothèque d'un ami se met à jour à l'écran
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'launcher_libraries'
  ) then
    alter publication supabase_realtime add table public.launcher_libraries;
  end if;
end $$;

-- =====================================================================
--  Communauté (launcher 1.3) : profil, présence détaillée, fil d'activité,
--  jeux partagés. Même principe : relançable sans risque.
-- =====================================================================

-- Profil Ednid Factory et réglages de confidentialité.
-- stats : temps total, logiciels préférés, jeux créés, succès (calculés par le launcher).
create table if not exists public.launcher_profiles (
  user_id             uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  profile_visibility  text not null default 'friends' check (profile_visibility in ('public', 'friends', 'private')),
  activity_visibility text not null default 'friends' check (activity_visibility in ('friends', 'private')),
  feed_visibility     text not null default 'friends' check (feed_visibility in ('friends', 'private')),
  showcase            jsonb not null default '[]'::jsonb,
  stats               jsonb not null default '{}'::jsonb,
  updated_at          timestamptz not null default now()
);

-- Vrai si l'utilisateur connecté peut voir « what » (profile, activity, feed) de owner.
-- Sans réglage enregistré : visible par les amis.
create or replace function public.launcher_can_see(owner uuid, what text) returns boolean
language sql stable security definer set search_path = public as $$
  select owner = auth.uid() or (
    select lvl = 'public' or (lvl = 'friends' and public.are_friends(auth.uid(), owner))
      from (select coalesce((
        select case what
                 when 'profile'  then p.profile_visibility
                 when 'activity' then p.activity_visibility
                 when 'feed'     then p.feed_visibility
               end
          from launcher_profiles p where p.user_id = owner), 'friends') as lvl) v
  );
$$;
grant execute on function public.launcher_can_see(uuid, text) to authenticated;

-- Ce que chacun fait en ce moment (« Édite la carte 3 », « Écoute … »).
-- apps : [{ id, name, kind, details, state, startedAt, joinable, join: { secret, label } }]
create table if not exists public.launcher_activity (
  user_id    uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  apps       jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

-- Fil d'activité : installations, sessions, jeux créés, succès. Gardé 30 jours.
create table if not exists public.launcher_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  type       text not null check (type in ('install', 'session', 'game_created', 'achievement')),
  app_id     text check (char_length(app_id) <= 100),
  app_name   text not null check (char_length(app_name) between 1 and 100),
  kind       text not null default 'software' check (kind in ('software', 'game')),
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists launcher_events_user_time on public.launcher_events (user_id, created_at desc);

create or replace function public.launcher_events_cleanup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from launcher_events where user_id = new.user_id and created_at < now() - interval '30 days';
  return new;
end $$;
drop trigger if exists launcher_events_cleanup on public.launcher_events;
create trigger launcher_events_cleanup after insert on public.launcher_events
  for each row execute function public.launcher_events_cleanup();

-- « Jeu partagé avec toi »
create table if not exists public.launcher_shares (
  id         uuid primary key default gen_random_uuid(),
  from_user  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  to_user    uuid not null references public.profiles (id) on delete cascade,
  app_id     text not null check (char_length(app_id) <= 100),
  app_name   text not null check (char_length(app_name) between 1 and 100),
  kind       text not null default 'software' check (kind in ('software', 'game')),
  message    text not null default '' check (char_length(message) <= 200),
  seen       boolean not null default false,
  created_at timestamptz not null default now(),
  check (from_user <> to_user)
);
create index if not exists launcher_shares_to on public.launcher_shares (to_user, created_at desc);

alter table public.launcher_profiles enable row level security;
alter table public.launcher_activity enable row level security;
alter table public.launcher_events   enable row level security;
alter table public.launcher_shares   enable row level security;

-- Profils : selon la confidentialité choisie ; écriture de son propre profil seulement
drop policy if exists lprofiles_select on public.launcher_profiles;
create policy lprofiles_select on public.launcher_profiles for select to authenticated
  using (public.launcher_can_see(user_id, 'profile'));
drop policy if exists lprofiles_insert on public.launcher_profiles;
create policy lprofiles_insert on public.launcher_profiles for insert to authenticated with check (user_id = auth.uid());
drop policy if exists lprofiles_update on public.launcher_profiles;
create policy lprofiles_update on public.launcher_profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists lprofiles_delete on public.launcher_profiles;
create policy lprofiles_delete on public.launcher_profiles for delete to authenticated using (user_id = auth.uid());

-- Activité : amis seulement (ou personne)
drop policy if exists lactivity_select on public.launcher_activity;
create policy lactivity_select on public.launcher_activity for select to authenticated
  using (public.launcher_can_see(user_id, 'activity'));
drop policy if exists lactivity_insert on public.launcher_activity;
create policy lactivity_insert on public.launcher_activity for insert to authenticated with check (user_id = auth.uid());
drop policy if exists lactivity_update on public.launcher_activity;
create policy lactivity_update on public.launcher_activity for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists lactivity_delete on public.launcher_activity;
create policy lactivity_delete on public.launcher_activity for delete to authenticated using (user_id = auth.uid());

-- Fil : amis seulement (ou personne) ; on ne publie que pour soi
drop policy if exists levents_select on public.launcher_events;
create policy levents_select on public.launcher_events for select to authenticated
  using (public.launcher_can_see(user_id, 'feed'));
drop policy if exists levents_insert on public.launcher_events;
create policy levents_insert on public.launcher_events for insert to authenticated with check (user_id = auth.uid());
drop policy if exists levents_delete on public.launcher_events;
create policy levents_delete on public.launcher_events for delete to authenticated using (user_id = auth.uid());

-- Partages : visibles par l'expéditeur et le destinataire ; seulement entre amis
drop policy if exists lshares_select on public.launcher_shares;
create policy lshares_select on public.launcher_shares for select to authenticated
  using (from_user = auth.uid() or to_user = auth.uid());
drop policy if exists lshares_insert on public.launcher_shares;
create policy lshares_insert on public.launcher_shares for insert to authenticated
  with check (from_user = auth.uid() and public.are_friends(auth.uid(), to_user));
drop policy if exists lshares_update on public.launcher_shares;
create policy lshares_update on public.launcher_shares for update to authenticated
  using (to_user = auth.uid()) with check (to_user = auth.uid());
drop policy if exists lshares_delete on public.launcher_shares;
create policy lshares_delete on public.launcher_shares for delete to authenticated
  using (from_user = auth.uid() or to_user = auth.uid());

grant select, insert, update, delete on public.launcher_profiles to authenticated;
grant select, insert, update, delete on public.launcher_activity to authenticated;
grant select, insert, delete on public.launcher_events to authenticated;
grant select, insert, delete on public.launcher_shares to authenticated;
revoke update on public.launcher_shares from authenticated;
grant update (seen) on public.launcher_shares to authenticated; -- le destinataire marque « vu », rien d'autre

do $$
declare t text;
begin
  foreach t in array array['launcher_profiles', 'launcher_activity', 'launcher_events', 'launcher_shares'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =====================================================================
--  Saison (launcher 1.8) : défis entre amis et récap « Ednid Wrapped ».
--  Même principe : relançable sans risque.
-- =====================================================================

-- Avancement de chaque défi (classement entre amis). Les défis sont décrits dans
-- challenges.json du dépôt ; un défi de la semaine a un id par semaine (« ecoute-5h@2026-11-30 »).
create table if not exists public.launcher_challenges (
  user_id      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  challenge_id text not null check (char_length(challenge_id) between 1 and 120),
  season_id    text not null default '' check (char_length(season_id) <= 80),
  progress     double precision not null default 0 check (progress >= 0 and progress < 1e9),
  goal         double precision not null default 1 check (goal > 0 and goal < 1e9),
  completed_at timestamptz,
  updated_at   timestamptz not null default now(),
  primary key (user_id, challenge_id)
);
create index if not exists launcher_challenges_season on public.launcher_challenges (season_id, user_id);

alter table public.launcher_challenges enable row level security;
-- Lecture : les siens et ceux de ses amis ; écriture : seulement les siens
drop policy if exists lchallenges_select on public.launcher_challenges;
create policy lchallenges_select on public.launcher_challenges for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
drop policy if exists lchallenges_insert on public.launcher_challenges;
create policy lchallenges_insert on public.launcher_challenges for insert to authenticated with check (user_id = auth.uid());
drop policy if exists lchallenges_update on public.launcher_challenges;
create policy lchallenges_update on public.launcher_challenges for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists lchallenges_delete on public.launcher_challenges;
create policy lchallenges_delete on public.launcher_challenges for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.launcher_challenges to authenticated;

-- Récap de l'année, envoyé seulement quand on clique « Partager dans Midcord ».
-- Lisible par tout compte connecté qui a le lien (comme un message partagé).
create table if not exists public.launcher_wrapped (
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  year       int not null check (year between 2024 and 2100),
  data       jsonb not null default '{}'::jsonb check (pg_column_size(data) < 32000),
  updated_at timestamptz not null default now(),
  primary key (user_id, year)
);
alter table public.launcher_wrapped enable row level security;
drop policy if exists lwrapped_select on public.launcher_wrapped;
create policy lwrapped_select on public.launcher_wrapped for select to authenticated using (true);
drop policy if exists lwrapped_insert on public.launcher_wrapped;
create policy lwrapped_insert on public.launcher_wrapped for insert to authenticated with check (user_id = auth.uid());
drop policy if exists lwrapped_update on public.launcher_wrapped;
create policy lwrapped_update on public.launcher_wrapped for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists lwrapped_delete on public.launcher_wrapped;
create policy lwrapped_delete on public.launcher_wrapped for delete to authenticated using (user_id = auth.uid());
grant select, insert, update, delete on public.launcher_wrapped to authenticated;

-- Temps réel : le classement bouge quand un ami avance
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'launcher_challenges'
  ) then
    alter publication supabase_realtime add table public.launcher_challenges;
  end if;
end $$;
