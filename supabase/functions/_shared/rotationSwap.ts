// Avisos da troca de folga entre guardiões (Escala 5x2).
//
// Usado pela função rotation-swap (pedido/aceite pelo app) e pelo webhook do
// WhatsApp (aceite pelo botão). A troca em si é feita no banco pelas funções
// request_/accept_rotation_swap; aqui só avisamos as pessoas.

import { resolveWhatsAppConfig, sendNotification } from "./whatsapp.ts";

const WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
export const swapDayLabel = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WD[d.getUTCDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
};

async function profileOf(db: any, employeeId: string): Promise<{ name: string; phone: string | null }> {
  const { data: emp } = await db.from("employees").select("user_id").eq("id", employeeId).maybeSingle();
  if (!emp?.user_id) return { name: "Guardião", phone: null };
  const { data: p } = await db.from("profiles").select("name, phone").eq("id", emp.user_id).maybeSingle();
  return { name: p?.name || "Guardião", phone: p?.phone || null };
}

/** Avisa SÓ quem pode aceitar o pedido. Devolve quantos foram avisados. */
export async function notifySwapCandidates(db: any, swapId: string): Promise<number> {
  const { data: swap } = await db.from("rotation_swaps").select("*").eq("id", swapId).maybeSingle();
  if (!swap || swap.status !== "open") return 0;

  const { data: candidates } = await db.rpc("rotation_swap_candidates", { _swap_id: swapId });
  const config = await resolveWhatsAppConfig(db);
  if (!config || !candidates?.length) return 0;

  let sent = 0;
  for (const c of candidates as { employee_id: string; date: string }[]) {
    const p = await profileOf(db, c.employee_id);
    if (!p.phone) continue;
    const theirs = swapDayLabel(swap.requester_date);
    const mine = swapDayLabel(c.date);
    const text = [
      `🔄 *PONTZAP — Pedido de troca de folga*`,
      ``,
      `Um colega da escala quer trocar a folga dele de *${theirs}* pela sua folga de *${mine}*.`,
      ``,
      `Se aceitar: você passa a folgar *${theirs}* e ele *${mine}*.`,
      `A troca é feita na hora. Responda no aplicativo PONTZAP (Minhas Folgas).`,
    ].join("\n");
    const ok = await sendNotification(db, config, p.phone, text, {
      template: "troca_folga_oferta",
      params: [theirs, mine],
      buttons: [`swap:${swapId}:accept:${c.employee_id}`, `swap:${swapId}:decline:${c.employee_id}`],
    });
    if (ok) sent++;
  }
  return sent;
}

/**
 * Depois do aceite: manda a escala atualizada para quem mudou (os 2 guardiões
 * e os folguistas que trocaram de condomínio) e avisa a empresa.
 */
export async function afterSwapAccepted(db: any, swapId: string): Promise<void> {
  const { data: swap } = await db.from("rotation_swaps").select("*").eq("id", swapId).maybeSingle();
  if (!swap || swap.status !== "accepted") return;

  // Reaproveita o envio da escala: só quem teve a escala alterada recebe.
  try {
    await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/rotation-notify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
      },
      body: JSON.stringify({ planId: swap.plan_id, mode: "changed" }),
    });
  } catch (e) {
    console.error("Falha ao reenviar a escala após a troca:", e);
  }

  const config = await resolveWhatsAppConfig(db);
  const { data: company } = await db.from("companies").select("phone").eq("id", swap.company_id).maybeSingle();
  if (!config || !company?.phone) return;

  const requester = await profileOf(db, swap.requester_id);
  const acceptor = await profileOf(db, swap.acceptor_id);
  const rNew = swapDayLabel(swap.acceptor_date);
  const aNew = swapDayLabel(swap.requester_date);
  await sendNotification(db, config, company.phone, [
    `🔄 *PONTZAP — Troca de folga feita*`,
    ``,
    `${requester.name} passou a folgar *${rNew}* (pediu a troca).`,
    `${acceptor.name} passou a folgar *${aNew}* (aceitou).`,
    ``,
    `Os folguistas mantêm os mesmos dias e já receberam o condomínio novo.`,
  ].join("\n"), {
    template: "troca_folga_empresa",
    params: [requester.name, rNew, acceptor.name, aNew],
    buttons: ["ack"],
  });
}
