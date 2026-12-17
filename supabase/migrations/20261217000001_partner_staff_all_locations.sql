-- Funcionário de empresa parceira cobre folga em qualquer condomínio:
-- ao entrar na parceira é ligado a TODOS os locais da empresa (a empresa pode
-- tirar algum depois). Local novo também entra para quem já é de parceira.
CREATE OR REPLACE FUNCTION public.link_partner_staff_locations()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.partner_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.partner_id IS DISTINCT FROM NEW.partner_id) THEN
    INSERT INTO public.employee_locations (employee_id, location_id, is_primary)
    SELECT NEW.id, l.id, false FROM public.locations l WHERE l.company_id = NEW.company_id
    ON CONFLICT (employee_id, location_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS link_partner_staff_locations_trg ON public.employees;
CREATE TRIGGER link_partner_staff_locations_trg
AFTER INSERT OR UPDATE OF partner_id ON public.employees
FOR EACH ROW EXECUTE FUNCTION public.link_partner_staff_locations();

CREATE OR REPLACE FUNCTION public.link_new_location_to_partner_staff()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.employee_locations (employee_id, location_id, is_primary)
  SELECT e.id, NEW.id, false FROM public.employees e
  WHERE e.company_id = NEW.company_id AND e.partner_id IS NOT NULL AND e.is_active
  ON CONFLICT (employee_id, location_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS link_new_location_to_partner_staff_trg ON public.locations;
CREATE TRIGGER link_new_location_to_partner_staff_trg
AFTER INSERT ON public.locations
FOR EACH ROW EXECUTE FUNCTION public.link_new_location_to_partner_staff();

INSERT INTO public.employee_locations (employee_id, location_id, is_primary)
SELECT e.id, l.id, false FROM public.employees e JOIN public.locations l ON l.company_id = e.company_id
WHERE e.partner_id IS NOT NULL
ON CONFLICT (employee_id, location_id) DO NOTHING;
