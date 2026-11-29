-- Conect.AI Comunidad — Mi agencia (datos privados de cada miembro)
-- Cada fila pertenece a un usuario y solo ese usuario puede verla o cambiarla.

create table public.agency_settings (
  user_id uuid primary key references public.profiles(id) on delete cascade default auth.uid(),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  goal_90 text not null default '' check (char_length(goal_90) <= 200),
  updated_at timestamptz not null default now()
);

create table public.leads (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  name text not null check (char_length(name) between 1 and 120),
  company text not null default '' check (char_length(company) <= 120),
  contact text not null default '' check (char_length(contact) <= 200),
  source text not null default '' check (char_length(source) <= 60),
  stage text not null default 'discovery' check (stage in ('discovery','venta','onboarding','proyecto','no_show','perdido')),
  value numeric(12,2) not null default 0 check (value >= 0),
  notes text not null default '' check (char_length(notes) <= 4000),
  won_at timestamptz,
  created_at timestamptz not null default now()
);
create index leads_user_idx on public.leads (user_id);

create table public.calls (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  lead_id bigint references public.leads(id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  kind text not null default 'discovery' check (kind in ('discovery','venta','onboarding')),
  scheduled_at timestamptz not null,
  outcome text not null default 'pendiente' check (outcome in ('pendiente','hecha','no_show','cerrada')),
  notes text not null default '' check (char_length(notes) <= 4000),
  created_at timestamptz not null default now()
);
create index calls_user_idx on public.calls (user_id);
create index calls_lead_idx on public.calls (lead_id);

create table public.invoices (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  client text not null check (char_length(client) between 1 and 120),
  description text not null default '' check (char_length(description) <= 300),
  amount numeric(12,2) not null check (amount >= 0),
  issued_on date not null default current_date,
  paid_on date,
  created_at timestamptz not null default now()
);
create index invoices_user_idx on public.invoices (user_id);

create table public.expenses (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  description text not null check (char_length(description) between 1 and 160),
  category text not null default 'Otros' check (char_length(category) <= 40),
  amount numeric(12,2) not null check (amount >= 0),
  spent_on date not null default current_date,
  monthly boolean not null default false,
  created_at timestamptz not null default now()
);
create index expenses_user_idx on public.expenses (user_id);

create table public.projects (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  client text not null check (char_length(client) between 1 and 120),
  title text not null check (char_length(title) between 1 and 160),
  due_on date,
  status text not null default 'activo' check (status in ('activo','pausado','entregado')),
  created_at timestamptz not null default now()
);
create index projects_user_idx on public.projects (user_id);

create table public.project_tasks (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  project_id bigint not null references public.projects(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  done boolean not null default false,
  due_on date,
  created_at timestamptz not null default now()
);
create index project_tasks_user_idx on public.project_tasks (user_id);
create index project_tasks_project_idx on public.project_tasks (project_id);

create table public.contents (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  title text not null check (char_length(title) between 1 and 200),
  platform text not null default 'Instagram' check (platform in ('Instagram','TikTok','YouTube','LinkedIn','X','Facebook','Otra')),
  funnel text not null default 'tofu' check (funnel in ('tofu','mofu','bofu')),
  status text not null default 'idea' check (status in ('idea','guion','grabado','programado','publicado')),
  publish_at timestamptz,
  views int not null default 0 check (views >= 0),
  reach int not null default 0 check (reach >= 0),
  interactions int not null default 0 check (interactions >= 0),
  notes text not null default '' check (char_length(notes) <= 8000),
  created_at timestamptz not null default now()
);
create index contents_user_idx on public.contents (user_id);

-- ───────── Seguridad: cada uno solo ve y edita lo suyo ─────────
do $$
declare t text;
begin
  foreach t in array array['agency_settings','leads','calls','invoices','expenses','projects','project_tasks','contents'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy "dueño ve lo suyo" on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('create policy "dueño crea lo suyo" on public.%I for insert to authenticated with check (user_id = (select auth.uid()))', t);
    execute format('create policy "dueño edita lo suyo" on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('create policy "dueño borra lo suyo" on public.%I for delete to authenticated using (user_id = (select auth.uid()))', t);
  end loop;
end $$;

-- Una llamada solo puede apuntar a un lead propio, y una tarea a un proyecto propio
create or replace function private.owns_lead(l bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select l is null or exists (select 1 from public.leads where id = l and user_id = auth.uid())
$$;
create or replace function private.owns_project(p bigint) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.projects where id = p and user_id = auth.uid())
$$;
revoke execute on function private.owns_lead(bigint), private.owns_project(bigint) from public, anon;
grant execute on function private.owns_lead(bigint), private.owns_project(bigint) to authenticated;

alter policy "dueño crea lo suyo" on public.calls with check (user_id = (select auth.uid()) and private.owns_lead(lead_id));
alter policy "dueño edita lo suyo" on public.calls using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and private.owns_lead(lead_id));
alter policy "dueño crea lo suyo" on public.project_tasks with check (user_id = (select auth.uid()) and private.owns_project(project_id));
alter policy "dueño edita lo suyo" on public.project_tasks using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and private.owns_project(project_id));

select 'ok' as resultado;
