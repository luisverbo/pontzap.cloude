-- Feriados especiais da empresa parceira (Natal, Ano Novo, Carnaval…).
-- Lista de {date: 'YYYY-MM-DD', name: text, value: numeric}: se alguém da
-- parceira trabalhar nessa data, paga a diária mais "value", no lugar do
-- adicional de feriado comum (holiday_rate). Só acrescenta a coluna.
ALTER TABLE public.partner_companies
  ADD COLUMN IF NOT EXISTS special_days jsonb NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.partner_companies.holiday_rate IS
  'Adicional por dia trabalhado em feriado: soma à diária (no mensal, soma ao mês).';
COMMENT ON COLUMN public.partner_companies.special_days IS
  'Feriados especiais [{date, name, value}]: diária + value naquela data, no lugar de holiday_rate.';
