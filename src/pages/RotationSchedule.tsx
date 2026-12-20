import { useState, useEffect, useMemo, useCallback } from 'react';
import { MainLayout } from '@/components/layout/MainLayout';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { useEmployees } from '@/hooks/useEmployees';
import { useLocations } from '@/hooks/useLocations';
import { getCompanyScope, NO_COMPANY_ID } from '@/lib/companyScope';
import {
  solveRotation, validateRotation, weeksOfMonth, weekdayOf, WEEKDAY_SHORT, SOFT,
  type Assignment, type GuardianInput, type FloaterInput, type PlanWeek,
} from '@/lib/rotationSolver';
import { toast } from 'sonner';
import {
  CalendarRange, Shuffle, Loader2, Send, Save, AlertTriangle, CheckCircle2, Users, UserCheck,
} from 'lucide-react';

const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
// Ordem de exibição: segunda a domingo
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const todayIso = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
/** Segunda-feira de hoje em diante (hoje, se hoje for segunda). */
const nextMondayIso = () => {
  const t = new Date(`${todayIso()}T12:00:00Z`);
  const add = (8 - t.getUTCDay()) % 7;
  return new Date(t.getTime() + add * 86400000).toISOString().slice(0, 10);
};
/** A tela abre no mês da próxima semana (as semanas começam na segunda). */
const nextMonth = () => nextMondayIso().slice(0, 7);
const WEEKDAY_FULL = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

interface GuardianCfg { employee_id: string; selected: boolean; off_weekdays: number[] }
interface FloaterCfg { employee_id: string; selected: boolean; days_per_week: number; off_weekdays: number[]; double_shift?: boolean }
/** Empresa parceira entra na escala como um "folguista" com várias pessoas. */
interface PartnerCfg { partner_id: string; selected: boolean; days_per_week: number; per_day: number; off_weekdays: number[] }
interface PartnerInfo { id: string; name: string; staff: { id: string; name: string }[] }

type PlanStatus = 'draft' | 'partner_review' | 'partner_confirmed' | 'published';
interface Plan {
  id: string;
  status: PlanStatus;
  published_at: string | null;
  partner_sent_at?: string | null;
  partner_confirmed_at?: string | null;
  partner_note?: string | null;
  partner_changes?: { date: string; location: string; from: string; to: string }[];
}

const PARTNER_PREFIX = 'partner:';
const isPartnerSlot = (floaterId: string) => floaterId.startsWith(PARTNER_PREFIX);
const partnerIdOf = (floaterId: string) => floaterId.slice(PARTNER_PREFIX.length);
const slotKey = (guardianId: string, date: string) => `${guardianId}|${date}`;

function WeekdayChips({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {WEEK_ORDER.map((wd) => {
        const on = value.includes(wd);
        return (
          <button
            key={wd}
            type="button"
            onClick={() => onChange(on ? value.filter((x) => x !== wd) : [...value, wd])}
            className={`h-7 min-w-9 px-1.5 rounded-md text-xs border transition-colors ${
              on ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:border-primary'
            }`}
            aria-pressed={on}
          >
            {WEEKDAY_SHORT[wd]}
          </button>
        );
      })}
    </div>
  );
}

function Step({ n, title, children, right }: { n: number; title: string; children?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground text-sm font-bold">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold leading-tight">{title}</p>
        {children && <p className="text-xs text-muted-foreground">{children}</p>}
      </div>
      {right}
    </div>
  );
}

export default function RotationSchedule() {
  const { employees, loading: employeesLoading } = useEmployees();
  const { locations } = useLocations();

  const [month, setMonth] = useState(nextMonth());
  const [companyId, setCompanyId] = useState<string | null>(null);

  const [guardians, setGuardians] = useState<GuardianCfg[]>([]);
  const [floaters, setFloaters] = useState<FloaterCfg[]>([]);
  const [partners, setPartners] = useState<PartnerInfo[]>([]);
  const [partnerCfgs, setPartnerCfgs] = useState<PartnerCfg[]>([]);
  /** Folguista da parceira escolhido para cada cobertura (guardião|data → funcionário). */
  const [partnerPick, setPartnerPick] = useState<Record<string, string | null>>({});
  const [blockedByEmployee, setBlockedByEmployee] = useState<Record<string, string[]>>({});
  const [previousWeekday, setPreviousWeekday] = useState<Record<string, number>>({});

  const [plan, setPlan] = useState<Plan | null>(null);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [loadingMonth, setLoadingMonth] = useState(true);
  const [saving, setSaving] = useState(false);

  const [editing, setEditing] = useState<{ guardianId: string; week: PlanWeek } | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editFloater, setEditFloater] = useState('');
  const [editPick, setEditPick] = useState<string>('');
  // Gerar por período: a partir de qual semana e por quantas semanas
  const [genStart, setGenStart] = useState('');
  const [genSpan, setGenSpan] = useState<'1' | '2' | '3' | 'all'>('all');
  const [view, setView] = useState<'data' | 'guardiao'>('data');
  const [configOpen, setConfigOpen] = useState(true);
  // Rodízio de domingos
  const [sundaySlots, setSundaySlots] = useState(1);
  const [sundayHist, setSundayHist] = useState<Record<string, { last: string[]; prev: string[]; other: string[] }>>({});
  const [swapsSuspended, setSwapsSuspended] = useState(false);
  const [swapRequests, setSwapRequests] = useState<{ id: string; created_at: string; status: string; requester: string; requester_date: string; desired_date: string | null; acceptor: string | null; acceptor_date: string | null }[]>([]);
  const [showAllFloaters, setShowAllFloaters] = useState(false);

  const weeks = useMemo(() => weeksOfMonth(month), [month]);
  // Semana inicial padrão: a próxima segunda, se cair neste mês; senão a primeira.
  useEffect(() => {
    const nm = nextMondayIso();
    const w = weeks.find((x) => x.dates[0] === nm) || weeks.find((x) => x.dates[0] > nm) || weeks[0];
    setGenStart(w?.dates[0] ?? '');
  }, [weeks]);
  const genWeeks = useMemo(() => {
    const i = weeks.findIndex((w) => w.dates[0] === genStart);
    if (i < 0) return weeks;
    return genSpan === 'all' ? weeks.slice(i) : weeks.slice(i, i + Number(genSpan));
  }, [weeks, genStart, genSpan]);
  const nameOf = useCallback(
    (id: string) => (isPartnerSlot(id)
      ? partners.find((p) => p.id === partnerIdOf(id))?.name || 'Empresa parceira'
      : employees.find((e) => e.id === id)?.profile?.name || 'Funcionário'),
    [employees, partners],
  );
  const primaryLocationOf = useCallback((id: string) => {
    const e = employees.find((x) => x.id === id);
    const loc = e?.locations?.find((l) => l.is_primary) || e?.locations?.[0];
    return loc?.location_id ?? null;
  }, [employees]);
  const locationName = (id: string | null) => locations.find((l) => l.id === id)?.name || 'sem local';

  // ------------------------------------------------------------------ carga
  const loadMonth = useCallback(async () => {
    if (employeesLoading) return;
    setLoadingMonth(true);
    try {
      const scope = await getCompanyScope();
      const cid = scope.companyId === NO_COMPANY_ID ? null : scope.companyId;
      setCompanyId(cid);
      if (!cid) return;

      const active = employees.filter((e) => e.is_active);
      const ids = active.map((e) => e.id);

      // Folga fixa de cada um, lida da Escala Fixa (dias com works = false)
      const { data: fixed } = ids.length
        ? await supabase.from('fixed_schedules').select('employee_id, day_of_week, works').in('employee_id', ids)
        : { data: [] as any[] };
      const fixedOff = (id: string) =>
        [...new Set((fixed || []).filter((f: any) => f.employee_id === id && f.works === false).map((f: any) => f.day_of_week))];

      // Escala já salva para o mês?
      const { data: existing } = await supabase
        .from('rotation_plans' as any).select('*').eq('company_id', cid).eq('month', `${month}-01`).maybeSingle();
      const cfg = ((existing as any)?.config || {}) as { guardians?: any[]; floaters?: any[]; partners?: any[] };

      // Empresas parceiras e os folguistas de cada uma
      const { data: partnerRows } = await supabase.from('partner_companies' as any)
        .select('id, name').eq('company_id', cid).eq('is_active', true).order('name');
      const partnerList: PartnerInfo[] = (partnerRows || []).map((p: any) => ({
        id: p.id, name: p.name,
        staff: active.filter((e) => (e as any).partner_id === p.id)
          .map((e) => ({ id: e.id, name: e.profile?.name || 'Folguista' })),
      }));
      setPartners(partnerList);
      setPartnerCfgs(partnerList.map((p) => {
        const saved = cfg.partners?.find((x: any) => x.partner_id === p.id);
        return {
          partner_id: p.id,
          selected: existing ? !!saved : false,
          days_per_week: saved?.days_per_week ?? 7,
          per_day: saved?.per_day ?? Math.max(1, p.staff.length),
          off_weekdays: saved?.off_weekdays ?? [],
        };
      }));

      setGuardians(active.filter((e) => e.type !== 'substitute' && !(e as any).partner_id).map((e) => {
        const saved = cfg.guardians?.find((g) => g.employee_id === e.id);
        return {
          employee_id: e.id,
          selected: existing ? !!saved : true,
          off_weekdays: saved?.off_weekdays ?? (fixedOff(e.id).length ? fixedOff(e.id) : [1]),
        };
      }));
      setFloaters(active.filter((e) => !(e as any).partner_id).map((e) => {
        const saved = cfg.floaters?.find((f) => f.employee_id === e.id);
        return {
          employee_id: e.id,
          selected: existing ? !!saved : false,
          days_per_week: saved?.days_per_week ?? 5,
          off_weekdays: saved?.off_weekdays ?? [1],
          double_shift: !!saved?.double_shift,
        };
      }).sort((a, b) => Number(employees.find((x) => x.id === b.employee_id)?.type === 'substitute')
        - Number(employees.find((x) => x.id === a.employee_id)?.type === 'substitute')));

      // Folgas já registradas no período (fora desta escala) bloqueiam o dia
      const first = weeks[0]?.dates[0];
      const last = weeks[weeks.length - 1]?.dates[6];
      if (first && last) {
        const { data: offs } = await supabase.from('day_offs' as any)
          .select('employee_id, substitute_id, date, rotation_plan_id')
          .gte('date', first).lte('date', last);
        const blocked: Record<string, string[]> = {};
        (offs || []).filter((o: any) => o.rotation_plan_id !== (existing as any)?.id).forEach((o: any) => {
          (blocked[o.employee_id] ||= []).push(o.date);
          // Folguista já cobrindo outra folga nesse dia também não está livre
          if (o.substitute_id) (blocked[o.substitute_id] ||= []).push(o.date);
        });
        setBlockedByEmployee(blocked);
      }

      // Dia da última folga extra do mês anterior (para não repetir na virada)
      const [y, m] = month.split('-').map(Number);
      const prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
      const { data: prevPlan } = await supabase.from('rotation_plans' as any)
        .select('id').eq('company_id', cid).eq('month', `${prev}-01`).maybeSingle();
      const prevMap: Record<string, number> = {};
      if (prevPlan) {
        const { data: prevOffs } = await supabase.from('day_offs' as any)
          .select('employee_id, date').eq('rotation_plan_id', (prevPlan as any).id).order('date');
        (prevOffs || []).forEach((o: any) => { prevMap[o.employee_id] = weekdayOf(o.date); });
      }
      setPreviousWeekday(prevMap);

      // Domingos de folga extra: mês passado, o anterior e outras escalas deste mês.
      {
        const [yy, mm] = month.split('-').map(Number);
        const m1 = new Date(Date.UTC(yy, mm - 2, 1)).toISOString().slice(0, 7);
        const m2 = new Date(Date.UTC(yy, mm - 3, 1)).toISOString().slice(0, 7);
        const lastDate = weeks[weeks.length - 1]?.dates[6] ?? `${month}-28`;
        const { data: sun } = ids.length
          ? await supabase.from('day_offs' as any).select('employee_id, date, rotation_plan_id')
            .in('employee_id', ids).gte('date', `${m2}-01`).lte('date', lastDate)
          : { data: [] as any[] };
        const hist: Record<string, { last: string[]; prev: string[]; other: string[] }> = {};
        (sun || []).filter((o: any) => new Date(`${o.date}T12:00:00Z`).getUTCDay() === 0).forEach((o: any) => {
          const h = (hist[o.employee_id] ||= { last: [], prev: [], other: [] });
          if (o.date.startsWith(m1)) h.last.push(o.date);
          else if (o.date.startsWith(m2)) h.prev.push(o.date);
          else if (o.date.startsWith(month) && o.rotation_plan_id !== (existing as any)?.id) h.other.push(o.date);
        });
        setSundayHist(hist);
        setSundaySlots(Number((cfg as any).sunday_slots ?? 1));
      }

      if (existing) {
        const ex = existing as any;
        setPlan({
          id: ex.id, status: ex.status, published_at: ex.published_at,
          partner_sent_at: ex.partner_sent_at, partner_confirmed_at: ex.partner_confirmed_at,
          partner_note: ex.partner_note, partner_changes: ex.partner_changes || [],
        });
        setWarnings(ex.warnings || []);
        const { data: planOffs } = await supabase.from('day_offs' as any)
          .select('employee_id, substitute_id, partner_id, date').eq('rotation_plan_id', ex.id).order('date');
        const picks: Record<string, string | null> = {};
        setAssignments((planOffs || []).map((o: any) => {
          if (o.partner_id) picks[slotKey(o.employee_id, o.date)] = o.substitute_id ?? null;
          return {
            guardianId: o.employee_id,
            floaterId: o.partner_id ? `${PARTNER_PREFIX}${o.partner_id}` : o.substitute_id,
            date: o.date,
          };
        }));
        setPartnerPick(picks);
      } else {
        setPlan(null);
        setAssignments([]);
        setWarnings([]);
        setPartnerPick({});
      }
      setDirty(false);
      setConfigOpen(!existing);

      // Troca de folga entre guardiões: liberada? e quem pediu
      const { data: comp } = await supabase.from('companies').select('rotation_swaps_suspended').eq('id', cid).maybeSingle();
      setSwapsSuspended(!!(comp as any)?.rotation_swaps_suspended);
      if (existing) {
        const { data: sw } = await supabase.from('rotation_swaps' as any)
          .select('id, created_at, status, requester_id, requester_date, desired_date, acceptor_id, acceptor_date')
          .eq('plan_id', (existing as any).id).order('created_at', { ascending: false });
        const nm = (id: string | null) => (id ? employees.find((e) => e.id === id)?.profile?.name || 'Funcionário' : null);
        setSwapRequests((sw || []).map((r: any) => ({
          id: r.id, created_at: r.created_at, status: r.status, requester: nm(r.requester_id) || 'Funcionário',
          requester_date: r.requester_date, desired_date: r.desired_date, acceptor: nm(r.acceptor_id), acceptor_date: r.acceptor_date,
        })));
      } else {
        setSwapRequests([]);
      }
    } catch (e) {
      console.error('Erro ao carregar a escala:', e);
      toast.error('Erro ao carregar a escala do mês.');
    } finally {
      setLoadingMonth(false);
    }
  }, [employees, employeesLoading, month, weeks]);

  useEffect(() => { loadMonth(); }, [loadMonth]);

  // ------------------------------------------------------------ entradas
  const guardianInputs: GuardianInput[] = useMemo(() => guardians.filter((g) => g.selected).map((g) => ({
    id: g.employee_id,
    name: nameOf(g.employee_id),
    locationId: primaryLocationOf(g.employee_id),
    offWeekdays: g.off_weekdays,
    blockedDates: blockedByEmployee[g.employee_id] ?? [],
    sundaysUsed: sundayHist[g.employee_id]?.other ?? [],
    // 0 = não folgou domingo no mês passado (prioridade no rodízio)
    sundayPriority: (sundayHist[g.employee_id]?.last.length ?? 0) > 0
      ? 2 * (sundayHist[g.employee_id]?.last.length ?? 0) + (sundayHist[g.employee_id]?.prev.length ?? 0)
      : 0,
  })), [guardians, nameOf, primaryLocationOf, blockedByEmployee, sundayHist]);

  const floaterInputs: FloaterInput[] = useMemo(() => [
    ...floaters.filter((f) => f.selected).map((f) => ({
      id: f.employee_id,
      name: nameOf(f.employee_id),
      daysPerWeek: f.days_per_week,
      offWeekdays: f.off_weekdays,
      blockedDates: blockedByEmployee[f.employee_id] ?? [],
      perDay: f.double_shift ? 2 : 1,
    })),
    ...partnerCfgs.filter((p) => p.selected).map((p) => ({
      id: `${PARTNER_PREFIX}${p.partner_id}`,
      name: partners.find((x) => x.id === p.partner_id)?.name || 'Empresa parceira',
      daysPerWeek: p.days_per_week,
      offWeekdays: p.off_weekdays,
      perDay: Math.max(1, p.per_day),
      company: true,
    })),
  ], [floaters, partnerCfgs, partners, nameOf, blockedByEmployee]);

  /** Nome mostrado na cobertura: "Empresa X · João" quando a parceira já escolheu. */
  const coverLabel = (a: Assignment) => {
    if (!isPartnerSlot(a.floaterId)) return nameOf(a.floaterId);
    const pick = partnerPick[slotKey(a.guardianId, a.date)];
    return `${nameOf(a.floaterId)} · ${pick ? nameOf(pick).split(' ')[0] : 'a definir'}`;
  };
  const hasPartnerSlots = assignments.some((a) => isPartnerSlot(a.floaterId));

  const allProblems = useMemo(
    () => validateRotation(weeks, assignments, guardianInputs, floaterInputs, { sundaySlots }),
    [weeks, assignments, guardianInputs, floaterInputs, sundaySlots],
  );
  // Só os problemas de verdade travam o salvar; "Atenção:" é só um aviso.
  const problems = useMemo(() => allProblems.filter((p) => !p.startsWith(SOFT)), [allProblems]);
  const softProblems = useMemo(() => allProblems.filter((p) => p.startsWith(SOFT)), [allProblems]);

  const overlap = guardians.filter((g) => g.selected && floaters.find((f) => f.selected && f.employee_id === g.employee_id));

  // ------------------------------------------------------------ ações
  const handleGenerate = () => {
    const target = new Set(genWeeks.flatMap((w) => w.dates));
    const replacing = assignments.filter((a) => target.has(a.date)).length;
    if (plan?.status === 'published' && replacing &&
        !window.confirm('Gerar de novo troca as folgas já publicadas desse período, inclusive trocas que os guardiões fizeram entre si. Continuar?')) {
      return;
    }
    if (overlap.length) {
      toast.error(`${nameOf(overlap[0].employee_id)} está marcado como guardião e folguista ao mesmo tempo.`);
      return;
    }
    // Domingos que já ficam (semanas fora do período) contam no "1 por mês".
    const keptSundays = (id: string) => assignments
      .filter((a) => a.guardianId === id && !target.has(a.date) && weekdayOf(a.date) === 0 && a.date.startsWith(month))
      .map((a) => a.date);
    const inputs = guardianInputs.map((gi) => ({ ...gi, sundaysUsed: [...(gi.sundaysUsed ?? []), ...keptSundays(gi.id)] }));
    const r = solveRotation(month, inputs, floaterInputs, { previousWeekday, sundaySlots });
    // Só o período escolhido é trocado; o resto do mês fica como estava.
    const kept = assignments.filter((a) => !target.has(a.date));
    const fresh = r.assignments.filter((a) => target.has(a.date));
    setAssignments([...kept, ...fresh].sort((a, b) => a.date.localeCompare(b.date)));
    setPartnerPick((pp) => Object.fromEntries(Object.entries(pp).filter(([k]) => !target.has(k.split('|')[1]))));
    const whole = genWeeks.length === weeks.length;
    setWarnings(whole ? r.warnings : r.warnings.filter((w) => !/sábado|domingo|fim de semana/i.test(w)));
    setDirty(true);
    toast.success(`Folgas geradas para ${genWeeks.length} semana(s): ${dm(genWeeks[0].dates[0])} a ${dm(genWeeks[genWeeks.length - 1].dates[6])}. Confira e salve.`);
  };

  const openEdit = (guardianId: string, week: PlanWeek) => {
    const current = assignments.find((a) => a.guardianId === guardianId && week.dates.includes(a.date));
    setEditing({ guardianId, week });
    setEditDate(current?.date ?? '');
    setEditFloater(current?.floaterId ?? floaterInputs[0]?.id ?? '');
    setEditPick(current ? (partnerPick[slotKey(guardianId, current.date)] ?? '') : '');
  };

  /** Troca as folgas de dois guardiões na mesma semana (o folguista segue o dia). */
  const swapWith = (otherId: string) => {
    if (!editing) return;
    const inWeek = (a: Assignment) => editing.week.dates.includes(a.date);
    const mine = assignments.find((a) => a.guardianId === editing.guardianId && inWeek(a));
    const theirs = assignments.find((a) => a.guardianId === otherId && inWeek(a));
    if (!mine || !theirs) return;
    const rest = assignments.filter((a) => a !== mine && a !== theirs);
    setAssignments([
      ...rest,
      { guardianId: editing.guardianId, date: theirs.date, floaterId: theirs.floaterId },
      { guardianId: otherId, date: mine.date, floaterId: mine.floaterId },
    ].sort((a, b) => a.date.localeCompare(b.date)));
    // O folguista escolhido pela parceira acompanha o dia
    setPartnerPick((pp) => {
      const n = { ...pp };
      const a = pp[slotKey(otherId, theirs.date)] ?? null;
      const b = pp[slotKey(editing.guardianId, mine.date)] ?? null;
      delete n[slotKey(otherId, theirs.date)]; delete n[slotKey(editing.guardianId, mine.date)];
      if (a) n[slotKey(editing.guardianId, theirs.date)] = a;
      if (b) n[slotKey(otherId, mine.date)] = b;
      return n;
    });
    setDirty(true);
    setEditing(null);
  };

  const applyEdit = () => {
    if (!editing) return;
    const rest = assignments.filter((a) => !(a.guardianId === editing.guardianId && editing.week.dates.includes(a.date)));
    const next = editDate && editFloater
      ? [...rest, { guardianId: editing.guardianId, floaterId: editFloater, date: editDate }]
      : rest;
    setAssignments(next.sort((a, b) => a.date.localeCompare(b.date)));
    setPartnerPick((pp) => {
      const n = { ...pp };
      editing.week.dates.forEach((d) => delete n[slotKey(editing.guardianId, d)]);
      if (editDate && isPartnerSlot(editFloater) && editPick) n[slotKey(editing.guardianId, editDate)] = editPick;
      return n;
    });
    setDirty(true);
    setEditing(null);
  };

  /** send: false = rascunho · true = publicar · 'partner' = enviar para a parceira analisar */
  const save = async (send: boolean | 'partner') => {
    if (!companyId) { toast.error('Empresa não encontrada.'); return; }
    if (problems.length) { toast.error('Corrija os problemas da escala antes de salvar.'); return; }
    setSaving(true);
    try {
      const config = {
        guardians: guardians.filter((g) => g.selected).map(({ employee_id, off_weekdays }) => ({ employee_id, off_weekdays })),
        floaters: floaters.filter((f) => f.selected)
          .map(({ employee_id, days_per_week, off_weekdays, double_shift }) => ({ employee_id, days_per_week, off_weekdays, double_shift: !!double_shift })),
        sunday_slots: sundaySlots,
        partners: partnerCfgs.filter((p) => p.selected)
          .map(({ partner_id, days_per_week, per_day, off_weekdays }) => ({ partner_id, days_per_week, per_day, off_weekdays })),
      };

      let planId = plan?.id;
      if (planId) {
        const { error } = await supabase.from('rotation_plans' as any)
          .update({ config, warnings } as any).eq('id', planId);
        if (error) throw error;
      } else {
        const { data, error } = await supabase.from('rotation_plans' as any)
          .insert({ company_id: companyId, month: `${month}-01`, config, warnings } as any)
          .select('id, status, published_at').single();
        if (error) throw error;
        planId = (data as any).id;
      }

      // Substitui as folgas da escala pelas atuais
      const { error: delErr } = await supabase.from('day_offs' as any).delete().eq('rotation_plan_id', planId);
      if (delErr) throw delErr;
      if (assignments.length) {
        const rows = assignments.map((a) => ({
          company_id: companyId,
          employee_id: a.guardianId,
          substitute_id: isPartnerSlot(a.floaterId) ? (partnerPick[slotKey(a.guardianId, a.date)] || null) : a.floaterId,
          partner_id: isPartnerSlot(a.floaterId) ? partnerIdOf(a.floaterId) : null,
          date: a.date,
          kind: 'extra',
          notes: 'Escala 5x2',
          rotation_plan_id: planId,
          cover_location_id: primaryLocationOf(a.guardianId),
        }));
        const { error } = await supabase.from('day_offs' as any).insert(rows as any);
        if (error) throw error;
      }

      if (send === 'partner') {
        const { data, error } = await supabase.functions.invoke('rotation-notify', { body: { planId, mode: 'partner_review' } });
        if (error) {
          let info: any = {};
          try { info = await (error as any).context?.json?.(); } catch { /* ignore */ }
          throw new Error(info?.error || error.message);
        }
        const r = data as any;
        const noWa = [...(r.noPhone || []), ...(r.failed || [])];
        toast.success('Escala enviada: já está no painel da parceira (aba Minha Empresa / link). Os funcionários ainda não foram avisados.', { duration: 8000 });
        if (noWa.length) {
          toast.warning(`O aviso por WhatsApp não saiu para ${noWa.join(', ')}. Avise por fora. ` +
            'Motivo comum: o modelo de mensagem ainda não foi criado/aprovado na Meta (Painel Master → Criar templates na Meta) ou falta o WhatsApp no cadastro.', { duration: 15000 });
        }
      } else if (send) {
        const wasPublished = plan?.status === 'published';
        const { data, error } = await supabase.functions.invoke('rotation-notify', {
          body: { planId, mode: wasPublished ? 'changed' : 'all' },
        });
        if (error) {
          let info: any = {};
          try { info = await (error as any).context?.json?.(); } catch { /* ignore */ }
          throw new Error(info?.error || error.message);
        }
        const r = data as any;
        const parts = [`${r.sent} mensagem(ns) enviada(s)`];
        if (wasPublished) parts.push(`${r.skipped} sem mudança (não reenviado)`);
        if (r.noPhone?.length) parts.push(`sem WhatsApp: ${r.noPhone.join(', ')}`);
        if (r.failed?.length) parts.push(`falhou: ${r.failed.join(', ')}`);
        toast.success(`Escala publicada. ${parts.join(' · ')}.`, { duration: 8000 });
      } else {
        toast.success('Escala salva como rascunho. Ninguém foi avisado ainda.');
      }
      await loadMonth();
    } catch (e: any) {
      toast.error(`Erro ao salvar: ${e?.message || 'desconhecido'}`);
    } finally {
      setSaving(false);
    }
  };

  /** Apaga a escala do mês inteira (até aprovada), sem avisar ninguém. */
  const deletePlan = async () => {
    if (!plan) return;
    const label = `${MONTH_NAMES[Number(month.slice(5)) - 1]} de ${month.slice(0, 4)}`;
    if (!window.confirm(`Apagar a escala de ${label}?\n\nTodas as folgas extras dela somem do app de todos (guardiões, folguistas e parceira). Ninguém recebe mensagem. Depois você pode gerar de novo.`)) return;
    if (window.prompt('Para confirmar, digite APAGAR') !== 'APAGAR') { toast.info('Nada foi apagado.'); return; }
    setSaving(true);
    try {
      const { error } = await supabase.from('rotation_plans' as any).delete().eq('id', plan.id);
      if (error) throw error;
      toast.success(`Escala de ${label} apagada. Pode gerar de novo.`);
      await loadMonth();
    } catch (e: any) {
      toast.error(`Erro ao apagar: ${e?.message || 'desconhecido'}`);
    } finally {
      setSaving(false);
    }
  };

  const toggleSwaps = async (suspend: boolean) => {
    if (!companyId) return;
    const { error } = await supabase.from('companies').update({ rotation_swaps_suspended: suspend } as any).eq('id', companyId);
    if (error) { toast.error(`Erro: ${error.message}`); return; }
    setSwapsSuspended(suspend);
    toast.success(suspend ? 'Troca de folga suspensa. No app aparece "suspensa por enquanto".' : 'Troca de folga liberada para os guardiões.');
  };

  // ------------------------------------------------------------ tela
  const monthOptions = useMemo(() => {
    const out: string[] = [];
    const d = new Date();
    for (let i = -1; i <= 3; i++) {
      const n = new Date(d.getFullYear(), d.getMonth() + i, 1);
      out.push(`${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`);
    }
    return out;
  }, []);
  const monthLabel = (m: string) => `${MONTH_NAMES[Number(m.slice(5)) - 1]} de ${m.slice(0, 4)}`;

  const capacity = floaterInputs.reduce((s, f) => s + f.daysPerWeek * Math.max(1, f.perDay ?? 1), 0);
  const isPublished = plan?.status === 'published';

  const editOptionsDates = editing
    ? editing.week.dates.filter((d) => {
      const g = guardianInputs.find((x) => x.id === editing.guardianId);
      return g && !g.offWeekdays.includes(weekdayOf(d)) && !(g.blockedDates ?? []).includes(d);
    })
    : [];

  return (
    <MainLayout>
      <div className="max-w-6xl mx-auto space-y-5 animate-fade-in pb-6">
        <PageHeader
          icon={<CalendarRange className="h-6 w-6" />}
          title="Escala 5x2"
          description="Folga extra semanal dos guardiões, coberta por folguistas que rodam pelos condomínios"
          actions={
            <Select value={month} onValueChange={setMonth}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                {monthOptions.map((m) => <SelectItem key={m} value={m} className="capitalize">{monthLabel(m)}</SelectItem>)}
              </SelectContent>
            </Select>
          }
        />
        <MasterCompanyNotice />

        {loadingMonth || employeesLoading ? (
          <div className="space-y-3">{[1, 2].map((i) => <Skeleton key={i} className="h-40 w-full rounded-lg" />)}</div>
        ) : (
          <>
            {plan && plan.status === 'partner_review' && (
              <Card className="border-sky-300 bg-sky-50 dark:bg-sky-950/40">
                <CardContent className="p-4 text-sm flex items-start gap-2">
                  <Loader2 className="h-4 w-4 mt-0.5 text-sky-600" />
                  <div>
                    <p className="font-medium">Aguardando a empresa parceira confirmar.</p>
                    <p className="text-xs text-muted-foreground">
                      Enviada em {plan.partner_sent_at ? new Date(plan.partner_sent_at).toLocaleString('pt-BR') : '—'}.
                      Ela escolhe o folguista de cada dia e confirma; aí chega para você aprovar. Os funcionários ainda não sabem.
                      Se já combinou com ela, pode aprovar direto em "Aprovar e publicar".
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}
            {plan && plan.status === 'partner_confirmed' && (
              <Card className="border-success/40 bg-success/5">
                <CardContent className="p-4 text-sm space-y-1">
                  <p className="font-medium flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-success" />
                    A parceira confirmou{plan.partner_confirmed_at ? ` em ${new Date(plan.partner_confirmed_at).toLocaleString('pt-BR')}` : ''}. Falta você aprovar.</p>
                  {(plan.partner_changes || []).length > 0 ? (
                    <ul className="text-xs space-y-0.5 pl-6">
                      {(plan.partner_changes || []).map((c, i) => (
                        <li key={i} className="bg-amber-100 dark:bg-amber-900/40 rounded px-1.5 py-0.5 w-fit">
                          {WEEKDAY_SHORT[weekdayOf(c.date)]} {dm(c.date)} · {c.location}: {c.from} → <strong>{c.to}</strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-xs text-muted-foreground pl-6">Ela não mudou nada.</p>}
                  {plan.partner_note && <p className="text-xs pl-6">Observação da parceira: <em>{plan.partner_note}</em></p>}
                </CardContent>
              </Card>
            )}
            {plan && (plan.status === 'draft' || plan.status === 'published') && (
              <Card className={isPublished ? 'border-success/40 bg-success/5' : 'border-warning/40 bg-warning/5'}>
                <CardContent className="p-4 text-sm flex items-center gap-2">
                  {isPublished ? <CheckCircle2 className="h-4 w-4 text-success" /> : <AlertTriangle className="h-4 w-4 text-warning" />}
                  {isPublished
                    ? 'Escala publicada. Se você mudar algo e salvar com envio, só quem teve a escala alterada recebe de novo.'
                    : 'Rascunho salvo — ninguém foi avisado ainda.'}
                </CardContent>
              </Card>
            )}

            <Card>
              <CardContent className="p-4 space-y-3">
                <Step n={1} title="Quem participa"
                  right={<Button variant="ghost" size="sm" onClick={() => setConfigOpen(!configOpen)}>{configOpen ? 'Fechar' : 'Ajustar'}</Button>}>
                  {guardianInputs.length} guardião(ões) · cobrem: {floaterInputs.map((f) => f.name.split(' ').slice(0, 3).join(' ')).join(', ') || 'ninguém marcado'}
                </Step>
                {configOpen && (
                  <div className="grid gap-4 lg:grid-cols-2 pt-1">
              {/* Guardiões */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2"><Users className="h-4 w-4 text-primary" /> Guardiões que ganham folga extra</CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                  {guardians.length === 0 && <p className="text-sm text-muted-foreground p-4">Nenhum funcionário fixo ativo.</p>}
                  <div className="divide-y">
                    {guardians.map((g, i) => (
                      <div key={g.employee_id} className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 ${g.selected ? '' : 'opacity-60'}`}>
                        <Checkbox
                          checked={g.selected}
                          onCheckedChange={(v) => {
                            setGuardians(guardians.map((x, j) => (j === i ? { ...x, selected: !!v } : x)));
                            setDirty(true);
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium truncate">{nameOf(g.employee_id)}</p>
                          <p className="text-xs text-muted-foreground truncate">{locationName(primaryLocationOf(g.employee_id))}</p>
                        </div>
                        {g.selected && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-muted-foreground">folga fixa</span>
                            <WeekdayChips
                              value={g.off_weekdays}
                              onChange={(v) => { setGuardians(guardians.map((x, j) => (j === i ? { ...x, off_weekdays: v } : x))); setDirty(true); }}
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>

              {/* Folguistas */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2"><UserCheck className="h-4 w-4 text-primary" /> Quem cobre as folgas</CardTitle>
                  <p className="text-xs text-muted-foreground">Empresa parceira ou folguista seu. Marque quem entra nesta escala.</p>
                </CardHeader>
                <CardContent className="space-y-2">
                  {floaters.map((f, i) => (!showAllFloaters && !f.selected
                    && employees.find((e) => e.id === f.employee_id)?.type !== 'substitute') ? null : (
                    <div key={f.employee_id} className="rounded-lg border border-border/60 p-3 space-y-2">
                      <div className="flex items-center gap-2">
                        <Checkbox
                          checked={f.selected}
                          onCheckedChange={(v) => {
                            setFloaters(floaters.map((x, j) => (j === i ? { ...x, selected: !!v } : x)));
                            setDirty(true);
                          }}
                        />
                        <p className="text-sm font-medium truncate flex-1">{nameOf(f.employee_id)}</p>
                        {employees.find((e) => e.id === f.employee_id)?.type === 'substitute' && (
                          <Badge variant="secondary" className="shrink-0">Folguista</Badge>
                        )}
                      </div>
                      {f.selected && (
                        <div className="pl-6 space-y-2">
                          <div className="flex items-center gap-2">
                            <Label className="text-xs text-muted-foreground">Dias por semana:</Label>
                            <Input
                              type="number" min={1} max={6}
                              value={f.days_per_week}
                              onChange={(e) => {
                                const v = Math.min(6, Math.max(1, parseInt(e.target.value || '1', 10)));
                                setFloaters(floaters.map((x, j) => (j === i ? { ...x, days_per_week: v } : x)));
                                setDirty(true);
                              }}
                              className="w-20 h-8"
                            />
                          </div>
                          <label className="flex items-start gap-2 text-xs">
                            <Checkbox className="mt-0.5" checked={!!f.double_shift}
                              onCheckedChange={(v) => { setFloaters(floaters.map((x, j) => (j === i ? { ...x, double_shift: !!v } : x))); setDirty(true); }} />
                            <span>Deixar o <strong>gerador</strong> juntar 2 folgas no mesmo dia (mesmo condomínio). Desmarcado: o gerador nunca junta — você junta na mão, tocando na folga.</span>
                          </label>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs text-muted-foreground">Folga fixa:</span>
                            <WeekdayChips
                              value={f.off_weekdays}
                              onChange={(v) => { setFloaters(floaters.map((x, j) => (j === i ? { ...x, off_weekdays: v } : x))); setDirty(true); }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                  {partnerCfgs.map((p, i) => {
                    const info = partners.find((x) => x.id === p.partner_id);
                    return (
                      <div key={p.partner_id} className="rounded-lg border border-sky-300/70 bg-sky-50/60 dark:bg-sky-950/30 p-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <Checkbox
                            checked={p.selected}
                            onCheckedChange={(v) => { setPartnerCfgs(partnerCfgs.map((x, j) => (j === i ? { ...x, selected: !!v } : x))); setDirty(true); }}
                          />
                          <p className="text-sm font-medium truncate flex-1">{info?.name}</p>
                          <Badge variant="info" className="shrink-0">Empresa parceira · {info?.staff.length ?? 0}</Badge>
                        </div>
                        {p.selected && (
                          <div className="pl-6 space-y-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Label className="text-xs text-muted-foreground">Dias por semana:</Label>
                              <Input type="number" min={1} max={7} value={p.days_per_week} className="w-20 h-8"
                                onChange={(e) => { const v = Math.min(7, Math.max(1, parseInt(e.target.value || '1', 10)));
                                  setPartnerCfgs(partnerCfgs.map((x, j) => (j === i ? { ...x, days_per_week: v } : x))); setDirty(true); }} />
                              <Label className="text-xs text-muted-foreground">Condomínios por dia:</Label>
                              <Input type="number" min={1} max={20} value={p.per_day} className="w-20 h-8"
                                onChange={(e) => { const v = Math.min(20, Math.max(1, parseInt(e.target.value || '1', 10)));
                                  setPartnerCfgs(partnerCfgs.map((x, j) => (j === i ? { ...x, per_day: v } : x))); setDirty(true); }} />
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs text-muted-foreground">Não trabalha:</span>
                              <WeekdayChips value={p.off_weekdays}
                                onChange={(v) => { setPartnerCfgs(partnerCfgs.map((x, j) => (j === i ? { ...x, off_weekdays: v } : x))); setDirty(true); }} />
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              A escala reserva os dias para a empresa; ela escolhe qual folguista vai em cada um.
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {floaters.some((f) => !f.selected && employees.find((e) => e.id === f.employee_id)?.type !== 'substitute') && (
                    <button type="button" className="text-xs text-primary underline" onClick={() => setShowAllFloaters(!showAllFloaters)}>
                      {showAllFloaters ? 'Esconder os outros funcionários' : 'Usar outro funcionário como folguista'}
                    </button>
                  )}
                  <p className={`text-xs pt-1 ${capacity < guardianInputs.length ? 'text-destructive' : 'text-muted-foreground'}`}>
                    Cobertura por semana: {capacity} dia(s) para {guardianInputs.length} folga(s) extra(s).
                  </p>
                </CardContent>
              </Card>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 space-y-3">
                <Step n={2} title="Gerar folgas">Escolha a semana de início e por quanto tempo. Só esse período é gerado.</Step>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Label className="text-xs text-muted-foreground">Guardiões de folga no mesmo domingo:</Label>
                  <Input type="number" min={0} max={10} value={sundaySlots} className="w-20 h-8"
                    onChange={(e) => { setSundaySlots(Math.min(10, Math.max(0, parseInt(e.target.value || '0', 10)))); setDirty(true); }} />
                  <span className="text-xs text-muted-foreground">Rodízio: quem não folgou domingo no mês passado tem prioridade; no máximo 1 domingo por mês para cada um.</span>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">A partir da semana de</Label>
                    <Select value={genStart} onValueChange={setGenStart}>
                      <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {weeks.map((w) => (
                          <SelectItem key={w.dates[0]} value={w.dates[0]}>
                            segunda {dm(w.dates[0])} a domingo {dm(w.dates[6])}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Por quanto tempo</Label>
                    <Select value={genSpan} onValueChange={(v) => setGenSpan(v as any)}>
                      <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">1 semana</SelectItem>
                        <SelectItem value="2">15 dias (2 semanas)</SelectItem>
                        <SelectItem value="3">3 semanas</SelectItem>
                        <SelectItem value="all">Até o fim do mês</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Button onClick={handleGenerate} disabled={!guardianInputs.length || !floaterInputs.length || !genWeeks.length}>
                    <Shuffle className="h-4 w-4 mr-2" />
                    Gerar {genWeeks.length ? `${dm(genWeeks[0].dates[0])} a ${dm(genWeeks[genWeeks.length - 1].dates[6])}` : ''}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Só o período escolhido é gerado. As outras semanas do mês ficam como estão (vazias ou com o que você já gerou).
                  Para outro mês, troque o mês lá em cima.
                </p>
              </CardContent>
            </Card>

            {warnings.length > 0 && (
              <Card className="border-warning/40 bg-warning/5">
                <CardContent className="p-4 space-y-1">
                  {warnings.map((w) => (
                    <p key={w} className="text-sm flex items-start gap-2"><AlertTriangle className="h-4 w-4 text-warning mt-0.5 shrink-0" />{w}</p>
                  ))}
                </CardContent>
              </Card>
            )}

            {softProblems.length > 0 && (
              <Card className="border-warning/40 bg-warning/5">
                <CardContent className="p-4 space-y-1">
                  {softProblems.map((p) => (
                    <p key={p} className="text-sm flex items-start gap-2"><AlertTriangle className="h-4 w-4 text-warning mt-0.5 shrink-0" />{p} <span className="text-muted-foreground">(pode salvar assim)</span></p>
                  ))}
                </CardContent>
              </Card>
            )}

            {problems.length > 0 && (
              <Card className="border-destructive/40 bg-destructive/5">
                <CardContent className="p-4 space-y-1">
                  {problems.map((p) => (
                    <p key={p} className="text-sm text-destructive flex items-start gap-2"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />{p}</p>
                  ))}
                </CardContent>
              </Card>
            )}

            {assignments.length > 0 && (
              <>
                <div className="pt-2"><Step n={3} title="Conferir a escala">Toque numa folga para trocar o dia, quem cobre, ou trocar com outro guardião.</Step></div>

                {/* Resumo */}
                {(() => {
                  const usedWeeks = weeks.filter((w) => assignments.some((a) => w.dates.includes(a.date)));
                  const noWeekend = guardianInputs.filter((g) => !assignments.some((a) => a.guardianId === g.id && [0, 6].includes(weekdayOf(a.date))));
                  return (
                    <div className="grid gap-2 grid-cols-2 md:grid-cols-4">
                      <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Período com folgas</p>
                        <p className="font-semibold">{usedWeeks.length ? `${dm(usedWeeks[0].dates[0])} a ${dm(usedWeeks[usedWeeks.length - 1].dates[6])}` : '—'}</p>
                        <p className="text-xs text-muted-foreground">{usedWeeks.length} de {weeks.length} semana(s)</p></CardContent></Card>
                      <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Folgas extras</p>
                        <p className="font-semibold">{assignments.length}</p>
                        <p className="text-xs text-muted-foreground">{guardianInputs.length} guardiões</p></CardContent></Card>
                      <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Em sábado ou domingo</p>
                        <p className="font-semibold">{assignments.filter((a) => [0, 6].includes(weekdayOf(a.date))).length}</p>
                        <p className="text-xs text-muted-foreground">{noWeekend.length ? `sem fim de semana: ${noWeekend.map((g) => g.name.split(' ')[0]).join(', ')}` : 'todos com fim de semana'}</p></CardContent></Card>
                      <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Quem cobre</p>
                        {floaterInputs.map((f) => (
                          <p key={f.id} className="text-sm truncate"><strong>{assignments.filter((a) => a.floaterId === f.id).length}</strong> · {f.name.split(' ').slice(0, 2).join(' ')}</p>
                        ))}</CardContent></Card>
                    </div>
                  );
                })()}

                {/* Rodízio de domingos */}
                <Card>
                  <CardContent className="p-4 space-y-2">
                    <p className="font-semibold text-sm">Rodízio de domingos</p>
                    <div className="overflow-x-auto rounded-md border">
                      <table className="w-full text-sm min-w-[520px]">
                        <thead><tr className="text-left text-xs text-muted-foreground bg-muted/50">
                          <th className="py-1.5 px-3 font-medium">Guardião</th>
                          <th className="py-1.5 px-3 font-medium">Mês passado</th>
                          <th className="py-1.5 px-3 font-medium">Este mês</th>
                          <th className="py-1.5 px-3 font-medium">Situação</th>
                        </tr></thead>
                        <tbody>
                          {guardianInputs.map((gi) => {
                            const h = sundayHist[gi.id] || { last: [], prev: [], other: [] };
                            const now = [...h.other, ...assignments.filter((a) => a.guardianId === gi.id && weekdayOf(a.date) === 0 && a.date.startsWith(month)).map((a) => a.date)].sort();
                            const prio = gi.sundayPriority === 0;
                            return (
                              <tr key={gi.id} className="border-t">
                                <td className="py-1.5 px-3">{gi.name}</td>
                                <td className="py-1.5 px-3">{h.last.length ? h.last.map(dm).join(', ') : '—'}</td>
                                <td className="py-1.5 px-3">{now.length ? now.map(dm).join(', ') : '—'}</td>
                                <td className="py-1.5 px-3">
                                  {now.length > 1 ? <span className="text-red-700 dark:text-red-300 font-medium">2 domingos no mês — confira</span>
                                    : prio && !now.length ? <span className="text-amber-700 dark:text-amber-300 font-medium">Prioridade — ainda sem domingo</span>
                                      : prio ? <span className="text-emerald-700 dark:text-emerald-300">Prioridade atendida</span>
                                        : now.length ? 'Ganhou vaga que sobrou' : 'Folgou mês passado'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </CardContent>
                </Card>

                {/* Escala */}
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base flex-1">Escala de folgas</CardTitle>
                      <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
                        {([['data', 'Por data'], ['guardiao', 'Por guardião']] as const).map(([k, label]) => (
                          <button key={k} type="button" onClick={() => setView(k)}
                            className={`rounded-md px-3 py-1 font-medium ${view === k ? 'bg-background shadow' : 'text-muted-foreground'}`}>{label}</button>
                        ))}
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">Toque numa folga para trocar o dia, quem cobre, ou trocar com outro guardião.</p>
                  </CardHeader>
                  {view === 'data' ? (
                    <CardContent className="space-y-4">
                      {weeks.map((w) => {
                        const inWeek = assignments.filter((a) => w.dates.includes(a.date))
                          .sort((a, b) => a.date.localeCompare(b.date) || nameOf(a.guardianId).localeCompare(nameOf(b.guardianId)));
                        return (
                          <div key={w.index}>
                            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                              Semana de {dm(w.dates[0])} a {dm(w.dates[6])}
                              {inWeek.length === 0 && <span className="normal-case font-normal"> — sem folgas geradas</span>}
                            </p>
                            {inWeek.length > 0 && (
                              <div className="overflow-x-auto rounded-md border">
                                <table className="w-full text-sm min-w-[620px]">
                                  <thead>
                                    <tr className="text-left text-xs text-muted-foreground bg-muted/50">
                                      <th className="py-1.5 px-3 font-medium w-36">Dia</th>
                                      <th className="py-1.5 px-3 font-medium">Quem folga</th>
                                      <th className="py-1.5 px-3 font-medium">Condomínio</th>
                                      <th className="py-1.5 px-3 font-medium">Quem cobre</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {inWeek.map((a, i) => {
                                      const weekend = [0, 6].includes(weekdayOf(a.date));
                                      const newDay = i === 0 || inWeek[i - 1].date !== a.date;
                                      return (
                                        <tr key={`${a.guardianId}|${a.date}`} onClick={() => openEdit(a.guardianId, w)}
                                          className={`cursor-pointer hover:bg-muted/50 ${newDay ? 'border-t' : ''} ${weekend ? 'bg-primary/5' : ''}`}>
                                          <td className="py-2 px-3 whitespace-nowrap font-medium">
                                            {newDay ? <>{dm(a.date)} <span className="text-muted-foreground font-normal">{WEEKDAY_FULL[weekdayOf(a.date)]}</span></> : ''}
                                          </td>
                                          <td className="py-2 px-3">{nameOf(a.guardianId)}</td>
                                          <td className="py-2 px-3 text-muted-foreground">{locationName(primaryLocationOf(a.guardianId))}</td>
                                          <td className={`py-2 px-3 ${isPartnerSlot(a.floaterId) ? 'text-sky-700 dark:text-sky-300' : ''}`}>{coverLabel(a)}</td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </CardContent>
                  ) : (
                  <CardContent className="overflow-x-auto">
                    <table className="w-full text-sm min-w-[640px]">
                      <thead>
                        <tr className="text-left text-xs text-muted-foreground">
                          <th className="py-2 pr-3 font-medium">Guardião</th>
                          {weeks.map((w) => (
                            <th key={w.index} className="py-2 px-2 font-medium">Semana {dm(w.dates[0])}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {guardianInputs.map((g) => (
                          <tr key={g.id} className="border-t border-border/60">
                            <td className="py-2 pr-3">
                              <p className="font-medium">{g.name}</p>
                              <p className="text-xs text-muted-foreground">fixa: {g.offWeekdays.map((w) => WEEKDAY_SHORT[w]).join(', ') || '—'}</p>
                            </td>
                            {weeks.map((w) => {
                              const a = assignments.find((x) => x.guardianId === g.id && w.dates.includes(x.date));
                              const weekend = a && [0, 6].includes(weekdayOf(a.date));
                              return (
                                <td key={w.index} className="py-2 px-2">
                                  <button
                                    type="button"
                                    onClick={() => openEdit(g.id, w)}
                                    className={`w-full text-left rounded-md border px-2 py-1.5 hover:border-primary transition-colors ${
                                      a ? (weekend ? 'border-primary/40 bg-primary/5' : 'border-border/60') : 'border-dashed border-border text-muted-foreground'
                                    }`}
                                  >
                                    {a ? (
                                      <>
                                        <span className="font-medium">{WEEKDAY_SHORT[weekdayOf(a.date)]} {dm(a.date)}</span>
                                        <span className={`block text-xs truncate ${isPartnerSlot(a.floaterId) ? 'text-sky-700 dark:text-sky-300' : 'text-muted-foreground'}`}>{coverLabel(a)}</span>
                                      </>
                                    ) : '—'}
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </CardContent>
                  )}
                </Card>

                {/* Agenda de quem cobre */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">Agenda de quem cobre</CardTitle>
                    <p className="text-xs text-muted-foreground">Onde cada folguista trabalha em cada dia, em ordem de data.</p>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {floaterInputs.map((f) => {
                      const mine = assignments.filter((a) => a.floaterId === f.id)
                        .sort((a, b) => a.date.localeCompare(b.date));
                      return (
                        <div key={f.id}>
                          <p className="font-medium text-sm mb-1.5">{f.name} <span className="text-muted-foreground font-normal">· {mine.length} dia(s) de cobertura</span></p>
                          {mine.length === 0 ? <p className="text-xs text-muted-foreground">Nenhuma cobertura no período.</p> : (
                            <div className="overflow-x-auto rounded-md border">
                              <table className="w-full text-sm min-w-[560px]">
                                <thead>
                                  <tr className="text-left text-xs text-muted-foreground bg-muted/50">
                                    <th className="py-1.5 px-3 font-medium w-36">Dia</th>
                                    <th className="py-1.5 px-3 font-medium">Condomínio</th>
                                    <th className="py-1.5 px-3 font-medium">Cobre a folga de</th>
                                    {isPartnerSlot(f.id) && <th className="py-1.5 px-3 font-medium">Funcionário</th>}
                                  </tr>
                                </thead>
                                <tbody>
                                  {mine.map((a, i) => {
                                    const newWeek = i > 0 && !weeks.find((w) => w.dates.includes(a.date))?.dates.includes(mine[i - 1].date);
                                    const pk = partnerPick[slotKey(a.guardianId, a.date)];
                                    return (
                                      <tr key={`${a.guardianId}|${a.date}`} className={`${newWeek ? 'border-t-2 border-border' : 'border-t'} ${[0, 6].includes(weekdayOf(a.date)) ? 'bg-primary/5' : ''}`}>
                                        <td className="py-1.5 px-3 whitespace-nowrap font-medium">{dm(a.date)} <span className="text-muted-foreground font-normal">{WEEKDAY_FULL[weekdayOf(a.date)]}</span></td>
                                        <td className="py-1.5 px-3">{locationName(primaryLocationOf(a.guardianId))}</td>
                                        <td className="py-1.5 px-3 text-muted-foreground">{nameOf(a.guardianId)}</td>
                                        {isPartnerSlot(f.id) && <td className="py-1.5 px-3">{pk ? nameOf(pk) : <span className="text-amber-700 dark:text-amber-300">a definir</span>}</td>}
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>

                <div className="sticky bottom-0 z-10 -mx-4 px-4 py-3 bg-background/95 backdrop-blur border-t flex flex-wrap items-center gap-2 justify-end">
                  <span className="mr-auto"><Step n={4} title="Salvar e enviar" /></span>
                  {plan && (
                    <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={deletePlan} disabled={saving}>
                      Apagar esta escala
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => save(false)} disabled={saving || problems.length > 0}>
                    {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                    Salvar rascunho
                  </Button>
                  {hasPartnerSlots && !isPublished && (
                    <Button variant="outline" className="border-sky-400 text-sky-700 dark:text-sky-300" onClick={() => save('partner')} disabled={saving || problems.length > 0}>
                      <Send className="h-4 w-4 mr-2" />
                      {plan?.status === 'partner_review' || plan?.status === 'partner_confirmed' ? 'Devolver para a parceira analisar' : 'Enviar para a parceira analisar'}
                    </Button>
                  )}
                  <Button onClick={() => save(true)} disabled={saving || problems.length > 0}>
                    {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
                    {isPublished ? 'Salvar e avisar quem mudou' : hasPartnerSlots ? 'Aprovar e publicar' : 'Publicar e enviar no WhatsApp'}
                  </Button>
                </div>
                {dirty && <p className="text-xs text-muted-foreground text-right">Há mudanças não salvas.</p>}

                {/* Troca de folga entre guardiões */}
                <Card>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold flex-1">Troca de folga entre guardiões (pelo app)</p>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${swapsSuspended ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100' : 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100'}`}>
                        {swapsSuspended ? 'Suspensa' : 'Liberada'}
                      </span>
                      <Button size="sm" variant="outline" onClick={() => toggleSwaps(!swapsSuspended)}>
                        {swapsSuspended ? 'Liberar a troca' : 'Suspender a troca'}
                      </Button>
                    </div>
                    {swapRequests.length === 0 ? (
                      <p className="text-xs text-muted-foreground">Nenhum pedido de troca nesta escala.</p>
                    ) : (
                      <div className="overflow-x-auto rounded-md border">
                        <table className="w-full text-sm min-w-[560px]">
                          <thead><tr className="text-left text-xs text-muted-foreground bg-muted/50">
                            <th className="py-1.5 px-3 font-medium">Pedido em</th><th className="py-1.5 px-3 font-medium">Quem pediu</th>
                            <th className="py-1.5 px-3 font-medium">Troca</th><th className="py-1.5 px-3 font-medium">Situação</th>
                          </tr></thead>
                          <tbody>
                            {swapRequests.map((r) => (
                              <tr key={r.id} className="border-t">
                                <td className="py-1.5 px-3 whitespace-nowrap">{new Date(r.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
                                <td className="py-1.5 px-3">{r.requester}</td>
                                <td className="py-1.5 px-3">folga de {dm(r.requester_date)} → {r.desired_date ? dm(r.desired_date) : 'qualquer dia'}</td>
                                <td className="py-1.5 px-3">
                                  {r.status === 'accepted' ? `Trocou com ${r.acceptor?.split(' ')[0] ?? '—'}${r.acceptor_date ? ` (${dm(r.acceptor_date)})` : ''}`
                                    : r.status === 'open' ? (swapsSuspended ? 'Aberto — travado (suspensa)' : 'Aberto, esperando colega')
                                      : r.status === 'cancelled' ? 'Cancelado' : r.status === 'expired' ? 'Expirado' : r.status}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </>
        )}
      </div>

      {/* Ajuste manual */}
      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{editing ? nameOf(editing.guardianId) : ''} — semana {editing ? dm(editing.week.dates[0]) : ''}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Dia da folga extra</Label>
              <Select value={editDate || 'none'} onValueChange={(v) => setEditDate(v === 'none' ? '' : v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {editOptionsDates.map((d) => (
                    <SelectItem key={d} value={d}>{WEEKDAY_SHORT[weekdayOf(d)]} {dm(d)}</SelectItem>
                  ))}
                  <SelectItem value="none">Sem folga extra nesta semana</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {editDate && (
              <div className="space-y-2">
                <Label>Folguista que cobre</Label>
                <Select value={editFloater} onValueChange={setEditFloater}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {floaterInputs.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            {editDate && isPartnerSlot(editFloater) && (
              <div className="space-y-2">
                <Label>Folguista da empresa (opcional)</Label>
                <Select value={editPick || 'none'} onValueChange={(v) => setEditPick(v === 'none' ? '' : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">A empresa escolhe</SelectItem>
                    {(partners.find((p) => p.id === partnerIdOf(editFloater))?.staff || []).map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {editing && (() => {
              const others = guardianInputs.filter((g) => g.id !== editing.guardianId
                && assignments.some((a) => a.guardianId === g.id && editing.week.dates.includes(a.date)));
              const mine = assignments.find((a) => a.guardianId === editing.guardianId && editing.week.dates.includes(a.date));
              if (!mine || !others.length) return null;
              return (
                <div className="space-y-2 border-t border-border/60 pt-3">
                  <Label>Ou trocar com outro guardião desta semana</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {others.map((g) => {
                      const theirs = assignments.find((a) => a.guardianId === g.id && editing.week.dates.includes(a.date))!;
                      return (
                        <Button key={g.id} size="sm" variant="outline" onClick={() => swapWith(g.id)}>
                          {g.name.split(' ')[0]} · {WEEKDAY_SHORT[weekdayOf(theirs.date)]} {dm(theirs.date)}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
            <p className="text-xs text-muted-foreground">
              Pode colocar <strong>2 folgas no mesmo dia</strong> para o mesmo folguista (ex.: os dois turnos do mesmo condomínio) — é só
              escolher o mesmo dia e o mesmo folguista para os dois guardiões. Só trava se quebrar regra de verdade
              (folga fixa do guardião, 3 no mesmo dia, passar dos dias da semana).
            </p>
            <Button className="w-full" onClick={applyEdit}>Aplicar</Button>
          </div>
        </DialogContent>
      </Dialog>
    </MainLayout>
  );
}
