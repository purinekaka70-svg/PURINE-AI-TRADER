alter table public.ai_signals
  add column if not exists timeframe_seconds integer,
  add column if not exists strategy_version text;
alter table public.ai_signals
  drop constraint if exists ai_signals_timeframe_seconds_check;
alter table public.ai_signals
  add constraint ai_signals_timeframe_seconds_check
  check (timeframe_seconds is null or timeframe_seconds in (60,300,900,1800,3600));

alter table public.deriv_demo_contracts
  add column if not exists timeframe_seconds integer,
  add column if not exists strategy_version text;
alter table public.deriv_demo_contracts
  drop constraint if exists deriv_demo_contracts_timeframe_seconds_check;
alter table public.deriv_demo_contracts
  add constraint deriv_demo_contracts_timeframe_seconds_check
  check (timeframe_seconds is null or timeframe_seconds in (60,300,900,1800,3600));

create or replace function public.capture_deriv_demo_decision_context()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  select coalesce(new.timeframe_seconds,s.timeframe_seconds),
         coalesce(new.strategy_version,s.strategy_version)
    into new.timeframe_seconds,new.strategy_version
    from public.ai_signals s
   where s.id=new.signal_id and s.user_id=new.user_id;
  return new;
end; $$;
revoke all on function public.capture_deriv_demo_decision_context() from public,anon,authenticated;
drop trigger if exists capture_deriv_demo_decision_context on public.deriv_demo_contracts;
create trigger capture_deriv_demo_decision_context
before insert on public.deriv_demo_contracts
for each row execute function public.capture_deriv_demo_decision_context();

create or replace function public.get_strategy_learning_performance(p_market_symbol text default null)
returns table (
  market_symbol text,
  timeframe_seconds integer,
  strategy_version text,
  resolved_directional_signals bigint,
  correct_directional_signals bigint,
  directional_hit_rate numeric,
  verified_demo_contracts bigint,
  demo_wins bigint,
  demo_losses bigint,
  demo_breakeven bigint,
  realized_demo_profit_loss numeric,
  maximum_realized_drawdown numeric
)
language sql stable security invoker set search_path=pg_catalog,public
as $$
  with signal_stats as (
    select s.market_symbol,s.timeframe_seconds,s.strategy_version,
           count(*) filter (where s.direction in ('RISE','FALL') and s.outcome in ('win','loss'))::bigint as resolved,
           count(*) filter (where s.direction in ('RISE','FALL') and s.outcome='win')::bigint as correct
      from public.ai_signals s
     where s.user_id=auth.uid() and s.data_verified
       and (p_market_symbol is null or s.market_symbol=p_market_symbol)
     group by s.market_symbol,s.timeframe_seconds,s.strategy_version
  ), trade_curve as (
    select t.market_symbol,t.timeframe_seconds,t.strategy_version,t.id,t.closed_at,t.profit_loss,
           sum(t.profit_loss) over(partition by t.market_symbol,t.timeframe_seconds,t.strategy_version order by t.closed_at,t.id) as equity
      from public.deriv_demo_contracts t
     where t.user_id=auth.uid() and t.contract_id is not null and t.profit_loss is not null
       and t.status in ('won','lost','sold','breakeven')
       and (p_market_symbol is null or t.market_symbol=p_market_symbol)
  ), drawdown as (
    select market_symbol,timeframe_seconds,strategy_version,
           max(greatest(0,peak-equity))::numeric as max_dd
      from (select c.*,greatest(0,max(equity) over(partition by market_symbol,timeframe_seconds,strategy_version order by closed_at,id rows between unbounded preceding and current row)) as peak from trade_curve c) d
     group by market_symbol,timeframe_seconds,strategy_version
  ), trade_stats as (
    select t.market_symbol,t.timeframe_seconds,t.strategy_version,
           count(*)::bigint as contracts,
           count(*) filter(where t.profit_loss>0)::bigint as wins,
           count(*) filter(where t.profit_loss<0)::bigint as losses,
           count(*) filter(where t.profit_loss=0)::bigint as breakeven,
           coalesce(sum(t.profit_loss),0)::numeric as pnl
      from public.deriv_demo_contracts t
     where t.user_id=auth.uid() and t.contract_id is not null and t.profit_loss is not null
       and t.status in ('won','lost','sold','breakeven')
       and (p_market_symbol is null or t.market_symbol=p_market_symbol)
     group by t.market_symbol,t.timeframe_seconds,t.strategy_version
  ), keys as (
    select market_symbol,timeframe_seconds,strategy_version from signal_stats
    union
    select market_symbol,timeframe_seconds,strategy_version from trade_stats
  )
  select k.market_symbol,k.timeframe_seconds,k.strategy_version,
         coalesce(s.resolved,0),coalesce(s.correct,0),
         case when coalesce(s.resolved,0)>0 then s.correct::numeric/s.resolved else null end,
         coalesce(t.contracts,0),coalesce(t.wins,0),coalesce(t.losses,0),coalesce(t.breakeven,0),coalesce(t.pnl,0),coalesce(d.max_dd,0)
    from keys k
    left join signal_stats s using(market_symbol,timeframe_seconds,strategy_version)
    left join trade_stats t using(market_symbol,timeframe_seconds,strategy_version)
    left join drawdown d using(market_symbol,timeframe_seconds,strategy_version)
   order by k.market_symbol,k.timeframe_seconds,k.strategy_version;
$$;
revoke all on function public.get_strategy_learning_performance(text) from public,anon;
grant execute on function public.get_strategy_learning_performance(text) to authenticated;
