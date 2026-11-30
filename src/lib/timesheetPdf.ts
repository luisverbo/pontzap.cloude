import { jsPDF } from 'jspdf';
import { formatMinutes, spMinutesOfDay } from './overtime';

export interface TimesheetDay {
  date: string;            // YYYY-MM-DD
  entry?: string;          // ISO
  lunchOut?: string;
  lunchIn?: string;
  exit?: string;
  workedMinutes: number;
  /** Só o que o admin APROVOU (é o que a contadora paga). */
  approvedOvertimeMinutes: number;
  note?: string;
}

export interface TimesheetData {
  companyName: string;
  companyCnpj?: string | null;
  employeeName: string;
  cpf?: string | null;
  pis?: string | null;
  position?: string | null;
  month: string;           // YYYY-MM
  journeyLabel: string;    // "42h semanais (8h24 por dia)"
  days: TimesheetDay[];
}

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

const hhmm = (iso?: string) => {
  if (!iso) return '—';
  const m = spMinutesOfDay(iso);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** Folha de ponto do mês em PDF (A4 deitado). Só hora extra aprovada entra. */
export function buildTimesheetPdf(d: TimesheetData): Blob {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const [y0, m0] = d.month.split('-').map(Number);
  const monthLabel = `${MONTHS[m0 - 1]} de ${y0}`;

  const header = () => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text('Folha de Ponto', 14, 15);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text(`Período: ${monthLabel}`, W - 14, 15, { align: 'right' });
    doc.setDrawColor(200);
    doc.line(14, 19, W - 14, 19);
    doc.setFontSize(9);
    doc.text(`Empregador: ${d.companyName}${d.companyCnpj ? `  ·  CNPJ ${d.companyCnpj}` : ''}`, 14, 25);
    doc.text(`Empregado: ${d.employeeName}`, 14, 30);
    const ids = [d.cpf && `CPF ${d.cpf}`, d.pis && `PIS ${d.pis}`, d.position && `Cargo: ${d.position}`].filter(Boolean).join('  ·  ');
    if (ids) doc.text(ids, 14, 35);
    doc.text(`Jornada: ${d.journeyLabel}`, W - 14, 30, { align: 'right' });
  };

  const cols = [
    { title: 'Data', x: 14 }, { title: 'Dia', x: 36 }, { title: 'Entrada', x: 52 },
    { title: 'Saída almoço', x: 76 }, { title: 'Volta almoço', x: 106 }, { title: 'Saída', x: 136 },
    { title: 'Trabalhado', x: 158 }, { title: 'H.E. aprovada', x: 184 }, { title: 'Observação', x: 214 },
  ];
  const tableHead = (y: number) => {
    doc.setFillColor(240, 240, 240);
    doc.rect(14, y - 5, W - 28, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    cols.forEach((c) => doc.text(c.title, c.x + 1, y));
    doc.setFont('helvetica', 'normal');
    return y + 6;
  };

  header();
  let y = tableHead(44);
  let totalWorked = 0;
  let totalOvertime = 0;

  const rows = [...d.days].sort((a, b) => a.date.localeCompare(b.date));
  rows.forEach((r, i) => {
    if (y > H - 40) {
      doc.addPage();
      header();
      y = tableHead(44);
    }
    if (i % 2 === 1) {
      doc.setFillColor(250, 250, 250);
      doc.rect(14, y - 4, W - 28, 5.5, 'F');
    }
    const wd = new Date(`${r.date}T12:00:00Z`).getUTCDay();
    doc.setFontSize(8.5);
    doc.text(`${r.date.slice(8, 10)}/${r.date.slice(5, 7)}`, cols[0].x + 1, y);
    doc.text(WD[wd], cols[1].x + 1, y);
    doc.text(hhmm(r.entry), cols[2].x + 1, y);
    doc.text(hhmm(r.lunchOut), cols[3].x + 1, y);
    doc.text(hhmm(r.lunchIn), cols[4].x + 1, y);
    doc.text(hhmm(r.exit), cols[5].x + 1, y);
    doc.text(r.workedMinutes ? formatMinutes(r.workedMinutes) : '—', cols[6].x + 1, y);
    if (r.approvedOvertimeMinutes > 0) {
      doc.setFont('helvetica', 'bold');
      doc.text(formatMinutes(r.approvedOvertimeMinutes), cols[7].x + 1, y);
      doc.setFont('helvetica', 'normal');
    } else {
      doc.text('—', cols[7].x + 1, y);
    }
    if (r.note) doc.text(r.note.slice(0, 48), cols[8].x + 1, y);
    totalWorked += r.workedMinutes;
    totalOvertime += r.approvedOvertimeMinutes;
    y += 5.5;
  });

  // Totais
  y += 2;
  doc.setDrawColor(180);
  doc.line(14, y - 4, W - 14, y - 4);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('Totais do mês', 15, y);
  doc.text(formatMinutes(totalWorked), cols[6].x + 1, y);
  doc.text(formatMinutes(totalOvertime), cols[7].x + 1, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  y += 7;
  doc.text(`Horas extras aprovadas pelo empregador no período: ${formatMinutes(totalOvertime)}`, 14, y);

  // Assinaturas
  const sy = Math.min(Math.max(y + 22, H - 22), H - 12);
  doc.setDrawColor(120);
  doc.line(24, sy, 120, sy);
  doc.line(W - 120, sy, W - 24, sy);
  doc.setFontSize(8.5);
  doc.text('Empregador', 72, sy + 5, { align: 'center' });
  doc.text('Empregado', W - 72, sy + 5, { align: 'center' });
  doc.setFontSize(7);
  doc.setTextColor(120);
  doc.text(`Gerado pelo PONTZAP em ${new Date().toLocaleString('pt-BR')}`, W / 2, H - 5, { align: 'center' });
  doc.setTextColor(0);

  return doc.output('blob');
}
