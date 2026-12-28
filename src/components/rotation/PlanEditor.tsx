import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import {
  solveRotation, validateRotation, weeksFrom, addDaysIso, mondayOf, weekdayOf, WEEKDAY_SHORT, SOFT,
  type Assignment, type GuardianInput, type FloaterInput, type PlanWeek,
} from '@/lib/rotationSolver';
import { MONTH_NAMES, clipToMonth, dm, monthName, monthsOf, todayIso, periodLabel, spanLabel, weeksIn, type PlanRow } from '@/lib/rotationPlans';
import { toast } from 'sonner';
import { Shuffle, Loader2, Send, Save, AlertTriangle, CheckCircle2, Users, UserCheck, Check, ChevronDown, ChevronRight, Trash2, Undo2 } from 'lucide-react';

// Ordem de exibição: segunda a domingo
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAY_FULL = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

interface GuardianCfg { employee_id: string; selected: boolean; off_weekdays: number[] }
interface FloaterCfg { employee_id: string; selected: boolean; days_per_week: number; off_weekdays: number[]; double_shift?: boolean }
/** Empresa parceira entra na escala como um "folguista" com várias pessoas. */
interface PartnerCfg { partner_id: string; selected: boolean; days_per_week: number; per_day: number; off_weekdays: number[] }
interface PartnerInfo { id: string; name: string; staff: { id: string; name: string }[] }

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

const weekLabel = (w: { start_date: string; end_date: string }) => (w.start_date === w.end_date ? `Dia ${dm(w.start_date)}` : `De ${dm(w.start_date)} a ${dm(w.end_date)}`);

/** Em que pé está a escala: feito, agora, depois. */
function Progress({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="grid gap-1.5 sm:flex sm:items-start sm:gap-0">
      {steps.map((label, i) => {
        const done = i < current;
        const now = i === current;
        return (
          <li key={label} className="flex items-center gap-2 sm:flex-1 sm:flex-col sm:items-start sm:gap-1 sm:pr-3" aria-current={now ? 'step' : undefined}>
            <span className={`h-1.5 w-6 shrink-0 rounded-full sm:w-full ${done ? 'bg-primary' : now ? 'bg-amber-500' : 'bg-muted-foreground/25'}`} />
            <span className={`text-xs flex items-center gap-1 ${now ? 'font-semibold' : 'text-muted-foreground'}`}>
              {done && <Check className="h-3 w-3 text-primary" />}{label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Uma escala. plan = null cria uma nova. Os textos dizem sempre quem recebe o
 * quê: enviar para a parceira NÃO avisa os funcionários; aprovar avisa.
 */
export function PlanEditor({ plan, month, plans, companyId, employees, locations, onChanged, onDirty, onCancel }: {
  plan: PlanRow | null;
  /** Escala que vira o mês: a lista mostra só os dias deste mês. */
  month?: string;
  plans: PlanRow[];
  companyId: string;
  employees: any[];
  locations: any[];
  /** Recarrega a lista; id = escala que deve ficar aberta. */
  onChanged: (id: string | null) => Promise<void> | void;
  onDirty: (dirty: boolean) => void;
  onCancel?: () => void;
}) {
  // ------------------------------------------------------------ período
  const thisMonday = mondayOf(todayIso());
  const overlapWith = (from: string, to: string) => plans.find((p) => p.id !== plan?.id && p.start_date <= to && p.end_date >= from);
  const startOptions = useMemo(() => Array.from({ length: 14 }, (_, i) => addDaysIso(thisMonday, i * 7)), [thisMonday]);
  const [start, setStart] = useState(() => plan?.start_date
    ?? startOptions.slice(todayIso() === thisMonday ? 0 : 1).find((m) => !overlapWith(m, addDaysIso(m, 6))) ?? startOptions[1]);
  const [span, setSpan] = useState(plan ? weeksIn(plan) : 1);
  const weeks = useMemo(() => weeksFrom(start, span), [start, span]);
  const first = weeks[0].dates[0];
  const last = weeks[weeks.length - 1].dates[6];
  const conflict = plan ? undefined : overlapWith(first, last);
  // Rodízio de domingos: olha o mês dos domingos desta escala
  const sunMonths = useMemo(() => [...new Set(weeks.map((w) => w.dates[6].slice(0, 7)))], [weeks]);
  const monthBefore = (m: string, n: number) => {
    const [y, mm] = m.split('-').map(Number);
    return new Date(Date.UTC(y, mm - 1 - n, 1)).toISOString().slice(0, 7);
  };
  const lastMonth = monthBefore(sunMonths[0], 1);

  // ------------------------------------------------------------ estado
  const [guardians, setGuardians] = useState<GuardianCfg[]>([]);
  const [floaters, setFloaters] = useState<FloaterCfg[]>([]);
  const [partners, setPartners] = useState<PartnerInfo[]>([]);
  const [partnerCfgs, setPartnerCfgs] = useState<PartnerCfg[]>([]);
  /** Folguista da parceira escolhido para cada cobertura (guardião|data → funcionário). */
  const [partnerPick, setPartnerPick] = useState<Record<string, string | null>>({});
  const [blockedByEmployee, setBlockedByEmployee] = useState<Record<string, string[]>>({});
  const [previousWeekday, setPreviousWeekday] = useState<Record<string, number>>({});
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [warnings, setWarnings] = useState<string[]>(plan?.warnings || []);
  const [dirty, setDirtyState] = useState(false);
  const setDirty = useCallback((v: boolean) => { setDirtyState(v); onDirty(v); }, [onDirty]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ guardianId: string; week: PlanWeek } | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editFloater, setEditFloater] = useState('');
  const [editPick, setEditPick] = useState<string>('');
  const [view, setView] = useState<'data' | 'guardiao'>('data');
  const [configOpen, setConfigOpen] = useState(false);
  const [resultTab, setResultTab] = useState<'escala' | 'cobre' | 'domingos' | 'trocas'>('escala');
  const [sundaySlots, setSundaySlots] = useState(1);
  const [sundayHist, setSundayHist] = useState<Record<string, { last: string[]; prev: string[]; other: string[] }>>({});
  const [swapsSuspended, setSwapsSuspended] = useState(false);
  const [swapRequests, setSwapRequests] = useState<{ id: string; created_at: string; status: string; requester: string; requester_date: string; desired_date: string | null; acceptor: string | null; acceptor_date: string | null }[]>([]);
  const [showAllFloaters, setShowAllFloaters] = useState(false);

  const nameOf = useCallback(
    (id: string) => (isPartnerSlot(id)
      ? partners.find((p) => p.id === partnerIdOf(id))?.name || 'Empresa parceira'
      : employees.find((e) => e.id === id)?.profile?.name || 'Funcionário'),
    [employees, partners],
  );
  const primaryLocationOf = useCallback((id: string) => {
    const e = employees.find((x) => x.id === id);
    const loc = e?.locations?.find((l: any) => l.is_primary) || e?.locations?.[0];
    return loc?.location_id ?? null;
  }, [employees]);
  const locationName = (id: string | null) => locations.find((l) => l.id === id)?.name || 'sem local';

  // ------------------------------------------------------------ carga
  /** Quem participa e as folgas gravadas (uma vez por escala). */
  const loadPlan = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const active = employees.filter((e) => e.is_active);
      const ids = active.map((e) => e.id);
      // Escala nova começa com as mesmas pessoas da última
      const cfg = (plan ?? [...plans].sort((a, b) => b.start_date.localeCompare(a.start_date))[0])?.config || {};
      const hasCfg = !!cfg.guardians;
      const [fixed, partnerRows, offs, comp, sw] = await Promise.all([
        ids.length ? supabase.from('fixed_schedules').select('employee_id, day_of_week, works').in('employee_id', ids) : Promise.resolve({ data: [], error: null } as any),
        supabase.from('partner_companies' as any).select('id, name').eq('company_id', companyId).eq('is_active', true).order('name'),
        plan ? supabase.from('day_offs' as any).select('employee_id, substitute_id, partner_id, date').eq('rotation_plan_id', plan.id).order('date') : Promise.resolve({ data: [], error: null } as any),
        supabase.from('companies').select('rotation_swaps_suspended').eq('id', companyId).maybeSingle(),
        plan ? supabase.from('rotation_swaps' as any)
          .select('id, created_at, status, requester_id, requester_date, desired_date, acceptor_id, acceptor_date')
          .eq('plan_id', plan.id).order('created_at', { ascending: false }) : Promise.resolve({ data: [], error: null } as any),
      ]);
      const failed = [fixed, partnerRows, offs].find((r: any) => r.error);
      if (failed) throw (failed as any).error;

      const fixedOff = (id: string): number[] =>
        [...new Set<number>((fixed.data || []).filter((f: any) => f.employee_id === id && f.works === false).map((f: any) => Number(f.day_of_week)))];
      const partnerList: PartnerInfo[] = (partnerRows.data || []).map((p: any) => ({
        id: p.id, name: p.name,
        staff: active.filter((e) => e.partner_id === p.id).map((e) => ({ id: e.id, name: e.profile?.name || 'Folguista' })),
      }));
      setPartners(partnerList);
      setPartnerCfgs(partnerList.map((p) => {
        const saved = cfg.partners?.find((x: any) => x.partner_id === p.id);
        return {
          partner_id: p.id, selected: !!saved, days_per_week: saved?.days_per_week ?? 7,
          per_day: saved?.per_day ?? Math.max(1, p.staff.length), off_weekdays: saved?.off_weekdays ?? [],
        };
      }));
      setGuardians(active.filter((e) => e.type !== 'substitute' && !e.partner_id).map((e) => {
        const saved = cfg.guardians?.find((g: any) => g.employee_id === e.id);
        return {
          employee_id: e.id, selected: hasCfg ? !!saved : true,
          off_weekdays: saved?.off_weekdays ?? (fixedOff(e.id).length ? fixedOff(e.id) : [1]),
        };
      }));
      setFloaters(active.filter((e) => !e.partner_id).map((e) => {
        const saved = cfg.floaters?.find((f: any) => f.employee_id === e.id);
        return {
          employee_id: e.id, selected: !!saved, days_per_week: saved?.days_per_week ?? 5,
          off_weekdays: saved?.off_weekdays ?? [1], double_shift: !!saved?.double_shift,
        };
      }).sort((a, b) => Number(employees.find((x) => x.id === b.employee_id)?.type === 'substitute')
        - Number(employees.find((x) => x.id === a.employee_id)?.type === 'substitute')));
      setSundaySlots(Number(cfg.sunday_slots ?? 1));
      if (!hasCfg) setConfigOpen(true);

      const picks: Record<string, string | null> = {};
      setAssignments((offs.data || []).map((o: any) => {
        if (o.partner_id) picks[slotKey(o.employee_id, o.date)] = o.substitute_id ?? null;
        return { guardianId: o.employee_id, floaterId: o.partner_id ? `${PARTNER_PREFIX}${o.partner_id}` : o.substitute_id, date: o.date };
      }));
      setPartnerPick(picks);
      setSwapsSuspended(!!(comp.data as any)?.rotation_swaps_suspended);
      const nm = (id: string | null) => (id ? employees.find((e) => e.id === id)?.profile?.name || 'Funcionário' : null);
      setSwapRequests((sw.data || []).map((r: any) => ({
        id: r.id, created_at: r.created_at, status: r.status, requester: nm(r.requester_id) || 'Funcionário',
        requester_date: r.requester_date, desired_date: r.desired_date, acceptor: nm(r.acceptor_id), acceptor_date: r.acceptor_date,
      })));
      setDirty(false);
    } catch (e) {
      console.error('Erro ao carregar a escala:', e);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadPlan(); }, [loadPlan]);

  /** Outras folgas perto do período: dias bloqueados, semana anterior e domingos. */
  useEffect(() => {
    let alive = true;
    const months = sunMonths;
    const m1 = monthBefore(months[0], 1);
    const m2 = monthBefore(months[0], 2);
    const monthEnd = addDaysIso(`${monthBefore(months[months.length - 1], -1)}-01`, -1);
    supabase.from('day_offs' as any).select('employee_id, substitute_id, date, rotation_plan_id')
      .eq('company_id', companyId).gte('date', `${m2}-01`).lte('date', last > monthEnd ? last : monthEnd).order('date')
      .then(({ data, error }: any) => {
        if (!alive) return;
        if (error) { console.error('Folgas do período:', error); toast.error('Não consegui ler as outras folgas do período.'); return; }
        const others = (data || []).filter((o: any) => !plan || o.rotation_plan_id !== plan.id);
        const blocked: Record<string, string[]> = {};
        const prev: Record<string, number> = {};
        const hist: Record<string, { last: string[]; prev: string[]; other: string[] }> = {};
        others.forEach((o: any) => {
          if (o.date >= first && o.date <= last) {
            (blocked[o.employee_id] ||= []).push(o.date);
            // Folguista já cobrindo outra folga nesse dia também não está livre
            if (o.substitute_id) (blocked[o.substitute_id] ||= []).push(o.date);
          }
          if (o.rotation_plan_id && o.date < first && o.date >= addDaysIso(first, -7)) prev[o.employee_id] = weekdayOf(o.date);
          if (weekdayOf(o.date) === 0) {
            const h = (hist[o.employee_id] ||= { last: [], prev: [], other: [] });
            const m = o.date.slice(0, 7);
            if (m === m1) h.last.push(o.date); else if (m === m2) h.prev.push(o.date); else if (months.includes(m)) h.other.push(o.date);
          }
        });
        setBlockedByEmployee(blocked);
        setPreviousWeekday(prev);
        setSundayHist(hist);
      });
    return () => { alive = false; };
  }, [first, last, companyId, plan?.id]); // eslint-disable-line react-hooks/exhaustive-deps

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

  /** Folgas mostradas na lista: só as do mês aberto (o resto está no outro mês). */
  const shown = month ? assignments.filter((a) => a.date.startsWith(month)) : assignments;
  const parts = monthsOf({ start_date: first, end_date: last })
    .map((m) => ({ m, n: assignments.filter((a) => a.date.startsWith(m)).length })).filter((x) => x.n);
  const overlap = guardians.filter((g) => g.selected && floaters.find((f) => f.selected && f.employee_id === g.employee_id));
  const partnerNames = [...new Set(assignments.filter((a) => isPartnerSlot(a.floaterId)).map((a) => nameOf(a.floaterId)))].join(' e ');
  const undefinedCount = assignments.filter((a) => isPartnerSlot(a.floaterId) && !partnerPick[slotKey(a.guardianId, a.date)]).length;
  const status = plan?.status ?? 'draft';
  const isPublished = status === 'published';
  /** Semana que já começou não é gerada de novo: tem dia trabalhado. */
  const genWeeks = weeks.filter((w) => !plan || w.dates[0] > todayIso());

  // ------------------------------------------------------------ ações
  const handleGenerate = () => {
    if (overlap.length) {
      toast.error(`${nameOf(overlap[0].employee_id)} está marcado como guardião e folguista ao mesmo tempo.`);
      return;
    }
    const target = new Set(genWeeks.flatMap((w) => w.dates));
    if (plan && assignments.some((a) => target.has(a.date)) &&
        !window.confirm(`Gerar de novo troca as folgas de ${dm(genWeeks[0].dates[0])} a ${dm(last)}, inclusive o que já foi ajustado na mão. Continuar?`)) return;
    const kept = assignments.filter((a) => !target.has(a.date));
    const past = genWeeks.flatMap((w) => w.dates).filter((d) => d < todayIso());
    const gen = guardianInputs.map((gi) => ({
      ...gi,
      blockedDates: [...(gi.blockedDates ?? []), ...past],
      sundaysUsed: [...(gi.sundaysUsed ?? []), ...kept.filter((a) => a.guardianId === gi.id && weekdayOf(a.date) === 0).map((a) => a.date)],
    }));
    const r = solveRotation(first.slice(0, 7), gen, floaterInputs, {
      previousWeekday, sundaySlots, weeks: genWeeks.map((w, index) => ({ ...w, index })),
    });
    setAssignments([...kept, ...r.assignments].sort((a, b) => a.date.localeCompare(b.date)));
    setPartnerPick((pp) => Object.fromEntries(Object.entries(pp).filter(([k]) => !target.has(k.split('|')[1]))));
    setWarnings(r.warnings);
    setDirty(true);
    setResultTab('escala');
    toast.success(`${r.assignments.length} folga(s) geradas. Confira e escolha o que fazer.`);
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

  /** Lê o motivo do erro que a função do servidor devolveu. */
  const notify = async (planId: string, mode: 'all' | 'changed' | 'partner_review') => {
    const { data, error } = await supabase.functions.invoke('rotation-notify', { body: { planId, mode } });
    if (error) {
      let info: any = {};
      try { info = await (error as any).context?.json?.(); } catch { /* ignore */ }
      throw new Error(info?.error || error.message);
    }
    return data as any;
  };

  /** Grava só o que mudou (não mexe nos dias que ficaram iguais). */
  const persist = async (): Promise<string> => {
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
      const { error } = await supabase.from('rotation_plans' as any).update({ config, warnings } as any).eq('id', planId);
      if (error) throw error;
    } else {
      const { data, error } = await supabase.from('rotation_plans' as any)
        .insert({ company_id: companyId, month: `${first.slice(0, 7)}-01`, start_date: first, end_date: last, config, warnings } as any)
        .select('id').single();
      if (error) throw (error as any).code === '23P01' ? new Error('Já existe uma escala nessas semanas.') : error;
      planId = (data as any).id as string;
    }
    try {
      const { data: current, error: curErr } = await supabase.from('day_offs' as any)
        .select('id, employee_id, date, partner_id, substitute_id').eq('rotation_plan_id', planId);
      if (curErr) throw curErr;
      const want = new Map(assignments.map((a) => [slotKey(a.guardianId, a.date), {
        partner_id: isPartnerSlot(a.floaterId) ? partnerIdOf(a.floaterId) : null,
        substitute_id: isPartnerSlot(a.floaterId) ? (partnerPick[slotKey(a.guardianId, a.date)] || null) : a.floaterId,
        a,
      }]));
      const have = new Map((current || []).map((o: any) => [slotKey(o.employee_id, o.date), o]));
      const gone = [...have].filter(([k]) => !want.has(k)).map(([, o]) => (o as any).id);
      if (gone.length) {
        const { error } = await supabase.from('day_offs' as any).delete().in('id', gone);
        if (error) throw error;
      }
      for (const [k, w] of want) {
        const o: any = have.get(k);
        if (!o || (o.partner_id === w.partner_id && o.substitute_id === w.substitute_id)) continue;
        const { error } = await supabase.from('day_offs' as any)
          .update({ partner_id: w.partner_id, substitute_id: w.substitute_id } as any).eq('id', o.id);
        if (error) throw error;
      }
      const rows = [...want].filter(([k]) => !have.has(k)).map(([, w]) => ({
        company_id: companyId, employee_id: w.a.guardianId, substitute_id: w.substitute_id, partner_id: w.partner_id,
        date: w.a.date, kind: 'extra', notes: 'Escala 5x2', rotation_plan_id: planId,
        cover_location_id: primaryLocationOf(w.a.guardianId),
      }));
      if (rows.length) {
        const { error } = await supabase.from('day_offs' as any).insert(rows as any);
        if (error) throw error;
      }
    } catch (e) {
      // Escala nova que não gravou inteira não fica pela metade
      if (!plan) await supabase.from('rotation_plans' as any).delete().eq('id', planId);
      throw e;
    }
    return planId;
  };

  /** A parceira mexeu enquanto a tela estava aberta? Então mostra antes de decidir. */
  const changedElsewhere = async () => {
    if (!plan) return false;
    const { data, error } = await supabase.from('rotation_plans' as any).select('updated_at').eq('id', plan.id).maybeSingle();
    if (error) throw error;
    return (data as any)?.updated_at !== plan.updated_at;
  };

  const busyRef = useRef(false);
  const run = async (action: 'save' | 'partner' | 'approve') => {
    if (busyRef.current) return;
    if (problems.length) { toast.error('Corrija os problemas da escala antes.'); return; }
    if (!assignments.length) { toast.error('Gere as folgas primeiro.'); return; }
    if (action === 'approve' && undefinedCount
      && !window.confirm(`${undefinedCount} dia(s) ainda sem funcionário da parceira definido. Aprovar e enviar mesmo assim?`)) return;
    if (action === 'partner' && isPublished
      && !window.confirm('Esta escala já está aprovada. Enquanto estiver com a parceira, ela some do aplicativo dos funcionários até você aprovar de novo. Continuar?')) return;
    busyRef.current = true;
    setSaving(true);
    let openId = plan?.id ?? null;
    let reload = false;
    try {
      if (await changedElsewhere()) {
        toast.warning('Esta escala foi alterada enquanto você estava com ela aberta. Atualizei a tela: confira e clique de novo.', { duration: 10000 });
        setDirty(false);
        reload = true;
        return;
      }
      if (!plan || dirty) { openId = await persist(); setDirty(false); reload = true; }
      if (action === 'save') {
        toast.success(isPublished ? 'Salvo. Ninguém recebeu mensagem.' : 'Rascunho salvo. Ninguém foi avisado.');
      } else if (action === 'partner') {
        reload = true;
        const r = await notify(openId!, 'partner_review');
        const noWa = [...(r.noPhone || []), ...(r.failed || [])];
        toast.success(`Enviada para ${partnerNames}. Seus funcionários ainda não receberam nada.`, { duration: 8000 });
        if (noWa.length) {
          toast.warning(`A escala já está no painel da parceira, mas o aviso por WhatsApp não saiu para ${noWa.join(', ')}. Avise por fora.`, { duration: 15000 });
        }
      } else {
        reload = true;
        const again = !!plan?.published_at;
        const r = await notify(openId!, again ? 'changed' : 'all');
        const parts = [`${r.sent} mensagem(ns) enviada(s)`];
        if (again) parts.push(`${r.skipped} sem mudança (não reenviado)`);
        if (r.noPhone?.length) parts.push(`sem WhatsApp: ${r.noPhone.join(', ')}`);
        if (r.failed?.length) parts.push(`falhou: ${r.failed.join(', ')}`);
        toast.success(`Escala aprovada. ${parts.join(' · ')}.`, { duration: 8000 });
      }
    } catch (e: any) {
      toast.error(`Não deu certo: ${e?.message || 'erro desconhecido'}`, { duration: 10000 });
    } finally {
      busyRef.current = false;
      setSaving(false);
      if (reload) await onChanged(openId);
    }
  };

  /** Apaga só esta escala (até aprovada), sem avisar ninguém. */
  const deletePlan = async () => {
    if (!plan) return;
    if (!window.confirm(`Apagar a escala de ${periodLabel(plan)}?\n\nAs folgas extras dela somem do app de todos (guardiões, folguistas e parceira). Ninguém recebe mensagem. As outras escalas não mudam.`)) return;
    if (isPublished && window.prompt('Ela já foi aprovada. Para confirmar, digite APAGAR') !== 'APAGAR') { toast.info('Nada foi apagado.'); return; }
    setSaving(true);
    try {
      const { data, error } = await supabase.from('rotation_plans' as any).delete().eq('id', plan.id).select('id');
      if (error) throw error;
      if (!data?.length) throw new Error('sem permissão ou já apagada');
      toast.success(`Escala de ${periodLabel(plan)} apagada.`);
      setDirty(false);
      await onChanged(null);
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

  const capacity = floaterInputs.reduce((s, f) => s + f.daysPerWeek * Math.max(1, f.perDay ?? 1), 0);

  const editOptionsDates = editing
    ? editing.week.dates.filter((d) => {
      const g = guardianInputs.find((x) => x.id === editing.guardianId);
      return g && !g.offWeekdays.includes(weekdayOf(d)) && !(g.blockedDates ?? []).includes(d);
    })
    : [];

  if (loading) return <Skeleton className="h-48 w-full rounded-lg" />;
  if (loadError) {
    return <p className="text-sm text-destructive">Não consegui abrir esta escala. <button type="button" className="underline" onClick={loadPlan}>Tentar de novo</button></p>;
  }

  const spin = <Loader2 className="h-4 w-4 mr-2 animate-spin" />;
  const off = saving || problems.length > 0;
  const changes = plan?.partner_changes || [];
  /** Como estava antes de a parceira mexer: outro dia? outro funcionário? */
  const beforeOf = (a: Assignment) => {
    const loc = locationName(primaryLocationOf(a.guardianId)).trim();
    let day = dm(a.date);
    let name = '';
    [...changes].reverse().forEach((c) => {
      // Registros antigos não dizem de quem é a folga: vale o condomínio
      if (c.guardian_id ? c.guardian_id !== a.guardianId : c.location.trim() !== loc) return;
      if (c.to.startsWith('dia ')) { if (c.to === `dia ${day}`) day = c.from.slice(4); }
      else if (dm(c.date) === day) name = c.from;
    });
    const pick = partnerPick[slotKey(a.guardianId, a.date)];
    return {
      oldDate: day !== dm(a.date) ? day : '',
      oldName: name && name !== 'sem nome' && name !== (pick ? nameOf(pick) : '') ? name : '',
    };
  };
  const steps = hasPartnerSlots
    ? ['Você monta', 'Parceira escolhe quem vai', 'Você aprova', 'Funcionários recebem']
    : ['Você monta', 'Você aprova', 'Funcionários recebem'];
  const current = isPublished ? steps.length : status === 'partner_confirmed' ? 2 : status === 'partner_review' ? 1 : plan ? 1 : 0;
  const approveBtn = (label: string, main: boolean) => (
    <Button variant={main ? 'default' : 'outline'} onClick={() => run('approve')} disabled={off} className="w-full sm:w-auto h-auto min-h-10 whitespace-normal">
      {saving ? spin : <CheckCircle2 className="h-4 w-4 mr-2" />}{label}
    </Button>
  );
  const partnerBtn = (label: string, main: boolean, icon = <Send className="h-4 w-4 mr-2" />) => (
    <Button variant={main ? 'default' : 'outline'} onClick={() => run('partner')} disabled={off} className="w-full sm:w-auto h-auto min-h-10 whitespace-normal">
      {saving ? spin : icon}<span>{label}</span>
    </Button>
  );
  const saveBtn = (label: string) => (
    <Button variant="ghost" onClick={() => run('save')} disabled={off}><Save className="h-4 w-4 mr-2" />{label}</Button>
  );

  const nextStep = assignments.length > 0 && (
    <div className={`rounded-lg border p-4 space-y-3 ${isPublished && !dirty ? 'border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20' : 'border-primary/40 bg-primary/5'}`}>
      {!isPublished && <Progress steps={steps} current={current} />}
      {status === 'draft' && hasPartnerSlots && (<>
        <div>
          <p className="font-semibold">Próximo passo: enviar para a parceira</p>
          <p className="text-sm text-muted-foreground">Só {partnerNames} recebe. Ela escolhe quem vai em cada dia, pode trocar o dia e devolve para você aprovar. Seus funcionários não recebem nada agora.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {partnerBtn(`Enviar para ${partnerNames}`, true)}
          {approveBtn('Enviar direto aos funcionários', false)}
          {(!plan || dirty) && saveBtn('Só salvar rascunho')}
        </div>
      </>)}
      {status === 'draft' && !hasPartnerSlots && (<>
        <div>
          <p className="font-semibold">Próximo passo: aprovar</p>
          <p className="text-sm text-muted-foreground">
            Ao aprovar, guardiões e folguistas recebem os dias deles no WhatsApp.
            {partners.length > 0 && ' Quer que a empresa parceira cubra? Abra "Quem participa", marque a parceira e gere de novo.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {approveBtn('Aprovar e enviar para os funcionários', true)}
          {(!plan || dirty) && saveBtn('Só salvar rascunho')}
        </div>
      </>)}
      {status === 'partner_review' && (<>
        <div>
          <p className="font-semibold">Esperando {partnerNames || 'a parceira'} responder</p>
          <p className="text-sm text-muted-foreground">
            Enviada {plan?.partner_sent_at ? `em ${new Date(plan.partner_sent_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}. Quando ela devolver, esta escala fica marcada como "falta você aprovar". Seus funcionários ainda não receberam nada.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {hasPartnerSlots && partnerBtn('Avisar a parceira de novo', false)}
          {approveBtn('Aprovar sem esperar', false)}
          {dirty && saveBtn('Salvar mudanças')}
        </div>
      </>)}
      {status === 'partner_confirmed' && (<>
        <div className="space-y-1.5">
          <p className="font-semibold">A parceira devolveu. Confira e aprove</p>
          {changes.some((c) => c.location === '—') && <p className="text-sm text-muted-foreground">Esta escala foi criada pela parceira.</p>}
          <ul className="divide-y rounded-md border bg-background text-sm">
            {assignments.filter((a) => isPartnerSlot(a.floaterId)).sort((a, b) => a.date.localeCompare(b.date)).map((a) => {
              const pick = partnerPick[slotKey(a.guardianId, a.date)];
              const { oldDate, oldName } = beforeOf(a);
              const nextPay = month && !a.date.startsWith(month);
              return (
                <li key={slotKey(a.guardianId, a.date)} className="p-2.5">
                  <p className="font-medium">
                    {WEEKDAY_SHORT[weekdayOf(a.date)]} {dm(a.date)} · {locationName(primaryLocationOf(a.guardianId)).trim()}
                    {oldDate && <span className="ml-2 inline-block rounded bg-amber-100 px-1.5 text-xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">ela mudou o dia: era {oldDate}</span>}
                    {nextPay && <span className="ml-2 inline-block rounded bg-sky-100 px-1.5 text-xs font-medium text-sky-900 dark:bg-sky-900/40 dark:text-sky-100">folha de {monthName(a.date)}</span>}
                  </p>
                  <p className="text-muted-foreground">Folga de {nameOf(a.guardianId)}</p>
                  <p>Quem vai: {pick ? <strong>{nameOf(pick)}</strong> : <strong className="text-destructive">ninguém escolhido</strong>}
                    {oldName && <span className="text-muted-foreground"> (antes: {oldName})</span>}</p>
                </li>
              );
            })}
          </ul>
          {plan?.partner_note && <p className="text-sm">Recado dela: <em>{plan.partner_note}</em></p>}
          <p className="text-sm text-muted-foreground">Ao aprovar, guardiões e folguistas recebem os dias deles no WhatsApp.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {approveBtn('Aprovar e enviar para os funcionários', true)}
          {hasPartnerSlots && partnerBtn('Devolver para a parceira mudar', false, <Undo2 className="h-4 w-4 mr-2" />)}
          {dirty && saveBtn('Salvar mudanças')}
        </div>
      </>)}
      {isPublished && (<>
        <div>
          <p className="font-semibold flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-600" />{dirty ? 'Você mudou uma escala já aprovada' : 'Escala aprovada'}</p>
          <p className="text-sm text-muted-foreground">
            {dirty ? 'Só quem teve o dia alterado recebe mensagem de novo.' : 'Ela já aparece no aplicativo dos funcionários. Para mudar um dia, toque nele na lista abaixo. Mudou o horário de um condomínio? Reenvie: só quem foi afetado recebe.'}
          </p>
        </div>
        {(dirty || last >= todayIso()) && (
          <div className="flex flex-wrap gap-2">
            {dirty && approveBtn('Salvar e avisar quem mudou', true)}
            {dirty && saveBtn('Salvar sem avisar')}
            {!dirty && approveBtn('Reenviar para quem teve mudança', false)}
            {hasPartnerSlots && first > todayIso() && partnerBtn('Reabrir para a parceira mudar', false, <Undo2 className="h-4 w-4 mr-2" />)}
          </div>
        )}
      </>)}
      {problems.length > 0 && <p className="text-sm text-destructive">Corrija o que está em vermelho abaixo para liberar os botões.</p>}
      {dirty && plan && <p className="text-xs text-amber-700 dark:text-amber-300">Há mudanças ainda não salvas.</p>}
    </div>
  );

  const peopleBlock = (
    <div className="rounded-lg border">
      <button type="button" onClick={() => setConfigOpen(!configOpen)} aria-expanded={configOpen} className="flex w-full items-center gap-3 p-3 text-left">
        {configOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{plan ? 'Quem participa e gerar de novo' : 'Quem participa'}</span>
          <span className="block text-xs text-muted-foreground">
            {guardianInputs.length} guardião(ões) · cobrem: {floaterInputs.map((f) => f.name.split(' ').slice(0, 3).join(' ')).join(', ') || 'ninguém marcado'}
          </span>
        </span>
      </button>
      {configOpen && (
        <div className="border-t p-3 space-y-3">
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
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Label className="text-xs text-muted-foreground">Guardiões de folga no mesmo domingo:</Label>
            <Input type="number" min={0} max={10} value={sundaySlots} className="w-20 h-8"
              onChange={(e) => { setSundaySlots(Math.min(10, Math.max(0, parseInt(e.target.value || '0', 10)))); setDirty(true); }} />
            <span className="text-xs text-muted-foreground">Quem não folgou domingo no mês passado tem prioridade.</span>
          </div>
          {plan && (genWeeks.length ? (
            <div className="space-y-1">
              <Button variant="outline" onClick={handleGenerate} disabled={saving || !guardianInputs.length || !floaterInputs.length}>
                <Shuffle className="h-4 w-4 mr-2" />Gerar de novo {dm(genWeeks[0].dates[0])} a {dm(last)}
              </Button>
              <p className="text-xs text-muted-foreground">O que você marcar aqui só muda as folgas depois de gerar de novo.</p>
            </div>
          ) : <p className="text-xs text-muted-foreground">Esta escala já começou, então não dá para gerar de novo. Para mudar um dia, toque nele na lista.</p>)}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {!plan && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Começa na segunda-feira</Label>
              <Select value={start} onValueChange={(v) => { setStart(v); setAssignments([]); setWarnings([]); }}>
                <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {startOptions.map((m) => {
                    const busy = !!overlapWith(m, addDaysIso(m, 6));
                    return <SelectItem key={m} value={m} disabled={busy}>{dm(m)}{busy ? ' · já tem escala' : m === thisMonday ? ' · esta semana' : ''}</SelectItem>;
                  })}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Quanto tempo</Label>
              <Select value={String(span)} onValueChange={(v) => { setSpan(Number(v)); setAssignments([]); setWarnings([]); }}>
                <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1 semana</SelectItem>
                  <SelectItem value="2">15 dias (2 semanas)</SelectItem>
                  <SelectItem value="3">3 semanas</SelectItem>
                  <SelectItem value="4">1 mês (4 semanas)</SelectItem>
                  <SelectItem value="5">5 semanas</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-sm pb-2">Vai de <strong>{dm(first)}</strong> a <strong>{dm(last)}</strong></p>
          </div>
          {conflict && (
            <p className="text-sm text-destructive">Já existe a escala de {periodLabel(conflict)} nesse período. Diminua o tempo ou escolha outra semana.</p>
          )}
          {peopleBlock}
          <div className="flex flex-wrap gap-2">
            <Button variant={assignments.length ? 'outline' : 'default'} onClick={handleGenerate} disabled={!!conflict || !guardianInputs.length || !floaterInputs.length}>
              <Shuffle className="h-4 w-4 mr-2" />{assignments.length ? 'Gerar outra combinação' : `Gerar escala de ${spanLabel(span)}`}
            </Button>
            <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
          </div>
          {!floaterInputs.length && <p className="text-xs text-muted-foreground">Abra "Quem participa" e marque quem cobre as folgas.</p>}
        </div>
      )}

      {nextStep}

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

      {parts.length > 1 && (
        <p className="rounded-md border border-sky-300 bg-sky-50 dark:bg-sky-950/40 px-3 py-2 text-sm">
          Esta escala vira o mês. A folha fecha no último dia: {parts.map((x, i) => (
            <span key={x.m}>{i > 0 && ', '}<strong>{x.n} folga(s) em {monthName(x.m)}</strong></span>
          ))}. {month ? `Aqui estão só as de ${monthName(month)}. Enviar e aprovar vale para a escala inteira.` : 'Depois de salvar, cada parte aparece no seu mês.'}
        </p>
      )}

      {assignments.length > 0 && (
        <>
                <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm overflow-x-auto">
                  {([['escala', 'Escala'], ['cobre', 'Quem cobre'], ['domingos', 'Domingos'], ['trocas', `Trocas de folga${swapRequests.filter((r) => r.status === 'open').length ? ` (${swapRequests.filter((r) => r.status === 'open').length})` : ''}`]] as const).map(([k, label]) => (
                    <button key={k} type="button" onClick={() => setResultTab(k as any)}
                      className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 font-medium ${resultTab === k ? 'bg-background shadow' : 'text-muted-foreground'}`}>{label}</button>
                  ))}
                </div>

                {resultTab === 'escala' && (<>
                {/* Escala */}
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm text-muted-foreground flex-1">Toque numa linha para trocar o dia, quem cobre, ou trocar com outro guardião.</p>
                      <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
                        {([['data', 'Lista por dia'], ['guardiao', 'Quadro por guardião']] as const).map(([k, label]) => (
                          <button key={k} type="button" onClick={() => setView(k)}
                            className={`rounded-md px-3 py-1 font-medium ${view === k ? 'bg-background shadow' : 'text-muted-foreground'}`}>{label}</button>
                        ))}
                      </div>
                    </div>
                  </CardHeader>
                  {view === 'data' ? (
                    <CardContent className="space-y-4">
                      {weeks.map((w) => {
                        const inWeek = shown.filter((a) => w.dates.includes(a.date))
                          .sort((a, b) => a.date.localeCompare(b.date) || nameOf(a.guardianId).localeCompare(nameOf(b.guardianId)));
                        const wk = month ? clipToMonth({ start_date: w.dates[0], end_date: w.dates[6] }, month) : { start_date: w.dates[0], end_date: w.dates[6] };
                        if (wk.start_date > wk.end_date) return null; // semana toda no outro mês
                        return (
                          <div key={w.index}>
                            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
                              {weekLabel(wk)}
                              {inWeek.length === 0 && <span className="normal-case font-normal"> — sem folgas geradas</span>}
                            </p>
                            {inWeek.length > 0 && (
                              <div className="overflow-x-auto rounded-md border">
                                <table className="w-full text-sm sm:min-w-[620px]">
                                  <thead>
                                    <tr className="text-left text-xs text-muted-foreground bg-muted/50">
                                      <th className="py-1.5 px-3 font-medium w-24 sm:w-36">Dia</th>
                                      <th className="py-1.5 px-3 font-medium">Quem folga</th>
                                      <th className="hidden sm:table-cell py-1.5 px-3 font-medium">Condomínio</th>
                                      <th className="hidden sm:table-cell py-1.5 px-3 font-medium">Quem cobre</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {inWeek.map((a, i) => {
                                      const weekend = [0, 6].includes(weekdayOf(a.date));
                                      const newDay = i === 0 || inWeek[i - 1].date !== a.date;
                                      return (
                                        <tr key={`${a.guardianId}|${a.date}`} onClick={() => openEdit(a.guardianId, w)}
                                          className={`cursor-pointer hover:bg-muted/50 ${newDay ? 'border-t' : ''} ${weekend ? 'bg-primary/5' : ''}`}>
                                          <td className="py-2 px-3 align-top sm:whitespace-nowrap font-medium">
                                            {newDay ? <>{dm(a.date)} <span className="text-muted-foreground font-normal">{WEEKDAY_FULL[weekdayOf(a.date)]}</span></> : ''}
                                          </td>
                                          <td className="py-2 px-3">{nameOf(a.guardianId)}
                                            <span className="block text-xs text-muted-foreground sm:hidden">{locationName(primaryLocationOf(a.guardianId))}</span>
                                            <span className="block text-xs text-sky-700 dark:text-sky-300 sm:hidden">cobre: {coverLabel(a)}</span>
                                          </td>
                                          <td className="hidden sm:table-cell py-2 px-3 text-muted-foreground">{locationName(primaryLocationOf(a.guardianId))}</td>
                                          <td className={`hidden sm:table-cell py-2 px-3 ${isPartnerSlot(a.floaterId) ? 'text-sky-700 dark:text-sky-300' : ''}`}>{coverLabel(a)}</td>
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
                              const a = shown.find((x) => x.guardianId === g.id && w.dates.includes(x.date));
                              const other = !a && assignments.find((x) => x.guardianId === g.id && w.dates.includes(x.date));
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
                                    ) : other ? <span className="text-xs">em {monthName(other.date)}: {dm(other.date)}</span> : '—'}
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

                </>)}

                {resultTab === 'cobre' && (<>
                {/* Agenda de quem cobre */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">Agenda de quem cobre</CardTitle>
                    <p className="text-xs text-muted-foreground">Onde cada folguista trabalha em cada dia, em ordem de data.</p>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {floaterInputs.map((f) => {
                      const mine = shown.filter((a) => a.floaterId === f.id)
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

                </>)}

                {resultTab === 'domingos' && (<>
                {/* Rodízio de domingos */}
                <Card>
                  <CardContent className="p-4 space-y-2">
                    <p className="font-semibold text-sm">Rodízio de domingos</p>
                    <div className="overflow-x-auto rounded-md border">
                      <table className="w-full text-sm min-w-[520px]">
                        <thead><tr className="text-left text-xs text-muted-foreground bg-muted/50">
                          <th className="py-1.5 px-3 font-medium">Guardião</th>
                          <th className="py-1.5 px-3 font-medium capitalize">{MONTH_NAMES[Number(lastMonth.slice(5)) - 1]}</th>
                          <th className="py-1.5 px-3 font-medium capitalize">{sunMonths.map((m) => MONTH_NAMES[Number(m.slice(5)) - 1]).join(" / ")}</th>
                          <th className="py-1.5 px-3 font-medium">Situação</th>
                        </tr></thead>
                        <tbody>
                          {guardianInputs.map((gi) => {
                            const h = sundayHist[gi.id] || { last: [], prev: [], other: [] };
                            const now = [...h.other, ...assignments.filter((a) => a.guardianId === gi.id && weekdayOf(a.date) === 0 && sunMonths.includes(a.date.slice(0, 7))).map((a) => a.date)].sort();
                            const prio = gi.sundayPriority === 0;
                            const twice = now.some((d, i) => i > 0 && now[i - 1].slice(0, 7) === d.slice(0, 7));
                            return (
                              <tr key={gi.id} className="border-t">
                                <td className="py-1.5 px-3">{gi.name}</td>
                                <td className="py-1.5 px-3">{h.last.length ? h.last.map(dm).join(', ') : '—'}</td>
                                <td className="py-1.5 px-3">{now.length ? now.map(dm).join(', ') : '—'}</td>
                                <td className="py-1.5 px-3">
                                  {twice ? <span className="text-red-700 dark:text-red-300 font-medium">2 domingos no mês — confira</span>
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

                </>)}

                {resultTab === 'trocas' && (<>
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
                </>)}

        </>
      )}

      {plan && peopleBlock}
      {plan && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={deletePlan} disabled={saving}>
            <Trash2 className="h-4 w-4 mr-2" />{month ? `Apagar esta escala inteira (${monthsOf(plan).map(monthName).join(' e ')})` : 'Apagar só esta escala'}
          </Button>
        </div>
      )}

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
    </div>
  );
}
