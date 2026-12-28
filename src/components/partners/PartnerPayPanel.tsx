import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { spMinutesOfDay } from '@/lib/overtime';
import { computePartnerPay, brl, type PartnerRates, type PayResult } from '@/lib/partnerReport';
import { ChevronDown, ChevronRight } from 'lucide-react';

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const todaySp = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
const dayLabel = (d: string) => `${WD[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
const hhmm = (iso?: string) => {
  if (!iso) return '—';
  const m = spMinutesOfDay(iso);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const lastMonths = () => {
  const [y, m] = todaySp().split('-').map(Number);
  return Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
};
const REFRESH_MS = 30000;

/** Quanto pagar à parceira, ao vivo: só dia escalado E com ponto batido. */
export function PartnerPayPanel({ partner, employees, locations, companyId }: {
  partner: PartnerRates & { id: string };
  employees: any[];
  locations: any[];
  companyId: string | null;
}) {
  const [month, setMonth] = useState(todaySp().slice(0, 7));
  const [pay, setPay] = useState<PayResult | null>(null);
  const [error, setError] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [showOutside, setShowOutside] = useState(false);

  const nameOf = (id: string | null) => (id && employees.find((e) => e.id === id)?.profile?.name) || 'Funcionário';

  const load = useCallback(async () => {
    try {
      const [y, m] = month.split('-').map(Number);
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const { data: cov, error: e1 } = await supabase.from('day_offs' as any)
        .select('date, employee_id, cover_location_id, substitute_id, rotation_plans!inner(status)')
        .eq('partner_id', partner.id).eq('rotation_plans.status', 'published')
        .gte('date', `${month}-01`).lte('date', last);
      if (e1) throw e1;
      const coverages = (cov || []).map((c: any) => ({ date: c.date, location_id: c.cover_location_id, substitute_id: c.substitute_id, guardian_id: c.employee_id }));
      // Equipe atual + quem cobriu e depois saiu da equipe
      const ids = [...new Set([
        ...employees.filter((e) => e.partner_id === partner.id).map((e) => e.id),
        ...coverages.map((c) => c.substitute_id).filter(Boolean),
      ])] as string[];
      const [recs, hols, cfg] = await Promise.all([
        ids.length
          ? supabase.from('clock_records').select('employee_id, type, timestamp, location_id').in('employee_id', ids)
            .gte('timestamp', new Date(Date.UTC(y, m - 1, 1, 3)).toISOString())
            .lt('timestamp', new Date(Date.UTC(y, m, 1, 3)).toISOString()).order('timestamp')
          : Promise.resolve({ data: [], error: null } as any),
        supabase.from('holidays' as any).select('date, name').eq('company_id', companyId).gte('date', `${month}-01`).lte('date', last),
        supabase.from('overtime_config' as any).select('tolerance_minutes').eq('company_id', companyId).maybeSingle(),
      ]);
      if (recs.error) throw recs.error;
      setPay(computePartnerPay({
        punches: (recs.data || []) as any,
        coverages,
        locations,
        holidays: new Map((hols.data || []).map((h: any) => [h.date, h.name])),
        rates: partner,
        toleranceMinutes: Number((cfg.data as any)?.tolerance_minutes ?? 15),
        today: todaySp(),
      }));
      setError(false);
      setUpdatedAt(new Date());
    } catch (e) {
      console.error('Pagamento da parceira:', e);
      setError(true);
    }
  }, [partner, employees, locations, companyId, month]);

  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [load]);

  if (!pay) {
    return error
      ? <p className="text-sm text-destructive">Não consegui carregar o valor a pagar. <button type="button" className="underline" onClick={load}>Tentar de novo</button></p>
      : <Skeleton className="h-32 w-full" />;
  }

  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const t = pay.totals;
  const paid = pay.days.filter((d) => d.counts);
  const outside = pay.days.filter((d) => !d.counts);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-[180px]">
          <p className="text-xs text-muted-foreground">A pagar em {MONTHS[Number(month.slice(5)) - 1]}</p>
          <p className="text-3xl font-bold text-primary">{brl(t.total)}</p>
          <p className="text-xs font-medium">Folha de 01/{month.slice(5)} a {lastDay}/{month.slice(5)} · {todaySp().slice(0, 7) > month ? 'mês fechado' : `fecha em ${lastDay}/${month.slice(5)}`}</p>
          <p className="text-xs text-muted-foreground">
            {[
              partner.pay_mode === 'mensal'
                ? `${plural(t.days, 'dia trabalhado', 'dias trabalhados')} · valor do mês ${brl(t.base)}`
                : `${plural(t.days, 'diária', 'diárias')} × ${brl(Number(partner.daily_rate || 0))} = ${brl(t.base)}`,
              t.holidayDays ? `adicional de ${plural(t.holidayDays, 'feriado', 'feriados')} = ${brl(t.holidayValue)}` : '',
              t.extraHours ? `${t.extraHours}h extra = ${brl(t.overtimeValue)}` : '',
            ].filter(Boolean).join(' + ')}
          </p>
        </div>
        <Select value={month} onValueChange={(v) => { setPay(null); setMonth(v); }}>
          <SelectTrigger className="w-44 h-9 bg-background"><SelectValue /></SelectTrigger>
          <SelectContent>
            {lastMonths().map((mm) => <SelectItem key={mm} value={mm} className="capitalize">{MONTHS[Number(mm.slice(5)) - 1]} de {mm.slice(0, 4)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {paid.length > 0 && (
        <div className="overflow-x-auto rounded-md border bg-background">
          <table className="w-full text-sm min-w-[560px]">
            <thead><tr className="text-left text-xs text-muted-foreground bg-muted/50">
              <th className="py-1.5 px-3 font-medium">Dia</th><th className="py-1.5 px-3 font-medium">Quem trabalhou</th>
              <th className="py-1.5 px-3 font-medium">Condomínio</th><th className="py-1.5 px-3 font-medium">Entrada → Saída</th>
              <th className="py-1.5 px-3 font-medium">Observação</th>
            </tr></thead>
            <tbody>
              {paid.map((d) => (
                <tr key={`${d.employeeId}|${d.date}`} className="border-t">
                  <td className="py-1.5 px-3 whitespace-nowrap font-medium">{dayLabel(d.date)}</td>
                  <td className="py-1.5 px-3">{nameOf(d.employeeId)}</td>
                  <td className="py-1.5 px-3 text-muted-foreground">{d.location}</td>
                  <td className="py-1.5 px-3 font-mono whitespace-nowrap">{hhmm(d.entry)} → {hhmm(d.exit)}</td>
                  <td className="py-1.5 px-3 text-xs">
                    {d.workingNow && <span className="text-emerald-700 dark:text-emerald-300 font-medium">trabalhando agora</span>}
                    {d.missingExit && <span className="text-amber-700 dark:text-amber-300">faltou bater a saída</span>}
                    {[d.holiday && `feriado: ${d.holiday}${d.counts ? ` (+${brl(d.holidayExtra)})` : ''}`, d.extraHours && `${d.extraHours}h extra (+${brl(d.extraHours * Number(partner.overtime_hour_rate || 0))})`, d.covers > 1 && `cobriu ${d.covers} folgas`]
                      .filter(Boolean).map((x) => <span key={String(x)} className="block text-muted-foreground">{x}</span>)}
                    {d.noEndTime && <a href="#hora-extra" className="block text-amber-700 dark:text-amber-300 underline">defina o horário para somar a hora extra</a>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pay.unworked.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 p-3 space-y-1.5">
          <p className="text-sm font-medium">Escalado, mas sem ponto — não entra na conta</p>
          {pay.unworked.map((u, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="flex-1 min-w-[200px]">
                {dayLabel(u.date)} · {u.location} · {u.employeeId ? nameOf(u.employeeId) : 'ninguém definido'}{u.isToday ? ' (hoje, ainda não bateu)' : ''}
              </span>
              {u.employeeId && (
                <Button size="sm" variant="outline" className="h-7 bg-background" asChild>
                  <Link to={`/employee-history/${u.employeeId}`}>Lançar ponto por ele</Link>
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {outside.length > 0 && (
        <div>
          <button type="button" onClick={() => setShowOutside(!showOutside)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            {showOutside ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            {plural(outside.length, 'dia', 'dias')} com ponto fora da escala da parceira (não {outside.length === 1 ? 'entra' : 'entram'} na conta)
          </button>
          {showOutside && (
            <ul className="mt-1 pl-5 text-xs text-muted-foreground space-y-0.5">
              {outside.map((d) => <li key={`${d.employeeId}|${d.date}`}>{dayLabel(d.date)} · {nameOf(d.employeeId)} · {d.location} · {hhmm(d.entry)} → {hhmm(d.exit)}</li>)}
            </ul>
          )}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {pay.upcoming > 0 && `Ainda ${pay.upcoming === 1 ? 'falta 1 folga' : `faltam ${pay.upcoming} folgas`} neste mês (só ${pay.upcoming === 1 ? 'entra' : 'entram'} quando baterem o ponto). `}
        {error ? 'Sem conexão: mostrando o último valor.' : `O que passar do dia ${lastDay} entra na folha do mês seguinte. Atualiza sozinho${updatedAt ? ` · ${updatedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}.`}
      </p>
    </div>
  );
}
