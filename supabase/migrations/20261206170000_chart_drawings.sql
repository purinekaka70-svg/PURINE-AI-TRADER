create table if not exists public.chart_drawings (
  user_id uuid not null references auth.users(id) on delete cascade,
  market_symbol text not null check (market_symbol ~ '^[A-Za-z0-9_]{2,30}$'),
  drawings jsonb not null default '[]'::jsonb check (jsonb_typeof(drawings) = 'array' and jsonb_array_length(drawings) <= 200),
  updated_at timestamptz not null default now(),
  primary key (user_id, market_symbol)
);

alter table public.chart_drawings enable row level security;
revoke all on public.chart_drawings from anon;
grant select, insert, update, delete on public.chart_drawings to authenticated;

drop policy if exists "Users manage their own chart drawings" on public.chart_drawings;
create policy "Users manage their own chart drawings"
  on public.chart_drawings for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
