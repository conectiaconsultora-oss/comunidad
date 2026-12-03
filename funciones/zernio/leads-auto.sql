-- Conect.AI — Leads automáticos (Instagram vía Zernio + Calendly)

alter table public.leads
  add column if not exists ext_id text,                       -- id externo para no duplicar (conversación, comentario, invitado)
  add column if not exists ig_username text,
  add column if not exists channel text check (channel in ('anuncio','comentario','historia','dm','calendly','otro')),
  add column if not exists follower boolean,                  -- null = desconocido
  add column if not exists first_contact_at timestamptz,
  add column if not exists last_contact_at timestamptz,
  add column if not exists calendly_sent_at timestamptz,      -- cuándo le enviamos el link de Calendly
  add column if not exists call_status text check (call_status in ('agendada','asistio','no_show','cancelada')),
  add column if not exists call_at timestamptz,
  add column if not exists auto boolean not null default false;
create unique index if not exists leads_user_ext_uidx on public.leads (user_id, ext_id) where ext_id is not null;
create index if not exists leads_ig_idx on public.leads (user_id, lower(ig_username));

-- Una factura puede ir ligada a un lead: al cargarla, el lead pasa a cliente
alter table public.invoices add column if not exists lead_id bigint references public.leads(id) on delete set null;
create index if not exists invoices_lead_idx on public.invoices (lead_id);

create or replace function private.lead_becomes_client() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.lead_id is not null then
    update public.leads l
       set won_at = coalesce(l.won_at, now()),
           stage = case when l.stage in ('discovery','venta','no_show','perdido') then 'onboarding' else l.stage end
     where l.id = new.lead_id
       and ((not l.team_shared and l.user_id = new.user_id) or (l.team_shared and new.team_shared));
  end if;
  return new;
end $$;
drop trigger if exists invoice_marks_client on public.invoices;
create trigger invoice_marks_client after insert or update of lead_id on public.invoices
  for each row execute function private.lead_becomes_client();
revoke execute on function private.lead_becomes_client() from public, anon, authenticated;

-- Conexión de Calendly (token cifrado): solo la función del servidor
create table if not exists public.calendly_connections (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  key_cipher text not null,
  key_iv text not null,
  user_uri text not null,
  user_name text not null default '',
  last_sync_at timestamptz,
  connected_at timestamptz not null default now()
);
alter table public.calendly_connections enable row level security;
revoke all on public.calendly_connections from public, anon, authenticated;
grant select, insert, update, delete on public.calendly_connections to service_role;

select 'ok' as resultado;
