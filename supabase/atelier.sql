-- =====================================================================
--  Ednid Factory — Atelier communautaire, statistiques des créateurs
--  et sauvegardes cloud des jeux.
--  Jeux ET logiciels : chaque publication attend la validation d'un développeur
--  (mode développeur du launcher, voir developpeur.sql) avant d'être visible.
--  À coller dans le MÊME projet Supabase que Midcord, APRÈS launcher.sql et developpeur.sql :
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Le script peut être relancé sans risque. Il ne modifie rien de Midcord.
--
--  Les fichiers des jeux ne sont PAS stockés ici : ils sont publiés en
--  Release GitHub par leur créateur (dépôt « ednid-jeux » de son compte).
--  Ici, seulement : la fiche du jeu, les notes, les commentaires, les
--  signalements, et les sauvegardes des joueurs (petits fichiers).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Modérateurs (Hiryonn). Pour en ajouter un autre :
--   insert into public.atelier_moderators select id from public.profiles where lower(username) = 'pseudo';
-- ---------------------------------------------------------------------
create table if not exists public.atelier_moderators (
  user_id uuid primary key references public.profiles (id) on delete cascade
);
insert into public.atelier_moderators (user_id)
  select id from public.profiles where lower(username) = 'hiryonn'
  on conflict do nothing;
alter table public.atelier_moderators enable row level security; -- aucune lecture directe

-- Les développeurs (developpeur.sql) sont aussi modérateurs
create or replace function public.atelier_is_moderator(uid uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select uid is not null and (exists (select 1 from atelier_moderators where user_id = uid)
                              or exists (select 1 from launcher_developers where user_id = uid));
$$;
grant execute on function public.atelier_is_moderator(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------
-- Jeux publiés
-- ---------------------------------------------------------------------
create table if not exists public.atelier_games (
  id           uuid primary key default gen_random_uuid(),
  owner        uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  slug         text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name         text not null check (char_length(name) between 1 and 80),
  description  text not null default '' check (char_length(description) <= 4000),
  made_with    text check (made_with is null or char_length(made_with) <= 64),
  version      text not null check (version ~ '^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$'),
  -- seulement des fichiers de Releases GitHub
  download     text not null check (download ~ '^https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+/releases/download/[^/]+/[^/]+\.zip$'),
  sha256       text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  executable   text not null check (executable ~* '^[^\\/]+\.exe$'),
  size         bigint check (size is null or size >= 0),
  cover_url    text check (cover_url is null or cover_url ~ '^https://'),
  hidden       boolean not null default false, -- masqué (signalements ou modération)
  report_count int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (owner, slug)
);

-- Jeu ou logiciel, validation, et créateur (propriétaire GitHub du fichier publié)
alter table public.atelier_games add column if not exists kind text not null default 'game';
-- Les fiches déjà publiées restent en ligne ; les nouvelles attendent la validation
alter table public.atelier_games add column if not exists status text not null default 'approved';
alter table public.atelier_games alter column status set default 'pending';
alter table public.atelier_games add column if not exists review_note text;
alter table public.atelier_games add column if not exists reviewed_at timestamptz;
-- Calculé par le serveur à partir du lien GitHub : impossible à falsifier
alter table public.atelier_games add column if not exists creator text
  generated always as (substring(download from '^https://github\.com/([A-Za-z0-9-]+)/')) stored;
alter table public.atelier_games drop constraint if exists atelier_games_kind_check;
alter table public.atelier_games add constraint atelier_games_kind_check check (kind in ('game', 'software'));
alter table public.atelier_games drop constraint if exists atelier_games_status_check;
alter table public.atelier_games add constraint atelier_games_status_check check (status in ('pending', 'approved', 'refused'));
alter table public.atelier_games drop constraint if exists atelier_games_review_note_check;
alter table public.atelier_games add constraint atelier_games_review_note_check check (review_note is null or char_length(review_note) <= 500);

alter table public.atelier_games enable row level security;

drop policy if exists atelier_games_select on public.atelier_games;
create policy atelier_games_select on public.atelier_games for select to anon, authenticated using (
  (status = 'approved' and not hidden) or owner = auth.uid() or public.atelier_is_moderator()
);
drop policy if exists atelier_games_insert on public.atelier_games;
create policy atelier_games_insert on public.atelier_games for insert to authenticated
  with check (owner = auth.uid() and not hidden and report_count = 0 and status = 'pending');
drop policy if exists atelier_games_update on public.atelier_games;
create policy atelier_games_update on public.atelier_games for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());
drop policy if exists atelier_games_delete on public.atelier_games;
create policy atelier_games_delete on public.atelier_games for delete to authenticated
  using (owner = auth.uid() or public.atelier_is_moderator());

-- Le créateur ne peut pas modifier hidden, report_count ni status (réservés à la modération)
revoke all on public.atelier_games from anon, authenticated;
grant select on public.atelier_games to anon, authenticated;
grant insert (slug, kind, name, description, made_with, version, download, sha256, executable, size, cover_url)
  on public.atelier_games to authenticated;
grant update (kind, name, description, made_with, version, download, sha256, executable, size, cover_url, updated_at)
  on public.atelier_games to authenticated;
grant delete on public.atelier_games to authenticated;

-- Une publication refusée puis mise à jour (nouvelle version) repart en validation
create or replace function public.atelier_games_resubmit() returns trigger
language plpgsql as $$
begin
  if old.status = 'refused' and new.status = 'refused'
     and (new.version, new.download, new.sha256) is distinct from (old.version, old.download, old.sha256) then
    new.status := 'pending';
  end if;
  return new;
end $$;
drop trigger if exists atelier_games_resubmit on public.atelier_games;
create trigger atelier_games_resubmit before update on public.atelier_games
  for each row execute function public.atelier_games_resubmit();

-- Validation des publications : réservée aux développeurs (vérifié ici, pas dans le launcher)
create or replace function public.atelier_review(game uuid, decision text, note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not launcher_is_developer() then raise exception 'Réservé au mode développeur'; end if;
  if decision = 'approve' then
    update atelier_games set status = 'approved', review_note = null, reviewed_at = now() where id = game;
  elsif decision = 'refuse' then
    update atelier_games set status = 'refused', review_note = nullif(left(btrim(coalesce(note, '')), 500), ''), reviewed_at = now() where id = game;
  else
    raise exception 'Décision inconnue : %', decision;
  end if;
  if not found then raise exception 'Publication introuvable'; end if;
end $$;
revoke all on function public.atelier_review(uuid, text, text) from public;
grant execute on function public.atelier_review(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Notes (1 à 5 étoiles, une par joueur ; pas sur son propre jeu)
-- ---------------------------------------------------------------------
create table if not exists public.atelier_ratings (
  game_id    uuid not null references public.atelier_games (id) on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  stars      smallint not null check (stars between 1 and 5),
  updated_at timestamptz not null default now(),
  primary key (game_id, user_id)
);

create or replace function public.atelier_owner_of(game uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select owner from atelier_games where id = game;
$$;
grant execute on function public.atelier_owner_of(uuid) to authenticated;

alter table public.atelier_ratings enable row level security;
drop policy if exists atelier_ratings_select on public.atelier_ratings;
create policy atelier_ratings_select on public.atelier_ratings for select to anon, authenticated using (true);
drop policy if exists atelier_ratings_insert on public.atelier_ratings;
create policy atelier_ratings_insert on public.atelier_ratings for insert to authenticated
  with check (user_id = auth.uid() and public.atelier_owner_of(game_id) is distinct from auth.uid());
drop policy if exists atelier_ratings_update on public.atelier_ratings;
create policy atelier_ratings_update on public.atelier_ratings for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists atelier_ratings_delete on public.atelier_ratings;
create policy atelier_ratings_delete on public.atelier_ratings for delete to authenticated using (user_id = auth.uid());
revoke all on public.atelier_ratings from anon, authenticated;
grant select on public.atelier_ratings to anon, authenticated;
grant insert (game_id, stars, updated_at), update (stars, updated_at), delete on public.atelier_ratings to authenticated;

-- ---------------------------------------------------------------------
-- Commentaires
-- ---------------------------------------------------------------------
create table if not exists public.atelier_comments (
  id         uuid primary key default gen_random_uuid(),
  game_id    uuid not null references public.atelier_games (id) on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 1000),
  hidden     boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists atelier_comments_game on public.atelier_comments (game_id, created_at desc);

alter table public.atelier_comments enable row level security;
drop policy if exists atelier_comments_select on public.atelier_comments;
create policy atelier_comments_select on public.atelier_comments for select to anon, authenticated using (
  not hidden or user_id = auth.uid() or public.atelier_is_moderator()
);
drop policy if exists atelier_comments_insert on public.atelier_comments;
create policy atelier_comments_insert on public.atelier_comments for insert to authenticated
  with check (user_id = auth.uid() and not hidden);
-- Supprimer : l'auteur du commentaire, le créateur du jeu, ou un modérateur
drop policy if exists atelier_comments_delete on public.atelier_comments;
create policy atelier_comments_delete on public.atelier_comments for delete to authenticated using (
  user_id = auth.uid() or public.atelier_owner_of(game_id) = auth.uid() or public.atelier_is_moderator()
);
revoke all on public.atelier_comments from anon, authenticated;
grant select on public.atelier_comments to anon, authenticated;
grant insert (game_id, body), delete on public.atelier_comments to authenticated;

-- ---------------------------------------------------------------------
-- Signalements : à partir de 3, le jeu est masqué en attendant la modération
-- ---------------------------------------------------------------------
create table if not exists public.atelier_reports (
  game_id    uuid not null references public.atelier_games (id) on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  reason     text not null default '' check (char_length(reason) <= 500),
  created_at timestamptz not null default now(),
  primary key (game_id, user_id)
);

alter table public.atelier_reports enable row level security;
drop policy if exists atelier_reports_select on public.atelier_reports;
create policy atelier_reports_select on public.atelier_reports for select to authenticated using (
  user_id = auth.uid() or public.atelier_is_moderator()
);
drop policy if exists atelier_reports_insert on public.atelier_reports;
create policy atelier_reports_insert on public.atelier_reports for insert to authenticated
  with check (user_id = auth.uid());
revoke all on public.atelier_reports from anon, authenticated;
grant select on public.atelier_reports to authenticated;
grant insert (game_id, reason) on public.atelier_reports to authenticated;

create or replace function public.atelier_count_reports() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  select count(*) into n from atelier_reports where game_id = new.game_id;
  update atelier_games set report_count = n, hidden = hidden or n >= 3 where id = new.game_id;
  return new;
end $$;
drop trigger if exists atelier_reports_count on public.atelier_reports;
create trigger atelier_reports_count after insert on public.atelier_reports
  for each row execute function public.atelier_count_reports();

-- Modération : hide (masquer), show (remettre et effacer les signalements), delete
create or replace function public.atelier_moderate(game uuid, action text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not atelier_is_moderator() then raise exception 'Réservé aux modérateurs'; end if;
  if action = 'hide' then
    update atelier_games set hidden = true where id = game;
  elsif action = 'show' then
    delete from atelier_reports where game_id = game;
    update atelier_games set hidden = false, report_count = 0 where id = game;
  elsif action = 'delete' then
    delete from atelier_games where id = game;
  else
    raise exception 'Action inconnue : %', action;
  end if;
end $$;
revoke all on function public.atelier_moderate(uuid, text) from public;
grant execute on function public.atelier_moderate(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- Liste de l'Atelier avec note moyenne et nombre de joueurs.
-- « Joueurs » = bibliothèques Ednid Factory (launcher_libraries) où le jeu est
-- installé, comme pour le temps d'utilisation montré aux amis. Les
-- bibliothèques réglées sur « privée » ne sont jamais comptées.
-- ---------------------------------------------------------------------
create or replace function public.atelier_library_entries() returns table (user_id uuid, app jsonb)
language sql stable security definer set search_path = public as $$
  select l.user_id, a
    from launcher_libraries l
   cross join lateral jsonb_array_elements(case when jsonb_typeof(l.apps) = 'array' then l.apps else '[]'::jsonb end) a
   where l.visibility <> 'private' and a->>'id' like 'atelier-%';
$$;
revoke all on function public.atelier_library_entries() from public, anon, authenticated;

-- (supprimée puis recréée : ses colonnes ont changé)
drop function if exists public.atelier_list();
create function public.atelier_list()
returns table (
  id uuid, owner uuid, slug text, name text, description text, made_with text, version text,
  download text, sha256 text, executable text, size bigint, cover_url text, hidden boolean,
  report_count int, created_at timestamptz, updated_at timestamptz,
  rating numeric, ratings int, players int,
  kind text, creator text, status text, review_note text
)
language sql stable security definer set search_path = public as $$
  with e as (select * from atelier_library_entries())
  select g.id, g.owner, g.slug, g.name, g.description, g.made_with, g.version,
         g.download, g.sha256, g.executable, g.size, g.cover_url, g.hidden,
         case when g.owner = auth.uid() or atelier_is_moderator() then g.report_count else 0 end,
         g.created_at, g.updated_at,
         (select round(avg(r.stars)::numeric, 1) from atelier_ratings r where r.game_id = g.id),
         (select count(*)::int from atelier_ratings r where r.game_id = g.id),
         (select count(distinct e.user_id)::int from e where e.app->>'id' = 'atelier-' || g.id::text and e.user_id <> g.owner),
         g.kind, g.creator, g.status,
         case when g.owner = auth.uid() or atelier_is_moderator() then g.review_note end
    from atelier_games g
   where (g.status = 'approved' and not g.hidden) or g.owner = auth.uid() or atelier_is_moderator()
   order by g.updated_at desc;
$$;
grant execute on function public.atelier_list() to anon, authenticated;

-- Statistiques détaillées d'un jeu : pour son créateur (et les modérateurs).
-- Le créateur lui-même n'est pas compté.
create or replace function public.atelier_stats(game uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  g atelier_games;
  result jsonb;
begin
  select * into g from atelier_games where id = game;
  if not found then return null; end if;
  if g.owner is distinct from auth.uid() and not atelier_is_moderator() then
    raise exception 'Réservé au créateur du jeu';
  end if;
  with e as (
    select x.user_id,
           x.app->>'version' as version,
           case when jsonb_typeof(x.app->'playtime') = 'number' then (x.app->>'playtime')::numeric else 0 end as playtime,
           x.app->>'lastPlayed' as last_played
      from atelier_library_entries() x
     where x.app->>'id' = 'atelier-' || game::text and x.user_id <> g.owner
  )
  select jsonb_build_object(
           'installs', count(*),
           'players', count(*) filter (where playtime > 0),
           'avgPlaytime', coalesce(round(avg(playtime) filter (where playtime > 0)), 0),
           'totalPlaytime', coalesce(sum(playtime), 0),
           'lastPlayed', max(last_played),
           'versions', coalesce((select jsonb_object_agg(coalesce(v.version, '?'), v.n)
                                   from (select version, count(*) as n from e group by version) v), '{}'::jsonb),
           'ratings', (select count(*) from atelier_ratings r where r.game_id = game),
           'rating', (select round(avg(stars)::numeric, 1) from atelier_ratings r where r.game_id = game),
           'comments', (select count(*) from atelier_comments c where c.game_id = game and not c.hidden)
         )
    into result
    from e;
  return result;
end $$;
grant execute on function public.atelier_stats(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Sauvegardes cloud : un fichier zip par jeu et par joueur, dans le dossier
-- <id du joueur>/ du bucket « saves ». Personne d'autre ne peut les lire.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('saves', 'saves', false, 52428800, array['application/zip'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists ednid_saves_select on storage.objects;
create policy ednid_saves_select on storage.objects for select to authenticated
  using (bucket_id = 'saves' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists ednid_saves_insert on storage.objects;
create policy ednid_saves_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'saves' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists ednid_saves_update on storage.objects;
create policy ednid_saves_update on storage.objects for update to authenticated
  using (bucket_id = 'saves' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'saves' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists ednid_saves_delete on storage.objects;
create policy ednid_saves_delete on storage.objects for delete to authenticated
  using (bucket_id = 'saves' and (storage.foldername(name))[1] = auth.uid()::text);
