-- ============================================================================
-- TROCA DE FOLGA ENTRE GUARDIÕES (Escala 5x2)
--
-- O guardião pede pelo app; o pedido vai, sem dizer quem pediu, só para quem
-- pode trocar:
--   - "quero folgar em X"            → só quem folga em X naquela semana
--   - "troco meu dia por qualquer um" → todos que folgam naquela semana
-- O primeiro que aceitar leva. A troca é feita na hora, sem aprovação da
-- empresa. Os folguistas continuam nos MESMOS dias — só trocam de condomínio —,
-- então nenhum posto fica descoberto e ninguém passa do limite de dias.
--
-- Só dentro da mesma semana (segunda a domingo) e só em escala PUBLICADA.
-- Quem pede confirma que a troca é por conta dele (inclusive se perder o
-- sábado/domingo do mês); isso fica gravado.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0) Rascunho não aparece para funcionário (correção)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_rotation_plan_published(_plan_id UUID)
RETURNS BOOLEAN AS $$
  SELECT EXISTS (SELECT 1 FROM public.rotation_plans WHERE id = _plan_id AND status = 'published');
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

DROP POLICY IF EXISTS "Employees view their own day offs" ON public.day_offs;
CREATE POLICY "Employees view their own day offs"
ON public.day_offs FOR SELECT
USING (
  (employee_id IN (SELECT id FROM public.employees WHERE user_id = auth.uid())
    AND (rotation_plan_id IS NULL OR public.is_rotation_plan_published(rotation_plan_id)))
  OR (public.is_admin_or_manager(auth.uid()) AND company_id = public.get_user_company_id(auth.uid()))
  OR public.is_master_user(auth.uid())
);

DROP POLICY IF EXISTS "Substitutes view their coverages" ON public.day_offs;
CREATE POLICY "Substitutes view their coverages"
ON public.day_offs FOR SELECT
USING (
  substitute_id IN (SELECT id FROM public.employees WHERE user_id = auth.uid())
  AND (rotation_plan_id IS NULL OR public.is_rotation_plan_published(rotation_plan_id))
);

-- ---------------------------------------------------------------------------
-- 1) Pedidos de troca
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rotation_swaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES public.rotation_plans(id) ON DELETE CASCADE,
  requester_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  -- A folga que ele quer trocar. Se a empresa refizer a escala, o pedido some.
  requester_day_off_id UUID REFERENCES public.day_offs(id) ON DELETE CASCADE,
  requester_date DATE NOT NULL,
  desired_date DATE,                     -- NULL = aceita qualquer outro dia da semana
  status TEXT NOT NULL DEFAULT 'open',   -- open | accepted | cancelled
  requester_ack BOOLEAN NOT NULL DEFAULT false, -- "a troca é por minha conta"
  acceptor_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  acceptor_date DATE,
  declined_by UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  CONSTRAINT rotation_swaps_status_valid CHECK (status IN ('open', 'accepted', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS idx_rotation_swaps_plan ON public.rotation_swaps (plan_id, status);

ALTER TABLE public.rotation_swaps ENABLE ROW LEVEL SECURITY;

-- Funcionário só lê os PRÓPRIOS pedidos; as ofertas dos outros chegam pela
-- função my_rotation_swap_context, sem o nome de quem pediu.
DROP POLICY IF EXISTS "View rotation swaps" ON public.rotation_swaps;
CREATE POLICY "View rotation swaps"
ON public.rotation_swaps FOR SELECT
USING (
  requester_id IN (SELECT id FROM public.employees WHERE user_id = auth.uid())
  OR (public.is_admin_or_manager(auth.uid()) AND (
    company_id = public.get_user_company_id(auth.uid())
    OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())
  ))
  OR public.is_master_user(auth.uid())
);
-- Sem policy de escrita: tudo passa pelas funções abaixo.

DROP TRIGGER IF EXISTS audit_rotation_swaps ON public.rotation_swaps;
CREATE TRIGGER audit_rotation_swaps
AFTER INSERT OR UPDATE OR DELETE ON public.rotation_swaps
FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

-- ---------------------------------------------------------------------------
-- 2) Regras
-- ---------------------------------------------------------------------------
-- Folga fixa (dias da semana, 0 = domingo) do guardião segundo o plano.
CREATE OR REPLACE FUNCTION public.rotation_fixed_offs(_plan_id UUID, _employee_id UUID)
RETURNS INT[] AS $$
  SELECT COALESCE(
    (SELECT ARRAY(SELECT jsonb_array_elements_text(g->'off_weekdays')::INT)
       FROM public.rotation_plans p, jsonb_array_elements(p.config->'guardians') g
      WHERE p.id = _plan_id AND g->>'employee_id' = _employee_id::TEXT
      LIMIT 1),
    '{}'::INT[]);
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.today_sp()
RETURNS DATE AS $$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::DATE; $$
LANGUAGE sql STABLE;

-- Folga (day_offs) que o funcionário _employee daria em troca no pedido _swap,
-- ou NULL se ele não pode aceitar.
CREATE OR REPLACE FUNCTION public.rotation_swap_counterpart(_swap_id UUID, _employee_id UUID)
RETURNS UUID AS $$
DECLARE
  s RECORD;
  d RECORD;
BEGIN
  SELECT * INTO s FROM public.rotation_swaps WHERE id = _swap_id;
  IF NOT FOUND OR s.status <> 'open' OR _employee_id = s.requester_id
     OR _employee_id = ANY (s.declined_by)
     OR s.requester_date <= public.today_sp()
     OR NOT public.is_rotation_plan_published(s.plan_id) THEN
    RETURN NULL;
  END IF;

  FOR d IN
    SELECT * FROM public.day_offs
     WHERE rotation_plan_id = s.plan_id
       AND employee_id = _employee_id
       AND date_trunc('week', date) = date_trunc('week', s.requester_date)
       AND date <> s.requester_date
       AND date > public.today_sp()
       AND (s.desired_date IS NULL OR date = s.desired_date)
  LOOP
    -- Ninguém pode acabar folgando no dia da própria folga fixa…
    IF EXTRACT(DOW FROM d.date)::INT = ANY (public.rotation_fixed_offs(s.plan_id, s.requester_id)) THEN CONTINUE; END IF;
    IF EXTRACT(DOW FROM s.requester_date)::INT = ANY (public.rotation_fixed_offs(s.plan_id, _employee_id)) THEN CONTINUE; END IF;
    -- …nem com duas folgas no mesmo dia.
    IF EXISTS (SELECT 1 FROM public.day_offs WHERE employee_id = s.requester_id AND date = d.date) THEN CONTINUE; END IF;
    IF EXISTS (SELECT 1 FROM public.day_offs WHERE employee_id = _employee_id AND date = s.requester_date) THEN CONTINUE; END IF;
    RETURN d.id;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

-- Quem pode aceitar um pedido (usado para avisar só essas pessoas).
CREATE OR REPLACE FUNCTION public.rotation_swap_candidates(_swap_id UUID)
RETURNS TABLE (employee_id UUID, day_off_id UUID, date DATE) AS $$
  SELECT d.employee_id, d.id, d.date
    FROM public.rotation_swaps s
    JOIN public.day_offs d ON d.rotation_plan_id = s.plan_id
   WHERE s.id = _swap_id
     AND d.employee_id <> s.requester_id
     AND public.rotation_swap_counterpart(_swap_id, d.employee_id) = d.id;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- ---------------------------------------------------------------------------
-- 3) Ações do funcionário
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_rotation_swap(
  _day_off_id UUID,
  _desired_date DATE,
  _ack BOOLEAN
) RETURNS UUID AS $$
DECLARE
  me UUID;
  d RECORD;
  new_id UUID;
BEGIN
  SELECT id INTO me FROM public.employees WHERE user_id = auth.uid();
  IF me IS NULL THEN RAISE EXCEPTION 'Funcionário não encontrado.'; END IF;
  IF NOT COALESCE(_ack, false) THEN
    RAISE EXCEPTION 'Confirme que a troca é por sua conta.';
  END IF;

  SELECT * INTO d FROM public.day_offs WHERE id = _day_off_id;
  IF NOT FOUND OR d.employee_id <> me OR d.rotation_plan_id IS NULL THEN
    RAISE EXCEPTION 'Essa folga não é sua ou não é da escala 5x2.';
  END IF;
  IF NOT public.is_rotation_plan_published(d.rotation_plan_id) THEN
    RAISE EXCEPTION 'A escala ainda não foi publicada.';
  END IF;
  IF d.date <= public.today_sp() THEN
    RAISE EXCEPTION 'Só dá para trocar folgas a partir de amanhã.';
  END IF;
  IF _desired_date IS NOT NULL THEN
    IF date_trunc('week', _desired_date) <> date_trunc('week', d.date) OR _desired_date = d.date THEN
      RAISE EXCEPTION 'O dia desejado precisa ser outro dia da mesma semana.';
    END IF;
    IF _desired_date <= public.today_sp() THEN
      RAISE EXCEPTION 'O dia desejado já passou.';
    END IF;
    IF EXTRACT(DOW FROM _desired_date)::INT = ANY (public.rotation_fixed_offs(d.rotation_plan_id, me)) THEN
      RAISE EXCEPTION 'Esse dia já é a sua folga fixa.';
    END IF;
  END IF;

  -- Um pedido aberto por folga
  UPDATE public.rotation_swaps SET status = 'cancelled', cancelled_at = now()
   WHERE requester_day_off_id = _day_off_id AND status = 'open';

  INSERT INTO public.rotation_swaps (company_id, plan_id, requester_id, requester_day_off_id,
                                     requester_date, desired_date, requester_ack)
  VALUES (d.company_id, d.rotation_plan_id, me, d.id, d.date, _desired_date, true)
  RETURNING id INTO new_id;
  RETURN new_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.cancel_rotation_swap(_swap_id UUID)
RETURNS VOID AS $$
BEGIN
  UPDATE public.rotation_swaps SET status = 'cancelled', cancelled_at = now()
   WHERE id = _swap_id AND status = 'open'
     AND requester_id IN (SELECT id FROM public.employees WHERE user_id = auth.uid());
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.decline_rotation_swap_as(_swap_id UUID, _employee_id UUID)
RETURNS VOID AS $$
  UPDATE public.rotation_swaps SET declined_by = array_append(declined_by, _employee_id)
   WHERE id = _swap_id AND status = 'open' AND NOT (_employee_id = ANY (declined_by));
$$ LANGUAGE sql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.decline_rotation_swap(_swap_id UUID)
RETURNS VOID AS $$
DECLARE me UUID;
BEGIN
  SELECT id INTO me FROM public.employees WHERE user_id = auth.uid();
  IF me IS NOT NULL THEN PERFORM public.decline_rotation_swap_as(_swap_id, me); END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- A troca em si. Atômica: trava o pedido, revalida e troca as duas folgas.
-- Os folguistas ficam com os mesmos DIAS; quem cobria o dia X passa a cobrir
-- o condomínio de quem folga em X.
CREATE OR REPLACE FUNCTION public.accept_rotation_swap_as(_swap_id UUID, _employee_id UUID)
RETURNS VOID AS $$
DECLARE
  s RECORD;
  mine_id UUID;
  r RECORD;   -- folga de quem pediu
  a RECORD;   -- folga de quem aceitou
BEGIN
  SELECT * INTO s FROM public.rotation_swaps WHERE id = _swap_id FOR UPDATE;
  IF NOT FOUND OR s.status <> 'open' THEN
    RAISE EXCEPTION 'Essa troca não está mais disponível — outro colega pode ter aceitado antes.';
  END IF;

  mine_id := public.rotation_swap_counterpart(_swap_id, _employee_id);
  IF mine_id IS NULL THEN
    RAISE EXCEPTION 'Você não pode aceitar essa troca (sua escala mudou ou o dia não serve).';
  END IF;

  SELECT * INTO r FROM public.day_offs WHERE id = s.requester_day_off_id FOR UPDATE;
  SELECT * INTO a FROM public.day_offs WHERE id = mine_id FOR UPDATE;
  IF r IS NULL OR a IS NULL THEN
    RAISE EXCEPTION 'A escala mudou. Atualize o aplicativo.';
  END IF;

  -- Troca as datas. O folguista acompanha o DIA (substitute_id vai junto com
  -- a data); o condomínio coberto continua sendo o de cada guardião.
  UPDATE public.day_offs
     SET date = a.date, substitute_id = a.substitute_id,
         notes = format('Escala 5x2 · trocou %s por %s a pedido próprio (troca com colega)',
                        to_char(r.date, 'DD/MM'), to_char(a.date, 'DD/MM'))
   WHERE id = r.id;
  UPDATE public.day_offs
     SET date = r.date, substitute_id = r.substitute_id,
         notes = format('Escala 5x2 · trocou %s por %s aceitando pedido de colega',
                        to_char(a.date, 'DD/MM'), to_char(r.date, 'DD/MM'))
   WHERE id = a.id;

  UPDATE public.rotation_swaps
     SET status = 'accepted', acceptor_id = _employee_id, acceptor_date = a.date, accepted_at = now()
   WHERE id = _swap_id;

  -- Pedidos que dependiam dessas duas folgas deixam de valer.
  UPDATE public.rotation_swaps SET status = 'cancelled', cancelled_at = now()
   WHERE status = 'open' AND id <> _swap_id
     AND (requester_day_off_id IN (r.id, a.id));
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.accept_rotation_swap(_swap_id UUID)
RETURNS VOID AS $$
DECLARE me UUID;
BEGIN
  SELECT id INTO me FROM public.employees WHERE user_id = auth.uid();
  IF me IS NULL THEN RAISE EXCEPTION 'Funcionário não encontrado.'; END IF;
  PERFORM public.accept_rotation_swap_as(_swap_id, me);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Tudo que a tela do funcionário precisa, sem revelar quem pediu.
CREATE OR REPLACE FUNCTION public.my_rotation_swap_context()
RETURNS JSONB AS $$
DECLARE me UUID;
BEGIN
  SELECT id INTO me FROM public.employees WHERE user_id = auth.uid();
  IF me IS NULL THEN RETURN '{}'::JSONB; END IF;

  RETURN jsonb_build_object(
    -- Minhas folgas trocáveis (escala publicada, a partir de amanhã)
    'swappable', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'day_off_id', d.id, 'date', d.date,
               'fixed_offs', to_jsonb(public.rotation_fixed_offs(d.rotation_plan_id, me))) ORDER BY d.date)
        FROM public.day_offs d
       WHERE d.employee_id = me AND d.rotation_plan_id IS NOT NULL
         AND public.is_rotation_plan_published(d.rotation_plan_id)
         AND d.date > public.today_sp()), '[]'::JSONB),
    -- Meus pedidos
    'my_requests', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', s.id, 'requester_date', s.requester_date, 'desired_date', s.desired_date,
               'status', s.status, 'acceptor_date', s.acceptor_date, 'created_at', s.created_at)
             ORDER BY s.created_at DESC)
        FROM public.rotation_swaps s
       WHERE s.requester_id = me AND (s.status = 'open' OR s.created_at > now() - INTERVAL '30 days')), '[]'::JSONB),
    -- Pedidos de colegas que EU posso aceitar
    'offers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', s.id, 'their_date', s.requester_date, 'my_date', mine.date) ORDER BY s.requester_date)
        FROM public.rotation_swaps s
        JOIN LATERAL (SELECT date FROM public.day_offs
                       WHERE id = public.rotation_swap_counterpart(s.id, me)) mine ON true
       WHERE s.status = 'open'), '[]'::JSONB)
  );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public;

-- Só usuários logados chamam as funções do funcionário; as versões "_as" e as
-- de apoio ficam só para o servidor (webhook do WhatsApp).
REVOKE ALL ON FUNCTION public.request_rotation_swap(UUID, DATE, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_rotation_swap(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.decline_rotation_swap(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accept_rotation_swap(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_rotation_swap_context() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_rotation_swap(UUID, DATE, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_rotation_swap(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.decline_rotation_swap(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_rotation_swap(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_rotation_swap_context() TO authenticated;

REVOKE ALL ON FUNCTION public.accept_rotation_swap_as(UUID, UUID) FROM PUBLIC, authenticated, anon;
REVOKE ALL ON FUNCTION public.decline_rotation_swap_as(UUID, UUID) FROM PUBLIC, authenticated, anon;
REVOKE ALL ON FUNCTION public.rotation_swap_candidates(UUID) FROM PUBLIC, authenticated, anon;
REVOKE ALL ON FUNCTION public.rotation_swap_counterpart(UUID, UUID) FROM PUBLIC, authenticated, anon;
