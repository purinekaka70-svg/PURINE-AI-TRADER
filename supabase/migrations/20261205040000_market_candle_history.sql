create table if not exists public.market_candles (
  user_id uuid not null references auth.users(id) on delete cascade,
  market_symbol text not null,
  timeframe_seconds integer not null check (timeframe_seconds in (60, 300, 900, 1800, 3600)),
  candle_epoch bigint not null,
  open numeric not null check (open > 0),
  high numeric not null check (high > 0),
  low numeric not null check (low > 0),
  close numeric not null check (close > 0),
  saved_at timestamptz not null default now(),
  primary key (user_id, market_symbol, timeframe_seconds, candle_epoch),
  check (high >= greatest(open, low, close)),
  check (low <= least(open, high, close))
);
create index if not exists market_candles_history_idx
  on public.market_candles(user_id, market_symbol, timeframe_seconds, candle_epoch desc);
alter table public.market_candles enable row level security;
drop policy if exists "Users manage own market candles" on public.market_candles;
create policy "Users manage own market candles" on public.market_candles
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on public.market_candles to authenticated;
