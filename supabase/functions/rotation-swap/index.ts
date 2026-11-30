// Troca de folga entre guardiões, pelo app.
//
//   POST { action: "request", dayOffId, desiredDate|null, ack: true }
//   POST { action: "accept" | "decline" | "cancel", swapId }
//
// As regras e a troca ficam no banco (funções *_rotation_swap, chamadas com o
// login do próprio funcionário). Esta função só existe para disparar os
// avisos de WhatsApp depois.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { notifySwapCandidates, afterSwapAccepted } from "../_shared/rotationSwap.ts";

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
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Não autenticado." }, 401);

    // Cliente com o login do funcionário: auth.uid() funciona nas funções.
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "request") {
      const { data: swapId, error } = await asUser.rpc("request_rotation_swap", {
        _day_off_id: body.dayOffId,
        _desired_date: body.desiredDate || null,
        _ack: !!body.ack,
      });
      if (error) return json({ error: error.message }, 400);
      const { data: candidates } = await admin.rpc("rotation_swap_candidates", { _swap_id: swapId });
      const notified = await notifySwapCandidates(admin, swapId as string);
      return json({ success: true, swapId, candidates: candidates?.length ?? 0, notified });
    }

    const swapId = String(body?.swapId || "");
    if (!swapId) return json({ error: "swapId é obrigatório." }, 400);

    if (action === "accept") {
      const { error } = await asUser.rpc("accept_rotation_swap", { _swap_id: swapId });
      if (error) return json({ error: error.message }, 400);
      await afterSwapAccepted(admin, swapId);
      return json({ success: true });
    }
    if (action === "decline") {
      const { error } = await asUser.rpc("decline_rotation_swap", { _swap_id: swapId });
      if (error) return json({ error: error.message }, 400);
      return json({ success: true });
    }
    if (action === "cancel") {
      const { error } = await asUser.rpc("cancel_rotation_swap", { _swap_id: swapId });
      if (error) return json({ error: error.message }, 400);
      return json({ success: true });
    }
    return json({ error: "Ação desconhecida." }, 400);
  } catch (e: any) {
    console.error("rotation-swap error:", e);
    return json({ error: e?.message || "Erro inesperado." }, 500);
  }
});
