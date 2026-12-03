-- Conect.AI — CRM de la agencia (compartido por el equipo)
-- Las tablas de "Mi agencia" ganan la columna team_shared:
--   false → dato personal del miembro (como hasta ahora)
--   true  → dato del CRM de Conect.AI, visible y editable por todo el equipo

do $$
declare t text;
  vis text := '((not team_shared and user_id = (select auth.uid())) or (team_shared and (select private.is_team())))';
begin
  foreach t in array array['leads','calls','invoices','expenses','projects','project_tasks','contents'] loop
    execute format('alter table public.%I add column if not exists team_shared boolean not null default false', t);
    execute format('create index if not exists %I on public.%I (team_shared) where team_shared', t||'_team_idx', t);
    execute format('drop policy if exists "dueño ve lo suyo" on public.%I', t);
    execute format('drop policy if exists "dueño crea lo suyo" on public.%I', t);
    execute format('drop policy if exists "dueño edita lo suyo" on public.%I', t);
    execute format('drop policy if exists "dueño borra lo suyo" on public.%I', t);
    execute format('create policy "ver: lo propio o lo del equipo" on public.%I for select to authenticated using %s', t, vis);
    execute format('create policy "editar: lo propio o lo del equipo" on public.%I for update to authenticated using %s with check %s', t, vis, vis);
    execute format('create policy "borrar: lo propio o lo del equipo" on public.%I for delete to authenticated using %s', t, vis);
    if t not in ('calls','project_tasks') then
      execute format('create policy "crear: lo propio o lo del equipo" on public.%I for insert to authenticated with check (user_id = (select auth.uid()) and (not team_shared or (select private.is_team())))', t);
    end if;
  end loop;
end $$;

-- Una llamada o tarea solo puede colgar de un lead / proyecto que la persona puede ver
create or replace function private.owns_lead(l bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select l is null or exists (select 1 from public.leads x where x.id = l
    and ((not x.team_shared and x.user_id = auth.uid()) or (x.team_shared and private.is_team())))
$$;
create or replace function private.owns_project(p bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.projects x where x.id = p
    and ((not x.team_shared and x.user_id = auth.uid()) or (x.team_shared and private.is_team())))
$$;
create policy "crear: lo propio o lo del equipo" on public.calls for insert to authenticated
  with check (user_id = (select auth.uid()) and (not team_shared or (select private.is_team())) and private.owns_lead(lead_id));
create policy "crear: lo propio o lo del equipo" on public.project_tasks for insert to authenticated
  with check (user_id = (select auth.uid()) and (not team_shared or (select private.is_team())) and private.owns_project(project_id));

-- Ajustes del CRM de la agencia (moneda y meta): una sola fila, solo equipo
create table if not exists public.team_settings (
  id int primary key default 1 check (id = 1),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  goal_90 text not null default '' check (char_length(goal_90) <= 200),
  updated_at timestamptz not null default now()
);
insert into public.team_settings (id) values (1) on conflict do nothing;
alter table public.team_settings enable row level security;
revoke all on public.team_settings from anon;
grant select, update on public.team_settings to authenticated;
create policy "equipo ve ajustes" on public.team_settings for select to authenticated using ((select private.is_team()));
create policy "equipo edita ajustes" on public.team_settings for update to authenticated using ((select private.is_team())) with check ((select private.is_team()));

-- Conexión Zernio de la agencia (API key cifrada): solo la función del servidor
create table if not exists public.team_zernio (
  id int primary key default 1 check (id = 1),
  key_cipher text not null,
  key_iv text not null,
  accounts jsonb not null default '[]',
  connected_at timestamptz not null default now()
);
alter table public.team_zernio enable row level security;
revoke all on public.team_zernio from public, anon, authenticated;
grant select, insert, update, delete on public.team_zernio, public.team_settings to service_role;

select 'ok' as resultado;
