-- =====================================================================
--  Ednid Factory — AniRate : listes d'animés en ligne
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Peut être relancé sans risque. Nécessite launcher.sql (fonction are_friends).
--
--  Une ligne par animé de la liste de chaque utilisateur : statut, note (sur 100),
--  progression. Les notes personnelles (texte) restent sur le PC.
--  Visible par toi et tes amis seulement ; seul toi peux modifier ta liste.
--  Sans ce fichier, AniRate marche en local, sans synchronisation.
--  Les mangas sont dans leur propre table (fin du fichier), jamais avec les animés.
-- =====================================================================

create table if not exists public.anirate_entries (
  user_id      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  media_id     integer not null check (media_id > 0),
  status       text not null check (status in ('CURRENT', 'REPEATING', 'COMPLETED', 'PAUSED', 'DROPPED', 'PLANNING')),
  score        smallint not null default 0 check (score between 0 and 100),
  progress     integer not null default 0 check (progress between 0 and 100000),
  repeat       integer not null default 0 check (repeat between 0 and 999),
  favourite    boolean not null default false,
  title        text not null default '' check (char_length(title) <= 300),
  cover        text not null default '' check (char_length(cover) <= 500),
  episodes     integer,
  started_at   date,
  completed_at date,
  updated_at   timestamptz not null default now(),
  primary key (user_id, media_id)
);
create index if not exists anirate_entries_media on public.anirate_entries (media_id);

alter table public.anirate_entries enable row level security;

-- Lecture : ma liste et celles de mes amis
drop policy if exists anirate_select on public.anirate_entries;
create policy anirate_select on public.anirate_entries for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
-- Écriture : uniquement ma liste
drop policy if exists anirate_insert on public.anirate_entries;
create policy anirate_insert on public.anirate_entries for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists anirate_update on public.anirate_entries;
create policy anirate_update on public.anirate_entries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists anirate_delete on public.anirate_entries;
create policy anirate_delete on public.anirate_entries for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.anirate_entries from anon, authenticated;
grant select, insert, update, delete on public.anirate_entries to authenticated;

-- ---------------------------------------------------------------------
--  Notes de la communauté : uniquement les utilisateurs d'AniRate.
--  Chiffres anonymes (moyenne, nombre de votes, répartitions) : aucun nom
--  ni identifiant ne sort. Une note de 0 = pas notée, elle ne compte pas.
-- ---------------------------------------------------------------------
create or replace function public.anirate_community(ids integer[])
returns table (media_id integer, members integer, scored integer, mean numeric, favourites integer, score_dist jsonb, status_dist jsonb)
language sql stable security definer set search_path = public as $$
  select e.media_id,
    count(*)::int,
    count(*) filter (where e.score > 0)::int,
    round(avg(e.score) filter (where e.score > 0), 1),
    count(*) filter (where e.favourite)::int,
    coalesce((select jsonb_agg(jsonb_build_object('score', b.bucket, 'amount', b.n) order by b.bucket)
              from (select (ceil(x.score / 10.0) * 10)::int as bucket, count(*)::int as n
                    from public.anirate_entries x where x.media_id = e.media_id and x.score > 0 group by 1) b), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('status', s.status, 'amount', s.n) order by s.n desc)
              from (select x.status, count(*)::int as n
                    from public.anirate_entries x where x.media_id = e.media_id group by 1) s), '[]'::jsonb)
  from public.anirate_entries e
  where e.media_id = any (ids[1:200])
  group by e.media_id;
$$;

-- Les mieux notés (au moins un vote), à égalité le plus de votes d'abord
create or replace function public.anirate_top(n integer default 30)
returns table (media_id integer, mean numeric, scored integer)
language sql stable security definer set search_path = public as $$
  select media_id, round(avg(score), 1), count(*)::int
  from public.anirate_entries
  where score > 0
  group by media_id
  order by avg(score) desc, count(*) desc, media_id
  limit least(greatest(coalesce(n, 30), 1), 50);
$$;

revoke all on function public.anirate_community(integer[]) from public;
revoke all on function public.anirate_top(integer) from public;
grant execute on function public.anirate_community(integer[]) to anon, authenticated;
grant execute on function public.anirate_top(integer) to anon, authenticated;

-- =====================================================================
--  Mangas (AniRate 1.7) : même fonctionnement, dans une table à part.
--  progress = chapitres lus, volumes_read = tomes lus.
-- =====================================================================
create table if not exists public.anirate_manga_entries (
  user_id      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  media_id     integer not null check (media_id > 0),
  status       text not null check (status in ('CURRENT', 'REPEATING', 'COMPLETED', 'PAUSED', 'DROPPED', 'PLANNING')),
  score        smallint not null default 0 check (score between 0 and 100),
  progress     integer not null default 0 check (progress between 0 and 100000),
  repeat       integer not null default 0 check (repeat between 0 and 999),
  favourite    boolean not null default false,
  title        text not null default '' check (char_length(title) <= 300),
  cover        text not null default '' check (char_length(cover) <= 500),
  volumes_read integer not null default 0 check (volumes_read between 0 and 9999),
  chapters     integer,
  volumes      integer,
  started_at   date,
  completed_at date,
  updated_at   timestamptz not null default now(),
  primary key (user_id, media_id)
);
create index if not exists anirate_manga_entries_media on public.anirate_manga_entries (media_id);

alter table public.anirate_manga_entries enable row level security;

-- Lecture : ma liste et celles de mes amis
drop policy if exists anirate_manga_select on public.anirate_manga_entries;
create policy anirate_manga_select on public.anirate_manga_entries for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
-- Écriture : uniquement ma liste
drop policy if exists anirate_manga_insert on public.anirate_manga_entries;
create policy anirate_manga_insert on public.anirate_manga_entries for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists anirate_manga_update on public.anirate_manga_entries;
create policy anirate_manga_update on public.anirate_manga_entries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists anirate_manga_delete on public.anirate_manga_entries;
create policy anirate_manga_delete on public.anirate_manga_entries for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.anirate_manga_entries from anon, authenticated;
grant select, insert, update, delete on public.anirate_manga_entries to authenticated;

-- ---------------------------------------------------------------------
--  Notes de la communauté sur les mangas : uniquement les utilisateurs d'AniRate.
--  Chiffres anonymes (moyenne, nombre de votes, répartitions) : aucun nom
--  ni identifiant ne sort. Une note de 0 = pas notée, elle ne compte pas.
-- ---------------------------------------------------------------------
create or replace function public.anirate_manga_community(ids integer[])
returns table (media_id integer, members integer, scored integer, mean numeric, favourites integer, score_dist jsonb, status_dist jsonb)
language sql stable security definer set search_path = public as $$
  select e.media_id,
    count(*)::int,
    count(*) filter (where e.score > 0)::int,
    round(avg(e.score) filter (where e.score > 0), 1),
    count(*) filter (where e.favourite)::int,
    coalesce((select jsonb_agg(jsonb_build_object('score', b.bucket, 'amount', b.n) order by b.bucket)
              from (select (ceil(x.score / 10.0) * 10)::int as bucket, count(*)::int as n
                    from public.anirate_manga_entries x where x.media_id = e.media_id and x.score > 0 group by 1) b), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('status', s.status, 'amount', s.n) order by s.n desc)
              from (select x.status, count(*)::int as n
                    from public.anirate_manga_entries x where x.media_id = e.media_id group by 1) s), '[]'::jsonb)
  from public.anirate_manga_entries e
  where e.media_id = any (ids[1:200])
  group by e.media_id;
$$;

-- Les mieux notés (au moins un vote), à égalité le plus de votes d'abord
create or replace function public.anirate_manga_top(n integer default 30)
returns table (media_id integer, mean numeric, scored integer)
language sql stable security definer set search_path = public as $$
  select media_id, round(avg(score), 1), count(*)::int
  from public.anirate_manga_entries
  where score > 0
  group by media_id
  order by avg(score) desc, count(*) desc, media_id
  limit least(greatest(coalesce(n, 30), 1), 50);
$$;

revoke all on function public.anirate_manga_community(integer[]) from public;
revoke all on function public.anirate_manga_top(integer) from public;
grant execute on function public.anirate_manga_community(integer[]) to anon, authenticated;
grant execute on function public.anirate_manga_top(integer) to anon, authenticated;
