-- =====================================================================
--  Ednid Factory — GameDeck : collections en ligne et échanges entre amis
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Peut être relancé sans risque. Nécessite launcher.sql (fonction are_friends).
<<<<<<< HEAD
--  La liste des personnages utilise aussi aniquizz.sql (animés vus par les joueurs AniRate).
=======
>>>>>>> 5abc40a9ca1ea8cbc9dd62c69e0a6372bb16e599
--  Sans ce fichier, GameDeck marche en local, sans échanges.
-- =====================================================================

-- Une collection par joueur, visible par lui et ses amis
create table if not exists public.gamedeck_saves (
  user_id    uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  save       jsonb not null check (jsonb_typeof(save) = 'object' and pg_column_size(save) < 2000000),
  updated_at timestamptz not null default now()
);
alter table public.gamedeck_saves enable row level security;
drop policy if exists gamedeck_saves_select on public.gamedeck_saves;
create policy gamedeck_saves_select on public.gamedeck_saves for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
drop policy if exists gamedeck_saves_insert on public.gamedeck_saves;
create policy gamedeck_saves_insert on public.gamedeck_saves for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists gamedeck_saves_update on public.gamedeck_saves;
create policy gamedeck_saves_update on public.gamedeck_saves for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.gamedeck_saves from anon, authenticated;
grant select, insert, update on public.gamedeck_saves to authenticated;

-- Échanges : give = cartes données par from_user, want = cartes demandées (vide = cadeau)
create table if not exists public.gamedeck_trades (
  id         uuid primary key,
  from_user  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  to_user    uuid not null references public.profiles (id) on delete cascade,
  give       jsonb not null check (jsonb_typeof(give) = 'array' and jsonb_array_length(give) between 1 and 5 and pg_column_size(give) < 8000),
  want       jsonb not null default '[]'::jsonb check (jsonb_typeof(want) = 'array' and jsonb_array_length(want) <= 5 and pg_column_size(want) < 8000),
  status     text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (from_user <> to_user)
);
create index if not exists gamedeck_trades_from on public.gamedeck_trades (from_user, updated_at desc);
create index if not exists gamedeck_trades_to on public.gamedeck_trades (to_user, updated_at desc);
alter table public.gamedeck_trades enable row level security;
drop policy if exists gamedeck_trades_select on public.gamedeck_trades;
create policy gamedeck_trades_select on public.gamedeck_trades for select to authenticated
  using (auth.uid() in (from_user, to_user));
drop policy if exists gamedeck_trades_insert on public.gamedeck_trades;
create policy gamedeck_trades_insert on public.gamedeck_trades for insert to authenticated
  with check (from_user = auth.uid() and status = 'pending' and public.are_friends(auth.uid(), to_user));
revoke all on public.gamedeck_trades from anon, authenticated;
grant select on public.gamedeck_trades to authenticated;
grant insert (id, to_user, give, want) on public.gamedeck_trades to authenticated;

-- Réponse : le destinataire accepte ou refuse, l'auteur annule. Une seule réponse possible.
create or replace function public.gamedeck_answer(trade uuid, answer text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if answer is null or answer not in ('accepted', 'declined', 'cancelled') then raise exception 'Réponse inconnue.'; end if;
  update public.gamedeck_trades t set status = answer, updated_at = now()
   where t.id = trade and t.status = 'pending'
     and auth.uid() = case when answer = 'cancelled' then t.from_user else t.to_user end;
  if not found then raise exception 'Cet échange est déjà terminé.'; end if;
end;
$$;
revoke all on function public.gamedeck_answer(uuid, text) from public, anon;
grant execute on function public.gamedeck_answer(uuid, text) to authenticated;

-- Classement : soi, ses amis et les joueurs dont le profil Ednid est public (réglage du launcher).
-- Seuls le nom, l'avatar et quatre totaux sortent d'ici, jamais la collection.
create or replace function public.gamedeck_ranking(season text)
returns table (id uuid, name text, avatar text, owned int, top int, albums int, holo int)
language sql stable security definer set search_path = public as $$
  with n as (
    select s.user_id,
           case when s.save #>> '{showcase,owned}'  ~ '^[0-9]{1,6}$' then (s.save #>> '{showcase,owned}')::int  else 0 end as owned,
           case when s.save #>> '{showcase,top}'    ~ '^[0-9]{1,6}$' then (s.save #>> '{showcase,top}')::int    else 0 end as top,
           case when s.save #>> '{showcase,albums}' ~ '^[0-9]{1,6}$' then (s.save #>> '{showcase,albums}')::int else 0 end as albums,
           case when s.save #>> '{showcase,holo}'   ~ '^[0-9]{1,6}$' then (s.save #>> '{showcase,holo}')::int   else 0 end as holo
      from gamedeck_saves s
     where s.save ->> 'season' = gamedeck_ranking.season and public.launcher_can_see(s.user_id, 'profile')
  ), r as (
    select n.*, row_number() over (order by n.albums desc, n.owned desc) as ra, row_number() over (order by n.top desc, n.owned desc) as rt
      from n where n.owned > 0
  )
  select p.id, coalesce(nullif(p.display_name, ''), p.username)::text, p.avatar_url::text, r.owned, r.top, r.albums, r.holo
    from r join profiles p on p.id = r.user_id
   where r.ra <= 50 or r.rt <= 50 or r.user_id = auth.uid();
$$;
revoke all on function public.gamedeck_ranking(text) from public, anon;
grant execute on function public.gamedeck_ranking(text) to authenticated;
