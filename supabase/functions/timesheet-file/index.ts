// Entrega o PDF da folha de ponto pelo link enviado à contadora.
//
//   GET /timesheet-file?t=<token>
//
// O token (48 hex, impossível de adivinhar) é a única chave; o arquivo fica
// num bucket privado. Fechar a folha de novo gera token novo e o link antigo
// deixa de funcionar.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

serve(async (req: Request): Promise<Response> => {
  const token = new URL(req.url).searchParams.get("t") ?? "";
  if (!/^[0-9a-f]{32,}$/.test(token)) return new Response("Link inválido.", { status: 400 });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: closing } = await db
    .from("timesheet_closings")
    .select("pdf_path, employee_id, month")
    .eq("file_token", token)
    .maybeSingle();
  if (!closing?.pdf_path) return new Response("Folha não encontrada ou link substituído.", { status: 404 });

  const { data: file, error } = await db.storage.from("timesheets").download(closing.pdf_path);
  if (error || !file) return new Response("Arquivo indisponível.", { status: 404 });

  const name = closing.pdf_path.split("/").pop() || "folha-de-ponto.pdf";
  return new Response(file, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${name}"`,
      "Cache-Control": "private, no-store",
    },
  });
});
