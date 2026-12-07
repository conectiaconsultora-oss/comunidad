-- Conect.AI — Interruptor general del setter de Instagram (botón en el CRM)
-- Apagado: el agente no responde ningún DM y se detienen los seguimientos y recordatorios automáticos.
-- Funciona sin tocar las funciones: un trigger pausa la conversación cuando entra un mensaje
-- y la tarea programada "setter-ig-seguimientos" se desactiva.
-- Al encender, las conversaciones que pausó el interruptor vuelven a su estado anterior,
-- salvo las que alguien del equipo respondió a mano mientras estaba apagado.

create table if not exists public.setter_config (
  id boolean primary key default true check (id),
  activo boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.setter_config (id) values (true) on conflict do nothing;
alter table public.setter_config enable row level security;
revoke all on public.setter_config from public, anon, authenticated;
grant select on public.setter_config to authenticated, service_role;
drop policy if exists "equipo ve el interruptor del setter" on public.setter_config;
create policy "equipo ve el interruptor del setter" on public.setter_config for select to authenticated using ((select private.is_team()));

alter table public.setter_leads add column if not exists apagado_at timestamptz;
alter table public.setter_leads add column if not exists status_antes text;

-- Si el agente está apagado, toda conversación que recibe un mensaje (o que es nueva) queda pausada.
create or replace function private.setter_apagado_pausa() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status in ('activo', 'agendado', 'nutrir')
     and (tg_op = 'INSERT' or new.last_incoming_at is distinct from old.last_incoming_at)
     and not coalesce((select c.activo from public.setter_config c where c.id), true) then
    new.status_antes := new.status;
    new.apagado_at := now();
    new.status := 'pausado';
    new.status_reason := 'Agente apagado desde el CRM';
  end if;
  return new;
end $$;
drop trigger if exists setter_leads_apagado on public.setter_leads;
create trigger setter_leads_apagado before insert or update on public.setter_leads
  for each row execute function private.setter_apagado_pausa();

-- Enciende o apaga el agente (solo el equipo).
create or replace function public.setter_set_activo(p_activo boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_job bigint; v_restored int := 0;
begin
  if not (select private.is_team()) then raise exception 'Solo el equipo puede encender o apagar el agente'; end if;
  update public.setter_config set activo = p_activo, updated_at = now(), updated_by = auth.uid() where id;

  select jobid into v_job from cron.job where jobname = 'setter-ig-seguimientos';
  if v_job is not null then perform cron.alter_job(v_job, active := p_activo); end if;

  if p_activo then
    with r as (
      update public.setter_leads l set status = coalesce(l.status_antes, 'activo'),
        status_reason = 'Agente encendido de nuevo', status_antes = null, apagado_at = null
      where l.status = 'pausado' and l.status_reason = 'Agente apagado desde el CRM'
        and not exists (select 1 from public.setter_messages m
                        where m.conversation_id = l.conversation_id and m.role = 'human' and m.created_at >= l.apagado_at)
      returning 1)
    select count(*) into v_restored from r;
    -- Las que respondió el equipo quedan pausadas para el equipo
    update public.setter_leads set status_reason = 'Alguien del equipo respondió a mano', status_antes = null, apagado_at = null
      where status = 'pausado' and status_reason = 'Agente apagado desde el CRM';
  end if;
  return jsonb_build_object('activo', p_activo, 'reactivadas', v_restored);
end $$;
revoke execute on function public.setter_set_activo(boolean) from public, anon;
grant execute on function public.setter_set_activo(boolean) to authenticated;

select 'ok' as resultado;
