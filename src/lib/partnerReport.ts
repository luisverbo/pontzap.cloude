/** Pagamento da empresa parceira. A regra mora em _shared/partnerPay.ts (a mesma do painel do dono). */
export { computePartnerPay, shiftsOf, addHours, shiftLabel } from '../../supabase/functions/_shared/partnerPay';
export type { CoverShift, PayResult, PayDay, PayCoverage, PayPunch, SpecialDay } from '../../supabase/functions/_shared/partnerPay';

export interface PartnerRates {
  pay_mode: 'diaria' | 'mensal';
  daily_rate: number | null;
  monthly_rate: number | null;
  overtime_hour_rate: number | null;
  holiday_rate: number | null;
  /** Feriados especiais (Natal, Ano Novo, Carnaval…): valor a mais, além da diária, naquela data. */
  special_days?: { date: string; name: string; value: number | null }[] | null;
}

export const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
