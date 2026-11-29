-- =====================================================================
--  Ednid Factory (launcher) — ajout à la base Supabase d'Ednid Chat
--  À coller dans le MÊME projet Supabase qu'Ednid Chat :
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Le script peut être relancé sans risque. Il ne modifie rien d'Ednid Chat :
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
