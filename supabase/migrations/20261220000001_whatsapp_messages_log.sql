-- Histórico de mensagens de WhatsApp enviadas pelo sistema, com o status que
-- a Meta devolve (enviada → entregue → lida, ou falhou). Só o servidor grava.
CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  recipient_name TEXT,
  kind TEXT,
  template TEXT,
  via TEXT NOT NULL,
  body TEXT,
  wa_message_id TEXT,
  status TEXT NOT NULL,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_company ON public.whatsapp_messages (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_wa_id ON public.whatsapp_messages (wa_message_id);
ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins view whatsapp messages" ON public.whatsapp_messages;
CREATE POLICY "Admins view whatsapp messages" ON public.whatsapp_messages FOR SELECT
USING (
  (public.is_admin_or_manager(auth.uid()) AND (
    company_id = public.get_user_company_id(auth.uid())
    OR company_id IN (SELECT id FROM public.companies WHERE admin_user_id = auth.uid())))
  OR public.is_master_user(auth.uid()));
