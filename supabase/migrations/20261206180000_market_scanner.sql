create table if not exists public.market_scans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  market_symbol text not null check (market_symbol ~ '^[A-Za-z0-9_]{2,30}$'),
  market_name text not null,
  timeframe_seconds integer not null check (timeframe_seconds in (60, 300, 900, 1800, 3600)),
  duration_minutes integer not null default 1 check (duration_minutes in (1, 2, 5, 10, 15)),
  scanned_at timestamptz not null,
  current_price numeric not null check (current_price > 0),
  tick_count integer not null default 0 check (tick_count >= 0),
  candle_count integer not null default 0 check (candle_count >= 0),
  analyzed_timeframes jsonb not null default '[]'::jsonb,
  trend text not null check (trend in ('BULLISH', 'BEARISH', 'SIDEWAYS', 'UNCLEAR')),
  structure text not null,
  momentum text not null check (momentum in ('INCREASING', 'DECREASING', 'MIXED', 'UNCLEAR')),
  approaching_level jsonb,
  breakout text not null default '',
  reversal text not null default '',
  decision_direction text not null check (decision_direction in ('RISE', 'FALL', 'WAIT')),
  risk_level text not null,
  evidence_score integer not null default 0,
  explanation text not null default '',
  support_levels jsonb not null default '[]'::jsonb,
  resistance_levels jsonb not null default '[]'::jsonb,
  rise_setup jsonb not null,
  fall_setup jsonb not null,
  setup_outcomes jsonb not null default '{}'::jsonb,
  drawings jsonb not null default '[]'::jsonb,
  findings jsonb not null default '[]'::jsonb,
  signal_id uuid references public.ai_signals(id) on delete set null,
  data_verified boolean not null default false,
  outcome_checked_at timestamptz,
  entry_reached boolean,
  subsequent_price numeric,
  setup_outcome text check (setup_outcome is null or setup_outcome in ('SUCCEEDED', 'FAILED', 'NOT_REACHED', 'EXPIRED')),
  created_at timestamptz not null default now()
);

create index if not exists market_scans_user_market_time_idx
  on public.market_scans (user_id, market_symbol, scanned_at desc);
create index if not exists market_scans_unresolved_idx
  on public.market_scans (market_symbol, scanned_at)
  where outcome_checked_at is null;

alter table public.market_scans enable row level security;
revoke all on public.market_scans from anon;
grant select, insert, update on public.market_scans to authenticated;
drop policy if exists "Users read their own market scans" on public.market_scans;
create policy "Users read their own market scans"
  on public.market_scans for select to authenticated using (auth.uid() = user_id);
drop policy if exists "Users create their own market scans" on public.market_scans;
create policy "Users create their own market scans"
  on public.market_scans for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "Users update their own market scans" on public.market_scans;
create policy "Users update their own market scans"
  on public.market_scans for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
