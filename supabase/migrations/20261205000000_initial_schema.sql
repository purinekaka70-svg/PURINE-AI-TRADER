-- Run in the SQL editor of a NEW Supabase project created for this application.
-- All user data is scoped by auth.uid(); market snapshots/signals are user owned too.
create extension if not exists pgcrypto;

create table if not exists public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  auth_provider text not null default 'email' check (auth_provider in ('email','deriv')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.external_identities (
  provider text not null,
  provider_subject text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (provider, provider_subject)
);
create index if not exists external_identities_user_idx on public.external_identities(user_id);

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

create table if not exists public.user_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free','premium')),
  status text not null default 'active' check (status in ('active','past_due','cancelled','expired')),
  billing_customer_ref text,
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);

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
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.handle_new_user_profile();

create table if not exists public.market_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  market_symbol text not null check (length(market_symbol) between 1 and 64),
  observation_seq bigint generated by default as identity,
  observed_at timestamptz not null,
  price numeric not null check (price > 0),
  source text not null default 'deriv_public',
  created_at timestamptz not null default now()
);
create index if not exists market_snapshots_user_market_time_idx on public.market_snapshots(user_id, market_symbol, observed_at desc);
create unique index if not exists market_snapshots_observation_seq_idx on public.market_snapshots(observation_seq);

create table if not exists public.ai_signals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  market_symbol text not null,
  market_name text not null,
  direction text not null check (direction in ('RISE','FALL','WAIT')),
  evaluated_at timestamptz not null default now(),
  evaluated_epoch bigint not null,
  entry_price numeric not null check (entry_price > 0),
  outcome_target_ticks smallint not null default 10 check (outcome_target_ticks between 1 and 100),
  evidence_score smallint not null default 0 check (evidence_score between 0 and 100),
  confidence numeric check (confidence between 0 and 1),
  confidence_kind text not null default 'uncalibrated' check (confidence_kind in ('statistical','uncalibrated','none')),
  risk_level text not null check (risk_level in ('low','moderate','high','unassessed')),
  supporting_evidence jsonb not null default '[]'::jsonb,
  rejection_reasons jsonb not null default '[]'::jsonb,
  invalidation_conditions jsonb not null default '[]'::jsonb,
  outcome text check (outcome in ('win','loss','neutral')),
  outcome_recorded_at timestamptz
);
create index if not exists ai_signals_user_time_idx on public.ai_signals(user_id, evaluated_at desc);
create unique index if not exists ai_signals_user_market_epoch_idx on public.ai_signals(user_id, market_symbol, evaluated_epoch);
create index if not exists ai_signals_unresolved_idx on public.ai_signals(user_id, market_symbol, evaluated_at) where outcome is null;

create unique index if not exists market_snapshots_deduplicate_tick_idx on public.market_snapshots(user_id, market_symbol, observed_at, price);

create or replace function public.get_signal_performance(p_market_symbol text default null)
returns table (resolved_directional_signals bigint, correct_directional_signals bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select count(*)::bigint,
         count(*) filter (where outcome = 'win')::bigint
  from public.ai_signals
  where user_id = auth.uid()
    and direction in ('RISE', 'FALL')
    and outcome in ('win', 'loss')
    and (p_market_symbol is null or market_symbol = p_market_symbol);
$$;
revoke all on function public.get_signal_performance(text) from public, anon;
grant execute on function public.get_signal_performance(text) to authenticated;

create table if not exists public.signal_evidence (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  signal_id uuid not null references public.ai_signals(id) on delete cascade,
  evidence_type text not null,
  description text not null,
  measurement jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.trade_journal (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  signal_id uuid references public.ai_signals(id) on delete set null,
  market_symbol text not null,
  direction text not null check (direction in ('RISE','FALL','WAIT')),
  notes text not null default '',
  hypothetical boolean not null default true,
  opened_at timestamptz,
  closed_at timestamptz,
  result text check (result in ('win','loss','breakeven','unresolved')),
  created_at timestamptz not null default now()
);

create table if not exists public.risk_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  market_symbol text,
  severity text not null check (severity in ('info','warning','critical')),
  event_type text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.backtest_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  market_symbol text not null,
  strategy_version text not null,
  report jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists backtest_runs_user_market_time_idx on public.backtest_runs(user_id, market_symbol, created_at desc);

create table if not exists public.system_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  selected_market text,
  demo_mode boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.user_profiles enable row level security;
alter table public.external_identities enable row level security;
alter table public.broker_connections enable row level security;
alter table public.user_subscriptions enable row level security;
alter table public.market_snapshots enable row level security;
alter table public.ai_signals enable row level security;
alter table public.signal_evidence enable row level security;
alter table public.trade_journal enable row level security;
alter table public.risk_events enable row level security;
alter table public.backtest_runs enable row level security;
alter table public.system_settings enable row level security;

create policy "Users manage own profile" on public.user_profiles for all using (auth.uid() = id) with check (auth.uid() = id);
create policy "Users read own external identities" on public.external_identities for select using (auth.uid() = user_id);
create policy "Users read own broker connections" on public.broker_connections for select using (auth.uid() = user_id);
create policy "Users read own subscription" on public.user_subscriptions for select using (auth.uid() = user_id);
create policy "Users manage own snapshots" on public.market_snapshots for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage own signals" on public.ai_signals for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage own signal evidence" on public.signal_evidence for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage own journal" on public.trade_journal for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage own risk events" on public.risk_events for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage own backtests" on public.backtest_runs for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage own settings" on public.system_settings for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant usage on schema public to authenticated;
revoke all on public.user_profiles from anon, authenticated;
grant select, update (display_name, updated_at) on public.user_profiles to authenticated;
grant all on public.user_profiles, public.external_identities, public.broker_connections to service_role;
grant all on public.user_subscriptions to service_role;
grant select, insert, update, delete on public.market_snapshots, public.ai_signals, public.signal_evidence, public.trade_journal, public.risk_events, public.backtest_runs, public.system_settings to authenticated;
revoke all on public.external_identities, public.broker_connections from anon, authenticated;
grant select on public.external_identities, public.broker_connections to authenticated;
revoke all on public.user_subscriptions from anon, authenticated;
grant select on public.user_subscriptions to authenticated;
