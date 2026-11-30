// Envia folhas de ponto fechadas para a contadora pelo WhatsApp.
//
//   POST { closingIds: string[] }
//
// Só quem administra a empresa. Destino = overtime_config.accountant_whatsapp
// (nunca vem do corpo da requisição). Com a janela de 24 h da contadora
// aberta, o PDF chega como arquivo (grátis); fechada, vai o template com o
// botão "Abrir folha".

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveWhatsAppConfig, sendNotification, sendMetaDocument, windowIsOpen } from "../_shared/whatsapp.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho",
  "agosto", "setembro", "outubro", "novembro", "dezembro"];
const hm = (min: number) => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: userData } = await db.auth.getUser(token);
    const userId = userData?.user?.id;
    if (!userId) return json({ error: "Sessão inválida." }, 401);

    const body = await req.json().catch(() => ({}));
    const ids: string[] = Array.isArray(body?.closingIds) ? body.closingIds.map(String) : [];
    if (!ids.length) return json({ error: "Nenhuma folha selecionada." }, 400);

    const { data: closings } = await db.from("timesheet_closings").select("*").in("id", ids);
    if (!closings?.length) return json({ error: "Folhas não encontradas." }, 404);
    const companyIds = [...new Set(closings.map((c: any) => c.company_id))];
    if (companyIds.length !== 1) return json({ error: "Folhas de empresas diferentes." }, 400);
    const companyId = companyIds[0];

    // --- Só a gestão daquela empresa ---
    const { data: isMaster } = await db.rpc("is_master_user", { _user_id: userId });
    let allowed = !!isMaster;
    if (!allowed) {
      const { data: owned } = await db.from("companies").select("id").eq("id", companyId).eq("admin_user_id", userId).maybeSingle();
      allowed = !!owned;
    }
    if (!allowed) {
      const { data: self } = await db.from("employees").select("company_id").eq("user_id", userId).maybeSingle();
      const { data: role } = await db.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
      allowed = !!role && self?.company_id === companyId;
    }
    if (!allowed) return json({ error: "Sem permissão." }, 403);

    const { data: cfg } = await db.from("overtime_config").select("accountant_whatsapp").eq("company_id", companyId).maybeSingle();
    const to = cfg?.accountant_whatsapp?.trim();
    if (!to) return json({ error: "Cadastre o WhatsApp da contadora nas regras de hora extra." }, 400);

    const wa = await resolveWhatsAppConfig(db);
    if (!wa) return json({ error: "WhatsApp não configurado." }, 400);

    const { data: company } = await db.from("companies").select("name").eq("id", companyId).maybeSingle();
    const companyName = company?.name || "a empresa";
    const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/timesheet-file?t=`;
    const open = wa.provider === "meta" && await windowIsOpen(db, to);

    const results: { id: string; name: string; sent: boolean }[] = [];
    for (const c of closings as any[]) {
      if (!c.pdf_path || !c.file_token) { results.push({ id: c.id, name: "?", sent: false }); continue; }
      const { data: emp } = await db.from("employees").select("user_id").eq("id", c.employee_id).maybeSingle();
      const { data: prof } = emp?.user_id ? await db.from("profiles").select("name").eq("id", emp.user_id).maybeSingle() : { data: null };
      const name = prof?.name || "Funcionário";
      const [y, m] = String(c.month).split("-").map(Number);
      const monthLabel = `${MONTHS[m - 1]} de ${y}`;
      const link = base + c.file_token;
      const overtime = hm(c.approved_overtime_minutes || 0);
      const caption = `Folha de ponto — ${name} — ${monthLabel}\nHoras extras aprovadas: ${overtime}\n${companyName}`;

      let ok: boolean;
      if (open) {
        ok = await sendMetaDocument(wa, to, link, `folha-${name.split(" ")[0].toLowerCase()}-${String(m).padStart(2, "0")}-${y}.pdf`, caption);
      } else {
        ok = await sendNotification(db, wa, to, `📄 *PONTZAP — ${caption.replace(/\n/g, "\n")}*\n\nAbrir: ${link}`, {
          template: "folha_ponto",
          params: [name, monthLabel, companyName, overtime],
          urlSuffix: c.file_token,
        });
      }
      if (ok) await db.from("timesheet_closings").update({ sent_at: new Date().toISOString(), sent_to: to }).eq("id", c.id);
      results.push({ id: c.id, name, sent: ok });
    }

    return json({ success: true, results });
  } catch (e: any) {
    console.error("send-timesheets error:", e);
    return json({ error: e?.message || "Erro inesperado." }, 500);
  }
});
