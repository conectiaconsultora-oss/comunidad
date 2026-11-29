-- Conexiones con Zernio: solo la función del servidor (service role) puede leer o escribir.
-- La API key se guarda cifrada (AES-GCM) y nunca es visible desde la página.
create table public.zernio_connections (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  key_cipher text not null,
  key_iv text not null,
  accounts jsonb not null default '[]',
  connected_at timestamptz not null default now()
);
alter table public.zernio_connections enable row level security;
revoke all on public.zernio_connections from public, anon, authenticated;
-- Sin políticas a propósito: anon y authenticated no tienen acceso.
select 'ok' as resultado;
