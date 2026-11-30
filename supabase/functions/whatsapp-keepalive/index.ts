// Lembrete para manter aberta a janela de 24 h do WhatsApp (API oficial).
//
// Chamada pelo pg_cron a cada 15 min. Para cada destinatário de notificações
// que LIGOU "manter janela aberta" no painel: se a última mensagem dele foi há
// mais de 21 h (a janela fecha em 24 h), manda — ainda de graça, dentro da
// janela — um botão "Manter aberta". Ao tocar, a janela renova por mais 24 h e
// os alertas seguintes continuam saindo como texto livre, sem custo.
//
// Se a pessoa não tocar, nada se perde: os alertas passam a sair pelo
// template pago (sendNotification cuida disso). A prioridade é a mensagem
// chegar; economizar vem depois.
//
// Idempotente: um lembrete por janela (whatsapp_contacts.window_reminded_at).

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveWhatsAppConfig, sendMetaButtons, formatPhoneNumber } from "../_shared/whatsapp.ts";

const REMIND_AFTER_H = 21;      // manda o lembrete a partir de 21 h da última mensagem…
const REMIND_UNTIL_H = 23.4;    // …e só enquanto ainda dá tempo (a janela fecha em 24 h)

serve(async () => {
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const config = await resolveWhatsAppConfig(db);
    if (!config || config.provider !== "meta") {
      return new Response(JSON.stringify({ skipped: "API oficial não está ativa" }), { status: 200 });
    }

    const { data: recipients } = await db
      .from("notification_recipients")
      .select("whatsapp")
      .eq("keep_window_open", true)
      // Síndico nunca recebe o lembrete, mesmo que a opção tenha ficado marcada.
      .or("is_location_admin.is.null,is_location_admin.eq.false");
    const phones = [...new Set((recipients || []).map((r: any) => formatPhoneNumber(String(r.whatsapp || ""))))]
      .filter((p) => p.length >= 12);
    if (!phones.length) return new Response(JSON.stringify({ reminded: 0 }), { status: 200 });

    const { data: contacts } = await db
      .from("whatsapp_contacts")
      .select("phone, last_inbound_at, window_reminded_at")
      .in("phone", phones);

    const now = Date.now();
    let reminded = 0;
    for (const c of contacts || []) {
      if (!c.last_inbound_at) continue; // janela nunca aberta: nada a manter
      const ageH = (now - new Date(c.last_inbound_at).getTime()) / 3600000;
      if (ageH < REMIND_AFTER_H || ageH > REMIND_UNTIL_H) continue;
      if (c.window_reminded_at && new Date(c.window_reminded_at) > new Date(c.last_inbound_at)) continue;

      const ok = await sendMetaButtons(
        config,
        c.phone,
        "⏰ PONTZAP: sua janela de mensagens grátis fecha em menos de 3 horas.\n\n" +
          "Toque no botão para mantê-la aberta por mais 24 h — os alertas continuam chegando sem custo. " +
          "Se não tocar, tudo bem: os alertas continuam chegando normalmente.",
        [{ id: "keepalive", title: "👍 Manter aberta" }],
      );
      if (ok) {
        reminded++;
        await db.from("whatsapp_contacts").update({ window_reminded_at: new Date().toISOString() }).eq("phone", c.phone);
      }
    }
    return new Response(JSON.stringify({ reminded }), { status: 200 });
  } catch (e) {
    console.error("whatsapp-keepalive error:", e);
    return new Response(JSON.stringify({ error: String(e) }), { status: 200 });
  }
});
