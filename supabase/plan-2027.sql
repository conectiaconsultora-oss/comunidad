-- Plan 2027: rumbo del año, cuatro trimestres con meta, hasta 3 objetivos activos por trimestre, acciones y revisión semanal.
-- Compartido por el equipo, nadie más lo ve. Solo agrega tablas y funciones: no toca nada de lo que ya existe. Se puede correr dos veces.
create table if not exists public.plan_anios (
  id bigint generated always as identity primary key,
  anio int not null unique check (anio between 2020 and 2100),
  rumbo text not null check (char_length(rumbo) between 1 and 300),
  moneda text not null check (moneda in ('PEN','USD')),
  meta_ingresos numeric(14,2) not null check (meta_ingresos > 0),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.plan_trimestres (
  id bigint generated always as identity primary key,
  plan_id bigint not null references public.plan_anios(id),
  numero int not null check (numero between 1 and 4),
  foco text not null default '' check (char_length(foco) <= 200),
  meta_ingresos numeric(14,2) not null check (meta_ingresos >= 0),
  estado text not null default 'abierto' check (estado in ('abierto','cerrado')),
  aprendizaje text check (char_length(aprendizaje) <= 2000),
  resultado_ingresos numeric(14,2),
  cerrado_el timestamptz, reabierto_el timestamptz, reabierto_por uuid,
  unique (plan_id, numero)
);
create table if not exists public.plan_objetivos (
  id bigint generated always as identity primary key,
  trimestre_id bigint not null references public.plan_trimestres(id),
  titulo text not null check (char_length(titulo) between 1 and 200),
  metrica text not null check (metrica in ('ingresos','clientes_nuevos','vencido','manual')),
  valor_inicio numeric(14,2) not null default 0,
  valor_meta numeric(14,2) not null,
  responsable text not null default '' check (char_length(responsable) <= 80),
  estado text not null default 'activo' check (estado in ('activo','logrado','continua','descartado')),
  motivo text check (char_length(motivo) <= 500),
  valor_final numeric(14,2),
  viene_de_id bigint references public.plan_objetivos(id),
  created_at timestamptz not null default now(),
  check (valor_meta <> valor_inicio),
  check (estado <> 'descartado' or char_length(trim(coalesce(motivo,''))) > 0)
);
create index if not exists plan_objetivos_trimestre on public.plan_objetivos(trimestre_id);
create table if not exists public.plan_avances (
  id bigint generated always as identity primary key,
  objetivo_id bigint not null references public.plan_objetivos(id),
  valor numeric(14,2) not null, fecha date not null,
  nota text not null default '' check (char_length(nota) <= 500),
  user_id uuid default auth.uid(), created_at timestamptz not null default now()
);
create index if not exists plan_avances_objetivo on public.plan_avances(objetivo_id);
create table if not exists public.plan_acciones (
  id bigint generated always as identity primary key,
  objetivo_id bigint not null references public.plan_objetivos(id),
  titulo text not null check (char_length(titulo) between 1 and 200),
  vence_el date not null,
  responsable text not null default '' check (char_length(responsable) <= 80),
  hecha_el date, created_at timestamptz not null default now()
);
create index if not exists plan_acciones_objetivo on public.plan_acciones(objetivo_id);
create table if not exists public.plan_semanas (
  id bigint generated always as identity primary key,
  trimestre_id bigint not null references public.plan_trimestres(id),
  semana_del date not null check (extract(isodow from semana_del) = 1),
  logros text not null default '' check (char_length(logros) <= 2000),
  trabas text not null default '' check (char_length(trabas) <= 2000),
  prioridades text not null default '' check (char_length(prioridades) <= 2000),
  updated_at timestamptz not null default now(),
  unique (trimestre_id, semana_del)
);

-- Solo equipo. El año y los trimestres se leen, y se escriben únicamente con las funciones de abajo. Nada se borra.
do $$ declare t text; begin
  foreach t in array array['plan_anios','plan_trimestres','plan_objetivos','plan_avances','plan_acciones','plan_semanas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "solo equipo" on public.%I', t);
    execute format('create policy "solo equipo" on public.%I for all to authenticated using ((select private.is_team())) with check ((select private.is_team()))', t);
  end loop;
end $$;
grant insert, update on public.plan_objetivos, public.plan_acciones, public.plan_semanas to authenticated;
grant insert on public.plan_avances to authenticated;

-- Un trimestre cerrado no se edita y solo caben 3 objetivos activos. Bloquea la fila del trimestre para que dos personas a la vez no pasen de 3.
create or replace function private.plan_objetivo_reglas() returns trigger language plpgsql security definer set search_path = '' as $$
declare e text;
begin
  if tg_op = 'UPDATE' and new.trimestre_id <> old.trimestre_id then raise exception 'Un objetivo no se mueve de trimestre'; end if;
  select estado into e from public.plan_trimestres where id = new.trimestre_id for update;
  if e = 'cerrado' then raise exception 'Este trimestre ya está cerrado'; end if;
  if new.estado = 'activo' and (select count(*) from public.plan_objetivos where trimestre_id = new.trimestre_id and estado = 'activo' and id <> new.id) >= 3 then
    raise exception 'Ya hay 3 objetivos activos en ese trimestre. Termina o descarta uno primero'; end if;
  return new;
end $$;
drop trigger if exists plan_objetivo_reglas on public.plan_objetivos;
create trigger plan_objetivo_reglas before insert or update on public.plan_objetivos for each row execute function private.plan_objetivo_reglas();

create or replace function private.plan_trimestre_abierto() returns trigger language plpgsql security definer set search_path = '' as $$
declare e text;
begin
  if tg_table_name = 'plan_semanas' then select estado into e from public.plan_trimestres where id = new.trimestre_id for share;
  else select t.estado into e from public.plan_objetivos o join public.plan_trimestres t on t.id = o.trimestre_id where o.id = new.objetivo_id for share of t; end if;
  if e = 'cerrado' then raise exception 'Este trimestre ya está cerrado'; end if;
  return new;
end $$;
drop trigger if exists plan_abierto on public.plan_avances;
create trigger plan_abierto before insert or update on public.plan_avances for each row execute function private.plan_trimestre_abierto();
drop trigger if exists plan_abierto on public.plan_acciones;
create trigger plan_abierto before insert or update on public.plan_acciones for each row execute function private.plan_trimestre_abierto();
drop trigger if exists plan_abierto on public.plan_semanas;
create trigger plan_abierto before insert or update on public.plan_semanas for each row execute function private.plan_trimestre_abierto();
revoke execute on function private.plan_objetivo_reglas(), private.plan_trimestre_abierto() from public, anon, authenticated;

-- Guarda el año con sus cuatro trimestres de una sola vez. p_trimestres: [{numero, foco, meta}]
create or replace function public.plan_guardar(p_anio int, p_rumbo text, p_moneda text, p_meta numeric, p_trimestres jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint; s numeric;
begin
  if not coalesce(private.is_team(), false) then raise exception 'Solo el equipo puede editar el plan'; end if;
  if (select count(distinct (x->>'numero')::int) from jsonb_array_elements(p_trimestres) x where (x->>'numero')::int between 1 and 4) <> 4
    or jsonb_array_length(p_trimestres) <> 4 then raise exception 'Faltan trimestres'; end if;
  select sum(round((x->>'meta')::numeric, 2)) into s from jsonb_array_elements(p_trimestres) x;
  if s is distinct from round(p_meta, 2) then raise exception 'Los trimestres suman % y la meta del año es %', s, round(p_meta, 2); end if;
  select id into v_id from public.plan_anios where anio = p_anio for update;
  if exists (select 1 from public.plan_trimestres t join jsonb_array_elements(p_trimestres) x on (x->>'numero')::int = t.numero
    where t.plan_id = v_id and t.estado = 'cerrado' and t.meta_ingresos <> round((x->>'meta')::numeric, 2)) then raise exception 'La meta de un trimestre cerrado no se cambia'; end if;
  if exists (select 1 from public.plan_trimestres t join public.plan_anios a on a.id = t.plan_id where a.id = v_id and t.estado = 'cerrado' and a.moneda <> p_moneda) then
    raise exception 'La moneda no se cambia cuando ya hay un trimestre cerrado'; end if;
  insert into public.plan_anios (anio, rumbo, moneda, meta_ingresos) values (p_anio, trim(p_rumbo), p_moneda, p_meta)
    on conflict (anio) do update set rumbo = excluded.rumbo, moneda = excluded.moneda, meta_ingresos = excluded.meta_ingresos, updated_at = now() returning id into v_id;
  insert into public.plan_trimestres (plan_id, numero, foco, meta_ingresos)
    select v_id, (x->>'numero')::int, trim(coalesce(x->>'foco','')), round((x->>'meta')::numeric, 2) from jsonb_array_elements(p_trimestres) x
    on conflict (plan_id, numero) do update set foco = excluded.foco, meta_ingresos = excluded.meta_ingresos where public.plan_trimestres.estado = 'abierto';
  return v_id;
end $$;

-- Cierra un trimestre y guarda sus resultados. p_objetivos: [{id, decision: logrado|continua|descartado, motivo, valor_final, inicio, meta}]
create or replace function public.plan_cerrar(p_trimestre bigint, p_resultado numeric, p_aprendizaje text, p_objetivos jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.plan_trimestres; sig bigint; x jsonb; o public.plan_objetivos; nuevo bigint;
begin
  if not coalesce(private.is_team(), false) then raise exception 'Solo el equipo puede cerrar un trimestre'; end if;
  select * into t from public.plan_trimestres where id = p_trimestre for update;
  if t.id is null then raise exception 'No existe ese trimestre'; end if;
  if t.estado = 'cerrado' then raise exception 'Este trimestre ya está cerrado'; end if;
  if p_resultado is null then raise exception 'Falta el resultado de ingresos'; end if;
  if char_length(trim(coalesce(p_aprendizaje,''))) = 0 then raise exception 'Escribe qué aprendiste'; end if;
  select id into sig from public.plan_trimestres where plan_id = t.plan_id and numero = t.numero + 1;
  for x in select * from jsonb_array_elements(p_objetivos) loop
    select * into o from public.plan_objetivos where id = (x->>'id')::bigint and trimestre_id = t.id and estado = 'activo';
    if o.id is null then raise exception 'Un objetivo cambió mientras cerrabas. Vuelve a abrir el cierre'; end if;
    if coalesce(x->>'decision','') not in ('logrado','continua','descartado') then raise exception 'Falta decidir qué pasa con «%»', o.titulo; end if;
    update public.plan_objetivos set estado = x->>'decision', motivo = nullif(trim(coalesce(x->>'motivo','')),''), valor_final = (x->>'valor_final')::numeric where id = o.id;
    if x->>'decision' = 'continua' then
      if sig is null then raise exception 'Después del trimestre 4 no hay otro en este plan: logrado o descartado'; end if;
      insert into public.plan_objetivos (trimestre_id, titulo, metrica, valor_inicio, valor_meta, responsable, viene_de_id)
        values (sig, o.titulo, o.metrica, (x->>'inicio')::numeric, (x->>'meta')::numeric, o.responsable, o.id) returning id into nuevo;
      update public.plan_acciones set objetivo_id = nuevo where objetivo_id = o.id and hecha_el is null;
    end if;
  end loop;
  if exists (select 1 from public.plan_objetivos where trimestre_id = t.id and estado = 'activo') then raise exception 'Falta decidir qué pasa con algún objetivo'; end if;
  update public.plan_trimestres set estado = 'cerrado', resultado_ingresos = p_resultado, aprendizaje = trim(p_aprendizaje), cerrado_el = now() where id = t.id;
end $$;

-- Reabrir queda registrado: quién y cuándo
create or replace function public.plan_reabrir(p_trimestre bigint) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(private.is_team(), false) then raise exception 'Solo el equipo puede reabrir un trimestre'; end if;
  update public.plan_trimestres set estado = 'abierto', reabierto_el = now(), reabierto_por = auth.uid() where id = p_trimestre and estado = 'cerrado';
end $$;
revoke execute on function public.plan_guardar(int,text,text,numeric,jsonb), public.plan_cerrar(bigint,numeric,text,jsonb), public.plan_reabrir(bigint) from public, anon;
grant execute on function public.plan_guardar(int,text,text,numeric,jsonb), public.plan_cerrar(bigint,numeric,text,jsonb), public.plan_reabrir(bigint) to authenticated;
notify pgrst, 'reload schema';
select 'ok' as resultado;
