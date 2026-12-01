import { jsPDF } from 'jspdf';
import { formatMinutes, spMinutesOfDay } from './overtime';

export interface TimesheetDay {
  date: string;            // YYYY-MM-DD
  entry?: string;          // ISO
  lunchOut?: string;
  lunchIn?: string;
  exit?: string;
  /** Horas normais do dia: o trabalhado até a jornada (ex.: até 8h24). */
  normalMinutes: number;
  /** Só o que o admin APROVOU (é o que a contadora paga como extra). */
  approvedOvertimeMinutes: number;
  /** Nome do feriado — o dia aparece marcado como trabalho em feriado. */
  holiday?: string;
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

  // Sem "trabalhado bruto": minutos não aprovados não aparecem na folha.
  const cols = [
    { title: 'Data', x: 14 }, { title: 'Dia', x: 34 }, { title: 'Entrada', x: 48 },
    { title: 'Saída almoço', x: 68 }, { title: 'Volta almoço', x: 94 }, { title: 'Saída', x: 120 },
    { title: 'Horas normais', x: 140 }, { title: 'Horas extras', x: 168 }, { title: 'Total do dia', x: 194 },
    { title: 'Observação', x: 222 },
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
  let totalNormal = 0;
  let totalOvertime = 0;

  const rows = [...d.days].sort((a, b) => a.date.localeCompare(b.date));
  rows.forEach((r, i) => {
    if (y > H - 40) {
      doc.addPage();
      header();
      y = tableHead(44);
    }
    if (r.holiday) {
      doc.setFillColor(254, 243, 199); // amarelo claro: dia de feriado
      doc.rect(14, y - 4, W - 28, 5.5, 'F');
    } else if (i % 2 === 1) {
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
    doc.text(r.normalMinutes ? formatMinutes(r.normalMinutes) : '—', cols[6].x + 1, y);
    if (r.approvedOvertimeMinutes > 0) {
      doc.setFont('helvetica', 'bold');
      doc.text(`+${formatMinutes(r.approvedOvertimeMinutes)}`, cols[7].x + 1, y);
      doc.setFont('helvetica', 'normal');
    } else {
      doc.text('—', cols[7].x + 1, y);
    }
    const dayTotal = r.normalMinutes + r.approvedOvertimeMinutes;
    doc.text(dayTotal ? formatMinutes(dayTotal) : '—', cols[8].x + 1, y);
    const obs = [r.holiday && `FERIADO: ${r.holiday}`, r.note].filter(Boolean).join(' · ');
    if (obs) {
      if (r.holiday) doc.setFont('helvetica', 'bold');
      doc.text(obs.slice(0, 44), cols[9].x + 1, y);
      doc.setFont('helvetica', 'normal');
    }
    totalNormal += r.normalMinutes;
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
  doc.text(formatMinutes(totalNormal), cols[6].x + 1, y);
  doc.text(`+${formatMinutes(totalOvertime)}`, cols[7].x + 1, y);
  doc.text(formatMinutes(totalNormal + totalOvertime), cols[8].x + 1, y);

  // Resumo para a contadora: o que pagar como extra fica isolado e claro.
  y += 9;
  if (y > H - 50) { doc.addPage(); header(); y = 50; }
  doc.setDrawColor(13, 148, 136);
  doc.setLineWidth(0.5);
  doc.roundedRect(14, y - 5, 150, 24, 2, 2, 'S');
  doc.setLineWidth(0.2);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text('Horas normais (jornada):', 18, y + 1);
  doc.text(formatMinutes(totalNormal), 112, y + 1);
  doc.setFont('helvetica', 'bold');
  doc.text('Horas extras a pagar (aprovadas):', 18, y + 7);
  doc.text(formatMinutes(totalOvertime), 112, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.text('Total de horas do mês:', 18, y + 13);
  doc.text(formatMinutes(totalNormal + totalOvertime), 112, y + 13);
  y += 24;

  const holidayDays = rows.filter((r) => r.holiday);
  if (holidayDays.length) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(`Trabalho em feriado: ${holidayDays.length} dia(s)`, 14, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const list = holidayDays.map((r) => `${r.date.slice(8, 10)}/${r.date.slice(5, 7)} (${r.holiday}) — ${formatMinutes(r.normalMinutes + r.approvedOvertimeMinutes)}`).join('   ·   ');
    doc.text(doc.splitTextToSize(list, W - 28), 14, y + 5);
    y += 12;
  }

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
