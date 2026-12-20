-- A empresa pode suspender a troca de folga entre guardiões (5x2).
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS rotation_swaps_suspended BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.guard_rotation_swaps_suspended()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.companies WHERE id = NEW.company_id AND rotation_swaps_suspended) THEN
    IF TG_OP = 'INSERT' OR (NEW.status = 'accepted' AND OLD.status IS DISTINCT FROM 'accepted') THEN
      RAISE EXCEPTION 'A troca de folga está suspensa por enquanto. Fale com a empresa.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS guard_rotation_swaps_suspended_trg ON public.rotation_swaps;
CREATE TRIGGER guard_rotation_swaps_suspended_trg
BEFORE INSERT OR UPDATE ON public.rotation_swaps
FOR EACH ROW EXECUTE FUNCTION public.guard_rotation_swaps_suspended();

CREATE OR REPLACE FUNCTION public.rotation_swaps_suspended()
RETURNS BOOLEAN AS $$
  SELECT COALESCE((SELECT c.rotation_swaps_suspended FROM public.companies c
    JOIN public.employees e ON e.company_id = c.id WHERE e.user_id = auth.uid() LIMIT 1), false);
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
REVOKE ALL ON FUNCTION public.rotation_swaps_suspended() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rotation_swaps_suspended() TO authenticated;
