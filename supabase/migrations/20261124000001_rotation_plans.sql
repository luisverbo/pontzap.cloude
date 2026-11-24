-- ============================================================================
-- ESCALA ROTATIVA (6x1 → 5x2)
--
-- Cada guardião ganha uma folga extra por semana, em dia que muda toda semana,
-- coberta por folguistas "dinâmicos" que rodam pelos condomínios. O PONTZAP
-- gera a escala do mês, a empresa confere/ajusta e publica; guardiões e
-- folguistas recebem a escala no WhatsApp. Alterou depois? Só quem mudou
-- recebe de novo.
--
-- As folgas continuam em day_offs (kind = 'extra'), agora ligadas ao plano e
-- ao condomínio coberto — assim aparecem em todas as telas que já existem.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.rotation_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  month DATE NOT NULL,                       -- sempre o dia 1 do mês
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | published
  -- Configuração usada na geração (para gerar de novo igual):
  --   { guardians: [{ employee_id, location_id, off_weekdays: [1] }],
  --     floaters:  [{ employee_id, days_per_week: 5, off_weekdays: [1] }] }
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  warnings TEXT[] NOT NULL DEFAULT '{}',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rotation_plans_status_valid CHECK (status IN ('draft', 'published')),
  CONSTRAINT rotation_plans_month_first_day CHECK (EXTRACT(DAY FROM month) = 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rotation_plans_company_month
  ON public.rotation_plans (company_id, month);

CREATE OR REPLACE FUNCTION public.set_rotation_plan_company()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.company_id IS NULL THEN
    NEW.company_id := public.get_user_company_id(auth.uid());
  END IF;
  IF NEW.company_id IS NULL THEN
    SELECT id INTO NEW.company_id FROM public.companies WHERE admin_user_id = auth.uid() LIMIT 1;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS set_rotation_plan_company_before_write ON public.rotation_plans;
CREATE TRIGGER set_rotation_plan_company_before_write
BEFORE INSERT OR UPDATE ON public.rotation_plans
FOR EACH ROW EXECUTE FUNCTION public.set_rotation_plan_company();

ALTER TABLE public.rotation_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage rotation plans" ON public.rotation_plans;
CREATE POLICY "Admins manage rotation plans"
ON public.rotation_plans FOR ALL
USING (
  (public.is_admin_or_manager(auth.uid()) AND (
    company_id = public.get_user_company_id(auth.uid())
    OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())
  ))
  OR public.is_master_user(auth.uid())
)
WITH CHECK (
  (public.is_admin_or_manager(auth.uid()) AND (
    company_id = public.get_user_company_id(auth.uid())
    OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())
  ))
  OR public.is_master_user(auth.uid())
);

DROP TRIGGER IF EXISTS audit_rotation_plans ON public.rotation_plans;
CREATE TRIGGER audit_rotation_plans
AFTER INSERT OR UPDATE OR DELETE ON public.rotation_plans
FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

-- ---------------------------------------------------------------------------
-- Folga ligada ao plano + condomínio que o folguista cobre naquele dia
-- ---------------------------------------------------------------------------
ALTER TABLE public.day_offs
  ADD COLUMN IF NOT EXISTS rotation_plan_id UUID REFERENCES public.rotation_plans(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS cover_location_id UUID REFERENCES public.locations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_day_offs_rotation_plan ON public.day_offs (rotation_plan_id);

-- O folguista precisa ver as coberturas dele (no app e para bater o ponto no
-- condomínio certo). Antes só o dono da folga e a empresa viam.
DROP POLICY IF EXISTS "Substitutes view their coverages" ON public.day_offs;
CREATE POLICY "Substitutes view their coverages"
ON public.day_offs FOR SELECT
USING (substitute_id IN (SELECT id FROM public.employees WHERE user_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- "Reenvia só para quem mudou": guarda o que cada pessoa recebeu por último.
-- Só o servidor escreve (sem policy de escrita).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rotation_plan_notifications (
  plan_id UUID NOT NULL REFERENCES public.rotation_plans(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                  -- guardian | floater
  content_hash TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent BOOLEAN NOT NULL DEFAULT true,  -- false = sem WhatsApp cadastrado / falhou
  PRIMARY KEY (plan_id, employee_id, role)
);

ALTER TABLE public.rotation_plan_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins view rotation notifications" ON public.rotation_plan_notifications;
CREATE POLICY "Admins view rotation notifications"
ON public.rotation_plan_notifications FOR SELECT
USING (
  plan_id IN (SELECT id FROM public.rotation_plans)   -- herda a RLS do plano
);
