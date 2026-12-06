-- Deriv's Rise/Fall proposal contract types are opposite the generic Call/Put naming:
-- Rise = PUT, Fall = CALL. Preserve existing trade records, while enforcing the
-- corrected mapping for every new reservation.
do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.deriv_demo_contracts'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%contract_type%'
      and pg_get_constraintdef(oid) ilike '%direction%'
  loop
    execute format('alter table public.deriv_demo_contracts drop constraint %I', v_constraint.conname);
  end loop;
end;
$$;

alter table public.deriv_demo_contracts
  drop constraint if exists deriv_demo_contracts_contract_type_values_check;

alter table public.deriv_demo_contracts
  add constraint deriv_demo_contracts_contract_type_values_check
  check (contract_type in ('CALL', 'PUT'));

create or replace function public.deriv_rise_fall_contract_type(p_direction text)
returns text
language sql immutable strict
set search_path = pg_catalog
as $$
  select case p_direction when 'RISE' then 'PUT' when 'FALL' then 'CALL' else null end
$$;
revoke all on function public.deriv_rise_fall_contract_type(text) from public, anon, authenticated;
grant execute on function public.deriv_rise_fall_contract_type(text) to service_role;

create or replace function public.reserve_deriv_demo_contract_timed(
  p_user_id uuid, p_signal_id uuid, p_account_id text, p_currency text, p_contract_type text,
  p_duration_value integer, p_duration_unit text, p_stake numeric, p_proposal_id text, p_ask_price numeric,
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
  if p_duration_value is null or p_duration_value < 1 or p_duration_unit is null or p_duration_unit not in ('s','m') or p_duration_value > (case when p_duration_unit='s' then 59 else 60 end) then raise exception 'invalid_duration' using errcode='22023'; end if;
  if not exists(select 1 from public.broker_connections b where b.user_id=v_user and b.broker='deriv' and b.account_id=p_account_id and b.connection_status='connected' and lower(coalesce(b.account_type,'')) in ('demo','virtual')) then raise exception 'account_not_verified_demo' using errcode='42501'; end if;
  select * into v_signal from public.ai_signals where id=p_signal_id and user_id=v_user;
  if not found then raise exception 'signal_not_found' using errcode='P0002'; end if;
  if not v_signal.data_verified or v_signal.direction not in ('RISE','FALL') or v_signal.risk_level in ('high','unassessed') or v_signal.entry_price is null or v_signal.entry_observation_seq is null then raise exception 'signal_not_tradeable' using errcode='22023'; end if;
  if v_signal.outcome is not null then raise exception 'signal_already_resolved' using errcode='22023'; end if;
  if v_signal.evaluated_at < now() - interval '45 seconds' then raise exception 'signal_stale' using errcode='22023'; end if;
  if p_contract_type is distinct from public.deriv_rise_fall_contract_type(v_signal.direction) then raise exception 'contract_direction_mismatch' using errcode='22023'; end if;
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
  insert into public.deriv_demo_contracts(user_id,signal_id,account_id,market_symbol,direction,contract_type,currency,duration_ticks,duration_value,duration_unit,stake,proposal_id,ask_price,offered_payout,potential_profit,proposal_spot,proposal_spot_time,analysis_snapshot,proposal_response)
  values(v_user,p_signal_id,p_account_id,v_signal.market_symbol,v_signal.direction,p_contract_type,p_currency,null,p_duration_value,p_duration_unit,p_stake,p_proposal_id,p_ask_price,p_offered_payout,p_offered_payout-p_stake,p_spot,p_spot_time,coalesce(p_analysis_snapshot,'{}'::jsonb),coalesce(p_proposal_response,'{}'::jsonb)) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.reserve_deriv_demo_contract_timed(uuid,uuid,text,text,text,integer,text,numeric,text,numeric,numeric,numeric,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.reserve_deriv_demo_contract_timed(uuid,uuid,text,text,text,integer,text,numeric,text,numeric,numeric,numeric,bigint,jsonb,jsonb) to service_role;
