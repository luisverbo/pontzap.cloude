/** Pagamento da empresa parceira. A regra mora em _shared/partnerPay.ts (a mesma do painel do dono). */
export { computePartnerPay } from '../../supabase/functions/_shared/partnerPay';
export type { PayResult, PayDay, PayCoverage, PayPunch } from '../../supabase/functions/_shared/partnerPay';

export interface PartnerRates {
  pay_mode: 'diaria' | 'mensal';
  daily_rate: number | null;
  monthly_rate: number | null;
  overtime_hour_rate: number | null;
  holiday_rate: number | null;
}

export const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
