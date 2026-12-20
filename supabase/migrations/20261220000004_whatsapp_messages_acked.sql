-- A pessoa tocou no botão da mensagem (ex.: "Recebi a escala").
ALTER TABLE public.whatsapp_messages ADD COLUMN IF NOT EXISTS acked_at TIMESTAMPTZ;
