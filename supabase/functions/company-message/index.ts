// Recado da empresa escrito no painel (ex.: "essa é a escala correta").
//
//   POST { employeeIds: string[], text: string }
//
// Janela de 24 h aberta → vai como mensagem normal (grátis).
// Fechada → vai pelo modelo aprovado "aviso_empresa" (com o texto dentro).
// Tudo fica no histórico "Mensagens enviadas".

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveWhatsAppConfig, sendNotification } from "../_shared/whatsapp.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = jwt ? await db.auth.getUser(jwt) : { data: null as any };
    if (!u?.user) return json({ error: "Faça login." }, 401);
    const userId = u.user.id;

    // Só admin/gestor da empresa (ou dono, ou master)
    const { data: isMaster } = await db.rpc("is_master_user", { _user_id: userId });
    const { data: owned } = await db.from("companies").select("id").eq("admin_user_id", userId).maybeSingle();
    const { data: self } = await db.from("employees").select("company_id").eq("user_id", userId).maybeSingle();
    const { data: role } = await db.from("user_roles").select("role").eq("user_id", userId).in("role", ["admin", "manager"]).maybeSingle();
    const body = await req.json().catch(() => ({}));
    let companyId: string | null = owned?.id ?? (role ? self?.company_id ?? null : null);
    if (isMaster && body?.companyId) companyId = String(body.companyId);
    if (!companyId) return json({ error: "Sem permissão." }, 403);

    const text = String(body?.text ?? "").trim();
    const ids: string[] = Array.isArray(body?.employeeIds) ? body.employeeIds.map(String).slice(0, 200) : [];
    if (text.length < 3) return json({ error: "Escreva a mensagem." }, 400);
    if (text.length > 900) return json({ error: "Mensagem muito longa (máximo 900 letras)." }, 400);
    if (!ids.length) return json({ error: "Escolha pelo menos uma pessoa." }, 400);

    const { data: emps } = await db.from("employees").select("id, user_id, company_id").in("id", ids).eq("company_id", companyId);
    const { data: profs } = (emps || []).length
      ? await db.from("profiles").select("id, name, phone").in("id", (emps || []).map((e: any) => e.user_id))
      : { data: [] as any[] };
    const { data: comp } = await db.from("companies").select("name").eq("id", companyId).maybeSingle();
    const companyName = comp?.name || "sua empresa";
    const cfg = await resolveWhatsAppConfig(db);
    if (!cfg) return json({ error: "WhatsApp não configurado no Painel Master." }, 400);

    const report = { sent: 0, failed: [] as string[], noPhone: [] as string[] };
    for (const e of emps || []) {
      const p: any = (profs || []).find((x: any) => x.id === e.user_id) || {};
      const name = p.name || "Funcionário";
      if (!p.phone?.trim()) {
        report.noPhone.push(name);
        await db.from("whatsapp_messages").insert({
          company_id: companyId, phone: "—", recipient_name: name, kind: "Mensagem da empresa",
          via: "texto", body: text, status: "falhou", error: "Sem WhatsApp no cadastro",
        });
        continue;
      }
      const ok = await sendNotification(db, cfg, p.phone, `📢 *${companyName}*\n\n${text}`, {
        template: "aviso_empresa",
        params: [companyName, text.replace(/\s*\n+\s*/g, " ").replace(/[.\s]+$/, "")],
        buttons: ["ack"],
        log: { companyId, name, kind: "Mensagem da empresa" },
      });
      if (ok) report.sent++; else report.failed.push(name);
    }
    return json({ success: true, ...report });
  } catch (e) {
    console.error("company-message error:", e);
    return json({ error: "Erro interno." }, 500);
  }
});
