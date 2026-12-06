create index if not exists ai_signals_rise_fall_calibration_idx
  on public.ai_signals(user_id, market_symbol, timeframe_seconds, duration_minutes, strategy_version, evaluated_epoch desc)
  where data_verified = true and outcome in ('win', 'loss');
