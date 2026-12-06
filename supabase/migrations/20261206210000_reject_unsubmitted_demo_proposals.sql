create or replace function public.reject_deriv_demo_proposal(
  p_trade_id uuid,
  p_user_id uuid,
  p_error_code text,
  p_response jsonb default '{}'::jsonb
) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.deriv_demo_contracts
     set status = 'rejected',
         error_code = left(p_error_code, 100),
         buy_response = coalesce(p_response, '{}'::jsonb)
   where id = p_trade_id
     and user_id = p_user_id
     and status = 'proposal_ready'
     and contract_id is null;
  return found;
end;
$$;

revoke all on function public.reject_deriv_demo_proposal(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.reject_deriv_demo_proposal(uuid, uuid, text, jsonb) to service_role;
