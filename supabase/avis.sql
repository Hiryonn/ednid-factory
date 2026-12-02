-- =====================================================================
--  Ednid Factory — avis et notes de tes amis (launcher 1.7)
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Peut être relancé sans risque. Nécessite launcher.sql (fonction are_friends).
--
--  Une note de 1 à 5 étoiles et un petit mot (300 caractères au plus) par
--  logiciel ou jeu du catalogue. Visible par toi et tes amis seulement.
-- =====================================================================

create table if not exists public.launcher_reviews (
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  app_id     text not null check (app_id ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
  stars      smallint not null check (stars between 1 and 5),
  body       text not null default '' check (char_length(body) <= 300),
  updated_at timestamptz not null default now(),
  primary key (user_id, app_id)
);
create index if not exists launcher_reviews_app on public.launcher_reviews (app_id);

alter table public.launcher_reviews enable row level security;

-- Lecture : mes avis et ceux de mes amis
drop policy if exists lreviews_select on public.launcher_reviews;
create policy lreviews_select on public.launcher_reviews for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
-- Écriture : uniquement mes propres avis
drop policy if exists lreviews_insert on public.launcher_reviews;
create policy lreviews_insert on public.launcher_reviews for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists lreviews_update on public.launcher_reviews;
create policy lreviews_update on public.launcher_reviews for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists lreviews_delete on public.launcher_reviews;
create policy lreviews_delete on public.launcher_reviews for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.launcher_reviews from anon, authenticated;
grant select, insert, update, delete on public.launcher_reviews to authenticated;

-- Temps réel : l'avis d'un ami apparaît sans recharger
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'launcher_reviews'
  ) then
    alter publication supabase_realtime add table public.launcher_reviews;
  end if;
end $$;
