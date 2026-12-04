-- =====================================================================
--  Ednid Factory — AniRate : listes d'animés en ligne
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Peut être relancé sans risque. Nécessite launcher.sql (fonction are_friends).
--
--  Une ligne par animé de la liste de chaque utilisateur : statut, note (sur 100),
--  progression. Les notes personnelles (texte) restent sur le PC.
--  Visible par toi et tes amis seulement ; seul toi peux modifier ta liste.
--  Sans ce fichier, AniRate marche en local, sans synchronisation.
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
