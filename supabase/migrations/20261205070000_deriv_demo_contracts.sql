create table if not exists public.deriv_demo_risk_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  trading_enabled boolean not null default false,
  emergency_stop boolean not null default true,
  max_stake numeric not null default 2 check (max_stake between 0.35 and 100000),
  daily_loss_limit numeric not null default 20 check (daily_loss_limit between 0.35 and 1000000),
  max_drawdown numeric not null default 50 check (max_drawdown between 0.35 and 1000000),
  max_consecutive_losses integer not null default 3 check (max_consecutive_losses between 1 and 20),
  max_open_contracts integer not null default 1 check (max_open_contracts between 1 and 5),
  max_daily_trades integer not null default 10 check (max_daily_trades between 1 and 100),
  cooldown_seconds integer not null default 300 check (cooldown_seconds between 0 and 86400),
  updated_at timestamptz not null default now()
);
alter table public.deriv_demo_risk_settings enable row level security;
drop policy if exists "Users manage own demo risk settings" on public.deriv_demo_risk_settings;
create policy "Users manage own demo risk settings" on public.deriv_demo_risk_settings
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update on public.deriv_demo_risk_settings to authenticated;

create table if not exists public.deriv_demo_contracts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  signal_id uuid not null references public.ai_signals(id) on delete restrict,
  account_id text not null,
  account_mode text not null default 'demo' check (account_mode = 'demo'),
  market_symbol text not null,
  direction text not null check (direction in ('RISE','FALL')),
  contract_type text not null check ((direction='RISE' and contract_type='CALL') or (direction='FALL' and contract_type='PUT')),
  currency text not null,
  duration_ticks integer not null check (duration_ticks between 1 and 100),
  stake numeric not null check (stake > 0),
  proposal_id text,
  ask_price numeric check (ask_price > 0),
  offered_payout numeric check (offered_payout > 0),
  potential_profit numeric,
  proposal_spot numeric,
  proposal_spot_time bigint,
  contract_id bigint,
  buy_price numeric check (buy_price >= 0),
  exit_price numeric,
  profit_loss numeric,
  status text not null default 'reserved' check (status in ('reserved','purchase_unknown','open','won','lost','sold','rejected')),
  analysis_snapshot jsonb not null,
  proposal_response jsonb,
  buy_response jsonb,
  settlement_response jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  closed_at timestamptz,
  unique (user_id, signal_id),
  unique (account_id, proposal_id)
);
create unique index if not exists deriv_demo_contract_id_unique_idx on public.deriv_demo_contracts(account_id, contract_id) where contract_id is not null;
create index if not exists deriv_demo_contracts_open_idx on public.deriv_demo_contracts(user_id, account_id, created_at) where status in ('reserved','purchase_unknown','open');
create index if not exists deriv_demo_contracts_history_idx on public.deriv_demo_contracts(user_id, created_at desc);
alter table public.deriv_demo_contracts enable row level security;
drop policy if exists "Users read own demo contracts" on public.deriv_demo_contracts;
create policy "Users read own demo contracts" on public.deriv_demo_contracts for select using (auth.uid() = user_id);
grant select on public.deriv_demo_contracts to authenticated;
revoke insert, update, delete on public.deriv_demo_contracts from anon, authenticated;

create or replace function public.reserve_deriv_demo_contract(
  p_user_id uuid, p_signal_id uuid, p_account_id text, p_currency text, p_contract_type text,
  p_duration_ticks integer, p_stake numeric, p_proposal_id text, p_ask_price numeric,
  p_offered_payout numeric, p_spot numeric, p_spot_time bigint, p_analysis_snapshot jsonb, p_proposal_response jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_user uuid := p_user_id; v_settings public.deriv_demo_risk_settings%rowtype; v_signal public.ai_signals%rowtype;
  v_open integer; v_today integer; v_daily_pnl numeric; v_open_exposure numeric; v_loss_streak integer; v_last_loss timestamptz;
  v_drawdown numeric; v_id uuid;
begin
  if v_user is null then raise exception 'sign_in_required' using errcode='42501'; end if;
  if p_stake is null or p_stake <= 0 or p_ask_price is null or p_ask_price <= 0 or p_offered_payout is null or p_offered_payout <= p_stake then raise exception 'unfavorable_proposal' using errcode='22023'; end if;
  insert into public.deriv_demo_risk_settings(user_id) values(v_user) on conflict(user_id) do nothing;
  select * into v_settings from public.deriv_demo_risk_settings where user_id=v_user for update;
  if not v_settings.trading_enabled or v_settings.emergency_stop then raise exception 'demo_trading_stopped' using errcode='55000'; end if;
  if p_stake > v_settings.max_stake then raise exception 'demo_stake_exceeds_limit' using errcode='22023'; end if;
  if p_duration_ticks < 1 or p_duration_ticks > 100 then raise exception 'invalid_duration' using errcode='22023'; end if;
  if not exists(select 1 from public.broker_connections b where b.user_id=v_user and b.broker='deriv' and b.account_id=p_account_id and b.connection_status='connected' and lower(coalesce(b.account_type,'')) in ('demo','virtual')) then raise exception 'account_not_verified_demo' using errcode='42501'; end if;
  select * into v_signal from public.ai_signals where id=p_signal_id and user_id=v_user;
  if not found then raise exception 'signal_not_found' using errcode='P0002'; end if;
  if not v_signal.data_verified or v_signal.direction not in ('RISE','FALL') or v_signal.risk_level in ('high','unassessed') or v_signal.entry_price is null or v_signal.entry_observation_seq is null then raise exception 'signal_not_tradeable' using errcode='22023'; end if;
  if v_signal.outcome is not null then raise exception 'signal_already_resolved' using errcode='22023'; end if;
  if v_signal.evaluated_at < now() - interval '45 seconds' then raise exception 'signal_stale' using errcode='22023'; end if;
  if p_contract_type <> (case when v_signal.direction='RISE' then 'CALL' else 'PUT' end) then raise exception 'contract_direction_mismatch' using errcode='22023'; end if;
  if exists(select 1 from public.deriv_demo_contracts where user_id=v_user and signal_id=p_signal_id) then raise exception 'signal_already_executed' using errcode='23505'; end if;
  select count(*) into v_open from public.deriv_demo_contracts where user_id=v_user and account_id=p_account_id and status in ('reserved','purchase_unknown','open');
  if v_open >= v_settings.max_open_contracts then raise exception 'demo_max_open_reached' using errcode='55000'; end if;
  select count(*) into v_today from public.deriv_demo_contracts where user_id=v_user and account_id=p_account_id and created_at >= date_trunc('day',now()) and status <> 'rejected';
  if v_today >= v_settings.max_daily_trades then raise exception 'demo_daily_trade_limit' using errcode='55000'; end if;
  select coalesce(sum(profit_loss),0) into v_daily_pnl from public.deriv_demo_contracts where user_id=v_user and account_id=p_account_id and closed_at >= date_trunc('day',now()) and profit_loss is not null;
  select coalesce(sum(stake),0) into v_open_exposure from public.deriv_demo_contracts where user_id=v_user and account_id=p_account_id and status in ('reserved','purchase_unknown','open');
  if v_daily_pnl <= -v_settings.daily_loss_limit or v_daily_pnl-v_open_exposure-p_stake < -v_settings.daily_loss_limit then raise exception 'demo_daily_loss_limit' using errcode='55000'; end if;
  select count(*) into v_loss_streak from public.deriv_demo_contracts t where t.user_id=v_user and t.account_id=p_account_id and t.profit_loss < 0 and t.closed_at > coalesce((select max(w.closed_at) from public.deriv_demo_contracts w where w.user_id=v_user and w.account_id=p_account_id and w.profit_loss >= 0), '-infinity'::timestamptz);
  if v_loss_streak >= v_settings.max_consecutive_losses then raise exception 'demo_consecutive_loss_limit' using errcode='55000'; end if;
  select max(closed_at) into v_last_loss from public.deriv_demo_contracts where user_id=v_user and account_id=p_account_id and profit_loss < 0;
  if v_last_loss is not null and v_last_loss > now()-make_interval(secs=>v_settings.cooldown_seconds) then raise exception 'demo_loss_cooldown' using errcode='55000'; end if;
  with curve as (select closed_at,id,sum(profit_loss) over(order by closed_at,id) as equity from public.deriv_demo_contracts where user_id=v_user and account_id=p_account_id and profit_loss is not null), peaks as (select equity,greatest(0,max(equity) over(order by closed_at,id rows between unbounded preceding and current row)) as peak from curve)
  select coalesce(max(peak-equity),0) into v_drawdown from peaks;
  if v_drawdown+v_open_exposure+p_stake > v_settings.max_drawdown then raise exception 'demo_max_drawdown' using errcode='55000'; end if;
  insert into public.deriv_demo_contracts(user_id,signal_id,account_id,market_symbol,direction,contract_type,currency,duration_ticks,stake,proposal_id,ask_price,offered_payout,potential_profit,proposal_spot,proposal_spot_time,analysis_snapshot,proposal_response)
  values(v_user,p_signal_id,p_account_id,v_signal.market_symbol,v_signal.direction,p_contract_type,p_currency,p_duration_ticks,p_stake,p_proposal_id,p_ask_price,p_offered_payout,p_offered_payout-p_stake,p_spot,p_spot_time,coalesce(p_analysis_snapshot,'{}'::jsonb),coalesce(p_proposal_response,'{}'::jsonb)) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.reserve_deriv_demo_contract(uuid,uuid,text,text,text,text,integer,numeric,text,numeric,numeric,numeric,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.reserve_deriv_demo_contract(uuid,uuid,text,text,text,text,integer,numeric,text,numeric,numeric,numeric,bigint,jsonb,jsonb) to service_role;

create or replace function public.finish_deriv_demo_purchase(p_trade_id uuid,p_contract_id bigint,p_buy_price numeric,p_payout numeric,p_buy_response jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  update public.deriv_demo_contracts set contract_id=p_contract_id,buy_price=p_buy_price,stake=p_buy_price,offered_payout=coalesce(p_payout,offered_payout),potential_profit=coalesce(p_payout,offered_payout)-p_buy_price,status='open',opened_at=now(),buy_response=coalesce(p_buy_response,'{}'::jsonb)
  where id=p_trade_id and status='reserved' and p_contract_id is not null and p_buy_price>=0;
  return found;
end; $$;
revoke all on function public.finish_deriv_demo_purchase(uuid,bigint,numeric,numeric,jsonb) from public,anon;
grant execute on function public.finish_deriv_demo_purchase(uuid,bigint,numeric,numeric,jsonb) to service_role;

create or replace function public.mark_deriv_demo_purchase_state(p_trade_id uuid,p_status text,p_error_code text,p_response jsonb default '{}'::jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  if p_status not in ('purchase_unknown','rejected') then raise exception 'invalid_trade_state' using errcode='22023'; end if;
  update public.deriv_demo_contracts set status=p_status,error_code=left(p_error_code,100),buy_response=coalesce(p_response,'{}'::jsonb)
  where id=p_trade_id and status='reserved';
  return found;
end; $$;
revoke all on function public.mark_deriv_demo_purchase_state(uuid,text,text,jsonb) from public,anon;
grant execute on function public.mark_deriv_demo_purchase_state(uuid,text,text,jsonb) to service_role;

create or replace function public.settle_deriv_demo_contract(p_trade_id uuid,p_status text,p_exit_price numeric,p_profit_loss numeric,p_response jsonb default '{}'::jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  if p_status not in ('won','lost','sold') or p_profit_loss is null then raise exception 'invalid_settlement' using errcode='22023'; end if;
  update public.deriv_demo_contracts set status=p_status,exit_price=p_exit_price,profit_loss=p_profit_loss,closed_at=now(),settlement_response=coalesce(p_response,'{}'::jsonb)
  where id=p_trade_id and status='open' and contract_id is not null;
  return found;
end; $$;
revoke all on function public.settle_deriv_demo_contract(uuid,text,numeric,numeric,jsonb) from public,anon;
grant execute on function public.settle_deriv_demo_contract(uuid,text,numeric,numeric,jsonb) to service_role;
