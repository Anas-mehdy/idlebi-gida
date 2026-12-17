-- Only the server-side admin endpoint reads/writes the daily sequence.
create table if not exists public.delivery_routes (
  delivery_day date primary key,
  order_ids text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.delivery_routes enable row level security;
revoke all on public.delivery_routes from public, anon, authenticated;
grant select, insert, update on public.delivery_routes to service_role;
