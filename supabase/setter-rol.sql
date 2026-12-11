-- Rol "setter": ve solo el calendario de quienes agendan en Calendly.
-- El rol lo da el equipo desde Miembros. Nadie puede ponérselo solo (profiles solo deja editar name y color).
alter table public.profiles add column if not exists is_setter boolean not null default false;

create or replace function public.miembro_set_setter(p_user uuid, p_on boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_team() then raise exception 'Solo el equipo puede cambiar roles'; end if;
  update public.profiles set is_setter = coalesce(p_on, false) where id = p_user;
  return coalesce(p_on, false);
end $$;
revoke execute on function public.miembro_set_setter(uuid, boolean) from public, anon;
grant execute on function public.miembro_set_setter(uuid, boolean) to authenticated;
