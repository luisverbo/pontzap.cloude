-- Dono da parceira com login próprio (ex.: funcionário que virou empresa):
-- painel dentro do app, e o que ele pode ver/fazer é a empresa quem define.
ALTER TABLE public.partner_companies
  ADD COLUMN IF NOT EXISTS owner_employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS owner_can_add_staff BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS owner_sees_overtime BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS owner_sees_values BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_partner_companies_owner ON public.partner_companies (owner_employee_id);

-- O dono (funcionário logado) descobre se tem um painel de parceira.
-- Só devolve id e nome: valores e PIN nunca saem por aqui.
CREATE OR REPLACE FUNCTION public.my_partner_company()
RETURNS TABLE (id UUID, name TEXT) AS $$
  SELECT pc.id, pc.name
  FROM public.partner_companies pc
  JOIN public.employees e ON e.id = pc.owner_employee_id
  WHERE e.user_id = auth.uid() AND pc.is_active
  LIMIT 1;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
REVOKE ALL ON FUNCTION public.my_partner_company() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_partner_company() TO authenticated;
