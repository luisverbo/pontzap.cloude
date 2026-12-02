-- Decisão do admin sobre cada folga extra: compensar com hora extra ou não.
CREATE TABLE IF NOT EXISTS public.folga_compensations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  decision TEXT NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, date),
  CONSTRAINT folga_compensations_decision CHECK (decision IN ('compensar', 'nao'))
);
DROP TRIGGER IF EXISTS set_company_folga_compensations ON public.folga_compensations;
CREATE TRIGGER set_company_folga_compensations BEFORE INSERT OR UPDATE ON public.folga_compensations
FOR EACH ROW EXECUTE FUNCTION public.set_company_from_employee();
ALTER TABLE public.folga_compensations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage folga_compensations" ON public.folga_compensations;
CREATE POLICY "Admins manage folga_compensations" ON public.folga_compensations FOR ALL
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
DROP TRIGGER IF EXISTS audit_folga_compensations ON public.folga_compensations;
CREATE TRIGGER audit_folga_compensations AFTER INSERT OR UPDATE OR DELETE ON public.folga_compensations
FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();
