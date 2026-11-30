-- ============================================================================
-- HORA EXTRA COM APROVAÇÃO + FOLHA DE PONTO PARA A CONTADORA
--
-- O cálculo (src/lib/overtime.ts) sugere, por dia:
--   - minutos da escala acima da jornada (minuto a minuto),
--   - horas cheias depois do horário-base (com tolerância),
--   - minutos que não completaram a hora (guardados, não vão para a folha).
-- O admin aprova, recusa ou ajusta cada dia. Só o APROVADO vai para a folha
-- do mês, que é enviada à contadora (por WhatsApp) para quem estiver marcado.
-- ============================================================================

-- Regras da empresa
CREATE TABLE IF NOT EXISTS public.overtime_config (
  company_id UUID PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  weekly_hours NUMERIC(5,2) NOT NULL DEFAULT 42,   -- carga semanal (42h na 5x2)
  work_days INTEGER NOT NULL DEFAULT 5,            -- dias trabalhados por semana
  tolerance_minutes INTEGER NOT NULL DEFAULT 15,   -- até 15 min antes arredonda a hora
  accountant_name TEXT,
  accountant_whatsapp TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT overtime_config_ranges CHECK (
    weekly_hours BETWEEN 1 AND 70 AND work_days BETWEEN 1 AND 7 AND tolerance_minutes BETWEEN 0 AND 59)
);

-- Por funcionário
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS send_to_accountant BOOLEAN NOT NULL DEFAULT true,
  -- Fim do horário-base para hora extra (ex.: 18:00 mesmo com escala de
  -- verão até 20:00). Vazio = fim da escala do dia.
  ADD COLUMN IF NOT EXISTS overtime_base_end TIME;

-- Decisão do admin por dia
CREATE TABLE IF NOT EXISTS public.overtime_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  status TEXT NOT NULL,                 -- approved | rejected
  approved_minutes INTEGER NOT NULL DEFAULT 0,  -- o que vai para a folha
  -- Fotografia do cálculo no momento da decisão (para saber se mudou depois)
  computed_contract INTEGER NOT NULL DEFAULT 0,
  computed_extra INTEGER NOT NULL DEFAULT 0,
  computed_leftover INTEGER NOT NULL DEFAULT 0,
  leftover_mode TEXT NOT NULL DEFAULT 'none',   -- none | hour | exact
  note TEXT,
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, date),
  CONSTRAINT overtime_reviews_status CHECK (status IN ('approved', 'rejected')),
  CONSTRAINT overtime_reviews_leftover CHECK (leftover_mode IN ('none', 'hour', 'exact')),
  CONSTRAINT overtime_reviews_minutes CHECK (approved_minutes BETWEEN 0 AND 1440)
);
CREATE INDEX IF NOT EXISTS idx_overtime_reviews_company_date ON public.overtime_reviews (company_id, date);

-- Folha do mês fechada (e enviada)
CREATE TABLE IF NOT EXISTS public.timesheet_closings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  month DATE NOT NULL,                          -- dia 1 do mês
  approved_overtime_minutes INTEGER NOT NULL DEFAULT 0,
  worked_minutes INTEGER NOT NULL DEFAULT 0,
  pdf_path TEXT,                                -- bucket timesheets (privado)
  file_token TEXT UNIQUE,                       -- link da contadora (48 hex)
  closed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  sent_to TEXT,
  UNIQUE (employee_id, month),
  CONSTRAINT timesheet_closings_month CHECK (EXTRACT(DAY FROM month) = 1)
);

-- company_id sempre preenchido pelo servidor a partir do funcionário
CREATE OR REPLACE FUNCTION public.set_company_from_employee()
RETURNS TRIGGER AS $$
BEGIN
  SELECT company_id INTO NEW.company_id FROM public.employees WHERE id = NEW.employee_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS set_company_overtime_reviews ON public.overtime_reviews;
CREATE TRIGGER set_company_overtime_reviews BEFORE INSERT OR UPDATE ON public.overtime_reviews
FOR EACH ROW EXECUTE FUNCTION public.set_company_from_employee();

DROP TRIGGER IF EXISTS set_company_timesheet_closings ON public.timesheet_closings;
CREATE TRIGGER set_company_timesheet_closings BEFORE INSERT OR UPDATE ON public.timesheet_closings
FOR EACH ROW EXECUTE FUNCTION public.set_company_from_employee();

-- RLS: só a gestão da empresa
ALTER TABLE public.overtime_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.overtime_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timesheet_closings ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['overtime_config', 'overtime_reviews', 'timesheet_closings'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Admins manage %1$s" ON public.%1$I', t);
    EXECUTE format($p$
      CREATE POLICY "Admins manage %1$s" ON public.%1$I FOR ALL
      USING (
        (public.is_admin_or_manager(auth.uid()) AND (
          company_id = public.get_user_company_id(auth.uid())
          OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())))
        OR public.is_master_user(auth.uid()))
      WITH CHECK (
        (public.is_admin_or_manager(auth.uid()) AND (
          company_id = public.get_user_company_id(auth.uid())
          OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())))
        OR public.is_master_user(auth.uid()))
    $p$, t);
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS audit_overtime_reviews ON public.overtime_reviews;
CREATE TRIGGER audit_overtime_reviews AFTER INSERT OR UPDATE OR DELETE ON public.overtime_reviews
FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

DROP TRIGGER IF EXISTS audit_timesheet_closings ON public.timesheet_closings;
CREATE TRIGGER audit_timesheet_closings AFTER INSERT OR UPDATE OR DELETE ON public.timesheet_closings
FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

-- PDFs das folhas: bucket PRIVADO. A contadora abre por um link com token,
-- servido pela função timesheet-file.
INSERT INTO storage.buckets (id, name, public) VALUES ('timesheets', 'timesheets', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Admins upload timesheets" ON storage.objects;
CREATE POLICY "Admins upload timesheets" ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'timesheets' AND public.is_admin_or_manager(auth.uid()));

DROP POLICY IF EXISTS "Admins replace timesheets" ON storage.objects;
CREATE POLICY "Admins replace timesheets" ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id = 'timesheets' AND public.is_admin_or_manager(auth.uid()));
