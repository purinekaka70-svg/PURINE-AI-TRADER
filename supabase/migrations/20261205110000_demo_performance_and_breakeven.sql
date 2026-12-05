alter table public.deriv_demo_contracts
  drop constraint if exists deriv_demo_contracts_status_check;
alter table public.deriv_demo_contracts
  add constraint deriv_demo_contracts_status_check
  check (status in ('reserved','proposal_ready','purchase_unknown','open','won','lost','sold','breakeven','rejected'));

create or replace function public.settle_deriv_demo_contract(
  p_trade_id uuid, p_status text, p_exit_price numeric, p_profit_loss numeric, p_response jsonb default '{}'::jsonb
) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp
as $$
begin
  if p_status not in ('won','lost','sold','breakeven') or p_profit_loss is null then
    raise exception 'invalid_settlement' using errcode='22023';
  end if;
  update public.deriv_demo_contracts
     set status=p_status, exit_price=p_exit_price, profit_loss=p_profit_loss, closed_at=now(), settlement_response=coalesce(p_response,'{}'::jsonb)
   where id=p_trade_id and status='open' and contract_id is not null;
  return found;
end;
$$;
revoke all on function public.settle_deriv_demo_contract(uuid,text,numeric,numeric,jsonb) from public, anon, authenticated;
grant execute on function public.settle_deriv_demo_contract(uuid,text,numeric,numeric,jsonb) to service_role;

create or replace function public.get_deriv_demo_performance()
returns table (
  account_id text,
  currency text,
  open_contracts bigint,
  unresolved_purchases bigint,
  completed_contracts bigint,
  winning_contracts bigint,
  losing_contracts bigint,
  breakeven_contracts bigint,
  actual_stake_total numeric,
  realized_payout_total numeric,
  realized_profit_loss numeric
)
language sql stable security invoker set search_path = pg_catalog, public
as $$
  select
    t.account_id,
    t.currency,
    count(*) filter (where t.status='open' and t.contract_id is not null)::bigint,
    count(*) filter (where t.status='purchase_unknown')::bigint,
    count(*) filter (where t.status in ('won','lost','sold','breakeven') and t.profit_loss is not null)::bigint,
    count(*) filter (where t.profit_loss > 0 and t.status in ('won','lost','sold','breakeven'))::bigint,
    count(*) filter (where t.profit_loss < 0 and t.status in ('won','lost','sold','breakeven'))::bigint,
    count(*) filter (where t.profit_loss = 0 and t.status in ('won','lost','sold','breakeven'))::bigint,
    coalesce(sum(t.buy_price) filter (where t.contract_id is not null),0),
    coalesce(sum(greatest(0,t.buy_price+t.profit_loss)) filter (where t.status in ('won','lost','sold','breakeven') and t.profit_loss is not null),0),
    coalesce(sum(t.profit_loss) filter (where t.status in ('won','lost','sold','breakeven') and t.profit_loss is not null),0)
  from public.deriv_demo_contracts t
  where t.user_id=auth.uid()
  group by t.account_id,t.currency;
$$;
revoke all on function public.get_deriv_demo_performance() from public, anon;
grant execute on function public.get_deriv_demo_performance() to authenticated;
