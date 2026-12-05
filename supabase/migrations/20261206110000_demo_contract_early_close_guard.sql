alter table public.deriv_demo_contracts
  add column if not exists close_attempted_at timestamptz;

create or replace function public.begin_deriv_demo_close(p_trade_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  update public.deriv_demo_contracts
     set close_attempted_at=now()
   where id=p_trade_id and user_id=p_user_id and status='open' and contract_id is not null
     and (close_attempted_at is null or close_attempted_at < now()-interval '30 seconds');
  return found;
end; $$;

revoke all on function public.begin_deriv_demo_close(uuid,uuid) from public,anon,authenticated;
grant execute on function public.begin_deriv_demo_close(uuid,uuid) to service_role;
