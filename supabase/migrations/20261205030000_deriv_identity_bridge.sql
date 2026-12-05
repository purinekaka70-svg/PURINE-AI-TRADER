alter table public.user_profiles
  add column if not exists auth_provider text not null default 'email';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'user_profiles_auth_provider_check') then
    alter table public.user_profiles add constraint user_profiles_auth_provider_check check (auth_provider in ('email','deriv'));
  end if;
end $$;
revoke all on public.user_profiles from anon, authenticated;
grant select on public.user_profiles to authenticated;
grant update (display_name, updated_at) on public.user_profiles to authenticated;
grant all on public.user_profiles to service_role;

create table if not exists public.external_identities (
  provider text not null,
  provider_subject text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (provider, provider_subject)
);
create index if not exists external_identities_user_idx on public.external_identities(user_id);
alter table public.external_identities enable row level security;
drop policy if exists "Users read own external identities" on public.external_identities;
create policy "Users read own external identities" on public.external_identities for select using (auth.uid() = user_id);
revoke all on public.external_identities from anon, authenticated;
grant select on public.external_identities to authenticated;
grant all on public.external_identities to service_role;

create table if not exists public.broker_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  broker text not null,
  account_id text not null,
  account_type text,
  currency text,
  account_name text,
  connection_status text not null default 'connected' check (connection_status in ('connected','disconnected','expired','error')),
  last_verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (broker, account_id)
);
create index if not exists broker_connections_user_idx on public.broker_connections(user_id, broker);
alter table public.broker_connections enable row level security;
drop policy if exists "Users read own broker connections" on public.broker_connections;
create policy "Users read own broker connections" on public.broker_connections for select using (auth.uid() = user_id);
revoke all on public.broker_connections from anon, authenticated;
grant select on public.broker_connections to authenticated;
grant all on public.broker_connections to service_role;

create table if not exists public.user_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free','premium')),
  status text not null default 'active' check (status in ('active','past_due','cancelled','expired')),
  billing_customer_ref text,
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.user_subscriptions enable row level security;
drop policy if exists "Users read own subscription" on public.user_subscriptions;
create policy "Users read own subscription" on public.user_subscriptions for select using (auth.uid() = user_id);
revoke all on public.user_subscriptions from anon, authenticated;
grant select on public.user_subscriptions to authenticated;
grant all on public.user_subscriptions to service_role;
insert into public.user_subscriptions(user_id)
select id from auth.users on conflict (user_id) do nothing;

create or replace function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.user_profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  insert into public.user_subscriptions (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;
revoke all on function public.handle_new_user_profile() from public, anon, authenticated;

create or replace function public.resolve_deriv_identity(
  p_provider_subjects text[],
  p_preferred_user_id uuid default null,
  p_candidate_user_id uuid default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subject text;
  v_user_count integer;
  v_user_id uuid;
begin
  if coalesce(cardinality(p_provider_subjects), 0) < 1 or cardinality(p_provider_subjects) > 100 then
    raise exception 'invalid_identity_subjects' using errcode = '22023';
  end if;
  for v_subject in select distinct subject from unnest(p_provider_subjects) as subjects(subject) order by subject loop
    if length(v_subject) < 2 or length(v_subject) > 64 then raise exception 'invalid_identity_subject' using errcode = '22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended('purine:deriv:' || v_subject, 0));
  end loop;
  select count(distinct user_id), min(user_id::text)::uuid
    into v_user_count, v_user_id
    from public.external_identities
   where provider = 'deriv' and provider_subject = any(p_provider_subjects);
  if v_user_count > 1 then raise exception 'deriv_identity_conflict' using errcode = '23505'; end if;
  if v_user_id is not null and p_preferred_user_id is not null and v_user_id <> p_preferred_user_id then
    raise exception 'deriv_identity_owned_by_another_user' using errcode = '23505';
  end if;
  v_user_id := coalesce(v_user_id, p_preferred_user_id, p_candidate_user_id);
  if v_user_id is null then raise exception 'missing_internal_user' using errcode = '22023'; end if;
  insert into public.external_identities(provider, provider_subject, user_id)
  select 'deriv', subject, v_user_id from unnest(p_provider_subjects) as subjects(subject)
  on conflict (provider, provider_subject) do nothing;
  if exists (select 1 from public.external_identities where provider = 'deriv' and provider_subject = any(p_provider_subjects) and user_id <> v_user_id) then
    raise exception 'deriv_identity_conflict' using errcode = '23505';
  end if;
  return v_user_id;
end;
$$;
revoke all on function public.resolve_deriv_identity(text[], uuid, uuid) from public, anon, authenticated;
grant execute on function public.resolve_deriv_identity(text[], uuid, uuid) to service_role;
