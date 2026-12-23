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
export interface PayCoverage { date: string; location_id: string | null; substitute_id: string | null }
export interface PayLocation { id: string; name: string; cover_end_time?: string | null }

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

  interface Work { date: string; employeeId: string; list: PayPunch[]; locId: string | null; covers: number }
  const works: Work[] = [...groups].map(([k, list]) => {
    const [employeeId, date] = k.split("|");
    const first = list.find((p) => p.type === "entry") ?? list[0];
    return { date, employeeId, list, locId: first.location_id, covers: 0 };
  });

  // Liga cada cobertura a quem trabalhou.
  const open = coverages.map((c) => ({ ...c, done: false }));
  const take = (w: Work, c: { done: boolean }) => { c.done = true; w.covers++; };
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
    if (counts && exit && l?.cover_end_time) {
      const [eh, em] = String(l.cover_end_time).split(":").map(Number);
      let out = spMin(exit.timestamp);
      if (entry && out < spMin(entry.timestamp)) out += 1440; // virou a meia-noite
      raw = Math.max(0, out - (eh * 60 + (em || 0)));
      const rest = raw % 60;
      extraHours = Math.floor(raw / 60) + (rest > 0 && rest >= 60 - tol ? 1 : 0);
    }
    const sp = special.get(w.date);
    const holiday = sp ? (String(sp.name || "").trim() || "Feriado especial") : holidays.get(w.date);
    const holidayExtra = !counts ? 0 : sp ? n(sp.value) : holiday ? n(rates.holiday_rate) : 0;
    return {
      date: w.date, employeeId: w.employeeId, location: l?.name?.trim() || "—",
      entry: entry?.timestamp, exit: exit?.timestamp, holiday, special: !!sp, holidayExtra,
      counts, covers: w.covers,
      workingNow: !exit && w.date === today,
      missingExit: !exit && w.date < today,
      extraHours, extraRawMinutes: raw,
      noEndTime: counts && !!exit && !l?.cover_end_time,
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
