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
export const spanLabel = (n: number) => (n === 1 ? '1 semana' : n === 2 ? '15 dias' : `${n} semanas`);

export const STATUS_INFO: Record<PlanStatus, { label: string; cls: string }> = {
  draft: { label: 'Rascunho · só você vê', cls: 'bg-muted text-foreground' },
  partner_review: { label: 'Com a parceira', cls: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100' },
  partner_confirmed: { label: 'Voltou · falta você aprovar', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100' },
  published: { label: 'Aprovada', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100' },
};
