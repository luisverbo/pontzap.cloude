-- Jornada própria por mês (ex.: novembro/2026 ainda 44h → 8h/dia).
ALTER TABLE public.overtime_config ADD COLUMN IF NOT EXISTS month_rules JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Jornada por DATA (troca no meio do mês: 44h até 14/12/2026, 42h a partir de 15/12/2026).
ALTER TABLE public.overtime_config ADD COLUMN IF NOT EXISTS journey_periods JSONB NOT NULL DEFAULT '[]'::jsonb;
