// Envia uma escala rotativa (um período) no WhatsApp.
//
//   POST { planId, mode: "all" | "changed" | "partner_review" }
//
//   all     → manda para todo mundo da escala (primeira publicação)
//   changed → manda só para quem teve a escala alterada desde o último envio
//   partner_review → manda SÓ para as empresas parceiras analisarem
//                    (funcionários ainda não recebem nada)
//
// Empresas parceiras: o dono recebe a lista de coberturas da empresa dele com
// o link do portal; os folguistas dela recebem os próprios dias, como os nossos.
//
// Também é chamada pelo próprio servidor (service role) depois de uma troca
// de folga entre guardiões.
//
// Guardião recebe as folgas extras dele; folguista recebe a agenda de
// coberturas (dia, condomínio e de quem é a folga). O que cada pessoa recebeu
// fica guardado (hash) em rotation_plan_notifications — é assim que sabemos
// quem mudou.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveWhatsAppConfig, sendNotification } from "../_shared/whatsapp.ts";
import { shiftLabel } from "../_shared/partnerPay.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const WD_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const WD_LONG = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const dayLabel = (iso: string) => `${WD_SHORT[weekday(iso)]} ${dm(iso)}`;

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function fixedOffLabel(weekdays: number[]): string {
  if (!weekdays?.length) return "não definida";
  return weekdays.map((w) => `toda ${WD_LONG[w]}`).join(" e ");
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const db = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "Não autenticado." }, 401);
    // Chamada interna do servidor (troca de folga aceita) usa a service role.
    const internal = token === Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    let userId = "";
    if (!internal) {
      const { data: userData, error: userErr } = await db.auth.getUser(token);
      if (userErr || !userData?.user) return json({ error: "Sessão inválida." }, 401);
      userId = userData.user.id;
    }

    const body = await req.json().catch(() => ({}));
    const planId = String(body?.planId || "");
    const mode = body?.mode === "changed" ? "changed" : body?.mode === "partner_review" ? "partner_review" : "all";
    if (!planId) return json({ error: "planId é obrigatório." }, 400);

    const { data: plan } = await db.from("rotation_plans").select("*").eq("id", planId).maybeSingle();
    if (!plan) return json({ error: "Escala não encontrada." }, 404);

    // --- Só quem manda na empresa da escala ---
    const { data: isMaster } = internal ? { data: true } : await db.rpc("is_master_user", { _user_id: userId });
    let allowed = internal || !!isMaster;
    if (!allowed) {
      const { data: owned } = await db.from("companies").select("id")
        .eq("id", plan.company_id).eq("admin_user_id", userId).maybeSingle();
      allowed = !!owned;
    }
    if (!allowed) {
      const { data: self } = await db.from("employees").select("company_id").eq("user_id", userId).maybeSingle();
      const { data: role } = await db.from("user_roles").select("role")
        .eq("user_id", userId).in("role", ["admin", "manager"]).maybeSingle();
      allowed = !!role && self?.company_id === plan.company_id;
    }
    if (!allowed) return json({ error: "Sem permissão." }, 403);

    // --- Dados da escala ---
    const config = plan.config || {};
    const guardianCfg: { employee_id: string; off_weekdays: number[] }[] = config.guardians || [];
    const floaterCfg: { employee_id: string }[] = config.floaters || [];

    const { data: offs } = await db.from("day_offs")
      .select("employee_id, substitute_id, partner_id, date, cover_location_id")
      .eq("rotation_plan_id", planId)
      .order("date", { ascending: true });

    // Folguistas = os escolhidos na geração + os que a parceira escalou
    const floaterIds = [...new Set([
      ...floaterCfg.map((f) => f.employee_id),
      ...(offs || []).map((o: any) => o.substitute_id).filter(Boolean),
    ])] as string[];
    const empIds = [...new Set([
      ...guardianCfg.map((g) => g.employee_id),
      ...floaterIds,
    ])];
    const { data: emps } = await db.from("employees").select("id, user_id").in("id", empIds);
    const userIds = (emps || []).map((e: any) => e.user_id).filter(Boolean);
    const { data: profs } = userIds.length
      ? await db.from("profiles").select("id, name, phone").in("id", userIds)
      : { data: [] as any[] };
    const profByUser = new Map((profs || []).map((p: any) => [p.id, p]));
    const person = new Map((emps || []).map((e: any) => [e.id, profByUser.get(e.user_id) || {}]));
    const nameOf = (id: string | null) => (id && (person.get(id) as any)?.name) || "—";

    const locIds = [...new Set((offs || []).map((o: any) => o.cover_location_id).filter(Boolean))];
    const { data: locs } = locIds.length
      ? await db.from("locations").select("id, name, cover_shifts, cover_start_time, cover_end_time").in("id", locIds)
      : { data: [] as any[] };
    const locName = new Map((locs || []).map((l: any) => [l.id, l.name]));
    // Horário da cobertura; condomínio dividido usa a piscina de quem folga
    const hoursOf = (o: any) => {
      const label = shiftLabel((locs || []).find((l: any) => l.id === o.cover_location_id), o.employee_id);
      return label ? ` ${label}` : "";
    };

    const partnerIds = [...new Set((offs || []).map((o: any) => o.partner_id).filter(Boolean))] as string[];
    const { data: partnerRows } = partnerIds.length
      ? await db.from("partner_companies").select("id, name, whatsapp, portal_token, owner_employee_id").in("id", partnerIds)
      : { data: [] as any[] };
    const partnerName = new Map((partnerRows || []).map((p: any) => [p.id, p.name]));

    const { data: company } = await db.from("companies").select("name").eq("id", plan.company_id).maybeSingle();
    const companyName = company?.name || "sua empresa";

    // Cada escala tem o seu período: é ele que identifica a escala na mensagem
    const monthLabel = `${dm(plan.start_date)} a ${dm(plan.end_date)}`;
    const allDates = (offs || []).map((o: any) => o.date as string);
    const period = allDates.length ? `${dm(allDates[0])} a ${dm(allDates[allDates.length - 1])}` : "-";

    const { data: previous } = await db.from("rotation_plan_notifications")
      .select("employee_id, role, content_hash").eq("plan_id", planId);
    const lastHash = new Map((previous || []).map((p: any) => [`${p.employee_id}|${p.role}`, p.content_hash]));

    const waConfig = await resolveWhatsAppConfig(db);
    if (!waConfig) return json({ error: "WhatsApp não configurado no Painel Master." }, 400);

    const report = { sent: 0, skipped: 0, noPhone: [] as string[], failed: [] as string[] };

    // --- Empresas parceiras: lista das coberturas dela + link do portal ---
    const notifyPartners = async (situation: string, title: string) => {
      const notified = (plan.partner_notified || {}) as Record<string, string>;
      for (const p of partnerRows || []) {
        const mine = (offs || []).filter((o: any) => o.partner_id === p.id);
        const lines = mine.map((o: any) =>
          `• ${dayLabel(o.date)} — ${locName.get(o.cover_location_id) || "condomínio"}${hoursOf(o)}` +
          ` · ${o.substitute_id ? nameOf(o.substitute_id) : "folguista a definir"}`);
        const content = `${situation}|${lines.join("|")}`;
        const hash = await sha256(content);
        if (mode === "changed" && notified[p.id] === hash) { report.skipped++; continue; }
        if (!p.whatsapp?.trim()) {
          report.noPhone.push(p.name);
          await db.from("whatsapp_messages").insert({
            company_id: plan.company_id, phone: "—", recipient_name: p.name, kind: `Escala ${monthLabel} — empresa parceira`,
            via: "texto", status: "falhou", error: "Sem WhatsApp no cadastro",
          });
          continue;
        }
        const text = [
          title, `${companyName} · ${monthLabel}`, ``,
          ...(lines.length ? lines : ["Nenhuma cobertura neste período."]), ``,
          `Situação: ${situation}.`,
          p.owner_employee_id
            ? `Abra o app PONTZAP e toque em *Minha Empresa* para ver e confirmar.`
            : `Abra o portal: ${Deno.env.get("PUBLIC_APP_URL") || "https://pontzap-cloude.vercel.app"}/parceiro/${p.portal_token}`,
        ].join("\n");
        const ok = await sendNotification(db, waConfig, p.whatsapp, text, {
          template: "parceira_escala",
          params: [companyName, monthLabel, String(mine.length), situation],
          urlSuffix: p.portal_token,
          log: { companyId: plan.company_id, name: p.name, kind: `Escala ${monthLabel} — empresa parceira` },
        });
        if (ok) { report.sent++; notified[p.id] = hash; } else report.failed.push(p.name);
      }
      await db.from("rotation_plans").update({ partner_notified: notified }).eq("id", planId);
    };

    if (mode === "partner_review") {
      if (!partnerRows?.length) return json({ error: "Esta escala não tem coberturas de empresa parceira." }, 400);
      await db.from("rotation_plans").update({
        status: "partner_review", partner_sent_at: new Date().toISOString(),
        partner_confirmed_at: null,
        // Só lembrando quem ainda está analisando: não apaga o que ela já mudou
        ...(plan.status === "partner_review" ? {} : { partner_changes: [], partner_note: null }),
      }).eq("id", planId);
      plan.partner_notified = {};
      await notifyPartners("aguardando a sua confirmação", "📋 *PONTZAP — Escala para você analisar*");
      return json({ success: true, ...report });
    }

    const deliver = async (
      employeeId: string,
      role: "guardian" | "floater",
      content: string,
      buildText: (updated: boolean) => string,
      spec: Parameters<typeof sendNotification>[4],
    ) => {
      const key = `${employeeId}|${role}`;
      const hash = await sha256(content);
      const before = lastHash.get(key);
      if (mode === "changed" && before === hash) { report.skipped++; return; }

      const phone = (person.get(employeeId) as any)?.phone as string | undefined;
      let ok = false;
      if (!phone?.trim()) {
        report.noPhone.push(nameOf(employeeId));
        await db.from("whatsapp_messages").insert({
          company_id: plan.company_id, phone: "—", recipient_name: nameOf(employeeId),
          kind: role === "guardian" ? `Escala ${monthLabel} — folgas do guardião` : `Escala ${monthLabel} — coberturas do folguista`,
          via: "texto", body: buildText(!!before), status: "falhou", error: "Sem WhatsApp no cadastro",
        });
      } else {
        ok = await sendNotification(db, waConfig, phone, buildText(!!before), {
          ...spec, log: { companyId: plan.company_id, name: nameOf(employeeId),
            kind: role === "guardian" ? `Escala ${monthLabel} — folgas do guardião` : `Escala ${monthLabel} — coberturas do folguista` },
        });
        if (ok) report.sent++; else report.failed.push(nameOf(employeeId));
      }
      await db.from("rotation_plan_notifications").upsert({
        plan_id: planId, employee_id: employeeId, role, content_hash: hash,
        sent_at: new Date().toISOString(), sent: ok,
      }, { onConflict: "plan_id,employee_id,role" });
    };

    // --- Guardiões ---
    for (const g of guardianCfg) {
      const mine = (offs || []).filter((o: any) => o.employee_id === g.employee_id);
      const lines = mine.map((o: any) => `• ${dayLabel(o.date)}${o.substitute_id ? ` — cobertura: ${nameOf(o.substitute_id)}`
        : o.partner_id ? ` — cobertura: ${partnerName.get(o.partner_id) || "empresa parceira"}` : ""}`);
      const content = `${fixedOffLabel(g.off_weekdays)}|${lines.join("|")}`;
      const summary = mine.map((o: any) => dayLabel(o.date)).join(", ") || "nenhuma neste período";
      await deliver(
        g.employee_id, "guardian", content,
        (updated) => [
          updated ? `🔄 *PONTZAP — Escala de folgas ATUALIZADA*` : `📅 *PONTZAP — Sua escala de folgas*`,
          `${companyName} · ${monthLabel}`,
          ``,
          `🛌 Folga fixa: ${fixedOffLabel(g.off_weekdays)}`,
          `➕ Folgas extras:`,
          ...(lines.length ? lines : ["• nenhuma neste período"]),
          ``,
          `Em caso de dúvida, fale com a empresa.`,
        ].join("\n"),
        { template: "escala_folgas", params: [monthLabel, companyName, summary, fixedOffLabel(g.off_weekdays)], buttons: ["escala_ok"] },
      );
    }

    // --- Folguistas ---
    for (const fid of floaterIds) {
      const f = { employee_id: fid };
      const mine = (offs || []).filter((o: any) => o.substitute_id === f.employee_id);
      const lines = mine.map((o: any) =>
        `• ${dayLabel(o.date)} — ${locName.get(o.cover_location_id) || "local a definir"}${hoursOf(o)} (folga de ${nameOf(o.employee_id)})`);
      const content = lines.join("|");
      await deliver(
        f.employee_id, "floater", content,
        (updated) => [
          updated ? `🔄 *PONTZAP — Escala de coberturas ATUALIZADA*` : `📅 *PONTZAP — Sua escala de coberturas*`,
          `${companyName} · ${monthLabel}`,
          ``,
          ...(lines.length ? lines : ["Nenhuma cobertura neste período."]),
          ``,
          `Bata o ponto no condomínio do dia. Em caso de dúvida, fale com a empresa.`,
        ].join("\n"),
        {
          template: "escala_coberturas",
          params: [monthLabel, companyName, String(mine.length), period],
          buttons: ["@details"],
        },
      );
    }

    if (partnerRows?.length) {
      await notifyPartners("escala aprovada — os folguistas escolhidos já receberam os seus dias",
        "✅ *PONTZAP — Escala aprovada*");
    }

    if (plan.status !== "published") {
      await db.from("rotation_plans").update({ status: "published", published_at: new Date().toISOString() })
        .eq("id", planId);
    }

    return json({ success: true, ...report });
  } catch (e: any) {
    console.error("rotation-notify error:", e);
    return json({ error: e?.message || "Erro inesperado." }, 500);
  }
});
