/**
 * Relatório de pagamento da empresa parceira (mês).
 *
 *  - Dia trabalhado = folguista da parceira bateu entrada e saída.
 *  - Hora extra = o que passou do "fim do horário de cobertura" do condomínio
 *    (definido por condomínio). Conta HORA CHEIA: cada hora vale se ele ficou
 *    pelo menos (60 − tolerância) minutos dela — com 15 min de tolerância,
 *    45 min já arredonda para 1h. Sem horário definido no condomínio, não há
 *    hora extra naquele dia (o relatório avisa).
 *  - Feriado: o dia trabalhado em feriado é pago pelo valor de feriado.
 *
 *  Diária:  dias normais × diária + feriados × valor feriado + horas × valor hora extra
 *  Mensal:  valor do mês + feriados × valor feriado + horas × valor hora extra
 */

import { spMinutesOfDay, hhmmToMinutes } from './overtime';

export interface PartnerRates {
  pay_mode: 'diaria' | 'mensal';
  daily_rate: number | null;
  monthly_rate: number | null;
  overtime_hour_rate: number | null;
  holiday_rate: number | null;
}

export interface PunchRow { employee_id: string; type: string; timestamp: string; location_id: string | null }
export interface LocationHours { id: string; name: string; cover_start_time: string | null; cover_end_time: string | null }

export interface ReportDay {
  date: string;
  employeeId: string;
  employeeName: string;
  location: string;
  entry?: string;
  exit?: string;
  holiday?: string;
  extraHours: number;        // horas cheias contadas
  extraRawMinutes: number;   // minutos depois do horário (conferência)
  noEndTime: boolean;        // condomínio sem horário de cobertura definido
  incomplete: boolean;       // faltou entrada ou saída
}

export interface ReportTotals {
  days: number;              // dias trabalhados (completos)
  holidayDays: number;
  normalDays: number;
  extraHours: number;
  base: number;              // diárias ou valor do mês
  holidayValue: number;
  overtimeValue: number;
  total: number;
}

const spDate = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600000).toISOString().slice(0, 10);

export function buildPartnerReport(
  punches: PunchRow[],
  names: Record<string, string>,
  locations: LocationHours[],
  holidays: Map<string, string>,
  rates: PartnerRates,
  toleranceMinutes = 15,
): { days: ReportDay[]; totals: ReportTotals } {
  const locById = new Map(locations.map((l) => [l.id, l]));
  const byKey = new Map<string, PunchRow[]>();
  for (const p of punches) {
    const k = `${p.employee_id}|${spDate(p.timestamp)}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(p);
  }

  const days: ReportDay[] = [];
  for (const [k, list] of byKey) {
    const [employeeId, date] = k.split('|');
    list.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const entry = list.find((p) => p.type === 'entry');
    const exit = [...list].reverse().find((p) => p.type === 'exit');
    const locId = entry?.location_id || exit?.location_id || list[0].location_id;
    const loc = locId ? locById.get(locId) : undefined;
    const end = loc?.cover_end_time ? hhmmToMinutes(String(loc.cover_end_time).slice(0, 5)) : null;

    let extraHours = 0;
    let raw = 0;
    if (exit && end !== null) {
      let exitMin = spMinutesOfDay(exit.timestamp);
      if (entry && exitMin < spMinutesOfDay(entry.timestamp)) exitMin += 1440; // virou a meia-noite
      raw = Math.max(0, exitMin - end);
      extraHours = Math.floor(raw / 60);
      const rest = raw % 60;
      if (rest > 0 && rest >= 60 - toleranceMinutes) extraHours += 1;
    }
    days.push({
      date, employeeId, employeeName: names[employeeId] || 'Folguista',
      location: loc?.name || '—',
      entry: entry?.timestamp, exit: exit?.timestamp,
      holiday: holidays.get(date),
      extraHours, extraRawMinutes: raw,
      noEndTime: !!exit && end === null,
      incomplete: !entry || !exit,
    });
  }
  days.sort((a, b) => a.date.localeCompare(b.date) || a.employeeName.localeCompare(b.employeeName));

  const complete = days.filter((d) => !d.incomplete);
  const holidayDays = complete.filter((d) => d.holiday).length;
  const normalDays = complete.length - holidayDays;
  const extraHours = complete.reduce((t, d) => t + d.extraHours, 0);
  const n = (v: number | null) => Number(v || 0);
  const base = rates.pay_mode === 'mensal' ? n(rates.monthly_rate) : normalDays * n(rates.daily_rate);
  const holidayValue = holidayDays * n(rates.holiday_rate);
  const overtimeValue = extraHours * n(rates.overtime_hour_rate);
  return {
    days,
    totals: {
      days: complete.length, holidayDays, normalDays, extraHours,
      base, holidayValue, overtimeValue, total: base + holidayValue + overtimeValue,
    },
  };
}

export const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
