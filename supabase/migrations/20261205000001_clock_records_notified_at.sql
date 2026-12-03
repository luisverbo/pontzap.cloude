-- Marca quando o aviso de WhatsApp da batida saiu: o servidor envia sozinho
-- (register-clock) e o app também pede; só o primeiro envia.
ALTER TABLE public.clock_records ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;
UPDATE public.clock_records SET notified_at = created_at WHERE notified_at IS NULL AND timestamp < now() - interval '2 hours';
