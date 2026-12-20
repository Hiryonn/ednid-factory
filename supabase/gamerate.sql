-- =====================================================================
--  Ednid Factory — GameRate : listes de jeux en ligne
--  À mettre dans le dépôt ednid-factory (supabase/gamerate.sql).
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Peut être relancé sans risque. Nécessite launcher.sql (fonction are_friends).
--
--  Une ligne par jeu de la liste de chaque utilisateur : statut, note (sur 100),
--  heures jouées, plateforme. Les notes personnelles (texte) restent sur le PC.
--  Visible par toi et tes amis seulement ; seul toi peux modifier ta liste.
--  Sans ce fichier, GameRate marche en local, sans synchronisation.
-- =====================================================================

create table if not exists public.gamerate_entries (
  user_id      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  game_id      integer not null check (game_id > 0),          -- numéro Wikidata du jeu (Q17185964 -> 17185964)
  status       text not null check (status in ('PLAYING', 'COMPLETED', 'MASTERED', 'PAUSED', 'DROPPED', 'PLANNING')),
  score        smallint not null default 0 check (score between 0 and 100),
  hours        numeric(7, 1) not null default 0 check (hours between 0 and 100000),
  replays      integer not null default 0 check (replays between 0 and 999),
  platform     text not null default '' check (char_length(platform) <= 60),
  favourite    boolean not null default false,
  title        text not null default '' check (char_length(title) <= 300),
  cover        text not null default '' check (char_length(cover) <= 500),
  started_at   date,
  completed_at date,
  updated_at   timestamptz not null default now(),
  primary key (user_id, game_id)
);
create index if not exists gamerate_entries_game on public.gamerate_entries (game_id);

alter table public.gamerate_entries enable row level security;

-- Lecture : ma liste et celles de mes amis
drop policy if exists gamerate_select on public.gamerate_entries;
create policy gamerate_select on public.gamerate_entries for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
-- Écriture : uniquement ma liste
drop policy if exists gamerate_insert on public.gamerate_entries;
create policy gamerate_insert on public.gamerate_entries for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists gamerate_update on public.gamerate_entries;
create policy gamerate_update on public.gamerate_entries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists gamerate_delete on public.gamerate_entries;
create policy gamerate_delete on public.gamerate_entries for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.gamerate_entries from anon, authenticated;
grant select, insert, update, delete on public.gamerate_entries to authenticated;

-- ---------------------------------------------------------------------
--  Notes de la communauté : uniquement les utilisateurs de GameRate.
--  Chiffres anonymes (moyenne, nombre de votes, répartitions, heures) :
--  aucun nom ni identifiant ne sort. Une note de 0 = pas notée, elle ne compte pas.
-- ---------------------------------------------------------------------
create or replace function public.gamerate_community(ids integer[])
returns table (game_id integer, members integer, scored integer, mean numeric, favourites integer, hours numeric, score_dist jsonb, status_dist jsonb)
language sql stable security definer set search_path = public as $$
  select e.game_id,
    count(*)::int,
    count(*) filter (where e.score > 0)::int,
    round(avg(e.score) filter (where e.score > 0), 1),
    count(*) filter (where e.favourite)::int,
    round(avg(e.hours) filter (where e.hours > 0 and e.status in ('COMPLETED', 'MASTERED')), 1),
    coalesce((select jsonb_agg(jsonb_build_object('score', b.bucket, 'amount', b.n) order by b.bucket)
              from (select (ceil(x.score / 10.0) * 10)::int as bucket, count(*)::int as n
                    from public.gamerate_entries x where x.game_id = e.game_id and x.score > 0 group by 1) b), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('status', s.status, 'amount', s.n) order by s.n desc)
              from (select x.status, count(*)::int as n
                    from public.gamerate_entries x where x.game_id = e.game_id group by 1) s), '[]'::jsonb)
  from public.gamerate_entries e
  where e.game_id = any (ids[1:200])
  group by e.game_id;
$$;

-- Les mieux notés (au moins un vote), à égalité le plus de votes d'abord
create or replace function public.gamerate_top(n integer default 30)
returns table (game_id integer, mean numeric, scored integer)
language sql stable security definer set search_path = public as $$
  select game_id, round(avg(score), 1), count(*)::int
  from public.gamerate_entries
  where score > 0
  group by game_id
  order by avg(score) desc, count(*) desc, game_id
  limit least(greatest(coalesce(n, 30), 1), 50);
$$;

revoke all on function public.gamerate_community(integer[]) from public;
revoke all on function public.gamerate_top(integer) from public;
grant execute on function public.gamerate_community(integer[]) to anon, authenticated;
grant execute on function public.gamerate_top(integer) to anon, authenticated;
