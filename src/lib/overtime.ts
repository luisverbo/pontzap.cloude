/**
 * Cálculo de hora extra por dia (regra da Aqualife).
 *
 *  Jornada do dia = horas semanais ÷ dias trabalhados (42h ÷ 5 = 8h24).
 *  O almoço não conta. Chegar antes do horário não conta.
 *
 *  1) Parte da ESCALA (até o "fim do horário-base"): conta minuto a minuto o
 *     que passar da jornada. Ex.: base 8h–18h = 9h trabalhadas → +36 min/dia.
 *  2) Depois do horário-base: só HORA CHEIA. Cada hora conta se ele ficou pelo
 *     menos (60 − tolerância) minutos dela — com 15 min de tolerância, 45 min
 *     já arredonda para 1h. O que não completou fica como "minutos não
 *     contados", guardado para o admin decidir; não vai para a folha.
 *
 *  Nada aqui é aprovado: o resultado é uma SUGESTÃO que o admin aprova,
 *  recusa ou ajusta. Só o aprovado vai para a contadora.
 */

export interface DaySchedule {
  start: string;          // "08:00"
  end: string;            // "18:00" — fim da escala do dia
  lunchMinutes: number;   // almoço previsto (não conta como trabalho)
}

export interface DayPunches {
  entry?: string;         // ISO
  exit?: string;          // ISO
  lunchOut?: string;
  lunchIn?: string;
}

export interface OvertimeRules {
  dailyJourneyMinutes: number;   // 504 = 8h24
  toleranceMinutes: number;      // 15
  /** Fim do horário-base (ex.: "18:00"). Vazio = fim da escala. */
  baseEnd?: string | null;
}

export type DayStatus = 'ok' | 'incomplete' | 'no_schedule' | 'absent';

export interface DayResult {
  status: DayStatus;
  /** Parte da escala acima da jornada (minuto a minuto). */
  contractMinutes: number;
  /** Horas cheias depois do horário-base, em minutos (60, 120…). */
  extraMinutes: number;
  /** Minutos depois do horário-base que não completaram a hora. */
  leftoverMinutes: number;
  /** Minutos trabalhados (sem almoço), só para conferência. */
  workedMinutes: number;
  note?: string;
}

const SP_OFFSET_MIN = 180; // São Paulo: UTC−3 (sem horário de verão)

/** Minutos desde a meia-noite (horário de São Paulo) de um instante ISO. */
export function spMinutesOfDay(iso: string): number {
  const d = new Date(iso);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes() - SP_OFFSET_MIN;
  return (m + 1440) % 1440;
}

export const hhmmToMinutes = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
};

export const formatMinutes = (min: number) => {
  const sign = min < 0 ? '-' : '';
  const a = Math.abs(Math.round(min));
  return `${sign}${Math.floor(a / 60)}h${String(a % 60).padStart(2, '0')}`;
};

export function dailyJourney(weeklyHours: number, workDays: number): number {
  return Math.round((weeklyHours * 60) / Math.max(1, workDays));
}

export function computeDay(schedule: DaySchedule | null, punches: DayPunches, rules: OvertimeRules): DayResult {
  const zero = { contractMinutes: 0, extraMinutes: 0, leftoverMinutes: 0, workedMinutes: 0 };
  if (!punches.entry && !punches.exit) return { status: 'absent', ...zero };
  if (!punches.entry || !punches.exit) {
    return { status: 'incomplete', ...zero, note: 'Batida incompleta (falta entrada ou saída)' };
  }

  const entry = spMinutesOfDay(punches.entry);
  let exit = spMinutesOfDay(punches.exit);
  if (exit < entry) exit += 1440; // virou a meia-noite

  // Almoço: o que ele bateu, ou o previsto na escala.
  let lunch = schedule?.lunchMinutes ?? 60;
  if (punches.lunchOut && punches.lunchIn) {
    const lo = spMinutesOfDay(punches.lunchOut);
    let li = spMinutesOfDay(punches.lunchIn);
    if (li < lo) li += 1440;
    lunch = Math.max(lunch, li - lo); // almoço maior que o previsto não vira hora extra
  }

  if (!schedule) {
    // Dia sem escala (ex.: trabalhou na folga): nada é sugerido; tudo fica
    // como "não contado" para o admin decidir.
    const worked = Math.max(0, exit - entry - lunch);
    return {
      status: 'no_schedule',
      contractMinutes: 0,
      extraMinutes: 0,
      leftoverMinutes: worked,
      workedMinutes: worked,
      note: 'Trabalhou em dia sem escala',
    };
  }

  const start = hhmmToMinutes(schedule.start);
  const scheduleEnd = hhmmToMinutes(schedule.end);
  const baseEnd = rules.baseEnd ? Math.min(hhmmToMinutes(rules.baseEnd), scheduleEnd) : scheduleEnd;

  const effStart = Math.max(entry, start); // chegar antes não conta
  const worked = Math.max(0, exit - effStart - lunch);

  // 1) Até o horário-base: minuto a minuto acima da jornada.
  const upToBase = Math.max(0, Math.min(exit, baseEnd) - effStart - lunch);
  const contract = Math.max(0, upToBase - rules.dailyJourneyMinutes);

  // 2) Depois do horário-base: hora cheia com tolerância.
  const after = Math.max(0, exit - baseEnd);
  let hours = Math.floor(after / 60);
  let rest = after % 60;
  if (rest > 0 && rest >= 60 - rules.toleranceMinutes) {
    hours += 1;
    rest = 0;
  }

  return {
    status: 'ok',
    contractMinutes: contract,
    extraMinutes: hours * 60,
    leftoverMinutes: rest,
    workedMinutes: worked,
  };
}
