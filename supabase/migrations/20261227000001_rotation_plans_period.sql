-- Cada escala tem o próprio período (segunda a domingo), situação e envio.
-- Antes era uma escala só por mês. Duas escalas não podem pegar a mesma semana.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

ALTER TABLE public.rotation_plans
  ADD COLUMN IF NOT EXISTS start_date DATE,
  ADD COLUMN IF NOT EXISTS end_date DATE;

-- Existentes: das semanas que têm folga; sem folga, o mês inteiro.
UPDATE public.rotation_plans p SET
  start_date = COALESCE((SELECT date_trunc('week', min(d.date))::date FROM public.day_offs d WHERE d.rotation_plan_id = p.id),
                        p.month + ((8 - EXTRACT(DOW FROM p.month)::int) % 7)),
  end_date = COALESCE((SELECT date_trunc('week', max(d.date))::date + 6 FROM public.day_offs d WHERE d.rotation_plan_id = p.id),
                      date_trunc('week', p.month + INTERVAL '1 month' - INTERVAL '1 day')::date + 6)
WHERE start_date IS NULL OR end_date IS NULL;

CREATE OR REPLACE FUNCTION public.set_rotation_plan_company()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF NEW.company_id IS NULL THEN
    NEW.company_id := public.get_user_company_id(auth.uid());
  END IF;
  IF NEW.company_id IS NULL THEN
    SELECT id INTO NEW.company_id FROM public.companies WHERE admin_user_id = auth.uid() LIMIT 1;
  END IF;
  -- App antigo ainda cria a escala pelo mês
  IF NEW.start_date IS NULL OR NEW.end_date IS NULL THEN
    NEW.start_date := NEW.month + ((8 - EXTRACT(DOW FROM NEW.month)::int) % 7);
    NEW.end_date := date_trunc('week', NEW.month + INTERVAL '1 month' - INTERVAL '1 day')::date + 6;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

ALTER TABLE public.rotation_plans
  ALTER COLUMN start_date SET NOT NULL,
  ALTER COLUMN end_date SET NOT NULL,
  ADD CONSTRAINT rotation_plans_whole_weeks CHECK (EXTRACT(ISODOW FROM start_date) = 1 AND EXTRACT(ISODOW FROM end_date) = 7 AND end_date > start_date),
  ADD CONSTRAINT rotation_plans_no_overlap EXCLUDE USING gist (company_id extensions.gist_uuid_ops WITH =, daterange(start_date, end_date, '[]') WITH &&);

DROP INDEX IF EXISTS public.idx_rotation_plans_company_month;
