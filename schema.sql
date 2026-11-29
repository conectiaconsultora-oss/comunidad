-- Conecta.ia Comunidad — esquema de base de datos
-- Ejecutar una vez en el SQL Editor de Supabase.

-- ───────── Perfiles ─────────
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  color text not null default '#3c6e8f',
  is_team boolean not null default false,
  created_at timestamptz not null default now()
);

-- Crea el perfil automáticamente cuando alguien se registra
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  palette text[] := array['#3c6e8f','#9a6f8c','#b0702a','#2c9a7a','#7a5fb0','#c25a3a','#5a7d3c'];
begin
  insert into public.profiles (id, name, color)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'name',''), initcap(split_part(new.email,'@',1))),
    palette[1 + floor(random()*array_length(palette,1))::int]
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_team()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select is_team from public.profiles where id = auth.uid()), false)
$$;

-- ───────── Posts ─────────
create table public.posts (
  id bigint generated always as identity primary key,
  author_id uuid references public.profiles(id) on delete set null default auth.uid(),
  type text not null check (type in ('anuncio','win')),
  win_type text check (win_type in ('cliente','prospectar','anuncios','no50','otra')),
  title text not null check (char_length(title) between 1 and 120),
  body text not null default '' check (char_length(body) <= 5000),
  created_at timestamptz not null default now()
);
create index posts_created_at_idx on public.posts (created_at desc);
create index posts_author_idx on public.posts (author_id);

-- ───────── Comentarios ─────────
create table public.comments (
  id bigint generated always as identity primary key,
  post_id bigint not null references public.posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index comments_post_idx on public.comments (post_id);
create index comments_author_idx on public.comments (author_id);

-- ───────── Reacciones 🔥 ─────────
create table public.fires (
  post_id bigint not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  primary key (post_id, user_id)
);
create index fires_user_idx on public.fires (user_id);

-- ───────── Seguridad (RLS) ─────────
alter table public.profiles enable row level security;
alter table public.posts    enable row level security;
alter table public.comments enable row level security;
alter table public.fires    enable row level security;

-- Solo usuarios con sesión iniciada pueden leer o escribir
revoke all on public.profiles, public.posts, public.comments, public.fires from anon;
grant select on public.profiles to authenticated;
grant update (name, color) on public.profiles to authenticated;
grant select, insert, delete on public.posts, public.comments, public.fires to authenticated;

create policy "perfiles visibles para miembros" on public.profiles
  for select to authenticated using (true);
create policy "cada uno edita su perfil" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "posts visibles para miembros" on public.posts
  for select to authenticated using (true);
create policy "miembros publican wins, equipo publica anuncios" on public.posts
  for insert to authenticated
  with check (author_id = (select auth.uid()) and (type = 'win' or (select public.is_team())));
create policy "autor o equipo borra posts" on public.posts
  for delete to authenticated using (author_id = (select auth.uid()) or (select public.is_team()));

create policy "comentarios visibles para miembros" on public.comments
  for select to authenticated using (true);
create policy "miembros comentan como sí mismos" on public.comments
  for insert to authenticated with check (author_id = (select auth.uid()));
create policy "autor o equipo borra comentarios" on public.comments
  for delete to authenticated using (author_id = (select auth.uid()) or (select public.is_team()));

create policy "fuegos visibles para miembros" on public.fires
  for select to authenticated using (true);
create policy "cada uno pone su fuego" on public.fires
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "cada uno quita su fuego" on public.fires
  for delete to authenticated using (user_id = (select auth.uid()));

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.is_team() from public, anon;
grant execute on function public.is_team() to authenticated;

-- ───────── Contenido inicial (autor vacío = "Equipo Conecta.ia") ─────────
insert into public.posts (author_id, type, title, body, created_at) values
 (null, 'anuncio', 'Clases nuevas en el Classroom 🚀',
  E'Sumamos un módulo de prospección por LinkedIn y otro de cómo armar propuestas que se cierran solas.\n\nEntra al Classroom y empieza.',
  now() - interval '1 day'),
 (null, 'anuncio', 'Bienvenidos a la comunidad de Conecta.ia 👋',
  E'Este es el lugar para compartir avances, hacer preguntas y celebrar cada paso.\n\nComparte tus wins con el botón de arriba: cada logro suma en el leaderboard y empuja a toda la comunidad.\n\nPreséntate en los comentarios: ¿quién eres y qué quieres lograr este mes? 💪',
  now());

-- ───────── Endurecimiento (aplicado después, por el Security Advisor) ─────────
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
alter function public.is_team() set schema private;
revoke execute on function private.is_team() from public, anon;
grant execute on function private.is_team() to authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
