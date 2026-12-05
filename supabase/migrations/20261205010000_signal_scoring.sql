-- Store explicit evaluation context and a forward tick horizon for honest
-- directional outcomes. Historical entries without a matching snapshot keep
-- entry_price NULL rather than receiving a fabricated price.
alter table public.ai_signals add column if not exists evaluated_epoch bigint;
update public.ai_signals
set evaluated_epoch = floor(extract(epoch from evaluated_at))::bigint
where evaluated_epoch is null;
alter table public.ai_signals alter column evaluated_epoch set not null;

alter table public.ai_signals add column if not exists entry_price numeric;
alter table public.ai_signals add column if not exists market_name text;
update public.ai_signals set market_name = market_symbol where market_name is null;
alter table public.ai_signals alter column market_name set not null;
alter table public.ai_signals add column if not exists outcome_target_ticks smallint not null default 10;
alter table public.ai_signals add column if not exists evidence_score smallint not null default 0;

create unique index if not exists ai_signals_user_market_epoch_idx
  on public.ai_signals(user_id, market_symbol, evaluated_epoch);
create index if not exists ai_signals_unresolved_idx
  on public.ai_signals(user_id, market_symbol, evaluated_at) where outcome is null;
alter table public.system_settings alter column demo_mode set default false;
update public.system_settings set demo_mode = false where demo_mode = true;
create unique index if not exists market_snapshots_deduplicate_tick_idx
  on public.market_snapshots(user_id, market_symbol, observed_at, price);

create or replace function public.get_signal_performance(p_market_symbol text default null)
returns table (resolved_directional_signals bigint, correct_directional_signals bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select count(*)::bigint,
         count(*) filter (where outcome = 'win')::bigint
  from public.ai_signals
  where user_id = auth.uid()
    and direction in ('RISE', 'FALL')
    and outcome in ('win', 'loss')
    and (p_market_symbol is null or market_symbol = p_market_symbol);
$$;
revoke all on function public.get_signal_performance(text) from public, anon;
grant execute on function public.get_signal_performance(text) to authenticated;
