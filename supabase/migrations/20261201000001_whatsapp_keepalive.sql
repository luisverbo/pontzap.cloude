-- ============================================================================
-- "Manter a janela de 24 h aberta" (API oficial do WhatsApp)
--
-- O destinatário liga a opção no painel. Quando a janela dele estiver para
-- fechar, a função whatsapp-keepalive manda (de graça, ainda dentro da janela)
-- um botão "Manter aberta". Tocando, a janela renova e os alertas seguem como
-- texto livre, sem custo. Sem toque, os alertas continuam chegando pelo
-- template pago — a mensagem nunca deixa de chegar.
-- ============================================================================

ALTER TABLE public.notification_recipients
  ADD COLUMN IF NOT EXISTS keep_window_open BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.whatsapp_contacts
  ADD COLUMN IF NOT EXISTS window_reminded_at TIMESTAMPTZ;

SELECT cron.unschedule('pontzap-whatsapp-keepalive')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'pontzap-whatsapp-keepalive');

SELECT cron.schedule(
  'pontzap-whatsapp-keepalive',
  '*/15 * * * *',
  $$
  SELECT net.http_post(
    url := 'https://hzedbdiznmlnlxnmtoho.supabase.co/functions/v1/whatsapp-keepalive',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := '{}'::jsonb
  );
  $$
);
