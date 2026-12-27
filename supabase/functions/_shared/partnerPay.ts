/**
 * Quanto pagar à empresa parceira no mês — regra ÚNICA, usada pela tela da
 * empresa (src/lib/partnerReport.ts) e pelo painel do dono (partner-portal).
 *
 * Só conta o dia que tem as DUAS coisas:
 *   1) cobertura da parceira numa escala aprovada naquela data; e
 *   2) ponto batido por alguém da parceira (no app ou lançado pela empresa).
 * Escala sem ponto não gera conta. Ponto fora da escala da parceira (ex.: a
 * pessoa trabalhou direto para a empresa) também não.
 *
 * É uma diária por pessoa por dia. Hora extra: horas cheias depois do fim do
 * horário de cobertura do condomínio, com tolerância.
 *
 * Feriado: o dia trabalhado paga a diária MAIS o adicional de feriado
 * (holiday_rate). Feriado especial (special_days da parceira, ex.: Natal,
 * Ano Novo, Carnaval) paga a diária mais o valor definido para aquela data,
 * no lugar do adicional comum. No mensal, o adicional vem além do mês.
 *
 * Sem imports: roda igual no navegador e no Deno.
 */

export interface PayRates {
  pay_mode: string;
  daily_rate: number | string | null;
  monthly_rate: number | string | null;
  overtime_hour_rate: number | string | null;
  holiday_rate: number | string | null;
  special_days?: SpecialDay[] | null;
}
/** Dia especial da parceira: valor a mais, além da diária, só naquela data. */
export interface SpecialDay { date: string; name: string; value: number | string | null }
export interface PayPunch { employee_id: string; type: string; timestamp: string; location_id: string | null }
export interface PayCoverage { date: string; location_id: string | null; substitute_id: string | null; /** de quem é a folga: diz qual piscina */ guardian_id?: string | null }
/**
 * Turno normal da cobertura no condomínio. Passou do fim = hora extra.
 *
 * `extra` = horas extras que o condomínio costuma pedir depois do fim. Serve
 * SÓ para avisar o folguista do horário real de saída (fim + extra) na
 * mensagem e no portal — ele não pode sair no horário normal achando que
 * acabou. O pagamento continua pelo ponto batido: `end` segue sendo o fim
 * normal, e é dele que a hora extra é contada.
 *
 * `name` + `guardian_ids`: condomínio dividido em piscinas com horários
 * diferentes. Quem cobre a folga de um guardião segue o horário da piscina dele.
 */
export interface CoverShift { start: string; end: string; extra?: number; name?: string; guardian_ids?: string[] }
export interface PayLocation {
  id: string; name: string;
  cover_shifts?: CoverShift[] | null;
  cover_start_time?: string | null;
  cover_end_time?: string | null;
}

const extraOf = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 && n <= 12 ? n : 0; };
/** "17:00" + 1 → "18:00". Passa da meia-noite volta ao começo (23:00 + 2 → 01:00). */
export const addHours = (hhmm: string, h: number) => {
  const [H, M] = hhmm.split(":").map(Number);
  const t = ((H * 60 + (M || 0) + h * 60) % 1440 + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

export function shiftsOf(l?: Omit<PayLocation, "id" | "name"> | null): CoverShift[] {
  const list = Array.isArray(l?.cover_shifts) ? l!.cover_shifts.filter((s) => s?.end) : [];
  if (list.length) return list.map((s) => ({
    start: String(s.start || "").slice(0, 5), end: String(s.end).slice(0, 5),
    ...(extraOf(s.extra) ? { extra: extraOf(s.extra) } : {}),
    ...(String(s.name || "").trim() ? { name: String(s.name).trim() } : {}),
    ...(Array.isArray(s.guardian_ids) && s.guardian_ids.length ? { guardian_ids: s.guardian_ids.map(String) } : {}),
  }));
  return l?.cover_end_time
    ? [{ start: String(l.cover_start_time || "").slice(0, 5), end: String(l.cover_end_time).slice(0, 5) }]
    : [];
}
/**
 * "08:00–14:30 ou 14:30–22:00". Com hora extra prevista mostra o horário REAL
 * de saída e diz de onde veio: "08:00–18:00 (17:00 + 1h extra)". É o que o
 * folguista lê na mensagem — ele precisa saber até que horas fica, não o
 * horário padrão do condomínio.
 */
export const shiftLabel = (l?: Omit<PayLocation, "id" | "name"> | null, guardianId?: string | null) =>
  shiftsFor(l, guardianId).filter((s) => s.start).map((s) =>
    `${s.name ? `${s.name} ` : ""}` +
    (s.extra ? `${s.start}–${addHours(s.end, s.extra)} (${s.end} + ${s.extra}h extra)` : `${s.start}–${s.end}`),
  ).join(" ou ");

/** Horários que valem para a folga deste guardião (a piscina dele, se dividido). */
export function shiftsFor(l?: Omit<PayLocation, "id" | "name"> | null, guardianId?: string | null): CoverShift[] {
  const all = shiftsOf(l);
  if (!guardianId) return all;
  const own = all.filter((s) => s.guardian_ids?.includes(guardianId));
  if (own.length) return own;
  const open = all.filter((s) => !s.guardian_ids?.length);
  return open.length ? open : all;
}

export interface PayDay {
  date: string;
  employeeId: string;
  location: string;
  entry?: string;
  exit?: string;
  holiday?: string;
  special?: boolean;        // feriado especial da parceira
  holidayExtra: number;     // valor a mais pelo feriado (0 se não for feriado)
  counts: boolean;          // entra na conta
  covers: number;           // quantas folgas da parceira ele cobriu no dia
  workingNow: boolean;      // hoje, sem saída ainda
  missingExit: boolean;     // dia passado sem saída
  extraHours: number;
  extraRawMinutes: number;
  noEndTime: boolean;       // condomínio sem horário definido
}
export interface UnworkedCoverage { date: string; location: string; employeeId: string | null; isToday: boolean }

export interface PayResult {
  days: PayDay[];
  unworked: UnworkedCoverage[];   // escalado até hoje, sem ponto
  upcoming: number;               // coberturas que ainda vão acontecer
  totals: {
    days: number; holidayDays: number; specialDays: number; normalDays: number; extraHours: number;
    base: number; holidayValue: number; overtimeValue: number; total: number;
  };
}

const spIso = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600000).toISOString();
const spDay = (iso: string) => spIso(iso).slice(0, 10);
const hm = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
/** Fim do turno que vale para esta batida (null = condomínio sem horário). */
function normalEnd(shifts: CoverShift[], inMin: number | null, outMin: number, covers: number): number | null {
  if (!shifts.length) return null;
  const ends = shifts.map((s) => hm(s.end));
  if (covers > 1) return Math.max(...ends); // ficou o dia todo, um turno atrás do outro
  const gap = (s: CoverShift) => inMin !== null && s.start ? Math.abs(inMin - hm(s.start)) : Math.abs(outMin - hm(s.end));
  return hm(shifts.reduce((a, b) => (gap(b) < gap(a) ? b : a)).end);
}
const spMin = (iso: string) => { const t = spIso(iso); return Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16)); };

export function computePartnerPay(input: {
  punches: PayPunch[];
  coverages: PayCoverage[];       // só de escala aprovada
  locations: PayLocation[];
  holidays: Map<string, string>;
  rates: PayRates;
  toleranceMinutes?: number;
  today: string;                  // YYYY-MM-DD em São Paulo
}): PayResult {
  const { punches, coverages, holidays, rates, today } = input;
  const tol = input.toleranceMinutes ?? 15;
  const loc = new Map(input.locations.map((l) => [l.id, l]));
  const n = (v: unknown) => Number(v || 0);
  const special = new Map(
    (Array.isArray(rates.special_days) ? rates.special_days : [])
      .filter((s) => s && /^\d{4}-\d{2}-\d{2}$/.test(String(s.date)))
      .map((s) => [String(s.date), s] as const),
  );

  const groups = new Map<string, PayPunch[]>();
  for (const p of [...punches].sort((a, b) => a.timestamp.localeCompare(b.timestamp))) {
    const k = `${p.employee_id}|${spDay(p.timestamp)}`;
    const g = groups.get(k);
    if (g) g.push(p); else groups.set(k, [p]);
  }

  interface Work { date: string; employeeId: string; list: PayPunch[]; locId: string | null; covers: number; guardians: (string | null)[] }
  const works: Work[] = [...groups].map(([k, list]) => {
    const [employeeId, date] = k.split("|");
    const first = list.find((p) => p.type === "entry") ?? list[0];
    return { date, employeeId, list, locId: first.location_id, covers: 0, guardians: [] };
  });

  // Liga cada cobertura a quem trabalhou.
  const open = coverages.map((c) => ({ ...c, done: false }));
  const take = (w: Work, c: PayCoverage & { done: boolean }) => { c.done = true; w.covers++; w.guardians.push(c.guardian_id ?? null); };
  // 1) quem estava escalado (uma cobertura por pessoa)
  for (const w of works) {
    const mine = open.filter((c) => !c.done && c.date === w.date && c.substitute_id === w.employeeId);
    const c = mine.find((x) => x.location_id === w.locId) ?? mine[0];
    if (c) take(w, c);
  }
  // 2) quem foi no lugar de outro: vale o condomínio
  for (const w of works) {
    if (w.covers) continue;
    const c = open.find((x) => !x.done && x.date === w.date && x.location_id && x.location_id === w.locId);
    if (c) take(w, c);
  }
  // 3) a mesma pessoa em duas folgas do dia
  for (const w of works) {
    if (!w.covers) continue;
    for (const c of open) if (!c.done && c.date === w.date && c.substitute_id === w.employeeId) take(w, c);
  }

  const days: PayDay[] = works.map((w) => {
    const entry = w.list.find((p) => p.type === "entry");
    const exit = [...w.list].reverse().find((p) => p.type === "exit");
    const l = w.locId ? loc.get(w.locId) : undefined;
    const counts = w.covers > 0;
    let raw = 0;
    let extraHours = 0;
    const shifts = counts ? [...new Set(w.guardians)].flatMap((g) => shiftsFor(l, g)) : [];
    const pools = [...new Set(shifts.map((s) => s.name).filter(Boolean))];
    if (counts && exit && shifts.length) {
      const inMin = entry ? spMin(entry.timestamp) : null;
      let out = spMin(exit.timestamp);
      if (inMin !== null && out < inMin) out += 1440; // virou a meia-noite
      raw = Math.max(0, out - normalEnd(shifts, inMin, out, w.covers)!);
      const rest = raw % 60;
      extraHours = Math.floor(raw / 60) + (rest > 0 && rest >= 60 - tol ? 1 : 0);
    }
    const sp = special.get(w.date);
    const holiday = sp ? (String(sp.name || "").trim() || "Feriado especial") : holidays.get(w.date);
    const holidayExtra = !counts ? 0 : sp ? n(sp.value) : holiday ? n(rates.holiday_rate) : 0;
    return {
      date: w.date, employeeId: w.employeeId, location: (l?.name?.trim() || "—") + (pools.length === 1 ? ` · ${pools[0]}` : ""),
      entry: entry?.timestamp, exit: exit?.timestamp, holiday, special: !!sp, holidayExtra,
      counts, covers: w.covers,
      workingNow: !exit && w.date === today,
      missingExit: !exit && w.date < today,
      extraHours, extraRawMinutes: raw,
      noEndTime: counts && !!exit && !shifts.length,
    };
  }).sort((a, b) => a.date.localeCompare(b.date));

  const paid = days.filter((d) => d.counts);
  const holidayDays = paid.filter((d) => d.holiday).length;
  const specialDays = paid.filter((d) => d.special).length;
  const normalDays = paid.length - holidayDays;
  const extraHours = paid.reduce((t, d) => t + d.extraHours, 0);
  // Mensal: ninguém trabalhou no mês → nada a pagar.
  // Diária: todo dia trabalhado paga a diária, feriado ou não.
  const base = rates.pay_mode === "mensal" ? (paid.length ? n(rates.monthly_rate) : 0) : paid.length * n(rates.daily_rate);
  const holidayValue = paid.reduce((t, d) => t + d.holidayExtra, 0);
  const overtimeValue = extraHours * n(rates.overtime_hour_rate);

  return {
    days,
    unworked: open.filter((c) => !c.done && c.date <= today).map((c) => ({
      date: c.date, location: (c.location_id && loc.get(c.location_id)?.name?.trim()) || "—",
      employeeId: c.substitute_id, isToday: c.date === today,
    })).sort((a, b) => a.date.localeCompare(b.date)),
    upcoming: open.filter((c) => !c.done && c.date > today).length,
    totals: { days: paid.length, holidayDays, specialDays, normalDays, extraHours, base, holidayValue, overtimeValue, total: base + holidayValue + overtimeValue },
  };
}
