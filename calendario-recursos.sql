-- Conect.AI Comunidad — Calendario y Recursos

create table public.events (
  id bigint generated always as identity primary key,
  title text not null check (char_length(title) between 1 and 100),
  description text not null default '' check (char_length(description) <= 2000),
  starts_at timestamptz not null,
  duration_min int not null default 60 check (duration_min between 5 and 720),
  meet_url text check (meet_url is null or meet_url ~ '^https://'),
  recurrence text not null default 'none' check (recurrence in ('none','weekly')),
  repeat_until date,
  created_at timestamptz not null default now()
);
create index events_starts_idx on public.events (starts_at);

create table public.resources (
  id bigint generated always as identity primary key,
  title text not null check (char_length(title) between 1 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  tags text[] not null default '{}',
  art text not null default 'chat' check (art in ('chat','flow','grid','doc')),
  tint text not null default 'blue' check (tint in ('blue','rose','green','violet')),
  link_kind text not null default 'template' check (link_kind in ('template','download','link')),
  link_url text check (link_url is null or link_url ~ '^https://'),
  video_url text check (video_url is null or video_url ~ '^https://'),
  position int not null default 0,
  created_at timestamptz not null default now()
);

alter table public.events enable row level security;
alter table public.resources enable row level security;
revoke all on public.events, public.resources from anon;
grant select, insert, update, delete on public.events, public.resources to authenticated;

create policy "miembros ven eventos" on public.events for select to authenticated using (true);
create policy "equipo crea eventos" on public.events for insert to authenticated with check ((select private.is_team()));
create policy "equipo edita eventos" on public.events for update to authenticated using ((select private.is_team())) with check ((select private.is_team()));
create policy "equipo borra eventos" on public.events for delete to authenticated using ((select private.is_team()));

create policy "miembros ven recursos" on public.resources for select to authenticated using (true);
create policy "equipo crea recursos" on public.resources for insert to authenticated with check ((select private.is_team()));
create policy "equipo edita recursos" on public.resources for update to authenticated using ((select private.is_team())) with check ((select private.is_team()));
create policy "equipo borra recursos" on public.resources for delete to authenticated using ((select private.is_team()));

-- Eventos iniciales (hora de Lima, UTC-5). El equipo agrega el enlace de la llamada desde la página.
insert into public.events (title, description, starts_at, duration_min, recurrence, repeat_until) values
  ('Sesión grupal de los lunes', 'Revisamos avances de la semana, resolvemos bloqueos y fijamos la meta de los próximos 7 días.', '2026-11-02 15:00-05', 60, 'weekly', '2027-01-31'),
  ('Preguntas y respuestas de los miércoles', 'Trae tus dudas de ventas, prospección o entrega y las resolvemos en vivo.', '2026-11-04 13:00-05', 60, 'weekly', '2027-01-31'),
  ('Consultas técnicas', 'Sesión para dudas técnicas de automatizaciones y agentes de IA.', '2026-12-04 13:00-05', 60, 'none', null);

-- Recursos iniciales (sin enlace todavía: el equipo los completa desde la página)
insert into public.resources (title, description, tags, art, tint, link_kind, position) values
  ('Plantillas de mensajes de prospección', 'Mensajes probados para WhatsApp, LinkedIn y correo, listos para adaptar a tu nicho.', '{Prospección,WhatsApp,LinkedIn}', 'chat', 'blue', 'download', 1),
  ('Guion de llamada de descubrimiento', 'La estructura y las preguntas para entender el negocio del cliente y llevarlo a la propuesta.', '{Ventas,Llamadas}', 'flow', 'rose', 'download', 2),
  ('Plantilla de propuesta comercial', 'Documento editable para presentar alcance, precio y tiempos de forma clara.', '{Ventas,Propuestas}', 'doc', 'violet', 'template', 3),
  ('Checklist de onboarding de clientes', 'Todo lo que tienes que pedir y configurar en la primera semana de un proyecto.', '{Entrega,Clientes}', 'grid', 'green', 'download', 4);
