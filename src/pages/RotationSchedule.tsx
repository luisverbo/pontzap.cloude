import { useState, useEffect, useCallback, useRef } from 'react';
import { MainLayout } from '@/components/layout/MainLayout';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { MasterCompanyNotice } from '@/components/MasterCompanyNotice';
import { PlanEditor } from '@/components/rotation/PlanEditor';
import { supabase } from '@/integrations/supabase/client';
import { useEmployees } from '@/hooks/useEmployees';
import { useLocations } from '@/hooks/useLocations';
import { getCompanyScope, NO_COMPANY_ID } from '@/lib/companyScope';
import { STATUS_INFO, clipToMonth, monthLabel, monthName, monthsOf, periodLabel, todayIso, type PlanRow } from '@/lib/rotationPlans';
import { CalendarRange, ChevronDown, ChevronRight, Plus } from 'lucide-react';

/** Uma escala dentro de um mês. A que vira o mês aparece nos dois, cada um com os seus dias. */
interface Piece { key: string; plan: PlanRow; month: string; start_date: string; end_date: string; days: NonNullable<PlanRow['day_offs']> }
const piecesOf = (p: PlanRow): Piece[] => {
  const offs = p.day_offs || [];
  return monthsOf(p).map((month) => ({
    key: `${p.id}|${month}`, plan: p, month, ...clipToMonth(p, month), days: offs.filter((o) => o.date.startsWith(month)),
  })).filter((x) => x.days.length > 0 || !offs.length);
};

/** Escala 5x2: uma lista de escalas; cada uma abre, fecha e tem o próprio envio. */
export default function RotationSchedule() {
  const { employees, loading: employeesLoading } = useEmployees();
  const { locations } = useLocations();
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [plans, setPlans] = useState<PlanRow[] | null>(null);
  const [error, setError] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null); // `${escala}|${mês}`, 'new' ou nada
  const [showPast, setShowPast] = useState(false);
  const dirty = useRef(false);
  const firstLoad = useRef(true);
  const latest = useRef<PlanRow[]>([]);
  const setDirty = useCallback((v: boolean) => { dirty.current = v; }, []);

  const load = useCallback(async () => {
    try {
      const scope = await getCompanyScope();
      const cid = scope.companyId === NO_COMPANY_ID ? null : scope.companyId;
      setCompanyId(cid);
      if (!cid) { setPlans([]); return; }
      const { data, error: err } = await supabase.from('rotation_plans' as any)
        .select('id, status, start_date, end_date, updated_at, published_at, partner_sent_at, partner_confirmed_at, partner_note, partner_changes, config, warnings, day_offs(date, partner_id, substitute_id)')
        .eq('company_id', cid).order('start_date', { ascending: true });
      if (err) throw err;
      const list = (data || []) as unknown as PlanRow[];
      latest.current = list;
      setPlans(list);
      setError(false);
      if (firstLoad.current) {
        firstLoad.current = false;
        // Abre a que está esperando uma decisão sua
        const live = list.flatMap(piecesOf).filter((x) => x.end_date >= todayIso());
        setOpenId((live.find((x) => x.plan.status === 'partner_confirmed') ?? live.find((x) => x.plan.status === 'draft'))?.key ?? null);
      }
    } catch (e) {
      console.error('Escalas 5x2:', e);
      setError(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Voltou para a aba: mostra se a parceira respondeu (sem perder o que está sendo editado)
  useEffect(() => {
    const onFocus = () => { if (!dirty.current) load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const toggle = (id: string) => {
    if (dirty.current && !window.confirm('Há mudanças não salvas nesta escala. Fechar e perder as mudanças?')) return;
    dirty.current = false;
    setOpenId(openId === id ? null : id);
  };
  const onChanged = async (id: string | null) => {
    await load();
    const mine = latest.current.filter((p) => p.id === id).flatMap(piecesOf);
    // Continua no mesmo mês; escala nova abre no primeiro mês dela
    setOpenId((cur) => (mine.find((x) => x.key === cur) ?? mine[0])?.key ?? null);
  };

  const today = todayIso();
  const pieces = (plans || []).flatMap(piecesOf);
  const live = pieces.filter((x) => x.end_date >= today);
  const past = pieces.filter((x) => x.end_date < today).reverse();
  const months = [...new Set(live.map((x) => x.month))].sort();

  const card = (x: Piece) => {
    const p = x.plan;
    const open = openId === x.key;
    const missing = x.days.filter((o) => o.partner_id && !o.substitute_id).length;
    const all = piecesOf(p);
    const at = all.findIndex((y) => y.key === x.key);
    const st = STATUS_INFO[p.status];
    return (
      <Card key={x.key} className={open ? 'border-primary/50 shadow-md' : ''}>
        <button type="button" onClick={() => toggle(x.key)} aria-expanded={open}
          className="flex w-full items-center gap-3 rounded-lg p-4 text-left hover:bg-muted/40">
          {open ? <ChevronDown className="h-5 w-5 shrink-0 text-primary" /> : <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">Escala de {periodLabel(x)}</span>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {x.days.length} folga(s) extra(s) · folha de {monthName(x.month)}
              {at > 0 ? ` · continuação de ${monthName(all[at - 1].month)}` : ''}
              {all[at + 1] ? ` · continua em ${monthName(all[at + 1].month)}` : ''}
              {x.start_date <= today && x.end_date >= today ? ' · acontecendo agora' : ''}
              {missing > 0 && x.end_date >= today ? ` · ${missing} dia(s) sem funcionário da parceira` : ''}
            </span>
          </span>
          <span className="hidden sm:block text-xs text-muted-foreground">{open ? 'Fechar' : 'Abrir'}</span>
        </button>
        {open && companyId && (
          <CardContent className="border-t pt-4">
            <PlanEditor key={`${x.key}|${p.updated_at}`} plan={p} month={all.length > 1 ? x.month : undefined} plans={plans || []} companyId={companyId}
              employees={employees} locations={locations} onChanged={onChanged} onDirty={setDirty} />
          </CardContent>
        )}
      </Card>
    );
  };

  return (
    <MainLayout>
      <div className="max-w-5xl mx-auto space-y-5 animate-fade-in pb-6">
        <PageHeader
          icon={<CalendarRange className="h-6 w-6" />}
          title="Escala 5x2"
          description="Folga extra da semana de cada guardião e quem cobre"
          actions={openId !== 'new' && companyId ? <Button onClick={() => toggle('new')} disabled={!plans || employeesLoading}><Plus className="h-4 w-4 mr-2" />Nova escala</Button> : undefined}
        />
        <MasterCompanyNotice />

        {error && (
          <p className="text-sm text-destructive">Não consegui carregar as escalas. <button type="button" className="underline" onClick={load}>Tentar de novo</button></p>
        )}
        {(!plans && !error) || employeesLoading ? (
          <div className="space-y-3">{[1, 2].map((i) => <Skeleton key={i} className="h-20 w-full rounded-lg" />)}</div>
        ) : plans && (
          <>
            {openId === 'new' && companyId && (
              <Card className="border-primary/50 shadow-md">
                <CardContent className="p-4 space-y-4">
                  <p className="font-semibold">Nova escala</p>
                  <PlanEditor key="new" plan={null} plans={plans} companyId={companyId} employees={employees} locations={locations}
                    onChanged={onChanged} onDirty={setDirty} onCancel={() => toggle('new')} />
                </CardContent>
              </Card>
            )}
            {live.length === 0 && openId !== 'new' && companyId && (
              <Card><CardContent className="p-8 text-center text-sm text-muted-foreground">
                Nenhuma escala em andamento. Clique em <strong>Nova escala</strong> para montar a próxima.
              </CardContent></Card>
            )}
            {months.map((m) => (
              <section key={m} className="space-y-2">
                <h2 className="text-sm font-semibold text-muted-foreground first-letter:uppercase">{monthLabel(m)}</h2>
                {live.filter((x) => x.month === m).map(card)}
              </section>
            ))}
            {past.length > 0 && (
              <section className="space-y-2">
                <button type="button" onClick={() => setShowPast(!showPast)} aria-expanded={showPast} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                  {showPast ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}Escalas que já terminaram ({past.length})
                </button>
                {showPast && past.map(card)}
              </section>
            )}
          </>
        )}
      </div>
    </MainLayout>
  );
}
