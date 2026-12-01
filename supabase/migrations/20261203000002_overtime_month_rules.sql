-- Jornada própria por mês (ex.: novembro/2026 ainda 44h → 8h/dia).
ALTER TABLE public.overtime_config ADD COLUMN IF NOT EXISTS month_rules JSONB NOT NULL DEFAULT '{}'::jsonb;
