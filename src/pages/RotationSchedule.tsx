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
import { STATUS_INFO, monthLabel, periodLabel, spanLabel, todayIso, weeksIn, type PlanRow } from '@/lib/rotationPlans';
import { CalendarRange, ChevronDown, ChevronRight, Plus } from 'lucide-react';

/** Escala 5x2: uma lista de escalas; cada uma abre, fecha e tem o próprio envio. */
export default function RotationSchedule() {
  const { employees, loading: employeesLoading } = useEmployees();
  const { locations } = useLocations();
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [plans, setPlans] = useState<PlanRow[] | null>(null);
  const [error, setError] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null); // id da escala, 'new' ou nada
  const [showPast, setShowPast] = useState(false);
  const dirty = useRef(false);
  const firstLoad = useRef(true);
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
      setPlans(list);
      setError(false);
      if (firstLoad.current) {
        firstLoad.current = false;
        // Abre a que está esperando uma decisão sua
        const live = list.filter((p) => p.end_date >= todayIso());
        setOpenId((live.find((p) => p.status === 'partner_confirmed') ?? live.find((p) => p.status === 'draft'))?.id ?? null);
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
    setOpenId(id);
  };

  const today = todayIso();
  const live = (plans || []).filter((p) => p.end_date >= today);
  const past = (plans || []).filter((p) => p.end_date < today).reverse();
  const months = [...new Set(live.map((p) => p.start_date.slice(0, 7)))];

  const card = (p: PlanRow) => {
    const open = openId === p.id;
    const offs = p.day_offs || [];
    const missing = offs.filter((o) => o.partner_id && !o.substitute_id).length;
    const st = STATUS_INFO[p.status];
    return (
      <Card key={p.id} className={open ? 'border-primary/50 shadow-md' : ''}>
        <button type="button" onClick={() => toggle(p.id)} aria-expanded={open}
          className="flex w-full items-center gap-3 rounded-lg p-4 text-left hover:bg-muted/40">
          {open ? <ChevronDown className="h-5 w-5 shrink-0 text-primary" /> : <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">Escala de {periodLabel(p)}</span>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {spanLabel(weeksIn(p))} · {offs.length} folga(s) extra(s)
              {p.start_date <= today && p.end_date >= today ? ' · acontecendo agora' : ''}
              {missing > 0 && p.end_date >= today ? ` · ${missing} dia(s) sem funcionário da parceira` : ''}
            </span>
          </span>
          <span className="hidden sm:block text-xs text-muted-foreground">{open ? 'Fechar' : 'Abrir'}</span>
        </button>
        {open && companyId && (
          <CardContent className="border-t pt-4">
            <PlanEditor key={`${p.id}|${p.updated_at}`} plan={p} plans={plans || []} companyId={companyId}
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
                {live.filter((p) => p.start_date.startsWith(m)).map(card)}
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
