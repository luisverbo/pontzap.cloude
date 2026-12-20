-- Quais guardiões a parceira cobre quando ELA cria a escala (NULL = todos os fixos).
ALTER TABLE public.partner_companies ADD COLUMN IF NOT EXISTS covered_guardian_ids UUID[];
