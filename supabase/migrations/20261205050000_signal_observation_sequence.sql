alter table public.ai_signals
  add column if not exists entry_observation_seq bigint;
alter table public.ai_signals
  add column if not exists data_verified boolean not null default false;

create index if not exists ai_signals_observation_seq_idx
  on public.ai_signals(user_id, market_symbol, entry_observation_seq)
  where entry_observation_seq is not null;
