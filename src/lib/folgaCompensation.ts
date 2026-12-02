/**
 * Compensação de folga extra com hora extra (regra da Aqualife).
 *
 *  O guardião tem direito, sem desconto, a:
 *   - a folga semanal da escala (ex.: toda segunda) — se ele trocou o dia,
 *     a folga trocada também conta como a semanal;
 *   - um domingo de folga por mês (o primeiro domingo de folga do mês);
 *   - feriado em que não trabalhou.
 *
 *  Qualquer OUTRA folga na mesma semana (segunda a domingo) é "folga extra".
 *  O admin DECIDE cada uma (ex.: dia em que a piscina não abriu não se
 *  compensa). Só as marcadas "compensar" têm as horas (a jornada do dia,
 *  ex.: 8h) descontadas da hora extra aprovada daquela semana — até zerar,
 *  sem virar dívida.
 */

export interface CompDay {
  date: string;              // YYYY-MM-DD
  kind: string;              // 'folga' | 'trabalhado' | 'falta' | ...
  holiday?: string;
  approvedOvertime: number;  // minutos aprovados no dia
  journey: number;           // jornada do dia em minutos (ex.: 480)
}

export interface WeekCompensation {
  weekStart: string;         // segunda (pode ser antes do mês)
  weekEnd: string;           // domingo
  folgas: string[];          // folgas da semana que contam (sem feriado / domingo do mês)
  extraDays: string[];       // todas as folgas extras da semana
  compensateDays: string[];  // as que o admin mandou compensar
  pendingDays: string[];     // ainda sem decisão
  owedMinutes: number;       // horas das folgas extras a compensar
  overtimeMinutes: number;   // hora extra aprovada na semana
  appliedMinutes: number;    // o que foi descontado de fato
  remainingMinutes: number;  // hora extra que sobra para pagar
}

const dow = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const addDays = (d: string, n: number) =>
  new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (d: string) => addDays(d, -((dow(d) + 6) % 7));

/**
 * @param days todos os dias do mês do funcionário
 * @param weeklyOffDays dias da semana de folga fixa na escala (ex.: [1] = segunda)
 */
export function computeFolgaCompensation(
  days: CompDay[],
  weeklyOffDays: number[],
  decisions: Record<string, 'compensar' | 'nao'> = {},
): WeekCompensation[] {
  const allowed = Math.max(1, weeklyOffDays.length);
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));

  // Domingo do mês: o primeiro domingo de folga (que não seja feriado).
  const monthSunday = sorted.find((d) => d.kind === 'folga' && !d.holiday && dow(d.date) === 0)?.date;

  const weeks = new Map<string, CompDay[]>();
  for (const d of sorted) {
    const k = mondayOf(d.date);
    if (!weeks.has(k)) weeks.set(k, []);
    weeks.get(k)!.push(d);
  }

  const out: WeekCompensation[] = [];
  for (const [weekStart, list] of weeks) {
    const folgas = list
      .filter((d) => d.kind === 'folga' && !d.holiday && d.date !== monthSunday)
      // a folga do dia fixo da escala é a "semanal"; as outras são as extras
      .sort((a, b) => Number(weeklyOffDays.includes(dow(b.date))) - Number(weeklyOffDays.includes(dow(a.date)))
        || a.date.localeCompare(b.date));
    const extra = folgas.slice(allowed);
    const toComp = extra.filter((d) => decisions[d.date] === 'compensar');
    const owed = toComp.reduce((t, d) => t + d.journey, 0);
    const overtime = list.reduce((t, d) => t + d.approvedOvertime, 0);
    const applied = Math.min(owed, overtime);
    out.push({
      weekStart,
      weekEnd: addDays(weekStart, 6),
      folgas: folgas.map((d) => d.date).sort(),
      extraDays: extra.map((d) => d.date).sort(),
      compensateDays: toComp.map((d) => d.date).sort(),
      pendingDays: extra.filter((d) => !decisions[d.date]).map((d) => d.date).sort(),
      owedMinutes: owed,
      overtimeMinutes: overtime,
      appliedMinutes: applied,
      remainingMinutes: overtime - applied,
    });
  }
  return out;
}

export const totalCompensation = (weeks: WeekCompensation[]) => weeks.reduce((t, w) => t + w.appliedMinutes, 0);
