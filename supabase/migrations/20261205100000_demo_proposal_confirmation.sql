alter table public.deriv_demo_contracts
  add column if not exists proposal_expires_at timestamptz;

alter table public.deriv_demo_contracts drop constraint if exists deriv_demo_contracts_status_check;
alter table public.deriv_demo_contracts add constraint deriv_demo_contracts_status_check
  check (status in ('reserved','proposal_ready','purchase_unknown','open','won','lost','sold','rejected'));

do $$
declare
  v_definition text;
begin
  select pg_get_functiondef('public.reserve_deriv_demo_contract(uuid,uuid,text,text,text,integer,numeric,text,numeric,numeric,numeric,bigint,jsonb,jsonb)'::regprocedure)
    into v_definition;
  v_definition := replace(v_definition, $old$status in ('reserved','purchase_unknown','open')$old$, $new$status in ('reserved','proposal_ready','purchase_unknown','open')$new$);
  execute v_definition;
end $$;

drop index if exists public.deriv_demo_contracts_open_idx;
create index deriv_demo_contracts_open_idx on public.deriv_demo_contracts(user_id,account_id,created_at)
  where status in ('reserved','proposal_ready','purchase_unknown','open');

create or replace function public.mark_deriv_demo_proposal_ready(p_trade_id uuid, p_expires_at timestamptz)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  update public.deriv_demo_contracts
     set status='proposal_ready',proposal_expires_at=p_expires_at
   where id=p_trade_id and status='reserved' and p_expires_at > now()
     and p_expires_at <= now()+interval '90 seconds';
  return found;
end; $$;
revoke all on function public.mark_deriv_demo_proposal_ready(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.mark_deriv_demo_proposal_ready(uuid,timestamptz) to service_role;

create or replace function public.begin_deriv_demo_purchase(p_trade_id uuid, p_user_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  update public.deriv_demo_contracts
     set status='purchase_unknown',purchase_attempted_at=now(),error_code=null
   where id=p_trade_id and user_id=p_user_id and status='proposal_ready'
     and proposal_expires_at > now() and contract_id is null;
  return found;
end; $$;
revoke all on function public.begin_deriv_demo_purchase(uuid,uuid) from public,anon,authenticated;
grant execute on function public.begin_deriv_demo_purchase(uuid,uuid) to service_role;

create or replace function public.mark_deriv_demo_purchase_state(p_trade_id uuid,p_status text,p_error_code text,p_response jsonb default '{}'::jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  if p_status not in ('purchase_unknown','rejected') then raise exception 'invalid_trade_state' using errcode='22023'; end if;
  update public.deriv_demo_contracts set status=p_status,error_code=left(p_error_code,100),buy_response=coalesce(p_response,'{}'::jsonb)
  where id=p_trade_id and status in ('reserved','purchase_unknown');
  return found;
end; $$;
revoke all on function public.mark_deriv_demo_purchase_state(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.mark_deriv_demo_purchase_state(uuid,text,text,jsonb) to service_role;

create index if not exists deriv_demo_proposal_expiry_idx
  on public.deriv_demo_contracts(proposal_expires_at) where status='proposal_ready';

create or replace function public.expire_deriv_demo_proposals_before_reserve()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  update public.deriv_demo_contracts set status='rejected',error_code='proposal_expired'
   where user_id=new.user_id and account_id=new.account_id and status='proposal_ready'
     and proposal_expires_at <= now();
  return new;
end; $$;
revoke all on function public.expire_deriv_demo_proposals_before_reserve() from public,anon,authenticated;
drop trigger if exists expire_deriv_demo_proposals_before_reserve on public.deriv_demo_contracts;
create trigger expire_deriv_demo_proposals_before_reserve
before insert on public.deriv_demo_contracts
for each row execute function public.expire_deriv_demo_proposals_before_reserve();
