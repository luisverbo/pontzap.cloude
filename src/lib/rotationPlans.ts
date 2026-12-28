/** Escalas 5x2: cada uma tem o próprio período, situação e envio. */

export type PlanStatus = 'draft' | 'partner_review' | 'partner_confirmed' | 'published';

export interface PlanRow {
  id: string;
  status: PlanStatus;
  start_date: string;
  end_date: string;
  updated_at: string;
  published_at: string | null;
  partner_sent_at: string | null;
  partner_confirmed_at: string | null;
  partner_note: string | null;
  partner_changes: { date: string; location: string; from: string; to: string; guardian_id?: string }[] | null;
  config: any;
  warnings: string[] | null;
  day_offs?: { date: string; partner_id: string | null; substitute_id: string | null }[];
}

export const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
export const todayIso = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
export const monthLabel = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
export const periodLabel = (p: { start_date: string; end_date: string }) => `${dm(p.start_date)} a ${dm(p.end_date)}`;
export const weeksIn = (p: { start_date: string; end_date: string }) =>
  Math.round((Date.parse(p.end_date) - Date.parse(p.start_date) + 86400000) / (7 * 86400000));
/** Último dia do mês (28, 29, 30 ou 31). */
export const lastDayOf = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const monthName = (m: string) => MONTH_NAMES[Number(m.slice(5, 7)) - 1];
export const monthsOf = (p: { start_date: string; end_date: string }) => {
  const out: string[] = [];
  for (let m = p.start_date.slice(0, 7); m <= p.end_date.slice(0, 7);) {
    out.push(m);
    m = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1)).toISOString().slice(0, 7);
  }
  return out;
};
/** O pedaço do período que cai no mês: a folha fecha no último dia do mês. */
export const clipToMonth = (p: { start_date: string; end_date: string }, m: string) => ({
  start_date: p.start_date > `${m}-01` ? p.start_date : `${m}-01`,
  end_date: p.end_date < lastDayOf(m) ? p.end_date : lastDayOf(m),
});
export const spanLabel = (n: number) => (n === 1 ? '1 semana' : n === 2 ? '15 dias' : `${n} semanas`);

export const STATUS_INFO: Record<PlanStatus, { label: string; cls: string }> = {
  draft: { label: 'Rascunho · só você vê', cls: 'bg-muted text-foreground' },
  partner_review: { label: 'Com a parceira', cls: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100' },
  partner_confirmed: { label: 'Voltou · falta você aprovar', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100' },
  published: { label: 'Aprovada', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100' },
};
