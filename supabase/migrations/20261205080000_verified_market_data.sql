-- All persisted market inputs and analysis outcomes must originate from the
-- server after a successful Deriv public API response. Browser-supplied prices
-- and candles are not an evidence source.
revoke insert, update, delete on public.market_snapshots from anon, authenticated;
revoke insert, update, delete on public.market_candles from anon, authenticated;
revoke insert, update, delete on public.ai_signals from anon, authenticated;
revoke insert, update, delete on public.risk_events from anon, authenticated;

grant select on public.market_snapshots, public.market_candles, public.ai_signals, public.risk_events to authenticated;

alter table public.ai_signals add column if not exists data_verified boolean not null default false;
alter table public.market_candles add column if not exists data_verified boolean not null default false;

create or replace function public.get_signal_performance(p_market_symbol text default null)
returns table (resolved_directional_signals bigint, correct_directional_signals bigint)
language sql stable security invoker set search_path = public
as $$
  select count(*)::bigint,
         count(*) filter (where outcome = 'win')::bigint
    from public.ai_signals
   where user_id = auth.uid()
     and data_verified
     and direction in ('RISE', 'FALL')
     and outcome in ('win', 'loss')
     and (p_market_symbol is null or market_symbol = p_market_symbol);
$$;
revoke all on function public.get_signal_performance(text) from public, anon;
grant execute on function public.get_signal_performance(text) to authenticated;

create index if not exists market_snapshots_verified_history_idx
  on public.market_snapshots(user_id, market_symbol, observed_at desc)
  where source = 'deriv_server_verified';

create index if not exists market_candles_history_verified_idx
  on public.market_candles(user_id, market_symbol, timeframe_seconds, candle_epoch desc);
