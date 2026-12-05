create table if not exists public.paper_risk_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  paper_balance numeric not null default 10000 check (paper_balance between 100 and 100000000),
  max_stake numeric not null default 10 check (max_stake between 0.01 and 1000000),
  daily_loss_limit numeric not null default 100 check (daily_loss_limit between 0.01 and 10000000),
  max_drawdown numeric not null default 500 check (max_drawdown between 0.01 and 10000000),
  max_consecutive_losses integer not null default 3 check (max_consecutive_losses between 1 and 20),
  max_open_trades integer not null default 1 check (max_open_trades between 1 and 5),
  cooldown_seconds integer not null default 60 check (cooldown_seconds between 0 and 86400),
  emergency_stop boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.paper_risk_settings enable row level security;
drop policy if exists "Users manage own paper risk settings" on public.paper_risk_settings;
create policy "Users manage own paper risk settings" on public.paper_risk_settings
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update on public.paper_risk_settings to authenticated;

create table if not exists public.paper_trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  signal_id uuid not null references public.ai_signals(id) on delete restrict,
  market_symbol text not null,
  direction text not null check (direction in ('RISE','FALL')),
  status text not null default 'open' check (status in ('open','win','loss','neutral')),
  stake numeric not null check (stake > 0),
  entry_price numeric not null check (entry_price > 0),
  entry_observation_seq bigint not null,
  outcome_target_ticks smallint not null check (outcome_target_ticks between 1 and 100),
  exit_price numeric check (exit_price > 0),
  pnl numeric,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (user_id, signal_id),
  check ((status = 'open' and exit_price is null and pnl is null and closed_at is null) or (status <> 'open' and exit_price is not null and pnl is not null and closed_at is not null))
);
create index if not exists paper_trades_user_open_idx on public.paper_trades(user_id, market_symbol, opened_at) where status = 'open';
create index if not exists paper_trades_user_closed_idx on public.paper_trades(user_id, closed_at desc) where status <> 'open';
alter table public.paper_trades enable row level security;
drop policy if exists "Users read own paper trades" on public.paper_trades;
create policy "Users read own paper trades" on public.paper_trades for select using (auth.uid() = user_id);
grant select on public.paper_trades to authenticated;
revoke insert, update, delete on public.paper_trades from anon, authenticated;

create or replace function public.open_paper_trade(p_signal_id uuid, p_stake numeric)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_settings public.paper_risk_settings%rowtype;
  v_signal public.ai_signals%rowtype;
  v_entry public.market_snapshots%rowtype;
  v_open_count integer;
  v_daily_net numeric;
  v_trailing_losses integer;
  v_drawdown numeric;
  v_open_exposure numeric;
  v_last_closed timestamptz;
  v_trade_id uuid;
begin
  if v_user is null then raise exception 'sign_in_required' using errcode = '42501'; end if;
  if p_stake is null or p_stake <= 0 then raise exception 'invalid_stake' using errcode = '22023'; end if;
  insert into public.paper_risk_settings(user_id) values(v_user) on conflict(user_id) do nothing;
  select * into v_settings from public.paper_risk_settings where user_id = v_user for update;
  if v_settings.emergency_stop then raise exception 'paper_emergency_stop' using errcode = '55000'; end if;
  if p_stake > v_settings.max_stake then raise exception 'stake_exceeds_limit' using errcode = '22023'; end if;
  select * into v_signal from public.ai_signals where id = p_signal_id and user_id = v_user;
  if not found then raise exception 'signal_not_found' using errcode = 'P0002'; end if;
  if v_signal.direction not in ('RISE','FALL') then raise exception 'wait_signal_cannot_open' using errcode = '22023'; end if;
  if v_signal.outcome is not null then raise exception 'signal_already_resolved' using errcode = '22023'; end if;
  if not v_signal.data_verified or v_signal.risk_level in ('high','unassessed') or v_signal.entry_observation_seq is null or v_signal.entry_price is null then raise exception 'signal_not_tradeable' using errcode = '22023'; end if;
  if v_signal.evaluated_at < now() - interval '120 seconds' then raise exception 'signal_stale' using errcode = '22023'; end if;
  select * into v_entry from public.market_snapshots where user_id=v_user and market_symbol=v_signal.market_symbol and source='deriv_server_verified' order by observation_seq desc limit 1;
  if not found or v_entry.observed_at < now() - interval '30 seconds' then raise exception 'market_data_stale' using errcode = '22023'; end if;
  if exists(select 1 from public.paper_trades where user_id=v_user and signal_id=p_signal_id) then raise exception 'signal_already_used' using errcode = '23505'; end if;
  select count(*) into v_open_count from public.paper_trades where user_id=v_user and status='open';
  if v_open_count >= v_settings.max_open_trades then raise exception 'maximum_open_trades_reached' using errcode = '55000'; end if;
  select coalesce(sum(pnl),0) into v_daily_net from public.paper_trades where user_id=v_user and status <> 'open' and closed_at >= date_trunc('day', now());
  select coalesce(sum(stake),0) into v_open_exposure from public.paper_trades where user_id=v_user and status='open';
  if v_daily_net <= -v_settings.daily_loss_limit or v_daily_net-v_open_exposure-p_stake < -v_settings.daily_loss_limit then raise exception 'daily_loss_limit_reached' using errcode = '55000'; end if;
  select count(*) into v_trailing_losses from public.paper_trades t
  where t.user_id=v_user and t.status='loss' and t.closed_at > coalesce(
    (select max(w.closed_at) from public.paper_trades w where w.user_id=v_user and w.status in ('win','neutral')),
    '-infinity'::timestamptz
  );
  if v_trailing_losses >= v_settings.max_consecutive_losses then raise exception 'consecutive_loss_limit_reached' using errcode = '55000'; end if;
  select closed_at into v_last_closed from public.paper_trades where user_id=v_user and status <> 'open' order by closed_at desc limit 1;
  if v_last_closed is not null and v_last_closed > now() - make_interval(secs => v_settings.cooldown_seconds) then raise exception 'cooldown_active' using errcode = '55000'; end if;
  with curve as (
    select closed_at, id, v_settings.paper_balance + sum(pnl) over(order by closed_at, id) as balance
    from public.paper_trades where user_id=v_user and status <> 'open'
  ), peaks as (select balance, greatest(v_settings.paper_balance, max(balance) over(order by closed_at, id rows between unbounded preceding and current row)) as peak from curve)
  select coalesce(max(peak-balance),0) into v_drawdown from peaks;
  if v_drawdown+v_open_exposure+p_stake > v_settings.max_drawdown then raise exception 'maximum_drawdown_reached' using errcode = '55000'; end if;
  insert into public.paper_trades(user_id,signal_id,market_symbol,direction,stake,entry_price,entry_observation_seq,outcome_target_ticks,opened_at)
  values(v_user,p_signal_id,v_signal.market_symbol,v_signal.direction,p_stake,v_entry.price,v_entry.observation_seq,v_signal.outcome_target_ticks,now())
  returning id into v_trade_id;
  return v_trade_id;
end;
$$;
revoke all on function public.open_paper_trade(uuid,numeric) from public, anon;
grant execute on function public.open_paper_trade(uuid,numeric) to authenticated;

create or replace function public.settle_paper_trades_from_tick()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare v_trade public.paper_trades%rowtype; v_exit numeric;
begin
  if new.source <> 'deriv_server_verified' then return new; end if;
  for v_trade in select * from public.paper_trades where user_id=new.user_id and market_symbol=new.market_symbol and status='open' and entry_observation_seq < new.observation_seq loop
    select price into v_exit from public.market_snapshots where user_id=v_trade.user_id and market_symbol=v_trade.market_symbol and observation_seq > v_trade.entry_observation_seq order by observation_seq offset (v_trade.outcome_target_ticks - 1) limit 1;
    if v_exit is not null then
      update public.paper_trades set exit_price=v_exit,
        status=case when v_exit=entry_price then 'neutral' when (direction='RISE' and v_exit>entry_price) or (direction='FALL' and v_exit<entry_price) then 'win' else 'loss' end,
        pnl=case when v_exit=entry_price then 0 when (direction='RISE' and v_exit>entry_price) or (direction='FALL' and v_exit<entry_price) then stake else -stake end,
        closed_at=now()
      where id=v_trade.id and status='open';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.settle_paper_trades_from_tick() from public, anon, authenticated;
drop trigger if exists settle_paper_trades_after_tick on public.market_snapshots;
create trigger settle_paper_trades_after_tick after insert on public.market_snapshots
for each row execute function public.settle_paper_trades_from_tick();
