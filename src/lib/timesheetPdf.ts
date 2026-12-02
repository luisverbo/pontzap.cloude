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
  /** Nome do feriado — o dia aparece destacado como feriado. */
  holiday?: string;
  /** Falta ou folga (marcada pelo admin ou pela escala). */
  kind?: 'falta' | 'folga';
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
  /** Semanas com folga extra: as horas saem da hora extra aprovada. */
  compensation?: { weekStart: string; weekEnd: string; extraDays: string[]; owedMinutes: number; appliedMinutes: number }[];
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
    const worked = !!(r.entry || r.exit);
    // Feriado sem trabalho = folga (azul), para ninguém achar que ele trabalhou no feriado.
    const holidayOff = !!r.holiday && !worked && r.kind !== 'falta';
    const fill = r.kind === 'falta' ? [254, 215, 215]   // vermelho claro
      : r.holiday && worked ? [254, 240, 180]               // amarelo (feriado trabalhado)
        : r.kind === 'folga' || holidayOff ? [214, 232, 252] // azul claro
          : i % 2 === 1 ? [250, 250, 250] : null;
    if (fill) {
      doc.setFillColor(fill[0], fill[1], fill[2]);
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
    const tag = r.kind === 'falta' ? 'FALTA'
      : r.holiday && worked ? `FERIADO (trabalhou): ${r.holiday}`
        : holidayOff ? `FOLGA (feriado: ${r.holiday})`
          : r.kind === 'folga' ? 'FOLGA' : '';
    const obs = [tag, r.note].filter(Boolean).join(' · ');
    if (obs) {
      if (tag) doc.setFont('helvetica', 'bold');
      let txt = obs;
      const maxW = W - 15 - (cols[9].x + 1);
      while (txt.length > 4 && doc.getTextWidth(txt) > maxW) txt = txt.slice(0, -1);
      doc.text(txt === obs ? txt : `${txt.slice(0, -1)}…`, cols[9].x + 1, y);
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
  if (y > H - 62) { doc.addPage(); header(); y = 50; }
  doc.setDrawColor(13, 148, 136);
  doc.setLineWidth(0.5);
  const hoursTop = y - 5;
  const comp = (d.compensation || []).reduce((t, w) => t + w.appliedMinutes, 0);
  const payable = Math.max(0, totalOvertime - comp);
  const boxH = comp > 0 ? 36 : 24;
  doc.roundedRect(14, y - 5, 150, boxH, 2, 2, 'S');
  doc.setLineWidth(0.2);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text('Horas normais (jornada):', 18, y + 1);
  doc.text(formatMinutes(totalNormal), 112, y + 1);
  let ly = y + 7;
  if (comp > 0) {
    doc.text('Horas extras aprovadas:', 18, ly);
    doc.text(formatMinutes(totalOvertime), 112, ly);
    ly += 6;
    doc.setTextColor(37, 99, 175);
    doc.text('(-) Compensação de folga extra:', 18, ly);
    doc.text(`- ${formatMinutes(comp)}`, 112, ly);
    doc.setTextColor(0);
    ly += 6;
  }
  doc.setFont('helvetica', 'bold');
  doc.text(comp > 0 ? 'Horas extras a pagar:' : 'Horas extras a pagar (aprovadas):', 18, ly);
  doc.text(formatMinutes(payable), 112, ly);
  ly += 6;
  doc.setFont('helvetica', 'normal');
  doc.text('Total de horas do mês:', 18, ly);
  doc.text(formatMinutes(totalNormal + totalOvertime), 112, ly);
  y += boxH;

  // Resumo de dias do mês — tabela organizada, uma linha por item.
  const dd = (r: TimesheetDay) => `${r.date.slice(8, 10)}/${r.date.slice(5, 7)}`;
  const holidayWorked = rows.filter((r) => r.holiday && (r.entry || r.exit));
  const absences = rows.filter((r) => r.kind === 'falta');
  const daysOff = rows.filter((r) => r.kind === 'folga'
    || (r.holiday && !(r.entry || r.exit) && r.kind !== 'falta'));
  const workedDays = rows.filter((r) => r.entry || r.exit).length;
  const items: { label: string; count: number; detail: string; color: [number, number, number] }[] = [
    { label: 'Dias trabalhados', count: workedDays, detail: '', color: [15, 118, 110] },
    { label: 'Feriados trabalhados', count: holidayWorked.length, color: [202, 138, 4],
      detail: holidayWorked.map((r) => `${dd(r)} ${r.holiday} (${formatMinutes(r.normalMinutes + r.approvedOvertimeMinutes)})`).join(';  ') },
    { label: 'Faltas', count: absences.length, detail: absences.map(dd).join(', '), color: [200, 40, 40] },
    { label: 'Folgas', count: daysOff.length, detail: daysOff.map(dd).join(', '), color: [37, 99, 175] },
  ];
  const compWeeks = (d.compensation || []).filter((w) => w.extraDays.length);
  if (compWeeks.length) {
    const ddd = (x: string) => `${x.slice(8, 10)}/${x.slice(5, 7)}`;
    items.push({
      label: 'Folgas extras', count: compWeeks.reduce((t, w) => t + w.extraDays.length, 0), color: [99, 102, 241],
      detail: compWeeks.map((w) => `${w.extraDays.map(ddd).join(', ')} (- ${formatMinutes(w.appliedMinutes)} da hora extra)`).join(';  '),
    });
  }
  // Fica ao lado do quadro de horas (mesma altura), para caber na página.
  const boxX = 172;
  const boxW = W - 14 - boxX;
  const countX = boxX + 54;
  const detailX = boxX + 58;
  const detailW = boxX + boxW - detailX - 3;
  doc.setFontSize(8.5);
  const rowsH = items.map((it) => {
    const lines = it.detail ? doc.splitTextToSize(it.detail, detailW) : [''];
    return { lines, h: Math.max(7, lines.length * 4 + 3) };
  });
  const titleH = 7;
  const totalH = titleH + rowsH.reduce((t, r) => t + r.h, 0);
  const top = hoursTop;
  // título
  doc.setFillColor(240, 240, 240);
  doc.rect(boxX, top, boxW, titleH, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('Resumo de dias', boxX + 4, top + 4.8);
  doc.setFontSize(8);
  doc.setTextColor(110);
  doc.text('Qtd.', countX, top + 4.8, { align: 'right' });
  doc.text('Quais dias', detailX, top + 4.8);
  doc.setTextColor(0);
  let ry = top + titleH;
  items.forEach((it, i) => {
    const { lines, h } = rowsH[i];
    if (i > 0) { doc.setDrawColor(225); doc.line(boxX, ry, boxX + boxW, ry); }
    const mid = ry + 4.6;
    doc.setFillColor(it.color[0], it.color[1], it.color[2]);
    doc.roundedRect(boxX + 4, mid - 2.6, 3, 3, 0.6, 0.6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(it.label, boxX + 10, mid);
    doc.setTextColor(it.count ? it.color[0] : 150, it.count ? it.color[1] : 150, it.count ? it.color[2] : 150);
    doc.setFontSize(11);
    doc.text(String(it.count), countX, mid + 0.3, { align: 'right' });
    doc.setTextColor(it.detail ? 60 : 170);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(it.detail ? lines : '—', detailX, mid);
    doc.setTextColor(0);
    ry += h;
  });
  doc.setDrawColor(200);
  doc.setLineWidth(0.3);
  doc.roundedRect(boxX, top, boxW, ry - top, 1.5, 1.5, 'S');
  doc.setLineWidth(0.2);
  y = Math.max(y, ry + 4);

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
