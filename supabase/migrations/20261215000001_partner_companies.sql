-- ============================================================================
-- EMPRESAS PARCEIRAS (folguistas terceirizados na Escala 5x2)
--
-- A empresa contrata outra empresa para cobrir as folgas extras. Os
-- folguistas dela entram no app como os nossos (batem ponto, recebem escala).
-- O dono da parceira acessa por link + PIN (sem usuário) e escolhe qual
-- folguista vai em cada cobertura. Fluxo da escala:
--   rascunho → (enviar p/ parceira) partner_review → (parceira confirma)
--   partner_confirmed → (admin aprova) published
-- O admin também pode publicar direto, sem passar pela parceira.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.partner_companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  cnpj TEXT,
  contact_name TEXT,
  whatsapp TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  -- Pagamento combinado
  pay_mode TEXT NOT NULL DEFAULT 'diaria',          -- diaria | mensal
  daily_rate NUMERIC(10,2),                         -- valor da diária
  monthly_rate NUMERIC(10,2),                       -- valor fechado do mês
  overtime_hour_rate NUMERIC(10,2),                 -- valor da hora extra
  holiday_rate NUMERIC(10,2),                       -- valor do dia de feriado
  -- Acesso do dono (link + PIN)
  portal_token TEXT NOT NULL UNIQUE DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  pin_hash TEXT,                                    -- sha256(token:pin)
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_access_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT partner_pay_mode CHECK (pay_mode IN ('diaria', 'mensal'))
);
CREATE INDEX IF NOT EXISTS idx_partner_companies_company ON public.partner_companies (company_id);

CREATE OR REPLACE FUNCTION public.set_partner_company()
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

DROP TRIGGER IF EXISTS set_partner_company_before_write ON public.partner_companies;
CREATE TRIGGER set_partner_company_before_write
BEFORE INSERT OR UPDATE ON public.partner_companies
FOR EACH ROW EXECUTE FUNCTION public.set_partner_company();

ALTER TABLE public.partner_companies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage partner companies" ON public.partner_companies;
CREATE POLICY "Admins manage partner companies" ON public.partner_companies FOR ALL
USING (
  (public.is_admin_or_manager(auth.uid()) AND (
    company_id = public.get_user_company_id(auth.uid())
    OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())))
  OR public.is_master_user(auth.uid()))
WITH CHECK (
  (public.is_admin_or_manager(auth.uid()) AND (
    company_id = public.get_user_company_id(auth.uid())
    OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())))
  OR public.is_master_user(auth.uid()));

DROP TRIGGER IF EXISTS audit_partner_companies ON public.partner_companies;
CREATE TRIGGER audit_partner_companies AFTER INSERT OR UPDATE OR DELETE ON public.partner_companies
FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

-- Folguista que é da parceira
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS partner_id UUID REFERENCES public.partner_companies(id) ON DELETE SET NULL;

-- Até que horas é horário normal da cobertura em cada condomínio
-- (passou disso = hora extra da parceira).
ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS cover_start_time TIME,
  ADD COLUMN IF NOT EXISTS cover_end_time TIME;

-- Cobertura entregue a uma parceira (ela escolhe o folguista = substitute_id)
ALTER TABLE public.day_offs
  ADD COLUMN IF NOT EXISTS partner_id UUID REFERENCES public.partner_companies(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_day_offs_partner ON public.day_offs (partner_id, date);

-- Fluxo de aprovação com a parceira
ALTER TABLE public.rotation_plans
  DROP CONSTRAINT IF EXISTS rotation_plans_status_valid;
ALTER TABLE public.rotation_plans
  ADD CONSTRAINT rotation_plans_status_valid
  CHECK (status IN ('draft', 'partner_review', 'partner_confirmed', 'published'));
ALTER TABLE public.rotation_plans
  ADD COLUMN IF NOT EXISTS partner_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS partner_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS partner_note TEXT,
  -- [{ at, date, location, from, to }] — o que a parceira mudou
  ADD COLUMN IF NOT EXISTS partner_changes JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Obs.: is_rotation_plan_published() já só considera status = 'published',
-- então escala em análise pela parceira continua invisível aos funcionários.

-- O que cada parceira recebeu por último ({ partner_id: hash }) — reenvio só se mudou
ALTER TABLE public.rotation_plans ADD COLUMN IF NOT EXISTS partner_notified JSONB NOT NULL DEFAULT '{}'::jsonb;
