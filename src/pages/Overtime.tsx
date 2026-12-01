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
}
const DEFAULT_CONFIG: Config = { weekly_hours: 42, work_days: 5, tolerance_minutes: 15, accountant_name: '', accountant_whatsapp: '' };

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
}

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
  const [sendOpen, setSendOpen] = useState(false);
  const [sendSelection, setSendSelection] = useState<Set<string>>(new Set());

  const team = useMemo(() => employees.filter((e) => e.is_active), [employees]);
  const journey = dailyJourney(Number(config.weekly_hours), Number(config.work_days));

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
      const cfg: Config = cfgRow ? { ...DEFAULT_CONFIG, ...(cfgRow as any), accountant_name: (cfgRow as any).accountant_name || '', accountant_whatsapp: (cfgRow as any).accountant_whatsapp || '' } : DEFAULT_CONFIG;
      setConfig(cfg);
      const J = dailyJourney(Number(cfg.weekly_hours), Number(cfg.work_days));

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
          const result = computeDay(schedule, punches, {
            dailyJourneyMinutes: J,
            toleranceMinutes: Number(cfg.tolerance_minutes),
            baseEnd: (e as any).overtime_base_end ? String((e as any).overtime_base_end).slice(0, 5) : null,
          });
          const review = reviewMap.get(`${e.id}|${date}`);
          const stale = !!review && (review.computed_contract !== result.contractMinutes
            || review.computed_extra !== result.extraMinutes || review.computed_leftover !== result.leftoverMinutes);
          rows.push({ date, schedule, punches, result, review, stale, holiday: holidayByDate.get(date) });
        }
        out[e.id] = rows;
      }
      setRowsByEmployee(out);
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

  // ------------------------------------------------------------- folha
  const approvedTotal = (rows: DayRow[]) =>
    rows.reduce((s, r) => s + (r.review?.status === 'approved' && !r.stale ? r.review.approved_minutes : 0), 0);

  const closeMonth = async (e: EmployeeWithProfile) => {
    const rows = rowsByEmployee[e.id] || [];
    if (rows.some(isPending)) { toast.error('Ainda há dias pendentes. Aprove ou recuse todos antes de fechar.'); return; }
    setBusy(`close|${e.id}`);
    try {
      const total = approvedTotal(rows);
      const blob = buildTimesheetPdf({
        companyName: companyInfo.name,
        companyCnpj: companyInfo.cnpj,
        employeeName: e.profile?.name || 'Funcionário',
        cpf: (e as any).cpf, pis: (e as any).pis, position: (e as any).position,
        month,
        journeyLabel: `${config.weekly_hours}h semanais (${formatMinutes(journey)} por dia)`,
        days: rows.map((r) => ({
          date: r.date,
          entry: r.punches.entry, lunchOut: r.punches.lunchOut, lunchIn: r.punches.lunchIn, exit: r.punches.exit,
          // Horas normais = trabalhado até a jornada do dia; o que passou disso
          // só entra se aprovado (coluna de horas extras).
          normalMinutes: Math.min(r.result.workedMinutes, journey),
          approvedOvertimeMinutes: r.review?.status === 'approved' && !r.stale ? r.review.approved_minutes : 0,
          holiday: r.holiday,
          note: r.result.status === 'incomplete' ? 'Batida incompleta' : r.result.status === 'no_schedule' ? 'Dia sem escala' : undefined,
        })),
      });
      const firstName = (e.profile?.name || 'funcionario').split(' ')[0].toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
      const path = `${companyId}/${month}/${firstName}-${e.id.slice(0, 8)}-${randomToken().slice(0, 8)}.pdf`;
      const { error: upErr } = await supabase.storage.from('timesheets').upload(path, blob, { contentType: 'application/pdf' });
      if (upErr) throw upErr;
      const { error } = await supabase.from('timesheet_closings' as any).upsert({
        employee_id: e.id,
        month: `${month}-01`,
        approved_overtime_minutes: total,
        worked_minutes: rows.reduce((s, r) => s + Math.min(r.result.workedMinutes, journey), 0),
        pdf_path: path,
        file_token: randomToken(), // link novo; o antigo deixa de valer
        closed_at: new Date().toISOString(),
        sent_at: null,
      } as any, { onConflict: 'employee_id,month' });
      if (error) throw error;
      toast.success(`Folha de ${e.profile?.name?.split(' ')[0]} fechada: ${formatMinutes(total)} de hora extra aprovada.`);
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
            <p>
              Jornada: <strong>{config.weekly_hours}h ÷ {config.work_days} dias = {formatMinutes(journey)} por dia</strong>.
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
                          {leftover > 0 && <Badge variant="secondary">guardado {formatMinutes(leftover)}</Badge>}
                          {closing && <Badge variant="info">{closing.sent_at ? 'folha enviada' : 'folha fechada'}</Badge>}
                        </div>
                      </button>

                      {isOpen && (
                        <div className="border-t border-border/60 p-4 space-y-3">
                          <Button size="sm" variant="outline" onClick={() => { setHolidayFor(`${month}-01`); setHolidayName(''); }}>
                            🎌 Marcar um dia como feriado
                          </Button>
                          {decisionRows.length === 0 ? (
                            <p className="text-sm text-muted-foreground">Nenhuma hora extra neste mês.</p>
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
                            <Button size="sm" className="ml-auto" disabled={pending.length > 0 || busy === `close|${e.id}`} onClick={() => closeMonth(e)}>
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
