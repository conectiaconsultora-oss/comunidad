-- Cierra el contenido de miembros (comunidad, Classroom, calendario, recursos, perfiles) a las cuentas que son solo setter.
-- Un setter solo ve su propio perfil y la agenda (que llega por la función agenda-setter).
create or replace function private.is_setter_only()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select is_setter and not is_team from public.profiles where id = auth.uid()), false)
$$;
revoke execute on function private.is_setter_only() from public, anon;
grant execute on function private.is_setter_only() to authenticated;

do $$
declare r record; q text; c text;
begin
  for r in select * from pg_policies
           where schemaname = 'public'
             and tablename in ('posts','comments','fires','profiles','courses','modules','lessons','events','resources','lesson_progress')
             and cmd in ('SELECT','ALL','INSERT')
  loop
    q := r.qual; c := r.with_check;
    if coalesce(q,'') like '%is_setter_only%' or coalesce(c,'') like '%is_setter_only%' then continue; end if;
    if r.tablename = 'profiles' and r.cmd = 'SELECT' then
      execute format('alter policy %I on public.profiles using ((%s) and (not (select private.is_setter_only()) or id = (select auth.uid())))', r.policyname, coalesce(q,'true'));
    elsif r.cmd = 'INSERT' then
      execute format('alter policy %I on public.%I with check ((%s) and not (select private.is_setter_only()))', r.policyname, r.tablename, coalesce(c,'true'));
    else
      if q is not null then execute format('alter policy %I on public.%I using ((%s) and not (select private.is_setter_only()))', r.policyname, r.tablename, q); end if;
      if c is not null then execute format('alter policy %I on public.%I with check ((%s) and not (select private.is_setter_only()))', r.policyname, r.tablename, c); end if;
    end if;
  end loop;
end $$;

select tablename, cmd, left(coalesce(qual, with_check), 140) as regla from pg_policies
where schemaname='public' and tablename in ('posts','comments','fires','profiles','courses','modules','lessons','events','resources','lesson_progress') and cmd in ('SELECT','ALL','INSERT')
order by 1, 2;
