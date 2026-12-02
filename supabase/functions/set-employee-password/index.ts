// O admin define uma senha nova para um funcionário (ex.: ele esqueceu).
//
//   POST { employeeId, password }
//
// Só quem administra a empresa DAQUELE funcionário (ou o master) pode. A
// senha nunca é guardada nem registrada em log — só o fato de ter sido
// trocada, e por quem, vai para a trilha de auditoria.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "Não autenticado." }, 401);
    const { data: userData, error: userErr } = await db.auth.getUser(token);
    if (userErr || !userData?.user) return json({ error: "Sessão inválida." }, 401);
    const callerId = userData.user.id;

    const body = await req.json().catch(() => ({}));
    const employeeId = String(body?.employeeId || "");
    const password = String(body?.password || "");
    if (!employeeId) return json({ error: "Funcionário não informado." }, 400);
    if (password.length < 6) return json({ error: "A senha precisa ter pelo menos 6 caracteres." }, 400);

    const { data: employee } = await db
      .from("employees")
      .select("id, user_id, company_id")
      .eq("id", employeeId)
      .maybeSingle();
    if (!employee?.user_id) return json({ error: "Funcionário não encontrado." }, 404);
    if (employee.user_id === callerId) {
      return json({ error: "Para trocar a sua própria senha, use a opção de alterar senha do seu perfil." }, 400);
    }

    // --- Só quem manda na empresa do funcionário ---
    const { data: isMaster } = await db.rpc("is_master_user", { _user_id: callerId });
    let allowed = !!isMaster;
    if (!allowed) {
      const { data: owned } = await db.from("companies").select("id")
        .eq("id", employee.company_id).eq("admin_user_id", callerId).maybeSingle();
      allowed = !!owned;
    }
    if (!allowed) {
      const { data: self } = await db.from("employees").select("company_id").eq("user_id", callerId).maybeSingle();
      const { data: role } = await db.from("user_roles").select("role")
        .eq("user_id", callerId).eq("role", "admin").maybeSingle();
      allowed = !!role && !!self?.company_id && self.company_id === employee.company_id;
    }
    if (!allowed) return json({ error: "Você não tem permissão para trocar a senha deste funcionário." }, 403);

    // Não deixa usar este atalho para trocar a senha de outro admin/master.
    const [{ data: targetMaster }, { data: targetAdmin }] = await Promise.all([
      db.rpc("is_master_user", { _user_id: employee.user_id }),
      db.from("user_roles").select("role").eq("user_id", employee.user_id).eq("role", "admin").maybeSingle(),
    ]);
    if (targetMaster || targetAdmin) {
      return json({ error: "Esta conta é de administrador; a senha só pode ser trocada pelo próprio dono." }, 403);
    }

    // email_confirm: cadastros antigos sem e-mail confirmado não conseguem
    // entrar ("Email not confirmed") — trocar a senha já resolve isso.
    const { error: updErr } = await db.auth.admin.updateUserById(employee.user_id, { password, email_confirm: true });
    if (updErr) return json({ error: `Não foi possível trocar a senha: ${updErr.message}` }, 500);

    // Trilha de auditoria (sem a senha, claro)
    await db.from("admin_audit_log").insert({
      company_id: employee.company_id,
      user_id: callerId,
      action: "UPDATE",
      table_name: "auth.password",
      record_id: employee.id,
      details: { evento: "senha do funcionário redefinida pelo administrador" },
    });

    return json({ success: true });
  } catch (e: any) {
    console.error("set-employee-password error:", e);
    return json({ error: e?.message || "Erro inesperado." }, 500);
  }
});
