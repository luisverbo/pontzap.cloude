-- Marcação manual do admin em um dia da folha: falta, folga ou "nada"
-- (anula a falta automática). Aparece destacado na folha da contadora.
CREATE TABLE IF NOT EXISTS public.timesheet_day_marks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  kind TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, date),
  CONSTRAINT timesheet_day_marks_kind CHECK (kind IN ('falta', 'folga', 'nada'))
);
CREATE INDEX IF NOT EXISTS idx_timesheet_day_marks_company_date ON public.timesheet_day_marks (company_id, date);

DROP TRIGGER IF EXISTS set_company_timesheet_day_marks ON public.timesheet_day_marks;
CREATE TRIGGER set_company_timesheet_day_marks BEFORE INSERT OR UPDATE ON public.timesheet_day_marks
FOR EACH ROW EXECUTE FUNCTION public.set_company_from_employee();

ALTER TABLE public.timesheet_day_marks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage timesheet_day_marks" ON public.timesheet_day_marks;
CREATE POLICY "Admins manage timesheet_day_marks" ON public.timesheet_day_marks FOR ALL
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

DROP TRIGGER IF EXISTS audit_timesheet_day_marks ON public.timesheet_day_marks;
CREATE TRIGGER audit_timesheet_day_marks AFTER INSERT OR UPDATE OR DELETE ON public.timesheet_day_marks
FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();
