// Portal da Empresa Parceira — link + PIN, sem usuário.
//
// O dono da parceira abre /parceiro/<token>, digita o PIN e vê SOMENTE as
// coberturas entregues à empresa dele (dia, condomínio, horário) e os
// folguistas dele. Enquanto a escala está "em análise" ele escolhe qual
// folguista vai em cada dia e confirma; aí a empresa contratante aprova.
//
// Ações (POST): { token, pin, action?: 'load' | 'assign' | 'confirm', ... }
// Proteções: token longo, PIN com bloqueio de 15 min após 5 erros, tudo
// montado aqui com a service role (o navegador nunca consulta o banco).

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveWhatsAppConfig, sendNotification } from "../_shared/whatsapp.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho",
  "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    const token = String(body?.token ?? "");
    const pin = String(body?.pin ?? "");
    const action = String(body?.action ?? "load");
    if (token.length < 32) return json({ error: "Link inválido." }, 400);

    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: partner } = await db.from("partner_companies").select("*").eq("portal_token", token).maybeSingle();
    if (!partner || !partner.is_active) return json({ error: "Este acesso não está disponível." }, 404);

    // --- PIN ---
    if (partner.locked_until && new Date(partner.locked_until) > new Date()) {
      const mins = Math.ceil((new Date(partner.locked_until).getTime() - Date.now()) / 60000);
      return json({ error: `Muitas tentativas. Tente de novo em ${mins} min.`, locked: true }, 429);
    }
    if (!partner.pin_hash) return json({ error: "A empresa ainda não definiu o PIN deste acesso." }, 403);
    if (!pin) return json({ needs_pin: true }, 401);
    if ((await sha256Hex(`${token}:${pin}`)) !== partner.pin_hash) {
      const attempts = (partner.failed_attempts ?? 0) + 1;
      const lock = attempts >= MAX_ATTEMPTS;
      await db.from("partner_companies").update({
        failed_attempts: lock ? 0 : attempts,
        locked_until: lock ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null,
      }).eq("id", partner.id);
      return json({
        error: lock ? `PIN incorreto. Bloqueado por ${LOCK_MINUTES} minutos.`
          : `PIN incorreto (${MAX_ATTEMPTS - attempts} tentativa(s) restante(s)).`,
        needs_pin: true,
      }, 401);
    }
    if (partner.failed_attempts || partner.locked_until || action === "load") {
      await db.from("partner_companies").update({
        failed_attempts: 0, locked_until: null, last_access_at: new Date().toISOString(),
      }).eq("id", partner.id);
    }

    // Folguistas da parceira
    const { data: staffRows } = await db.from("employees")
      .select("id, user_id, is_active").eq("partner_id", partner.id);
    const staffIds = (staffRows || []).filter((e: any) => e.is_active !== false).map((e: any) => e.id);
    const userIds = (staffRows || []).map((e: any) => e.user_id).filter(Boolean);
    const { data: profs } = userIds.length
      ? await db.from("profiles").select("id, name").in("id", userIds)
      : { data: [] as any[] };
    const nameByUser = new Map((profs || []).map((p: any) => [p.id, p.name]));
    const staff = (staffRows || []).filter((e: any) => e.is_active !== false)
      .map((e: any) => ({ id: e.id, name: nameByUser.get(e.user_id) || "Folguista" }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const staffName = (id: string | null) => staff.find((s) => s.id === id)?.name ?? null;

    // ------------------------------------------------------------ assign
    if (action === "assign") {
      const dayOffId = String(body?.dayOffId ?? "");
      const employeeId = body?.employeeId ? String(body.employeeId) : null;
      if (employeeId && !staffIds.includes(employeeId)) return json({ error: "Folguista não é da sua empresa." }, 403);
      const { data: off } = await db.from("day_offs")
        .select("id, date, partner_id, substitute_id, rotation_plan_id, cover_location_id").eq("id", dayOffId).maybeSingle();
      if (!off || off.partner_id !== partner.id) return json({ error: "Cobertura não encontrada." }, 404);
      const { data: plan } = await db.from("rotation_plans").select("id, status, partner_changes").eq("id", off.rotation_plan_id).maybeSingle();
      if (!plan || plan.status !== "partner_review") {
        return json({ error: "Esta escala não está mais em análise. Fale com a empresa para mudar." }, 409);
      }
      // Folguista já está em outra cobertura no mesmo dia?
      if (employeeId) {
        const { data: clash } = await db.from("day_offs").select("id")
          .eq("date", off.date).eq("substitute_id", employeeId).neq("id", off.id).limit(1);
        if ((clash || []).length) return json({ error: `${staffName(employeeId)} já está escalado em outro condomínio nesse dia.` }, 409);
      }
      if (off.substitute_id === employeeId) return json({ success: true });
      const { error } = await db.from("day_offs").update({ substitute_id: employeeId }).eq("id", off.id);
      if (error) return json({ error: "Não foi possível salvar." }, 500);
      const { data: loc } = await db.from("locations").select("name").eq("id", off.cover_location_id).maybeSingle();
      const changes = Array.isArray(plan.partner_changes) ? plan.partner_changes : [];
      changes.push({
        at: new Date().toISOString(), date: off.date, location: loc?.name ?? "",
        from: staffName(off.substitute_id) ?? "sem nome", to: staffName(employeeId) ?? "sem nome",
      });
      await db.from("rotation_plans").update({ partner_changes: changes }).eq("id", plan.id);
      return json({ success: true });
    }

    // ------------------------------------------------------------ confirm
    if (action === "confirm") {
      const planId = String(body?.planId ?? "");
      const note = String(body?.note ?? "").trim().slice(0, 500) || null;
      const { data: plan } = await db.from("rotation_plans")
        .select("id, status, month, company_id, partner_changes").eq("id", planId).maybeSingle();
      if (!plan || plan.company_id !== partner.company_id) return json({ error: "Escala não encontrada." }, 404);
      if (plan.status !== "partner_review") return json({ error: "Esta escala não está aguardando confirmação." }, 409);
      const { count } = await db.from("day_offs").select("id", { count: "exact", head: true })
        .eq("rotation_plan_id", plan.id).eq("partner_id", partner.id);
      if (!count) return json({ error: "Não há coberturas da sua empresa nesta escala." }, 404);

      await db.from("rotation_plans").update({
        status: "partner_confirmed", partner_confirmed_at: new Date().toISOString(), partner_note: note,
      }).eq("id", plan.id);

      // Avisa a empresa contratante (quem recebe alertas para todos os locais)
      try {
        const cfg = await resolveWhatsAppConfig(db);
        const { data: recips } = await db.from("notification_recipients")
          .select("whatsapp, scope_type, receives_alerts, is_location_admin").eq("company_id", plan.company_id);
        const targets = (recips || []).filter((r: any) => r.scope_type === "all" && r.receives_alerts !== false && !r.is_location_admin);
        const nChanges = (Array.isArray(plan.partner_changes) ? plan.partner_changes : []).length;
        const changesText = nChanges ? `${nChanges} troca(s) de folguista` : "nenhuma";
        const ml = monthLabel(plan.month);
        const text = `✅ *Escala confirmada pela parceira*\n\n${partner.name} confirmou a escala de coberturas de ${ml}.\n` +
          `Alterações: ${changesText}.${note ? `\nObservação: ${note}` : ""}\n\nAbra o PONTZAP em *Escala 5x2* para aprovar e publicar.`;
        if (cfg) {
          for (const t of targets) {
            await sendNotification(db, cfg, t.whatsapp, text, {
              template: "parceira_confirmou", params: [partner.name, ml, changesText], buttons: ["ack"],
            });
          }
        }
      } catch (e) {
        console.error("partner confirm notify:", e);
      }
      return json({ success: true });
    }

    // ------------------------------------------------------------ load
    const { data: comp } = await db.from("companies").select("name, phone").eq("id", partner.company_id).maybeSingle();
    const { data: offs } = await db.from("day_offs")
      .select("id, date, substitute_id, rotation_plan_id, cover_location_id")
      .eq("partner_id", partner.id)
      .gte("date", new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10))
      .order("date");
    const planIds = [...new Set((offs || []).map((o: any) => o.rotation_plan_id).filter(Boolean))];
    const { data: plans } = planIds.length
      ? await db.from("rotation_plans")
        .select("id, month, status, partner_sent_at, partner_confirmed_at, partner_note")
        .in("id", planIds).in("status", ["partner_review", "partner_confirmed", "published"])
      : { data: [] as any[] };
    const locIds = [...new Set((offs || []).map((o: any) => o.cover_location_id).filter(Boolean))];
    const { data: locs } = locIds.length
      ? await db.from("locations").select("id, name, cover_start_time, cover_end_time").in("id", locIds)
      : { data: [] as any[] };
    const locById = new Map((locs || []).map((l: any) => [l.id, l]));

    const out = (plans || []).sort((a: any, b: any) => b.month.localeCompare(a.month)).map((p: any) => ({
      id: p.id,
      month: p.month.slice(0, 7),
      month_label: monthLabel(p.month),
      status: p.status,
      editable: p.status === "partner_review",
      partner_note: p.partner_note,
      slots: (offs || []).filter((o: any) => o.rotation_plan_id === p.id).map((o: any) => {
        const l: any = locById.get(o.cover_location_id) || {};
        return {
          id: o.id,
          date: o.date,
          location: l.name ?? "Condomínio",
          start: l.cover_start_time ? String(l.cover_start_time).slice(0, 5) : null,
          end: l.cover_end_time ? String(l.cover_end_time).slice(0, 5) : null,
          employee_id: o.substitute_id,
          employee_name: staffName(o.substitute_id),
        };
      }),
    }));

    return json({
      partner_name: partner.name,
      company_name: comp?.name ?? null,
      company_phone: comp?.phone ?? null,
      staff,
      plans: out,
    });
  } catch (e) {
    console.error("partner-portal error:", e);
    return json({ error: "Erro interno." }, 500);
  }
});
