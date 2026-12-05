alter table public.deriv_demo_contracts
  add column if not exists purchase_attempted_at timestamptz;

update public.deriv_demo_contracts
   set purchase_attempted_at = created_at
 where purchase_attempted_at is null;

alter table public.deriv_demo_contracts
  alter column purchase_attempted_at set default now(),
  alter column purchase_attempted_at set not null;

create or replace function public.finish_deriv_demo_purchase(p_trade_id uuid,p_contract_id bigint,p_buy_price numeric,p_payout numeric,p_buy_response jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  update public.deriv_demo_contracts
     set contract_id=p_contract_id,buy_price=p_buy_price,stake=p_buy_price,
         offered_payout=coalesce(p_payout,offered_payout),
         potential_profit=coalesce(p_payout,offered_payout)-p_buy_price,
         status='open',opened_at=coalesce(opened_at,now()),buy_response=coalesce(p_buy_response,'{}'::jsonb)
   where id=p_trade_id and status in ('reserved','purchase_unknown')
     and p_contract_id is not null and p_buy_price>0;
  return found;
end; $$;

revoke all on function public.finish_deriv_demo_purchase(uuid,bigint,numeric,numeric,jsonb) from public,anon,authenticated;
grant execute on function public.finish_deriv_demo_purchase(uuid,bigint,numeric,numeric,jsonb) to service_role;
