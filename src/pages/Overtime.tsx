import { useState, useEffect, useMemo, useCallback } from 'react';
import { MainLayout } from '@/components/layout/MainLayout';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MasterCompanyNotice } from '@/components/MasterCompanyNotice';
import { supabase } from '@/integrations/supabase/client';
import { useEmployees, type EmployeeWithProfile } from '@/hooks/useEmployees';
import { getCompanyScope, NO_COMPANY_ID } from '@/lib/companyScope';
import {
  computeDay, dailyJourney, formatMinutes, hhmmToMinutes, spMinutesOfDay,
  type DayResult, type DaySchedule, type DayPunches,
} from '@/lib/overtime';
import { buildTimesheetPdf } from '@/lib/timesheetPdf';
import { computeFolgaCompensation, totalCompensation, type WeekCompensation } from '@/lib/folgaCompensation';
import { toast } from 'sonner';
import {
  Timer, Settings, Check, X, Loader2, ChevronDown, ChevronRight, FileCheck2, Send, AlertTriangle, PiggyBank, Pencil,
} from 'lucide-react';

interface Config {
  weekly_hours: number;
  work_days: number;
  tolerance_minutes: number;
  accountant_name: string;
  accountant_whatsapp: string;
  /** Jornadas por data: cada uma vale a partir de `from` até a próxima. */
  journey_periods: JourneyPeriod[];
}
interface JourneyPeriod { from: string; weekly_hours: number; daily_minutes: number }
const DEFAULT_CONFIG: Config = { weekly_hours: 42, work_days: 5, tolerance_minutes: 15, accountant_name: '', accountant_whatsapp: '', journey_periods: [] };

/** Períodos ordenados; sem nenhum, usa horas semanais ÷ dias. */
const periodsOf = (cfg: Config): JourneyPeriod[] => {
  const list = [...(cfg.journey_periods || [])].sort((a, b) => a.from.localeCompare(b.from));
  if (list.length) return list;
  return [{ from: '2000-01-01', weekly_hours: Number(cfg.weekly_hours), daily_minutes: dailyJourney(Number(cfg.weekly_hours), Number(cfg.work_days)) }];
};
/** Jornada que vale num dia (ex.: 44h até 14/12, 42h a partir de 15/12). */
const journeyOn = (cfg: Config, date: string): JourneyPeriod => {
  const list = periodsOf(cfg);
  let cur = list[0];
  for (const p of list) if (p.from <= date) cur = p;
  return cur;
};
const brDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
/** Texto da jornada do mês para a folha (mostra a troca no meio do mês). */
const journeyLabelFor = (cfg: Config, month: string) => {
  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const startP = journeyOn(cfg, first);
  const inside = periodsOf(cfg).filter((p) => p.from > first && p.from <= last);
  const fmt = (p: JourneyPeriod) => `${p.weekly_hours}h semanais (${formatMinutes(p.daily_minutes)} por dia)`;
  if (!inside.length) return fmt(startP);
  return [fmt(startP), ...inside.map((p) => `a partir de ${p.from.slice(8, 10)}/${p.from.slice(5, 7)}: ${fmt(p)}`)].join(' · ');
};

interface Review {
  employee_id: string;
  date: string;
  status: 'approved' | 'rejected';
  approved_minutes: number;
  computed_contract: number;
  computed_extra: number;
  computed_leftover: number;
  leftover_mode: 'none' | 'hour' | 'exact';
  note: string | null;
}

interface Closing {
  id: string;
  employee_id: string;
  approved_overtime_minutes: number;
  closed_at: string;
  sent_at: string | null;
}

interface DayRow {
  date: string;
  schedule: DaySchedule | null;
  punches: DayPunches;
  result: DayResult;
  review?: Review;
  /** Decisão antiga não bate mais com o cálculo (as batidas mudaram). */
  stale: boolean;
  /** Nome do feriado, se o dia está cadastrado como feriado. */
  holiday?: string;
  /** Trabalhou num dia de folga: calculado pela escala normal. */
  onDayOff?: boolean;
}

type DayKind = 'trabalhado' | 'falta' | 'folga' | 'feriado' | 'vazio';
interface SheetDay {
  date: string;
  row?: DayRow;            // dia com batida
  kind: DayKind;
  holiday?: string;
  /** Marcação manual do admin (falta/folga/nada). */
  mark?: 'falta' | 'folga' | 'nada';
}

const DAY_STYLE: Record<DayKind, { label: string; short: string; cls: string }> = {
  trabalhado: { label: 'Trabalhou', short: 'ok', cls: 'bg-emerald-50 border-emerald-200 dark:bg-emerald-950/40 dark:border-emerald-900' },
  falta: { label: 'Falta', short: 'falta', cls: 'bg-red-100 border-red-300 text-red-800 dark:bg-red-950/60 dark:border-red-900 dark:text-red-200' },
  folga: { label: 'Folga', short: 'folga', cls: 'bg-sky-100 border-sky-300 text-sky-800 dark:bg-sky-950/60 dark:border-sky-900 dark:text-sky-200' },
  feriado: { label: 'Feriado', short: 'feriado', cls: 'bg-amber-100 border-amber-300 text-amber-900 dark:bg-amber-950/60 dark:border-amber-900 dark:text-amber-200' },
  vazio: { label: 'Sem marcação', short: '—', cls: 'bg-background border-border text-muted-foreground' },
};

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const spDate = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600000).toISOString().slice(0, 10);
const hhmm = (iso?: string) => {
  if (!iso) return '—';
  const m = spMinutesOfDay(iso);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const currentMonth = () => {
  const d = new Date(Date.now() - 3 * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const randomToken = () => {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

/** Precisa de decisão do admin? */
const needsDecision = (r: DayRow) =>
  r.result.status === 'incomplete' ? false
    : r.result.contractMinutes + r.result.extraMinutes + r.result.leftoverMinutes > 0;
const isPending = (r: DayRow) => needsDecision(r) && (!r.review || r.stale);

export default function Overtime() {
  const { employees, loading: employeesLoading } = useEmployees();
  const [month, setMonth] = useState(currentMonth());
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [companyInfo, setCompanyInfo] = useState<{ name: string; cnpj: string | null }>({ name: '', cnpj: null });
  const [config, setConfig] = useState<Config>(DEFAULT_CONFIG);
  const [rowsByEmployee, setRowsByEmployee] = useState<Record<string, DayRow[]>>({});
  const [closings, setClosings] = useState<Record<string, Closing>>({});
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [cfgForm, setCfgForm] = useState<Config>(DEFAULT_CONFIG);
  const [empSettings, setEmpSettings] = useState<Record<string, { base: string; send: boolean }>>({});
  const [adjusting, setAdjusting] = useState<{ employeeId: string; row: DayRow } | null>(null);
  const [adjustMinutes, setAdjustMinutes] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [holidays, setHolidays] = useState<Map<string, string>>(new Map());
  const [holidayFor, setHolidayFor] = useState<string | null>(null); // data sendo marcada
  const [holidayName, setHolidayName] = useState('');
  const [sheetByEmployee, setSheetByEmployee] = useState<Record<string, SheetDay[]>>({});
  const [weeklyOffByEmployee, setWeeklyOffByEmployee] = useState<Record<string, number[]>>({});
  const [compDecisions, setCompDecisions] = useState<Record<string, Record<string, 'compensar' | 'nao'>>>({});
  const [markFor, setMarkFor] = useState<{ employeeId: string; name: string; day: SheetDay } | null>(null);
  const [preview, setPreview] = useState<{ url: string; name: string; pending: number; pendingMinutes: number } | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [sendSelection, setSendSelection] = useState<Set<string>>(new Set());

  const team = useMemo(() => employees.filter((e) => e.is_active), [employees]);
  const jOn = (date: string) => journeyOn(config, date).daily_minutes;
  const [mjForm, setMjForm] = useState<{ from: string; weekly: string; daily: string } | null>(null);

  // ------------------------------------------------------------- carga
  const load = useCallback(async () => {
    if (employeesLoading) return;
    setLoading(true);
    try {
      const scope = await getCompanyScope();
      const cid = scope.companyId === NO_COMPANY_ID ? null : scope.companyId;
      setCompanyId(cid);
      if (!cid || !team.length) { setRowsByEmployee({}); return; }

      const [{ data: comp }, { data: cfgRow }] = await Promise.all([
        supabase.from('companies').select('name, cnpj').eq('id', cid).maybeSingle(),
        supabase.from('overtime_config' as any).select('*').eq('company_id', cid).maybeSingle(),
      ]);
      setCompanyInfo({ name: (comp as any)?.name || '', cnpj: (comp as any)?.cnpj || null });
      const cfg: Config = cfgRow ? { ...DEFAULT_CONFIG, ...(cfgRow as any), accountant_name: (cfgRow as any).accountant_name || '', accountant_whatsapp: (cfgRow as any).accountant_whatsapp || '', journey_periods: (cfgRow as any).journey_periods || [] } : DEFAULT_CONFIG;
      setConfig(cfg);

      const ids = team.map((e) => e.id);
      const [y, m] = month.split('-').map(Number);
      const startIso = new Date(Date.UTC(y, m - 1, 1, 3)).toISOString();
      const endIso = new Date(Date.UTC(y, m, 1, 3)).toISOString();
      const first = `${month}-01`;
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);

      const [{ data: recs }, { data: fixed }, { data: punctual }, { data: offs }, { data: reviews }, { data: closed }] = await Promise.all([
        supabase.from('clock_records').select('employee_id, type, timestamp').in('employee_id', ids)
          .gte('timestamp', startIso).lt('timestamp', endIso).order('timestamp'),
        supabase.from('fixed_schedules').select('employee_id, day_of_week, works, start_time, end_time, lunch_start_time, lunch_end_time, requires_lunch').in('employee_id', ids),
        supabase.from('punctual_schedules').select('employee_id, date, start_time, end_time, requires_lunch').in('employee_id', ids).gte('date', first).lte('date', last),
        supabase.from('day_offs' as any).select('employee_id, date').in('employee_id', ids).gte('date', first).lte('date', last),
        supabase.from('overtime_reviews' as any).select('*').in('employee_id', ids).gte('date', first).lte('date', last),
        supabase.from('timesheet_closings' as any).select('*').in('employee_id', ids).eq('month', first),
      ]);
      const { data: hols } = await supabase.from('holidays' as any).select('date, name, company_id')
        .gte('date', first).lte('date', last);
      const { data: marks } = await supabase.from('timesheet_day_marks' as any).select('employee_id, date, kind')
        .in('employee_id', ids).gte('date', first).lte('date', last);
      const { data: compRows } = await supabase.from('folga_compensations' as any).select('employee_id, date, decision')
        .in('employee_id', ids).gte('date', first).lte('date', last);
      const decs: Record<string, Record<string, 'compensar' | 'nao'>> = {};
      (compRows || []).forEach((c: any) => { (decs[c.employee_id] ||= {})[c.date] = c.decision; });
      setCompDecisions(decs);
      const markMap = new Map((marks || []).map((k: any) => [`${k.employee_id}|${k.date}`, k.kind as SheetDay['mark']]));
      const today = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
      const allDates: string[] = [];
      for (let d = 1; d <= Number(last.slice(8, 10)); d++) allDates.push(`${month}-${String(d).padStart(2, '0')}`);
      const sheets: Record<string, SheetDay[]> = {};
      const weeklyOff: Record<string, number[]> = {};
      const holidayByDate = new Map<string, string>();
      (hols || []).filter((h: any) => !h.company_id || h.company_id === cid)
        .forEach((h: any) => holidayByDate.set(h.date, h.name));
      setHolidays(holidayByDate);

      const offSet = new Set((offs || []).map((o: any) => `${o.employee_id}|${o.date}`));
      const reviewMap = new Map((reviews || []).map((r: any) => [`${r.employee_id}|${r.date}`, r as Review]));

      const out: Record<string, DayRow[]> = {};
      for (const e of team) {
        const lunchDefault = (e as any).lunch_duration_minutes ?? 60;
        const byDay = new Map<string, DayPunches>();
        (recs || []).filter((r: any) => r.employee_id === e.id).forEach((r: any) => {
          const day = spDate(r.timestamp);
          const p = byDay.get(day) || {};
          if (r.type === 'entry' && !p.entry) p.entry = r.timestamp;
          if (r.type === 'lunch_out' && !p.lunchOut) p.lunchOut = r.timestamp;
          if (r.type === 'lunch_in') p.lunchIn = r.timestamp;
          if (r.type === 'exit') p.exit = r.timestamp;
          byDay.set(day, p);
        });

        /** Escala mais comum dele nos dias de trabalho (ex.: 08:00–18:00). */
        const usualSchedule = (empId: string): DaySchedule | null => {
          const counts = new Map<string, { n: number; sched: DaySchedule }>();
          (fixed || []).filter((f: any) => f.employee_id === empId && f.works && f.start_time && f.end_time).forEach((f: any) => {
            const lunch = f.requires_lunch === false ? 0
              : f.lunch_start_time && f.lunch_end_time
                ? hhmmToMinutes(f.lunch_end_time) - hhmmToMinutes(f.lunch_start_time) : lunchDefault;
            const sched = { start: f.start_time.slice(0, 5), end: f.end_time.slice(0, 5), lunchMinutes: lunch };
            const k = `${sched.start}-${sched.end}-${lunch}`;
            const c = counts.get(k) || { n: 0, sched };
            c.n += 1;
            counts.set(k, c);
          });
          let best: { n: number; sched: DaySchedule } | null = null;
          for (const c of counts.values()) if (!best || c.n > best.n) best = c;
          return best?.sched || null;
        };

        const rows: DayRow[] = [];
        for (const [date, punches] of [...byDay.entries()].sort()) {
          let schedule: DaySchedule | null = null;
          if (!offSet.has(`${e.id}|${date}`) && !(e as any).flexible_schedule) {
            const pun = (punctual || []).find((p: any) => p.employee_id === e.id && p.date === date);
            const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
            const fx = (fixed || []).find((f: any) => f.employee_id === e.id && f.day_of_week === dow && f.works);
            const src: any = pun || fx;
            if (src?.start_time && src?.end_time) {
              const lunch = src.requires_lunch === false ? 0
                : src.lunch_start_time && src.lunch_end_time
                  ? hhmmToMinutes(src.lunch_end_time) - hhmmToMinutes(src.lunch_start_time)
                  : lunchDefault;
              schedule = { start: src.start_time.slice(0, 5), end: src.end_time.slice(0, 5), lunchMinutes: lunch };
            }
          }
          // Trabalhou em dia de folga (ex.: trocou a folga de segunda para
          // quarta): conta pela escala normal dele. Só passa do horário
          // normal vira hora extra — o dia em si já é pago.
          let onDayOff = false;
          if (!schedule && !(e as any).flexible_schedule) {
            const usual = usualSchedule(e.id);
            if (usual) { schedule = usual; onDayOff = true; }
          }
          const result = computeDay(schedule, punches, {
            dailyJourneyMinutes: journeyOn(cfg, date).daily_minutes,
            toleranceMinutes: Number(cfg.tolerance_minutes),
            baseEnd: (e as any).overtime_base_end ? String((e as any).overtime_base_end).slice(0, 5) : null,
          });
          const review = reviewMap.get(`${e.id}|${date}`);
          const stale = !!review && (review.computed_contract !== result.contractMinutes
            || review.computed_extra !== result.extraMinutes || review.computed_leftover !== result.leftoverMinutes);
          rows.push({ date, schedule, punches, result, review, stale, holiday: holidayByDate.get(date), onDayOff });
        }
        out[e.id] = rows;

        // Todos os dias do mês, com falta/folga/feriado destacados.
        const rowByDate = new Map(rows.map((r) => [r.date, r]));
        const empFixed = (fixed || []).filter((f: any) => f.employee_id === e.id);
        const flexible = !!(e as any).flexible_schedule;
        weeklyOff[e.id] = [...new Set(empFixed.filter((f: any) => !f.works).map((f: any) => Number(f.day_of_week)))];
        sheets[e.id] = allDates.map((date) => {
          const row = rowByDate.get(date);
          const holiday = holidayByDate.get(date);
          const mark = markMap.get(`${e.id}|${date}`);
          const base = { date, row, holiday, mark };
          if (mark === 'falta' || mark === 'folga') return { ...base, kind: mark };
          if (row) return { ...base, kind: 'trabalhado' as DayKind };
          if (mark === 'nada') return { ...base, kind: 'vazio' as DayKind };
          // Feriado sem trabalho conta como folga (azul); feriado trabalhado já fica amarelo acima.
          if (holiday) return { ...base, kind: 'folga' as DayKind };
          if (offSet.has(`${e.id}|${date}`)) return { ...base, kind: 'folga' as DayKind };
          if (flexible || date > today) return { ...base, kind: 'vazio' as DayKind };
          const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
          const pun = (punctual || []).some((p: any) => p.employee_id === e.id && p.date === date);
          const fx = empFixed.find((f: any) => f.day_of_week === dow);
          if (pun || fx?.works) return { ...base, kind: 'falta' as DayKind };
          if (empFixed.length && fx && !fx.works) return { ...base, kind: 'folga' as DayKind };
          return { ...base, kind: 'vazio' as DayKind };
        });
      }
      setRowsByEmployee(out);
      setSheetByEmployee(sheets);
      setWeeklyOffByEmployee(weeklyOff);
      setClosings(Object.fromEntries((closed || []).map((c: any) => [c.employee_id, c as Closing])));
    } catch (err) {
      console.error(err);
      toast.error('Erro ao carregar as horas extras.');
    } finally {
      setLoading(false);
    }
  }, [employeesLoading, team, month]);

  useEffect(() => { load(); }, [load]);

  // ------------------------------------------------------------- decisões
  const saveReview = async (employeeId: string, row: DayRow, status: 'approved' | 'rejected', approved: number, mode: Review['leftover_mode'] = 'none', note: string | null = null) => {
    const payload = {
      employee_id: employeeId,
      date: row.date,
      status,
      approved_minutes: Math.max(0, Math.round(approved)),
      computed_contract: row.result.contractMinutes,
      computed_extra: row.result.extraMinutes,
      computed_leftover: row.result.leftoverMinutes,
      leftover_mode: mode,
      note,
      reviewed_at: new Date().toISOString(),
    };
    const { error } = await supabase.from('overtime_reviews' as any).upsert(payload as any, { onConflict: 'employee_id,date' });
    if (error) throw error;
  };

  const decide = async (employeeId: string, row: DayRow, kind: 'approve' | 'reject' | 'hour') => {
    setBusy(`${employeeId}|${row.date}`);
    try {
      const base = row.result.contractMinutes + row.result.extraMinutes;
      if (kind === 'approve') await saveReview(employeeId, row, 'approved', base);
      if (kind === 'reject') await saveReview(employeeId, row, 'rejected', 0);
      if (kind === 'hour') await saveReview(employeeId, row, 'approved', base + 60, 'hour', 'Sobra contada como 1h pelo admin');
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  const approveAllPending = async (employeeId: string) => {
    const rows = (rowsByEmployee[employeeId] || []).filter(isPending);
    if (!rows.length) return;
    setBusy(employeeId);
    try {
      for (const r of rows) await saveReview(employeeId, r, 'approved', r.result.contractMinutes + r.result.extraMinutes);
      toast.success(`${rows.length} dia(s) aprovado(s). As sobras continuam guardadas.`);
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  /** Soma os minutos não contados de todos os dias na hora extra aprovada. */
  const includeLeftovers = async (employeeId: string) => {
    const rows = (rowsByEmployee[employeeId] || []).filter((r) => r.result.leftoverMinutes > 0 && r.review?.leftover_mode !== 'hour');
    const total = rows.reduce((s, r) => s + r.result.leftoverMinutes, 0);
    if (!rows.length) return;
    if (!window.confirm(`Incluir ${formatMinutes(total)} de minutos não contados (${rows.length} dia(s)) na hora extra aprovada?`)) return;
    setBusy(employeeId);
    try {
      for (const r of rows) {
        await saveReview(employeeId, r, 'approved',
          r.result.contractMinutes + r.result.extraMinutes + r.result.leftoverMinutes, 'exact', 'Sobra incluída pelo admin');
      }
      toast.success(`${formatMinutes(total)} incluídos na hora extra aprovada.`);
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  const applyAdjust = async () => {
    if (!adjusting) return;
    const [h, mm] = adjustMinutes.split(':').map((x) => parseInt(x || '0', 10));
    const minutes = (h || 0) * 60 + (mm || 0);
    setBusy('adjust');
    try {
      await saveReview(adjusting.employeeId, adjusting.row, 'approved', minutes, 'none', adjustNote.trim() || 'Ajustado pelo admin');
      setAdjusting(null);
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  // ------------------------------------------------------------- feriado
  const saveHoliday = async () => {
    if (!holidayFor || !companyId) return;
    setBusy('holiday');
    try {
      const { error } = await supabase.from('holidays' as any).insert({
        company_id: companyId, date: holidayFor, name: holidayName.trim() || 'Feriado',
      });
      if (error && error.code !== '23505') throw error;
      toast.success('Dia marcado como feriado. Vale para todos os funcionários.');
      setHolidayFor(null);
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  const removeHoliday = async (date: string) => {
    if (!companyId || !window.confirm('Desmarcar este dia como feriado (para todos os funcionários)?')) return;
    const { error } = await supabase.from('holidays' as any).delete().eq('company_id', companyId).eq('date', date);
    if (error) { toast.error(`Erro: ${error.message}`); return; }
    await load();
  };

  // ------------------------------------------------------------- jornadas por data
  const savePeriods = async (periods: JourneyPeriod[], msg: string) => {
    if (!companyId) return;
    setBusy('mj');
    try {
      const { error } = await supabase.from('overtime_config' as any).upsert({
        company_id: companyId,
        weekly_hours: Number(config.weekly_hours), work_days: Number(config.work_days),
        tolerance_minutes: Number(config.tolerance_minutes),
        accountant_name: config.accountant_name || null,
        accountant_whatsapp: config.accountant_whatsapp || null,
        journey_periods: periods, updated_at: new Date().toISOString(),
      } as any, { onConflict: 'company_id' });
      if (error) throw error;
      toast.success(msg);
      setMjForm(null);
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  const addPeriod = async () => {
    if (!mjForm) return;
    const weekly = Number(mjForm.weekly.replace(',', '.'));
    const [h, m] = mjForm.daily.split(':').map((x) => parseInt(x || '0', 10));
    const daily = (h || 0) * 60 + (m || 0);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(mjForm.from) || !weekly || weekly > 60 || daily < 60 || daily > 720) {
      toast.error('Confira a data e as horas (ex.: 15/12/2026, 42 e 8:24).'); return;
    }
    const others = periodsOf(config).filter((p) => p.from !== mjForm.from);
    await savePeriods([...others, { from: mjForm.from, weekly_hours: weekly, daily_minutes: daily }]
      .sort((x, y) => x.from.localeCompare(y.from)), `Jornada de ${weekly}h salva a partir de ${brDate(mjForm.from)}. Recalculando…`);
  };

  const removePeriod = async (from: string) => {
    if (!window.confirm(`Apagar a jornada que começa em ${brDate(from)}?`)) return;
    await savePeriods(periodsOf(config).filter((p) => p.from !== from), 'Jornada apagada. Recalculando…');
  };

  // ------------------------------------------------------------- falta / folga
  const saveMark = async (kind: 'falta' | 'folga' | 'nada' | null) => {
    if (!markFor) return;
    setBusy('mark');
    try {
      const { employeeId, day } = markFor;
      if (kind === null) {
        const { error } = await supabase.from('timesheet_day_marks' as any).delete()
          .eq('employee_id', employeeId).eq('date', day.date);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('timesheet_day_marks' as any)
          .upsert({ employee_id: employeeId, date: day.date, kind } as any, { onConflict: 'employee_id,date' });
        if (error) throw error;
      }
      setMarkFor(null);
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  // ------------------------------------------------------------- compensação
  /** Folga extra na semana desconta da hora extra aprovada daquela semana. */
  const compensationFor = (employeeId: string): WeekCompensation[] =>
    computeFolgaCompensation((sheetByEmployee[employeeId] || []).map((d) => ({
      date: d.date,
      kind: d.kind,
      holiday: d.holiday,
      approvedOvertime: d.row?.review?.status === 'approved' && !d.row.stale ? d.row.review.approved_minutes : 0,
      journey: jOn(d.date),
    })), weeklyOffByEmployee[employeeId] || [], compDecisions[employeeId] || {});

  const decideComp = async (employeeId: string, date: string, decision: 'compensar' | 'nao') => {
    setBusy(`comp|${employeeId}|${date}`);
    try {
      const { error } = await supabase.from('folga_compensations' as any)
        .upsert({ employee_id: employeeId, date, decision, decided_at: new Date().toISOString() } as any, { onConflict: 'employee_id,date' });
      if (error) throw error;
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  // ------------------------------------------------------------- folha
  const buildPdfFor = (e: EmployeeWithProfile) => {
    const sheet = sheetByEmployee[e.id] || [];
    return buildTimesheetPdf({
      companyName: companyInfo.name,
      companyCnpj: companyInfo.cnpj,
      employeeName: e.profile?.name || 'Funcionário',
      cpf: (e as any).cpf, pis: (e as any).pis, position: (e as any).position,
      month,
      journeyLabel: journeyLabelFor(config, month),
      compensation: compensationFor(e.id).filter((w) => w.compensateDays.length).map((w) => ({
        extraDays: w.compensateDays, owedMinutes: w.owedMinutes, appliedMinutes: w.appliedMinutes,
        weekStart: w.weekStart, weekEnd: w.weekEnd,
      })),
      days: sheet.map(({ date, row: r, kind, holiday }) => ({
        date,
        entry: r?.punches.entry, lunchOut: r?.punches.lunchOut, lunchIn: r?.punches.lunchIn, exit: r?.punches.exit,
        // Horas normais = trabalhado até a jornada do dia; o que passou disso
        // só entra se aprovado (coluna de horas extras).
        normalMinutes: r ? Math.min(r.result.workedMinutes, jOn(date)) : 0,
        approvedOvertimeMinutes: r?.review?.status === 'approved' && !r.stale ? r.review.approved_minutes : 0,
        holiday,
        kind: kind === 'falta' || kind === 'folga' ? kind : undefined,
        note: r?.result.status === 'incomplete' ? 'Batida incompleta' : undefined,
      })),
    });
  };

  const openPreview = (e: EmployeeWithProfile) => {
    if (preview) URL.revokeObjectURL(preview.url);
    const url = URL.createObjectURL(buildPdfFor(e));
    const pend = (rowsByEmployee[e.id] || []).filter(isPending);
    setPreview({ url, name: e.profile?.name || 'Funcionário', pending: pend.length,
      pendingMinutes: pend.reduce((t, r) => t + r.result.contractMinutes + r.result.extraMinutes, 0) });
  };

  const approvedTotal = (rows: DayRow[]) =>
    rows.reduce((s, r) => s + (r.review?.status === 'approved' && !r.stale ? r.review.approved_minutes : 0), 0);

  const closeMonth = async (e: EmployeeWithProfile) => {
    const rows = rowsByEmployee[e.id] || [];
    if (rows.some(isPending)) { toast.error('Ainda há dias pendentes. Aprove ou recuse todos antes de fechar.'); return; }
    if (compensationFor(e.id).some((w) => w.pendingDays.length)) { toast.error('Decida as folgas extras (compensar ou não) antes de fechar.'); return; }
    setBusy(`close|${e.id}`);
    try {
      const total = Math.max(0, approvedTotal(rows) - totalCompensation(compensationFor(e.id)));
      const blob = buildPdfFor(e);
      const firstName = (e.profile?.name || 'funcionario').split(' ')[0].toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
      const path = `${companyId}/${month}/${firstName}-${e.id.slice(0, 8)}-${randomToken().slice(0, 8)}.pdf`;
      const { error: upErr } = await supabase.storage.from('timesheets').upload(path, blob, { contentType: 'application/pdf' });
      if (upErr) throw upErr;
      const { error } = await supabase.from('timesheet_closings' as any).upsert({
        employee_id: e.id,
        month: `${month}-01`,
        approved_overtime_minutes: total,
        worked_minutes: rows.reduce((s, r) => s + Math.min(r.result.workedMinutes, jOn(r.date)), 0),
        pdf_path: path,
        file_token: randomToken(), // link novo; o antigo deixa de valer
        closed_at: new Date().toISOString(),
        sent_at: null,
      } as any, { onConflict: 'employee_id,month' });
      if (error) throw error;
      toast.success(`Folha de ${e.profile?.name?.split(' ')[0]} fechada: ${formatMinutes(total)} de hora extra a pagar.`);
      await load();
    } catch (err: any) {
      toast.error(`Erro ao fechar a folha: ${err?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  const openSend = () => {
    const sel = new Set(team.filter((e) => closings[e.id] && (e as any).send_to_accountant !== false).map((e) => closings[e.id].id));
    setSendSelection(sel);
    setSendOpen(true);
  };

  const send = async () => {
    if (!sendSelection.size) { toast.error('Escolha pelo menos uma folha.'); return; }
    setBusy('send');
    try {
      const { data, error } = await supabase.functions.invoke('send-timesheets', { body: { closingIds: [...sendSelection] } });
      if (error) {
        let info: any = {};
        try { info = await (error as any).context?.json?.(); } catch { /* ignore */ }
        throw new Error(info?.error || error.message);
      }
      const results = ((data as any)?.results || []) as { name: string; sent: boolean }[];
      const ok = results.filter((r) => r.sent).length;
      const fail = results.filter((r) => !r.sent).map((r) => r.name);
      toast.success(`${ok} folha(s) enviada(s) para a contadora.${fail.length ? ` Falharam: ${fail.join(', ')}.` : ''}`, { duration: 8000 });
      setSendOpen(false);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Erro ao enviar.');
    } finally {
      setBusy(null);
    }
  };

  // ------------------------------------------------------------- regras
  const openConfig = () => {
    setCfgForm(config);
    setEmpSettings(Object.fromEntries(team.map((e) => [e.id, {
      base: (e as any).overtime_base_end ? String((e as any).overtime_base_end).slice(0, 5) : '',
      send: (e as any).send_to_accountant !== false,
    }])));
    setConfigOpen(true);
  };

  const saveConfig = async () => {
    if (!companyId) return;
    setBusy('config');
    try {
      const { error } = await supabase.from('overtime_config' as any).upsert({
        company_id: companyId,
        weekly_hours: Number(cfgForm.weekly_hours),
        work_days: Number(cfgForm.work_days),
        tolerance_minutes: Number(cfgForm.tolerance_minutes),
        accountant_name: cfgForm.accountant_name.trim() || null,
        accountant_whatsapp: cfgForm.accountant_whatsapp.replace(/\D/g, '') || null,
        updated_at: new Date().toISOString(),
      } as any, { onConflict: 'company_id' });
      if (error) throw error;
      for (const e of team) {
        const s = empSettings[e.id];
        if (!s) continue;
        const curBase = (e as any).overtime_base_end ? String((e as any).overtime_base_end).slice(0, 5) : '';
        const curSend = (e as any).send_to_accountant !== false;
        if (s.base !== curBase || s.send !== curSend) {
          const { error: upErr } = await supabase.from('employees')
            .update({ overtime_base_end: s.base || null, send_to_accountant: s.send } as any).eq('id', e.id);
          if (upErr) throw upErr;
        }
      }
      toast.success('Regras salvas. Recalculando…');
      setConfigOpen(false);
      window.location.reload(); // recarrega a equipe com os campos novos
    } catch (e: any) {
      toast.error(`Erro ao salvar: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  // ------------------------------------------------------------- tela
  const monthOptions = useMemo(() => {
    const out: string[] = [];
    const [y, m] = currentMonth().split('-').map(Number);
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(y, m - 1 - i, 1));
      out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    return out;
  }, []);
  const monthLabel = (mm: string) => `${MONTHS[Number(mm.slice(5)) - 1]} de ${mm.slice(0, 4)}`;
  const closedCount = Object.keys(closings).length;

  return (
    <MainLayout>
      <div className="max-w-5xl mx-auto space-y-5 animate-fade-in pb-6">
        <PageHeader
          icon={<Timer className="h-6 w-6" />}
          title="Horas Extras e Folha"
          description="Aprove a hora extra do mês e envie a folha de ponto para a contadora"
          actions={
            <div className="flex gap-2 flex-wrap">
              <Select value={month} onValueChange={setMonth}>
                <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {monthOptions.map((mm) => <SelectItem key={mm} value={mm} className="capitalize">{monthLabel(mm)}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button variant="outline" onClick={() => { setHolidayFor(`${month}-01`); setHolidayName(''); }}>🎌 Marcar feriado</Button>
              <Button variant="outline" onClick={openConfig}><Settings className="h-4 w-4 mr-2" />Regras</Button>
            </div>
          }
        />
        <MasterCompanyNotice />
        {holidays.size > 0 && (
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="text-muted-foreground">Feriados do mês:</span>
            {[...holidays.entries()].sort().map(([d, n]) => (
              <button key={d} type="button" onClick={() => removeHoliday(d)} title="Clique para desmarcar"
                className="rounded-full bg-amber-100 dark:bg-amber-900/40 px-2.5 py-0.5 text-xs font-medium">
                🎌 {d.slice(8, 10)}/{d.slice(5, 7)} {n} ✕
              </button>
            ))}
          </div>
        )}

        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="p-4 text-sm space-y-1">
            <div>
              <p>Jornada (vale pela data — a folha usa a jornada certa de cada dia):</p>
              <ul className="mt-1 space-y-0.5">
                {periodsOf(config).map((p, i, arr) => {
                  const next = arr[i + 1];
                  const today = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
                  const future = p.from > today;
                  return (
                    <li key={p.from} className="flex flex-wrap items-center gap-2">
                      <strong>{p.weekly_hours}h semanais = {formatMinutes(p.daily_minutes)} por dia</strong>
                      <span className="text-muted-foreground">
                        {i === 0 ? '' : `a partir de ${brDate(p.from)}`}
                        {next ? ` até ${brDate(new Date(new Date(`${next.from}T12:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10))}` : ''}
                      </span>
                      {future && <Badge variant="info">agendada — entra sozinha em {brDate(p.from)}</Badge>}
                      {i > 0 && (
                        <button type="button" className="text-xs text-destructive underline" onClick={() => removePeriod(p.from)}>apagar</button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <button type="button" className="mt-1 text-primary underline"
                onClick={() => setMjForm({ from: '', weekly: '42', daily: '8:24' })}>
                + nova jornada a partir de uma data
              </button>
            </div>
            {mjForm && (
              <div className="flex flex-wrap items-end gap-2 py-2">
                <div className="space-y-1">
                  <Label className="text-xs">A partir de</Label>
                  <Input type="date" className="w-40 h-9" value={mjForm.from} onChange={(ev) => setMjForm({ ...mjForm, from: ev.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Horas por semana</Label>
                  <Input className="w-20 h-9" value={mjForm.weekly} onChange={(ev) => setMjForm({ ...mjForm, weekly: ev.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Jornada por dia (hh:mm)</Label>
                  <Input className="w-24 h-9" value={mjForm.daily} onChange={(ev) => setMjForm({ ...mjForm, daily: ev.target.value })} placeholder="8:24" />
                </div>
                <Button size="sm" onClick={addPeriod} disabled={busy === 'mj'}>Salvar</Button>
                <Button size="sm" variant="ghost" onClick={() => setMjForm(null)}>Cancelar</Button>
                <p className="w-full text-xs text-muted-foreground">
                  Ex.: 44h semanais → 8:00 por dia (8h às 17h com 1h de almoço). 42h → 8:24 por dia.
                </p>
              </div>
            )}
            <p>
              Dentro do horário-base conta minuto a minuto; depois dele, só hora cheia (tolerância de {config.tolerance_minutes} min).
            </p>
            <p className="text-muted-foreground">
              Só o que você <strong>aprovar</strong> vai para a folha. Minutos que não completaram a hora ficam guardados aqui.
            </p>
          </CardContent>
        </Card>

        {loading || employeesLoading ? (
          <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-20 w-full rounded-lg" />)}</div>
        ) : (
          <>
            <div className="space-y-3">
              {team.map((e) => {
                const rows = rowsByEmployee[e.id] || [];
                const pending = rows.filter(isPending);
                const leftover = rows.reduce((s, r) => s + (r.review?.leftover_mode === 'exact' || r.review?.leftover_mode === 'hour' ? 0 : r.result.leftoverMinutes), 0);
                const approved = approvedTotal(rows);
                const compWeeks = compensationFor(e.id).filter((w) => w.extraDays.length);
                const compTotal = totalCompensation(compWeeks);
                const compPending = compWeeks.reduce((t, w) => t + w.pendingDays.length, 0);
                const closing = closings[e.id];
                const isOpen = open === e.id;
                const decisionRows = rows.filter((r) => needsDecision(r) || r.result.status === 'incomplete' || !!r.holiday);
                return (
                  <Card key={e.id}>
                    <CardContent className="p-0">
                      <button
                        type="button"
                        onClick={() => setOpen(isOpen ? null : e.id)}
                        className="w-full flex items-center gap-3 p-4 text-left hover:bg-muted/40 transition-colors"
                      >
                        {isOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                        <div className="min-w-0 flex-1">
                          <p className="font-medium truncate">{e.profile?.name || 'Funcionário'}</p>
                          <p className="text-xs text-muted-foreground">
                            {rows.length} dia(s) com ponto
                            {(e as any).overtime_base_end ? ` · horário-base até ${String((e as any).overtime_base_end).slice(0, 5)}` : ''}
                            {(e as any).send_to_accountant === false ? ' · não vai para a contadora' : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          {pending.length > 0 && <Badge variant="warning">{pending.length} pendente(s)</Badge>}
                          <Badge variant="success">aprovada {formatMinutes(approved)}</Badge>
                          {compPending > 0 && <Badge variant="warning">{compPending} folga(s) extra(s) para decidir</Badge>}
                          {compTotal > 0 && <Badge variant="info">folga extra −{formatMinutes(compTotal)} · a pagar {formatMinutes(Math.max(0, approved - compTotal))}</Badge>}
                          {leftover > 0 && <Badge variant="secondary">guardado {formatMinutes(leftover)}</Badge>}
                          {closing && <Badge variant="info">{closing.sent_at ? 'folha enviada' : 'folha fechada'}</Badge>}
                        </div>
                      </button>

                      {isOpen && (
                        <div className="border-t border-border/60 p-4 space-y-3">
                          <Button size="sm" variant="outline" onClick={() => { setHolidayFor(`${month}-01`); setHolidayName(''); }}>
                            🎌 Marcar um dia como feriado
                          </Button>

                          {compWeeks.length > 0 && (
                            <div className="rounded-md border border-sky-300 bg-sky-50 dark:bg-sky-950/40 p-3 text-sm space-y-2">
                              <p className="font-medium">Folga extra — compensar com a hora extra?</p>
                              {compWeeks.map((w) => (
                                <div key={w.weekStart} className="space-y-1">
                                  <p className="text-xs text-muted-foreground">
                                    Semana {w.weekStart.slice(8, 10)}/{w.weekStart.slice(5, 7)} a {w.weekEnd.slice(8, 10)}/{w.weekEnd.slice(5, 7)} ·
                                    hora extra aprovada na semana: <strong>{formatMinutes(w.overtimeMinutes)}</strong>
                                    {w.appliedMinutes > 0 && <> · descontou <strong>{formatMinutes(w.appliedMinutes)}</strong>, sobra <strong>{formatMinutes(w.remainingMinutes)}</strong></>}
                                  </p>
                                  {w.extraDays.map((d) => {
                                    const dec = compDecisions[e.id]?.[d];
                                    const k = `comp|${e.id}|${d}`;
                                    return (
                                      <div key={d} className="flex flex-wrap items-center gap-2 pl-2">
                                        <span className="text-xs w-28">
                                          {WD[new Date(`${d}T12:00:00Z`).getUTCDay()]} {d.slice(8, 10)}/{d.slice(5, 7)} ({formatMinutes(jOn(d))})
                                        </span>
                                        {!dec && <Badge variant="warning">decidir</Badge>}
                                        <Button size="sm" variant={dec === 'compensar' ? 'default' : 'outline'} className="h-7"
                                          disabled={busy === k} onClick={() => decideComp(e.id, d, 'compensar')}>
                                          {dec === 'compensar' && <Check className="h-3.5 w-3.5 mr-1" />}Sim, compensar
                                        </Button>
                                        <Button size="sm" variant={dec === 'nao' ? 'default' : 'outline'} className="h-7"
                                          disabled={busy === k} onClick={() => decideComp(e.id, d, 'nao')}>
                                          {dec === 'nao' && <Check className="h-3.5 w-3.5 mr-1" />}Não, deixa como está
                                        </Button>
                                      </div>
                                    );
                                  })}
                                </div>
                              ))}
                              <p className="text-xs text-muted-foreground">
                                Folga semanal da escala, 1 domingo de folga no mês e feriado nunca entram aqui.
                                "Sim" desconta as horas do dia da hora extra da mesma semana (até zerar).
                              </p>
                            </div>
                          )}

                          {/* Todos os dias do mês — clique para marcar falta ou folga */}
                          <div>
                            <p className="text-xs text-muted-foreground mb-1.5">
                              Dias do mês — <strong>clique num dia</strong> para marcar falta ou folga.
                            </p>
                            <div className="grid grid-cols-7 gap-1 max-w-md">
                              {WD.map((w) => <div key={w} className="text-[10px] text-center text-muted-foreground">{w}</div>)}
                              {Array.from({ length: new Date(`${month}-01T12:00:00Z`).getUTCDay() }).map((_, i) => <div key={`b${i}`} />)}
                              {(sheetByEmployee[e.id] || []).map((d) => {
                                const st = DAY_STYLE[d.kind === 'trabalhado' && d.holiday ? 'feriado' : d.kind];
                                return (
                                  <button key={d.date} type="button"
                                    onClick={() => setMarkFor({ employeeId: e.id, name: e.profile?.name || '', day: d })}
                                    title={d.holiday || st.label}
                                    className={`rounded-md border px-0.5 py-1 text-center leading-tight hover:ring-2 hover:ring-primary ${st.cls}`}>
                                    <span className="block text-xs font-semibold">{Number(d.date.slice(8))}</span>
                                    <span className="block text-[9px]">{d.kind === 'trabalhado' && d.holiday ? 'feriado ✓' : st.short}</span>
                                  </button>
                                );
                              })}
                            </div>
                            <div className="flex flex-wrap gap-2 mt-2 text-[11px]">
                              {(['trabalhado', 'falta', 'folga', 'feriado'] as DayKind[]).map((k) => (
                                <span key={k} className={`rounded px-1.5 py-0.5 border ${DAY_STYLE[k].cls}`}>{DAY_STYLE[k].label}</span>
                              ))}
                            </div>
                          </div>
                          {decisionRows.length === 0 ? (
                            <p className="text-sm text-muted-foreground">Nenhuma hora extra para aprovar neste mês.</p>
                          ) : (
                            <div className="overflow-x-auto">
                              <table className="w-full text-sm min-w-[760px]">
                                <thead>
                                  <tr className="text-left text-xs text-muted-foreground">
                                    <th className="py-1.5 pr-2 font-medium">Dia</th>
                                    <th className="py-1.5 px-2 font-medium">Escala</th>
                                    <th className="py-1.5 px-2 font-medium">Entrou / Saiu</th>
                                    <th className="py-1.5 px-2 font-medium">Na escala</th>
                                    <th className="py-1.5 px-2 font-medium">Hora cheia</th>
                                    <th className="py-1.5 px-2 font-medium">Não contado</th>
                                    <th className="py-1.5 px-2 font-medium">Decisão</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {decisionRows.map((r) => {
                                    const key = `${e.id}|${r.date}`;
                                    const wd = new Date(`${r.date}T12:00:00Z`).getUTCDay();
                                    const pend = isPending(r);
                                    return (
                                      <tr key={r.date} className="border-t border-border/60 align-top">
                                        <td className="py-2 pr-2 whitespace-nowrap font-medium">
                                          {WD[wd]} {r.date.slice(8, 10)}/{r.date.slice(5, 7)}
                                          {r.holiday ? (
                                            <button type="button" onClick={() => removeHoliday(r.date)} title="Desmarcar feriado"
                                              className="block mt-0.5 text-[11px] font-semibold text-destructive">
                                              🎌 {r.holiday}
                                            </button>
                                          ) : (
                                            <button type="button" onClick={() => { setHolidayFor(r.date); setHolidayName(''); }}
                                              className="block mt-0.5 text-[11px] font-medium text-primary underline">
                                              + marcar feriado
                                            </button>
                                          )}
                                        </td>
                                        <td className="py-2 px-2 text-xs text-muted-foreground whitespace-nowrap">
                                          {r.schedule ? `${r.schedule.start}–${r.schedule.end}` : 'sem escala'}
                                          {r.onDayOff && <span className="block text-[10px] text-sky-700 dark:text-sky-300">era folga — conta pela escala normal</span>}
                                        </td>
                                        <td className="py-2 px-2 font-mono text-xs whitespace-nowrap">{hhmm(r.punches.entry)} → {hhmm(r.punches.exit)}</td>
                                        <td className="py-2 px-2 font-mono text-xs">{r.result.contractMinutes ? `+${formatMinutes(r.result.contractMinutes)}` : '—'}</td>
                                        <td className="py-2 px-2 font-mono text-xs">{r.result.extraMinutes ? `+${formatMinutes(r.result.extraMinutes)}` : '—'}</td>
                                        <td className="py-2 px-2 font-mono text-xs">{r.result.leftoverMinutes ? `${r.result.leftoverMinutes} min` : '—'}</td>
                                        <td className="py-2 px-2">
                                          {r.result.status === 'incomplete' ? (
                                            <span className="text-xs text-warning flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" />Batida incompleta</span>
                                          ) : pend ? (
                                            <div className="flex flex-wrap gap-1">
                                              {r.stale && <span className="text-[11px] text-warning w-full">Ponto mudou — revise</span>}
                                              {r.result.contractMinutes + r.result.extraMinutes > 0 && (
                                                <Button size="sm" className="h-7 px-2" disabled={busy === key} onClick={() => decide(e.id, r, 'approve')}>
                                                  <Check className="h-3.5 w-3.5 mr-1" />Aprovar {formatMinutes(r.result.contractMinutes + r.result.extraMinutes)}
                                                </Button>
                                              )}
                                              {r.result.leftoverMinutes > 0 && (
                                                <Button size="sm" variant="outline" className="h-7 px-2" disabled={busy === key} onClick={() => decide(e.id, r, 'hour')}>
                                                  Contar sobra como 1h
                                                </Button>
                                              )}
                                              <Button size="sm" variant="ghost" className="h-7 px-2" disabled={busy === key}
                                                onClick={() => { setAdjusting({ employeeId: e.id, row: r }); setAdjustMinutes(formatMinutes(r.result.contractMinutes + r.result.extraMinutes).replace('h', ':')); setAdjustNote(''); }}>
                                                <Pencil className="h-3.5 w-3.5" />
                                              </Button>
                                              <Button size="sm" variant="ghost" className="h-7 px-2 text-destructive" disabled={busy === key} onClick={() => decide(e.id, r, 'reject')}>
                                                <X className="h-3.5 w-3.5" />
                                              </Button>
                                            </div>
                                          ) : r.review?.status === 'approved' ? (
                                            <button type="button" className="text-xs text-success text-left"
                                              onClick={() => { setAdjusting({ employeeId: e.id, row: r }); setAdjustMinutes(formatMinutes(r.review!.approved_minutes).replace('h', ':')); setAdjustNote(r.review!.note || ''); }}>
                                              ✓ aprovado {formatMinutes(r.review.approved_minutes)}
                                              {r.review.leftover_mode !== 'none' && ' (com sobra)'}
                                            </button>
                                          ) : (
                                            <button type="button" className="text-xs text-muted-foreground" onClick={() => decide(e.id, r, 'approve')}>
                                              ✗ recusado — reabrir
                                            </button>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          )}

                          <div className="flex flex-wrap gap-2 border-t border-border/60 pt-3">
                            {pending.length > 0 && (
                              <Button size="sm" variant="outline" disabled={busy === e.id} onClick={() => approveAllPending(e.id)}>
                                <Check className="h-4 w-4 mr-1.5" />Aprovar os {pending.length} pendentes
                              </Button>
                            )}
                            {leftover > 0 && (
                              <Button size="sm" variant="outline" disabled={busy === e.id} onClick={() => includeLeftovers(e.id)}>
                                <PiggyBank className="h-4 w-4 mr-1.5" />Incluir todas as sobras ({formatMinutes(leftover)})
                              </Button>
                            )}
                            <Button size="sm" variant="outline" className="ml-auto" onClick={() => openPreview(e)}>
                              👁 Ver PDF
                            </Button>
                            <Button size="sm" disabled={pending.length > 0 || busy === `close|${e.id}`} onClick={() => closeMonth(e)}>
                              {busy === `close|${e.id}` ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <FileCheck2 className="h-4 w-4 mr-1.5" />}
                              {closing ? 'Fechar de novo (refazer PDF)' : 'Fechar folha do mês'}
                            </Button>
                          </div>
                          {pending.length > 0 && <p className="text-xs text-muted-foreground text-right">Decida os dias pendentes para fechar a folha.</p>}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <div className="flex justify-end">
              <Button onClick={openSend} disabled={!closedCount}>
                <Send className="h-4 w-4 mr-2" />Enviar para a contadora ({closedCount} folha(s) fechada(s))
              </Button>
            </div>
          </>
        )}
      </div>

      {/* Ajustar */}
      <Dialog open={!!adjusting} onOpenChange={(o) => { if (!o) setAdjusting(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Ajustar hora extra do dia</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Hora extra aprovada (horas:minutos)</Label>
              <Input value={adjustMinutes} onChange={(ev) => setAdjustMinutes(ev.target.value)} placeholder="1:00" className="font-mono" />
            </div>
            <div className="space-y-1.5">
              <Label>Motivo (só você vê)</Label>
              <Input value={adjustNote} onChange={(ev) => setAdjustNote(ev.target.value)} placeholder="Ex.: acordo com o guardião" />
            </div>
            <Button className="w-full" onClick={applyAdjust} disabled={busy === 'adjust'}>
              {busy === 'adjust' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Salvar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Marcar falta / folga num dia */}
      <Dialog open={!!markFor} onOpenChange={(o) => { if (!o) setMarkFor(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {markFor ? `${WD[new Date(`${markFor.day.date}T12:00:00Z`).getUTCDay()]} ${markFor.day.date.slice(8, 10)}/${markFor.day.date.slice(5, 7)}` : ''} — {markFor?.name.split(' ')[0]}
            </DialogTitle>
          </DialogHeader>
          {markFor && (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Hoje está: <strong>{DAY_STYLE[markFor.day.kind].label}</strong>
                {markFor.day.holiday ? ` (feriado: ${markFor.day.holiday})` : ''}
                {markFor.day.mark ? ' — marcado por você' : ' — automático pela escala'}
              </p>
              <Button className="w-full justify-start bg-red-600 hover:bg-red-700 text-white" disabled={busy === 'mark'} onClick={() => saveMark('falta')}>
                Marcar como FALTA
              </Button>
              <Button className="w-full justify-start bg-sky-600 hover:bg-sky-700 text-white" disabled={busy === 'mark'} onClick={() => saveMark('folga')}>
                Marcar como FOLGA
              </Button>
              <Button variant="outline" className="w-full justify-start" disabled={busy === 'mark'} onClick={() => saveMark('nada')}>
                Não é falta nem folga (deixar em branco)
              </Button>
              <Button variant="outline" className="w-full justify-start"
                onClick={() => { setHolidayFor(markFor.day.date); setHolidayName(''); setMarkFor(null); }}>
                🎌 Marcar este dia como feriado (todos)
              </Button>
              {markFor.day.mark && (
                <Button variant="ghost" className="w-full" disabled={busy === 'mark'} onClick={() => saveMark(null)}>
                  Voltar ao automático
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Prévia do PDF */}
      <Dialog open={!!preview} onOpenChange={(o) => { if (!o && preview) { URL.revokeObjectURL(preview.url); setPreview(null); } }}>
        <DialogContent className="max-w-5xl w-[95vw]">
          <DialogHeader>
            <DialogTitle>Prévia da folha — {preview?.name}</DialogTitle>
          </DialogHeader>
          {preview && (
            <div className="space-y-2">
              {preview.pending > 0 && (
                <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 p-3 text-sm">
                  ⚠️ <strong>{preview.pending} dia(s) com hora extra ainda não aprovados</strong> ({formatMinutes(preview.pendingMinutes)}).
                  Hora extra só entra na folha depois de aprovada. Feche esta prévia e clique em <strong>Aprovar pendentes</strong>.
                </div>
              )}
              <iframe src={preview.url} title="Prévia da folha" className="w-full h-[70vh] rounded border" />
              <p className="text-xs text-muted-foreground">
                É assim que a contadora vai receber. Não apareceu?{' '}
                <a href={preview.url} target="_blank" rel="noreferrer" className="text-primary underline">Abrir o PDF em outra aba</a>.
                Se estiver tudo certo, feche e clique em <strong>Fechar folha</strong>.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Marcar feriado */}
      <Dialog open={!!holidayFor} onOpenChange={(o) => { if (!o) setHolidayFor(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Marcar feriado</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Dia</Label>
              <Input type="date" value={holidayFor || ''} onChange={(ev) => setHolidayFor(ev.target.value || holidayFor)} />
            </div>
            <div className="space-y-1.5">
              <Label>Nome do feriado</Label>
              <Input value={holidayName} onChange={(ev) => setHolidayName(ev.target.value)} placeholder="Ex.: Natal" autoFocus />
            </div>
            <p className="text-xs text-muted-foreground">
              Vale para todos os funcionários e aparece na folha da contadora como trabalho em feriado.
              Também fica na tela Feriados.
            </p>
            <Button className="w-full" onClick={saveHoliday} disabled={busy === 'holiday'}>
              {busy === 'holiday' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Marcar como feriado
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Enviar para a contadora */}
      <Dialog open={sendOpen} onOpenChange={setSendOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Enviar para a contadora</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Para: <strong>{config.accountant_name || 'contadora'}</strong> {config.accountant_whatsapp ? `(${config.accountant_whatsapp})` : '— cadastre o WhatsApp em Regras'}
            </p>
            <div className="space-y-2">
              {team.filter((e) => closings[e.id]).map((e) => {
                const c = closings[e.id];
                return (
                  <label key={e.id} className="flex items-center gap-2 rounded-lg border border-border/60 p-2.5 cursor-pointer">
                    <Checkbox
                      checked={sendSelection.has(c.id)}
                      onCheckedChange={(v) => {
                        const n = new Set(sendSelection);
                        if (v) n.add(c.id); else n.delete(c.id);
                        setSendSelection(n);
                      }}
                    />
                    <span className="text-sm flex-1">{e.profile?.name}</span>
                    <span className="text-xs text-muted-foreground">HE {formatMinutes(c.approved_overtime_minutes)}</span>
                    {c.sent_at && <Badge variant="secondary">já enviada</Badge>}
                  </label>
                );
              })}
            </div>
            <Button className="w-full" onClick={send} disabled={busy === 'send' || !config.accountant_whatsapp}>
              {busy === 'send' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
              Enviar {sendSelection.size} folha(s)
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Regras */}
      <Dialog open={configOpen} onOpenChange={setConfigOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Regras de hora extra e contadora</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Horas por semana</Label>
                <Input type="number" min={1} max={70} value={cfgForm.weekly_hours}
                  onChange={(ev) => setCfgForm({ ...cfgForm, weekly_hours: Number(ev.target.value) })} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Dias por semana</Label>
                <Input type="number" min={1} max={7} value={cfgForm.work_days}
                  onChange={(ev) => setCfgForm({ ...cfgForm, work_days: Number(ev.target.value) })} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Tolerância (min)</Label>
                <Input type="number" min={0} max={59} value={cfgForm.tolerance_minutes}
                  onChange={(ev) => setCfgForm({ ...cfgForm, tolerance_minutes: Number(ev.target.value) })} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Jornada diária: <strong>{formatMinutes(dailyJourney(Number(cfgForm.weekly_hours) || 0, Number(cfgForm.work_days) || 1))}</strong>.
              Tolerância {cfgForm.tolerance_minutes} min: saiu {60 - (Number(cfgForm.tolerance_minutes) || 0)} min ou mais dentro da hora, conta a hora inteira.
            </p>

            <div className="grid grid-cols-2 gap-3 border-t border-border/60 pt-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Nome da contadora</Label>
                <Input value={cfgForm.accountant_name} onChange={(ev) => setCfgForm({ ...cfgForm, accountant_name: ev.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">WhatsApp da contadora</Label>
                <Input value={cfgForm.accountant_whatsapp} placeholder="5521999999999"
                  onChange={(ev) => setCfgForm({ ...cfgForm, accountant_whatsapp: ev.target.value })} />
              </div>
            </div>

            <div className="space-y-2 border-t border-border/60 pt-3">
              <p className="text-sm font-medium">Por funcionário</p>
              <p className="text-xs text-muted-foreground">
                <strong>Horário-base</strong>: até ele conta minuto a minuto; depois, só hora cheia. Use quando a escala de verão vai além
                do horário normal (ex.: escala até 20h, base 18h). Vazio = fim da escala.
              </p>
              {team.map((e) => {
                const s = empSettings[e.id] || { base: '', send: true };
                return (
                  <div key={e.id} className="flex items-center gap-2 rounded-lg border border-border/60 p-2.5">
                    <span className="text-sm flex-1 truncate">{e.profile?.name}</span>
                    <Input type="time" value={s.base} className="w-28 h-8"
                      onChange={(ev) => setEmpSettings({ ...empSettings, [e.id]: { ...s, base: ev.target.value } })} />
                    <label className="flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer">
                      <Checkbox checked={s.send}
                        onCheckedChange={(v) => setEmpSettings({ ...empSettings, [e.id]: { ...s, send: !!v } })} />
                      contadora
                    </label>
                  </div>
                );
              })}
              <p className="text-xs text-muted-foreground">Desmarque "contadora" para quem é contrato (não CLT).</p>
            </div>

            <Button className="w-full" onClick={saveConfig} disabled={busy === 'config'}>
              {busy === 'config' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Salvar regras
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </MainLayout>
  );
}
