create or replace function public.begin_deriv_demo_purchase_guarded(p_trade_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path=pg_catalog,public,pg_temp
as $$
declare
  v_settings public.deriv_demo_risk_settings%rowtype;
begin
  select * into v_settings
    from public.deriv_demo_risk_settings
   where user_id=p_user_id
   for update;
  if not found or not v_settings.trading_enabled or v_settings.emergency_stop then
    return false;
  end if;

  update public.deriv_demo_contracts
     set status='purchase_unknown',purchase_attempted_at=now(),error_code=null
   where id=p_trade_id and user_id=p_user_id and status='proposal_ready'
     and proposal_expires_at > now() and contract_id is null;
  return found;
end;
$$;
revoke all on function public.begin_deriv_demo_purchase_guarded(uuid,uuid) from public,anon,authenticated;
grant execute on function public.begin_deriv_demo_purchase_guarded(uuid,uuid) to service_role;
