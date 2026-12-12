-- =====================================================================
--  Ednid Factory — AniRate : notes et favoris sur les personnages
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Peut être relancé sans risque. Nécessite launcher.sql (fonction are_friends).
--
--  Une ligne par personnage noté ou mis en favori. Note et favori retirés : la
--  ligne reste à 0 / false, pour que le retrait arrive sur les autres PC.
--  Visible par toi et tes amis seulement ; seul toi peux modifier tes notes.
--  Sans ce fichier, les notes de personnages marchent en local.
-- =====================================================================

create table if not exists public.anirate_characters (
  user_id      uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  character_id integer not null check (character_id > 0),
  score        smallint not null default 0 check (score between 0 and 100),
  favourite    boolean not null default false,
  name         text not null default '' check (char_length(name) <= 200),
  image        text not null default '' check (char_length(image) <= 500),
  media_id     integer check (media_id > 0),
  media_title  text not null default '' check (char_length(media_title) <= 300),
  role         text not null default '' check (role in ('', 'MAIN', 'SUPPORTING', 'BACKGROUND')),
  updated_at   timestamptz not null default now(),
  primary key (user_id, character_id)
);
create index if not exists anirate_characters_character on public.anirate_characters (character_id);

alter table public.anirate_characters enable row level security;

drop policy if exists anirate_characters_select on public.anirate_characters;
create policy anirate_characters_select on public.anirate_characters for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
drop policy if exists anirate_characters_insert on public.anirate_characters;
create policy anirate_characters_insert on public.anirate_characters for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists anirate_characters_update on public.anirate_characters;
create policy anirate_characters_update on public.anirate_characters for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists anirate_characters_delete on public.anirate_characters;
create policy anirate_characters_delete on public.anirate_characters for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.anirate_characters from anon, authenticated;
grant select, insert, update, delete on public.anirate_characters to authenticated;

-- Chiffres anonymes de la communauté : moyenne, nombre de votes, nombre de favoris.
-- Une note de 0 = pas noté, elle ne compte pas.
create or replace function public.anirate_characters_community(ids integer[])
returns table (character_id integer, scored integer, mean numeric, favourites integer)
language sql stable security definer set search_path = public as $$
  select c.character_id,
    count(*) filter (where c.score > 0)::int,
    round(avg(c.score) filter (where c.score > 0), 1),
    count(*) filter (where c.favourite)::int
  from public.anirate_characters c
  where c.character_id = any (ids[1:200]) and (c.score > 0 or c.favourite)
  group by c.character_id;
$$;

revoke all on function public.anirate_characters_community(integer[]) from public, anon;
grant execute on function public.anirate_characters_community(integer[]) to authenticated;
