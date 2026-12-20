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

const dowOf = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const addDays = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (d: string) => addDays(d, -((dowOf(d) + 6) % 7));
/** Semanas (segunda a domingo) que começam dentro do mês — igual à tela da empresa. */
function weeksOfMonth(month: string): string[][] {
  const first = `${month}-01`;
  let mon = addDays(first, (8 - dowOf(first)) % 7);
  const out: string[][] = [];
  while (mon.slice(0, 7) === month) {
    out.push(Array.from({ length: 7 }, (_, i) => addDays(mon, i)));
    mon = addDays(mon, 7);
  }
  return out;
}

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
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Dois jeitos de entrar:
    //  - link + PIN (sem usuário);
    //  - dono logado no app (funcionário marcado como dono da parceira).
    // deno-lint-ignore no-explicit-any
    let partner: any = null;
    let ownerMode = false;
    if (!token) {
      const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u } = jwt ? await db.auth.getUser(jwt) : { data: null as any };
      if (!u?.user) return json({ error: "Faça login para abrir o painel." }, 401);
      const { data: me } = await db.from("employees").select("id, is_active").eq("user_id", u.user.id).maybeSingle();
      if (!me || me.is_active === false) return json({ error: "Acesso não disponível." }, 403);
      const { data: owned } = await db.from("partner_companies").select("*").eq("owner_employee_id", me.id).maybeSingle();
      if (!owned || !owned.is_active) return json({ error: "Você não é responsável por nenhuma empresa parceira." }, 404);
      partner = owned;
      ownerMode = true;
      if (action === "load") {
        await db.from("partner_companies").update({ last_access_at: new Date().toISOString() }).eq("id", partner.id);
      }
    } else {
      if (token.length < 32) return json({ error: "Link inválido." }, 400);
      const { data: byToken } = await db.from("partner_companies").select("*").eq("portal_token", token).maybeSingle();
      partner = byToken;
      if (!partner || !partner.is_active) return json({ error: "Este acesso não está disponível." }, 404);

      // --- PIN ---
      if (partner.locked_until && new Date(partner.locked_until) > new Date()) {
        const mins = Math.ceil((new Date(partner.locked_until).getTime() - Date.now()) / 60000);
        return json({ error: `Muitas tentativas. Tente de novo em ${mins} min.`, locked: true }, 429);
      }
      if (!partner.pin_hash) {
        return json({
          error: partner.owner_employee_id
            ? "Abra o aplicativo PONTZAP com o seu login e toque em Minha Empresa."
            : "A empresa ainda não definiu o PIN deste acesso.",
        }, 403);
      }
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
    }
    const perms = {
      can_add_staff: ownerMode && !!partner.owner_can_add_staff,
      sees_overtime: !!partner.owner_sees_overtime,
      sees_values: !!partner.owner_sees_values,
    };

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

    // Guardiões que a parceira cobre (fixos ativos; a empresa pode limitar).
    const coveredGuardians = async (from: string, to: string) => {
      const { data: emps } = await db.from("employees")
        .select("id, user_id, type, partner_id, is_active, employee_locations(location_id, is_primary)")
        .eq("company_id", partner.company_id).eq("is_active", true);
      let list = (emps || []).filter((e: any) => e.type !== "substitute" && !e.partner_id);
      const only: string[] | null = partner.covered_guardian_ids;
      if (Array.isArray(only)) list = list.filter((e: any) => only.includes(e.id));
      const ids = list.map((e: any) => e.id);
      if (!ids.length) return [];
      // domingos de folga dos últimos 2 meses (rodízio de domingos)
      const histFrom = (() => { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 2); return d.toISOString().slice(0, 10); })();
      const [{ data: profs }, { data: fixed }, { data: offs }, { data: hist }] = await Promise.all([
        db.from("profiles").select("id, name").in("id", list.map((e: any) => e.user_id)),
        db.from("fixed_schedules").select("employee_id, day_of_week, works").in("employee_id", ids),
        db.from("day_offs").select("employee_id, date, partner_id, rotation_plan_id").in("employee_id", ids).gte("date", from).lte("date", to),
        db.from("day_offs").select("employee_id, date").in("employee_id", ids).gte("date", histFrom).lte("date", to),
      ]);
      const locIds = [...new Set(list.map((e: any) => (e.employee_locations?.find((l: any) => l.is_primary) || e.employee_locations?.[0])?.location_id).filter(Boolean))];
      const { data: locs } = locIds.length ? await db.from("locations").select("id, name").in("id", locIds) : { data: [] as any[] };
      const pname = new Map((profs || []).map((p: any) => [p.id, p.name]));
      const lname = new Map((locs || []).map((l: any) => [l.id, l.name]));
      return list.map((e: any) => {
        const loc = (e.employee_locations?.find((l: any) => l.is_primary) || e.employee_locations?.[0])?.location_id ?? null;
        const off = [...new Set((fixed || []).filter((f: any) => f.employee_id === e.id && f.works === false).map((f: any) => Number(f.day_of_week)))];
        return {
          id: e.id,
          name: pname.get(e.user_id) || "Guardião",
          location_id: loc,
          location: loc ? lname.get(loc) || "Condomínio" : "sem condomínio",
          off_weekdays: off.length ? off : [1],
          // folgas que NÃO são desta parceira (ficam bloqueadas)
          blocked: (offs || []).filter((o: any) => o.employee_id === e.id && o.partner_id !== partner.id).map((o: any) => o.date),
          sundays: (hist || []).filter((o: any) => o.employee_id === e.id && dowOf(o.date) === 0).map((o: any) => o.date).sort(),
        };
      }).sort((a: any, b: any) => a.name.localeCompare(b.name));
    };

    // Avisa a empresa contratante que há escala para aprovar.
    const notifyCompany = async (month: string, headline: string, detail: string, note: string | null) => {
      try {
        const cfg = await resolveWhatsAppConfig(db);
        if (!cfg) return;
        const { data: recips } = await db.from("notification_recipients")
          .select("whatsapp, scope_type, receives_alerts, is_location_admin").eq("company_id", partner.company_id);
        const targets = (recips || []).filter((r: any) => r.scope_type === "all" && r.receives_alerts !== false && !r.is_location_admin);
        const ml = monthLabel(month);
        const text = `✅ *${headline}*\n\n${partner.name} — escala de coberturas de ${ml}.\n` +
          `Alterações: ${detail}.${note ? `\nObservação: ${note}` : ""}\n\nAbra o PONTZAP em *Escala 5x2* para aprovar e publicar.`;
        for (const t of targets) {
          await sendNotification(db, cfg, t.whatsapp, text, {
            template: "parceira_confirmou", params: [partner.name, ml, detail], buttons: ["ack"],
            log: { companyId: partner.company_id, kind: `Escala ${ml} — parceira enviou para aprovar` },
          });
        }
      } catch (e) {
        console.error("partner notify company:", e);
      }
    };
    const EDITABLE = ["partner_review", "partner_confirmed"];
    // Mexeu depois de confirmar? Volta para "em análise" até confirmar de novo.
    const touchPlan = async (plan: any, change: Record<string, unknown>) => {
      const changes = Array.isArray(plan.partner_changes) ? plan.partner_changes : [];
      changes.push({ at: new Date().toISOString(), ...change });
      await db.from("rotation_plans").update({
        partner_changes: changes,
        ...(plan.status === "partner_confirmed" ? { status: "partner_review", partner_confirmed_at: null } : {}),
      }).eq("id", plan.id);
    };

    // ------------------------------------------------------------ plan_context
    if (action === "plan_context") {
      const month = /^\d{4}-\d{2}$/.test(String(body?.month ?? "")) ? String(body.month) : "";
      if (!month) return json({ error: "Mês inválido." }, 400);
      const weeks = weeksOfMonth(month);
      if (!weeks.length) return json({ error: "Mês sem semanas." }, 400);
      const guardians = await coveredGuardians(weeks[0][0], weeks[weeks.length - 1][6]);
      const { data: plan } = await db.from("rotation_plans").select("id, status").eq("company_id", partner.company_id).eq("month", `${month}-01`).maybeSingle();
      const { data: mine } = plan
        ? await db.from("day_offs").select("employee_id, date, substitute_id").eq("rotation_plan_id", plan.id).eq("partner_id", partner.id)
        : { data: [] as any[] };
      return json({
        month, weeks, guardians, staff,
        plan: plan ? { id: plan.id, status: plan.status } : null,
        existing: (mine || []).map((o: any) => ({ guardianId: o.employee_id, date: o.date, employeeId: o.substitute_id })),
      });
    }

    // ------------------------------------------------------------ submit_plan
    if (action === "submit_plan") {
      const month = /^\d{4}-\d{2}$/.test(String(body?.month ?? "")) ? String(body.month) : "";
      const weekStarts: string[] = Array.isArray(body?.weekStarts) ? body.weekStarts.map(String) : [];
      const items: { guardianId: string; date: string; employeeId?: string | null }[] = Array.isArray(body?.assignments) ? body.assignments : [];
      const note = String(body?.note ?? "").trim().slice(0, 500) || null;
      if (!month || !weekStarts.length) return json({ error: "Escolha o mês e o período." }, 400);
      const weeks = weeksOfMonth(month).filter((w) => weekStarts.includes(w[0]));
      if (!weeks.length) return json({ error: "Período inválido." }, 400);
      const period = new Set(weeks.flat());
      const guardians = await coveredGuardians(weeks[0][0], weeks[weeks.length - 1][6]);
      const gById = new Map(guardians.map((g: any) => [g.id, g]));

      // Regras: 1 folga extra por guardião por semana, fora da folga fixa e de outra folga.
      const seen = new Set<string>();
      for (const a of items) {
        const g: any = gById.get(String(a.guardianId));
        const date = String(a.date);
        if (!g) return json({ error: "Guardião fora da sua lista de cobertura." }, 400);
        if (!period.has(date)) return json({ error: `${g.name}: ${date.slice(8, 10)}/${date.slice(5, 7)} fora do período escolhido.` }, 400);
        if (g.off_weekdays.includes(dowOf(date))) return json({ error: `${g.name}: ${date.slice(8, 10)}/${date.slice(5, 7)} já é a folga fixa dele.` }, 400);
        if (g.blocked.includes(date)) return json({ error: `${g.name} já tem outra folga em ${date.slice(8, 10)}/${date.slice(5, 7)}.` }, 400);
        const wk = `${g.id}|${mondayOf(date)}`;
        if (seen.has(wk)) return json({ error: `${g.name} ficou com 2 folgas extras na mesma semana.` }, 400);
        seen.add(wk);
        if (a.employeeId && !staffIds.includes(String(a.employeeId))) return json({ error: "Funcionário não é da sua empresa." }, 400);
      }

      let { data: plan } = await db.from("rotation_plans").select("*").eq("company_id", partner.company_id).eq("month", `${month}-01`).maybeSingle();
      if (plan?.status === "published") {
        return json({ error: "A escala deste mês já foi aprovada. Para mudar, fale com a empresa." }, 409);
      }
      const cfgGuardians = guardians.map((g: any) => ({ employee_id: g.id, off_weekdays: g.off_weekdays }));
      if (!plan) {
        const { data: created, error } = await db.from("rotation_plans").insert({
          company_id: partner.company_id, month: `${month}-01`, status: "draft",
          config: { guardians: cfgGuardians, floaters: [], partners: [{ partner_id: partner.id, days_per_week: 7, per_day: Math.max(1, staff.length), off_weekdays: [] }] },
        }).select("*").single();
        if (error) return json({ error: "Não foi possível criar a escala." }, 500);
        plan = created;
      } else {
        const cfg = plan.config || {};
        const partners = Array.isArray(cfg.partners) ? cfg.partners : [];
        if (!partners.some((x: any) => x.partner_id === partner.id)) {
          partners.push({ partner_id: partner.id, days_per_week: 7, per_day: Math.max(1, staff.length), off_weekdays: [] });
        }
        const gs = Array.isArray(cfg.guardians) ? cfg.guardians : [];
        for (const g of cfgGuardians) if (!gs.some((x: any) => x.employee_id === g.employee_id)) gs.push(g);
        await db.from("rotation_plans").update({ config: { ...cfg, partners, guardians: gs } }).eq("id", plan.id);
      }

      // Troca só as coberturas DESTA parceira no período escolhido.
      const from = weeks[0][0], to = weeks[weeks.length - 1][6];
      const { error: delErr } = await db.from("day_offs").delete()
        .eq("rotation_plan_id", plan.id).eq("partner_id", partner.id).gte("date", from).lte("date", to);
      if (delErr) return json({ error: "Não foi possível salvar." }, 500);
      if (items.length) {
        const rows = items.map((a) => {
          const g: any = gById.get(String(a.guardianId));
          return {
            company_id: partner.company_id, employee_id: g.id, date: String(a.date), kind: "extra",
            notes: "Escala 5x2 (criada pela parceira)", rotation_plan_id: plan.id,
            cover_location_id: g.location_id, partner_id: partner.id, substitute_id: a.employeeId || null,
          };
        });
        const { error } = await db.from("day_offs").insert(rows);
        if (error) {
          console.error("submit_plan insert:", error);
          return json({ error: /duplicate|unique/i.test(error.message) ? "Algum guardião já tem folga nesse dia. Gere de novo." : "Não foi possível salvar." }, 409);
        }
      }
      const desc = `escala criada pela parceira (${weeks.length} semana(s), ${items.length} folga(s), ${from.slice(8, 10)}/${from.slice(5, 7)} a ${to.slice(8, 10)}/${to.slice(5, 7)})`;
      const changes = Array.isArray(plan.partner_changes) ? plan.partner_changes : [];
      changes.push({ at: new Date().toISOString(), date: from, location: "—", from: "—", to: desc });
      await db.from("rotation_plans").update({
        status: "partner_confirmed", partner_confirmed_at: new Date().toISOString(),
        partner_sent_at: plan.partner_sent_at ?? new Date().toISOString(), partner_note: note, partner_changes: changes,
      }).eq("id", plan.id);
      await notifyCompany(month, "Escala criada pela parceira", desc, note);
      return json({ success: true, planId: plan.id });
    }

    // ------------------------------------------------------------ move (trocar o dia)
    if (action === "move") {
      const dayOffId = String(body?.dayOffId ?? "");
      const newDate = String(body?.newDate ?? "");
      const { data: off } = await db.from("day_offs")
        .select("id, date, employee_id, partner_id, rotation_plan_id, cover_location_id").eq("id", dayOffId).maybeSingle();
      if (!off || off.partner_id !== partner.id) return json({ error: "Cobertura não encontrada." }, 404);
      const { data: plan } = await db.from("rotation_plans").select("id, status, partner_changes").eq("id", off.rotation_plan_id).maybeSingle();
      if (!plan || !EDITABLE.includes(plan.status)) return json({ error: "Esta escala já foi aprovada. Fale com a empresa para mudar." }, 409);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate) || mondayOf(newDate) !== mondayOf(off.date)) {
        return json({ error: "Escolha um dia da mesma semana (segunda a domingo)." }, 400);
      }
      if (newDate === off.date) return json({ success: true });
      const { data: fixed } = await db.from("fixed_schedules").select("day_of_week").eq("employee_id", off.employee_id).eq("works", false);
      if ((fixed || []).some((f: any) => Number(f.day_of_week) === dowOf(newDate))) {
        return json({ error: "Esse dia já é a folga fixa do guardião." }, 400);
      }
      const { data: clash } = await db.from("day_offs").select("id").eq("employee_id", off.employee_id).eq("date", newDate).limit(1);
      if ((clash || []).length) return json({ error: "O guardião já tem outra folga nesse dia." }, 409);
      const { error } = await db.from("day_offs").update({ date: newDate }).eq("id", off.id);
      if (error) return json({ error: "Não foi possível trocar o dia." }, 500);
      const { data: loc } = await db.from("locations").select("name").eq("id", off.cover_location_id).maybeSingle();
      await touchPlan(plan, {
        date: newDate, location: loc?.name ?? "",
        from: `dia ${off.date.slice(8, 10)}/${off.date.slice(5, 7)}`, to: `dia ${newDate.slice(8, 10)}/${newDate.slice(5, 7)}`,
      });
      return json({ success: true });
    }

    // ------------------------------------------------------------ add_staff
    if (action === "add_staff") {
      if (!perms.can_add_staff) return json({ error: "A empresa não liberou o cadastro de funcionários por aqui." }, 403);
      const name = String(body?.name ?? "").trim();
      const email = String(body?.email ?? "").trim().toLowerCase();
      const phone = String(body?.phone ?? "").replace(/\D/g, "");
      const password = String(body?.password ?? "");
      if (name.length < 3 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Informe nome e e-mail válidos." }, 400);
      if (password.length < 6) return json({ error: "A senha precisa ter pelo menos 6 caracteres." }, 400);
      if ((staffRows || []).length >= 30) return json({ error: "Limite de funcionários atingido. Fale com a empresa." }, 400);
      const { data: created, error: createErr } = await db.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { name, phone },
      });
      if (createErr || !created?.user) {
        const dup = /already|registered|exists/i.test(createErr?.message || "");
        return json({ error: dup ? "Este e-mail já tem cadastro. Peça para a empresa vincular." : "Não foi possível criar o acesso." }, 400);
      }
      const { error: empErr } = await db.from("employees").insert({
        user_id: created.user.id, type: "substitute", is_active: true, invitation_accepted: true,
        company_id: partner.company_id, partner_id: partner.id,
      });
      if (empErr) {
        await db.auth.admin.deleteUser(created.user.id);
        return json({ error: "Não foi possível cadastrar o funcionário." }, 500);
      }
      await db.from("profiles").update({ name, phone: phone || null }).eq("id", created.user.id);
      return json({ success: true });
    }

    // ------------------------------------------------------------ punches
    if (action === "punches") {
      const month = /^\d{4}-\d{2}$/.test(String(body?.month ?? "")) ? String(body.month) : new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 7);
      const [y, m] = month.split("-").map(Number);
      const startIso = new Date(Date.UTC(y, m - 1, 1, 3)).toISOString();
      const endIso = new Date(Date.UTC(y, m, 1, 3)).toISOString();
      const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const allIds = (staffRows || []).map((e: any) => e.id);
      const { data: recs } = allIds.length
        ? await db.from("clock_records").select("employee_id, type, timestamp, location_id")
          .in("employee_id", allIds).gte("timestamp", startIso).lt("timestamp", endIso).order("timestamp")
        : { data: [] as any[] };
      const locIds = [...new Set((recs || []).map((r: any) => r.location_id).filter(Boolean))];
      const [{ data: locs }, { data: hols }, { data: cfg }] = await Promise.all([
        locIds.length ? db.from("locations").select("id, name, cover_end_time").in("id", locIds) : Promise.resolve({ data: [] as any[] }),
        db.from("holidays").select("date, name").eq("company_id", partner.company_id).gte("date", `${month}-01`).lte("date", lastDay),
        db.from("overtime_config").select("tolerance_minutes").eq("company_id", partner.company_id).maybeSingle(),
      ]);
      const locById = new Map((locs || []).map((l: any) => [l.id, l]));
      const holiday = new Map((hols || []).map((h: any) => [h.date, h.name]));
      const tol = Number((cfg as any)?.tolerance_minutes ?? 15);
      const spDay = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600000).toISOString().slice(0, 10);
      const spMin = (iso: string) => { const d = new Date(new Date(iso).getTime() - 3 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
      const hhmm = (iso?: string) => { if (!iso) return null; const v = spMin(iso); return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`; };
      const nameAll = (id: string) => {
        const e = (staffRows || []).find((x: any) => x.id === id);
        return (e && nameByUser.get(e.user_id)) || "Folguista";
      };
      const groups = new Map<string, any[]>();
      for (const r of recs || []) {
        const k = `${r.employee_id}|${spDay(r.timestamp)}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push(r);
      }
      const days: any[] = [];
      for (const [k, list] of groups) {
        const [employeeId, date] = k.split("|");
        const entry = list.find((r: any) => r.type === "entry");
        const exit = [...list].reverse().find((r: any) => r.type === "exit");
        const loc: any = locById.get(entry?.location_id || exit?.location_id || list[0].location_id) || {};
        let extra = 0;
        if (exit && loc.cover_end_time) {
          const [eh, em] = String(loc.cover_end_time).split(":").map(Number);
          let out = spMin(exit.timestamp);
          if (entry && out < spMin(entry.timestamp)) out += 1440;
          const raw = Math.max(0, out - (eh * 60 + em));
          extra = Math.floor(raw / 60) + (raw % 60 > 0 && raw % 60 >= 60 - tol ? 1 : 0);
        }
        days.push({
          date, employee: nameAll(employeeId), location: loc.name ?? "—",
          entry: hhmm(entry?.timestamp), exit: hhmm(exit?.timestamp),
          holiday: holiday.get(date) ?? null, complete: !!entry && !!exit,
          ...(perms.sees_overtime ? { extra_hours: extra } : {}), _extra: extra,
        });
      }
      days.sort((a, b) => a.date.localeCompare(b.date) || a.employee.localeCompare(b.employee));
      const complete = days.filter((d) => d.complete);
      const holidayDays = complete.filter((d) => d.holiday).length;
      const extraHours = complete.reduce((t, d) => t + d._extra, 0);
      const out: Record<string, unknown> = {
        month, perms,
        days: days.map(({ _extra, ...d }) => d),
        totals: { days: complete.length, holiday_days: holidayDays, ...(perms.sees_overtime ? { extra_hours: extraHours } : {}) },
      };
      if (perms.sees_values) {
        const n = (v: unknown) => Number(v || 0);
        const normal = complete.length - holidayDays;
        const base = partner.pay_mode === "mensal" ? n(partner.monthly_rate) : normal * n(partner.daily_rate);
        const holidayValue = holidayDays * n(partner.holiday_rate);
        const overtimeValue = extraHours * n(partner.overtime_hour_rate);
        out.values = {
          pay_mode: partner.pay_mode, daily_rate: n(partner.daily_rate), monthly_rate: n(partner.monthly_rate),
          overtime_hour_rate: n(partner.overtime_hour_rate), holiday_rate: n(partner.holiday_rate),
          normal_days: normal, base, holiday_value: holidayValue, overtime_value: overtimeValue,
          total: base + holidayValue + overtimeValue,
        };
      }
      return json(out);
    }

    // ------------------------------------------------------------ assign
    if (action === "assign") {
      const dayOffId = String(body?.dayOffId ?? "");
      const employeeId = body?.employeeId ? String(body.employeeId) : null;
      if (employeeId && !staffIds.includes(employeeId)) return json({ error: "Folguista não é da sua empresa." }, 403);
      const { data: off } = await db.from("day_offs")
        .select("id, date, partner_id, substitute_id, rotation_plan_id, cover_location_id").eq("id", dayOffId).maybeSingle();
      if (!off || off.partner_id !== partner.id) return json({ error: "Cobertura não encontrada." }, 404);
      const { data: plan } = await db.from("rotation_plans").select("id, status, partner_changes").eq("id", off.rotation_plan_id).maybeSingle();
      if (!plan || !EDITABLE.includes(plan.status)) {
        return json({ error: "Esta escala já foi aprovada. Fale com a empresa para mudar." }, 409);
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
      await touchPlan(plan, {
        date: off.date, location: loc?.name ?? "",
        from: staffName(off.substitute_id) ?? "sem nome", to: staffName(employeeId) ?? "sem nome",
      });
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

      const nChanges = (Array.isArray(plan.partner_changes) ? plan.partner_changes : []).length;
      await notifyCompany(plan.month.slice(0, 7), "Escala confirmada pela parceira", nChanges ? `${nChanges} alteração(ões)` : "nenhuma", note);
      return json({ success: true });
    }

    // ------------------------------------------------------------ load
    const { data: comp } = await db.from("companies").select("name, phone").eq("id", partner.company_id).maybeSingle();
    const { data: offs } = await db.from("day_offs")
      .select("id, date, employee_id, substitute_id, rotation_plan_id, cover_location_id")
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
    const gIds = [...new Set((offs || []).map((o: any) => o.employee_id))];
    const [{ data: gEmps }, { data: gFixed }] = gIds.length
      ? await Promise.all([
        db.from("employees").select("id, user_id").in("id", gIds),
        db.from("fixed_schedules").select("employee_id, day_of_week, works").in("employee_id", gIds),
      ])
      : [{ data: [] as any[] }, { data: [] as any[] }];
    const { data: gProfs } = (gEmps || []).length
      ? await db.from("profiles").select("id, name").in("id", (gEmps || []).map((e: any) => e.user_id))
      : { data: [] as any[] };
    const gName = new Map((gEmps || []).map((e: any) => [e.id, (gProfs || []).find((p: any) => p.id === e.user_id)?.name || "Guardião"]));
    const gOff = (id: string) => [...new Set((gFixed || []).filter((f: any) => f.employee_id === id && f.works === false).map((f: any) => Number(f.day_of_week)))];

    const out = (plans || []).sort((a: any, b: any) => b.month.localeCompare(a.month)).map((p: any) => ({
      id: p.id,
      month: p.month.slice(0, 7),
      month_label: monthLabel(p.month),
      status: p.status,
      editable: EDITABLE.includes(p.status),
      partner_note: p.partner_note,
      slots: (offs || []).filter((o: any) => o.rotation_plan_id === p.id).map((o: any) => {
        const l: any = locById.get(o.cover_location_id) || {};
        return {
          id: o.id,
          date: o.date,
          guardian: gName.get(o.employee_id) || "Guardião",
          guardian_off: gOff(o.employee_id),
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
      owner_mode: ownerMode,
      perms,
      staff,
      plans: out,
    });
  } catch (e) {
    console.error("partner-portal error:", e);
    return json({ error: "Erro interno." }, 500);
  }
});
