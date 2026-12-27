import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { shiftsOf, addHours, type CoverShift } from '@/lib/partnerReport';
import { toast } from 'sonner';
import { Clock, Plus, X, Loader2, Check } from 'lucide-react';

const t5 = (v: any) => (v ? String(v).slice(0, 5) : '');

/** Até que horas é o horário normal em cada condomínio. Passou disso = hora extra da parceira. */
export function OvertimeHoursCard({ locations, employees, onSaved }: {
  locations: any[];
  employees: any[];
  onSaved: () => Promise<unknown> | void;
}) {
  const [draft, setDraft] = useState<Record<string, CoverShift[]>>({});
  const [suggested, setSuggested] = useState<Record<string, CoverShift[]>>({});
  const [busy, setBusy] = useState(false);

  // Sugestão: o horário do guardião do condomínio (só para conferir e salvar).
  const guardians = useMemo(() => employees.filter((e) => e.is_active && !e.partner_id && e.type !== 'substitute'), [employees]);
  useEffect(() => {
    if (!guardians.length) return;
    let alive = true;
    supabase.from('fixed_schedules').select('employee_id, location_id, works, start_time, end_time')
      .in('employee_id', guardians.map((g) => g.id)).then(({ data }) => {
        if (!alive) return;
        const byLoc: Record<string, Map<string, string>> = {};
        (data || []).filter((f: any) => f.works && f.location_id && f.end_time).forEach((f: any) => {
          const m = (byLoc[f.location_id] ||= new Map());
          const s = t5(f.start_time);
          if (!m.has(s) || m.get(s)! < t5(f.end_time)) m.set(s, t5(f.end_time));
        });
        setSuggested(Object.fromEntries(Object.entries(byLoc).map(([id, m]) =>
          [id, [...m].map(([start, end]) => ({ start, end })).sort((a, b) => a.start.localeCompare(b.start))])));
      });
    return () => { alive = false; };
  }, [guardians]);

  const rowsOf = (l: any): CoverShift[] => {
    if (draft[l.id]) return draft[l.id];
    const saved = shiftsOf(l);
    return saved.length ? saved : suggested[l.id]?.length ? suggested[l.id] : [{ start: '', end: '' }];
  };
  const isSaved = (l: any) => !draft[l.id] && shiftsOf(l).length > 0;
  const change = (l: any, i: number, patch: Partial<CoverShift>) =>
    setDraft({ ...draft, [l.id]: rowsOf(l).map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  const pending = locations.filter((l) => !isSaved(l) && rowsOf(l).some((s) => s.end));

  const save = async () => {
    for (const l of pending) {
      const rows = rowsOf(l).filter((s) => s.start || s.end);
      if (rows.some((s) => !s.end)) { toast.error(`${l.name.trim()}: falta a hora em que termina.`); return; }
      if (rows.some((s) => s.extra !== undefined && (!Number.isInteger(s.extra) || s.extra < 0 || s.extra > 12))) { toast.error(`${l.name.trim()}: hora extra de 0 a 12 horas inteiras.`); return; }
      if (rows.length > 1 && rows.some((s) => !s.start)) { toast.error(`${l.name.trim()}: com dois turnos, preencha também a hora de início de cada um.`); return; }
    }
    setBusy(true);
    try {
      for (const l of pending) {
        // extra zerado não vai para o banco — só grava quando há hora extra prevista
        const rows = rowsOf(l).filter((s) => s.end).sort((a, b) => a.start.localeCompare(b.start))
          .map(({ start, end, extra }) => (extra ? { start, end, extra } : { start, end }));
        const one = rows.length === 1 ? rows[0] : null;
        const { data, error } = await supabase.from('locations').update({
          cover_shifts: rows, cover_start_time: one?.start || null, cover_end_time: one?.end || null,
        } as any).eq('id', l.id).select('id');
        if (error) throw error;
        if (!data?.length) throw new Error('sem permissão para alterar o condomínio');
      }
      await onSaved();
      setDraft({});
      toast.success('Horários salvos. O folguista passa a receber o horário com a hora extra, e o valor soma pelo ponto.');
    } catch (e: any) {
      toast.error(`Erro ao salvar: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card id="hora-extra">
      <CardContent className="p-4 space-y-3">
        <div>
          <p className="font-semibold flex items-center gap-2"><Clock className="h-4 w-4 text-primary" />Hora extra por condomínio</p>
          <p className="text-sm text-muted-foreground">
            Coloque o horário normal de cada um. Quem sair <strong>depois do fim</strong> ganha hora extra, e o valor soma sozinho no "A pagar".
            Se o condomínio costuma pedir hora extra, preencha <strong>+ extra</strong>: o folguista recebe no WhatsApp o horário já somado (17:00 + 1h = <strong>sai às 18:00</strong>), em vez do horário normal.
          </p>
        </div>
        <div className="divide-y rounded-md border">
          {locations.map((l) => {
            const rows = rowsOf(l);
            return (
              <div key={l.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 p-3">
                <div className="flex-1 min-w-[190px] pt-1.5">
                  <p className="text-sm font-medium">{l.name.trim()}</p>
                  {isSaved(l)
                    ? <p className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1"><Check className="h-3 w-3" />salvo</p>
                    : draft[l.id] ? <p className="text-xs text-amber-700 dark:text-amber-300">ainda não salvo</p>
                      : rows.some((s) => s.end) ? <p className="text-xs text-amber-700 dark:text-amber-300">sugestão pelo horário do guardião — confira e salve</p>
                        : <p className="text-xs text-muted-foreground">sem horário</p>}
                </div>
                <div className="space-y-1.5">
                  {rows.map((s, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <Input type="time" aria-label={`Início em ${l.name.trim()}`} className="w-[7.75rem] px-2 h-9" value={s.start} onChange={(e) => change(l, i, { start: e.target.value })} />
                      <span className="text-xs text-muted-foreground">até</span>
                      <Input type="time" aria-label={`Fim em ${l.name.trim()}`} className="w-[7.75rem] px-2 h-9 font-semibold" value={s.end} onChange={(e) => change(l, i, { end: e.target.value })} />
                      <span className="text-xs text-muted-foreground">+ extra</span>
                      <Input type="number" min={0} max={12} step={1} inputMode="numeric" aria-label={`Horas extras previstas em ${l.name.trim()}`}
                        className="w-[4.25rem] px-2 h-9" placeholder="0" value={s.extra ?? ''}
                        onChange={(e) => change(l, i, { extra: e.target.value === '' ? undefined : Math.max(0, Math.floor(Number(e.target.value))) })} />
                      <span className="text-xs text-muted-foreground">h</span>
                      {s.end && s.extra ? (
                        <span className="text-xs font-medium text-primary whitespace-nowrap">→ sai às {addHours(s.end, s.extra)}</span>
                      ) : null}
                      {rows.length > 1 && (
                        <button type="button" aria-label="Tirar turno" className="p-1 text-muted-foreground hover:text-destructive"
                          onClick={() => setDraft({ ...draft, [l.id]: rows.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></button>
                      )}
                    </div>
                  ))}
                  {rows.length < 3 && (
                    <button type="button" className="text-xs text-primary flex items-center gap-1" onClick={() => setDraft({ ...draft, [l.id]: [...rows, { start: '', end: '' }] })}>
                      <Plus className="h-3 w-3" />outro turno
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={save} disabled={busy || !pending.length}>
            {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}{pending.length ? 'Salvar horários' : 'Tudo salvo'}
          </Button>
          <p className="text-xs text-muted-foreground flex-1 min-w-[220px]">Conta hora cheia; faltando até a sua tolerância para completar, já vale 1h. O valor da hora fica em Editar, na empresa.</p>
        </div>
      </CardContent>
    </Card>
  );
}
