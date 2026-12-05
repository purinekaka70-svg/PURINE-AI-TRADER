alter table public.ai_signals
  add column if not exists duration_minutes integer,
  add column if not exists outcome_horizon_seconds integer;

alter table public.ai_signals
  drop constraint if exists ai_signals_duration_minutes_check,
  drop constraint if exists ai_signals_outcome_horizon_check;

alter table public.ai_signals
  add constraint ai_signals_duration_minutes_check
    check (duration_minutes is null or duration_minutes in (1, 2, 5, 10, 15)),
  add constraint ai_signals_outcome_horizon_check
    check (outcome_horizon_seconds is null or outcome_horizon_seconds in (60, 120, 300, 600, 900));

comment on column public.ai_signals.duration_minutes is
  'Deriv Rise/Fall contract duration associated with this verified scan.';
comment on column public.ai_signals.outcome_horizon_seconds is
  'Signal direction is measured against the first verified tick at or after this many seconds.';
