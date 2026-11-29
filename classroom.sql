-- Conect.AI Comunidad — Classroom (cursos, módulos, lecciones y progreso)

create table public.courses (
  id bigint generated always as identity primary key,
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,60}$'),
  title text not null check (char_length(title) between 1 and 80),
  description text not null default '' check (char_length(description) <= 300),
  cover_url text check (cover_url is null or cover_url ~ '^https://'),
  position int not null default 0,
  published boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.modules (
  id bigint generated always as identity primary key,
  course_id bigint not null references public.courses(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  position int not null default 0
);
create index modules_course_idx on public.modules (course_id);

create table public.lessons (
  id bigint generated always as identity primary key,
  module_id bigint not null references public.modules(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 5000),
  video_url text check (video_url is null or video_url ~ '^https://'),
  duration_min int check (duration_min between 0 and 600),
  position int not null default 0
);
create index lessons_module_idx on public.lessons (module_id);

create table public.lesson_progress (
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  lesson_id bigint not null references public.lessons(id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (user_id, lesson_id)
);
create index lesson_progress_lesson_idx on public.lesson_progress (lesson_id);

alter table public.courses enable row level security;
alter table public.modules enable row level security;
alter table public.lessons enable row level security;
alter table public.lesson_progress enable row level security;

revoke all on public.courses, public.modules, public.lessons, public.lesson_progress from anon;
grant select, insert, update, delete on public.courses, public.modules, public.lessons to authenticated;
grant select, insert, delete on public.lesson_progress to authenticated;

-- Lectura: miembros ven cursos publicados; el equipo ve todo
create policy "miembros ven cursos publicados" on public.courses
  for select to authenticated using (published or (select private.is_team()));
create policy "miembros ven módulos" on public.modules
  for select to authenticated using (exists (select 1 from public.courses c where c.id = course_id and (c.published or (select private.is_team()))));
create policy "miembros ven lecciones" on public.lessons
  for select to authenticated using (exists (select 1 from public.modules m join public.courses c on c.id = m.course_id where m.id = module_id and (c.published or (select private.is_team()))));

-- Escritura: solo el equipo
create policy "equipo crea cursos" on public.courses for insert to authenticated with check ((select private.is_team()));
create policy "equipo edita cursos" on public.courses for update to authenticated using ((select private.is_team())) with check ((select private.is_team()));
create policy "equipo borra cursos" on public.courses for delete to authenticated using ((select private.is_team()));
create policy "equipo crea módulos" on public.modules for insert to authenticated with check ((select private.is_team()));
create policy "equipo edita módulos" on public.modules for update to authenticated using ((select private.is_team())) with check ((select private.is_team()));
create policy "equipo borra módulos" on public.modules for delete to authenticated using ((select private.is_team()));
create policy "equipo crea lecciones" on public.lessons for insert to authenticated with check ((select private.is_team()));
create policy "equipo edita lecciones" on public.lessons for update to authenticated using ((select private.is_team())) with check ((select private.is_team()));
create policy "equipo borra lecciones" on public.lessons for delete to authenticated using ((select private.is_team()));

-- Progreso: cada uno ve y marca el suyo
create policy "cada uno ve su progreso" on public.lesson_progress for select to authenticated using (user_id = (select auth.uid()));
create policy "cada uno marca su progreso" on public.lesson_progress for insert to authenticated with check (user_id = (select auth.uid()));
create policy "cada uno desmarca su progreso" on public.lesson_progress for delete to authenticated using (user_id = (select auth.uid()));

-- ───────── Cursos iniciales (sin videos: el equipo los agrega desde la página) ─────────
do $$
declare c bigint; m bigint;
begin
  insert into public.courses (slug, title, description, position) values
    ('bienvenida', 'Bienvenida y primeros pasos', 'Cómo aprovechar la comunidad y armar tu plan de los próximos 30 días', 1) returning id into c;
  insert into public.modules (course_id, title, position) values (c, 'Empieza aquí', 1) returning id into m;
  insert into public.lessons (module_id, title, description, duration_min, position) values
    (m, 'Bienvenida a Conect.AI', 'Qué vas a encontrar en la comunidad, cómo está organizado el Classroom y cómo sacarle el máximo provecho.', 5, 1),
    (m, 'Tu plan de 30 días', 'Define una meta concreta para este mes y los tres pasos que te acercan a ella.', 10, 2);
  insert into public.modules (course_id, title, position) values (c, 'Herramientas', 2) returning id into m;
  insert into public.lessons (module_id, title, description, duration_min, position) values
    (m, 'Las herramientas que vas a usar', 'Un recorrido por las herramientas del programa y para qué sirve cada una.', 12, 1);

  insert into public.courses (slug, title, description, position) values
    ('prospeccion-y-ventas', 'Prospección y ventas', 'Cómo conseguir conversaciones y convertirlas en clientes', 2) returning id into c;
  insert into public.modules (course_id, title, position) values (c, 'Prospección', 1) returning id into m;
  insert into public.lessons (module_id, title, description, duration_min, position) values
    (m, 'A quién le vas a vender', 'Elige un nicho y un cliente ideal claros para que tus mensajes conecten.', 15, 1),
    (m, 'Tus primeros 50 mensajes', 'Plantillas y cadencia para empezar a prospectar hoy mismo.', 18, 2);
  insert into public.modules (course_id, title, position) values (c, 'La llamada de venta', 2) returning id into m;
  insert into public.lessons (module_id, title, description, duration_min, position) values
    (m, 'Estructura de una llamada de descubrimiento', 'Las preguntas que te dicen si hay un negocio y cuánto vale resolverlo.', 20, 1),
    (m, 'Cómo presentar tu propuesta y cerrar', 'Presenta el precio con seguridad y responde las objeciones más comunes.', 22, 2);

  insert into public.courses (slug, title, description, position) values
    ('automatizaciones-con-ia', 'Automatizaciones con IA', 'Construye sistemas que ahorran horas a tus clientes', 3) returning id into c;
  insert into public.modules (course_id, title, position) values (c, 'Fundamentos', 1) returning id into m;
  insert into public.lessons (module_id, title, description, duration_min, position) values
    (m, 'Qué se puede automatizar (y qué no)', 'Cómo detectar los procesos con más impacto en el negocio de un cliente.', 14, 1),
    (m, 'Tu primer agente de WhatsApp', 'Paso a paso para montar un asistente que responde y agenda citas.', 30, 2);

  insert into public.courses (slug, title, description, position) values
    ('entrega-y-retencion', 'Entrega y retención', 'Entrega a tiempo y consigue que el cliente se quede', 4) returning id into c;
  insert into public.modules (course_id, title, position) values (c, 'Entrega', 1) returning id into m;
  insert into public.lessons (module_id, title, description, duration_min, position) values
    (m, 'Onboarding del cliente', 'Lo que pides, lo que prometes y cómo arrancas un proyecto con el pie derecho.', 12, 1),
    (m, 'Reportes que el cliente sí lee', 'Cómo mostrar resultados para renovar y conseguir referidos.', 10, 2);
end $$;
