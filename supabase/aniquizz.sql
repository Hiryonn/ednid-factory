-- =====================================================================
--  Ednid Factory — AniQuizz : difficulté des génériques selon la communauté
--  Supabase > SQL Editor > New query > coller ce fichier > "Run".
--  Peut être relancé sans risque. Nécessite anirate.sql (table anirate_entries).
--
--  Lecture seule sur anirate_entries. Ne renvoie que des nombres anonymes :
--  pour chaque animé, combien de joueurs AniRate l'ont vu (Terminé, En cours,
--  Revisionnage) et combien de joueurs AniRate il y a en tout. Aucun nom,
--  aucun identifiant, aucune liste ne sort. Les listes restent protégées par
--  les règles d'anirate.sql (toi et tes amis seulement).
--  Sans ce fichier, AniQuizz règle la difficulté sur la popularité des animés.
-- =====================================================================

-- Pour chaque animé demandé (500 au plus) : joueurs qui l'ont vu, et nombre total de joueurs
create or replace function public.aniquizz_seen(ids integer[])
returns table (media_id integer, viewers integer, players integer)
language sql stable security definer set search_path = public as $$
  with wanted as (
    select distinct unnest(ids[1:500]) as media_id
  ), total as (
    select count(distinct user_id)::int as n from public.anirate_entries
  ), seen as (
    select e.media_id, count(*)::int as n
    from public.anirate_entries e
    where e.media_id in (select w.media_id from wanted w)
      and e.status in ('COMPLETED', 'CURRENT', 'REPEATING')
    group by e.media_id
  )
  select w.media_id, coalesce(s.n, 0), t.n
  from wanted w cross join total t left join seen s on s.media_id = w.media_id
  union all
  -- liste vide : on renvoie quand même le nombre de joueurs
  select null::integer, 0, t.n from total t where coalesce(array_length(ids, 1), 0) = 0;
$$;

-- Les animés les plus vus par les joueurs AniRate (pour compléter le catalogue du quiz)
create or replace function public.aniquizz_popular(n integer default 300)
returns table (media_id integer, viewers integer)
language sql stable security definer set search_path = public as $$
  select e.media_id, count(*)::int
  from public.anirate_entries e
  where e.status in ('COMPLETED', 'CURRENT', 'REPEATING')
  group by e.media_id
  order by count(*) desc, e.media_id
  limit least(greatest(coalesce(n, 300), 1), 1000);
$$;

revoke all on function public.aniquizz_seen(integer[]) from public;
revoke all on function public.aniquizz_popular(integer) from public;
grant execute on function public.aniquizz_seen(integer[]) to authenticated;
grant execute on function public.aniquizz_popular(integer) to authenticated;
