import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { shiftsOf, addHours, type CoverShift } from '@/lib/partnerReport';
import { toast } from 'sonner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Clock, Plus, X, Loader2, Check, Split } from 'lucide-react';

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
  // ---- Condomínio com mais de uma piscina: cada uma com o seu horário e o seu guardião
  const guardiansAt = (l: any) => guardians.filter((g) => (g.locations || []).some((x: any) => x.location_id === l.id));
  const isSplit = (l: any) => rowsOf(l).some((s) => s.guardian_ids);
  const split = (l: any) => {
    const base = rowsOf(l)[0];
    const people = guardiansAt(l);
    const rows = people.map((g) => ({ start: base.start, end: base.end, extra: base.extra, name: '', guardian_ids: [g.id] }));
    setDraft({ ...draft, [l.id]: rows });
  };
  const unsplit = (l: any) => {
    const { start, end, extra } = rowsOf(l)[0];
    setDraft({ ...draft, [l.id]: [{ start, end, extra }] });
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
      if (isSplit(l)) {
        if (rows.some((s) => !s.name?.trim())) { toast.error(`${l.name.trim()}: dê um nome para cada piscina.`); return; }
        if (rows.some((s) => !s.guardian_ids?.length)) { toast.error(`${l.name.trim()}: escolha quem trabalha em cada piscina.`); return; }
        const ids = rows.flatMap((s) => s.guardian_ids || []);
        if (new Set(ids).size !== ids.length) { toast.error(`${l.name.trim()}: o mesmo guardião está em duas piscinas.`); return; }
      }
      if (rows.length > 1 && rows.some((s) => !s.start)) { toast.error(`${l.name.trim()}: com mais de um horário, preencha também a hora de início de cada um.`); return; }
    }
    setBusy(true);
    try {
      for (const l of pending) {
        // extra zerado não vai para o banco — só grava quando há hora extra prevista
        const rows = rowsOf(l).filter((s) => s.end).sort((a, b) => a.start.localeCompare(b.start))
          .map(({ start, end, extra, name, guardian_ids }) => ({
            start, end, ...(extra ? { extra } : {}),
            ...(guardian_ids?.length ? { name: name?.trim(), guardian_ids } : {}),
          }));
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
                    <div key={i} className={isSplit(l) ? 'rounded-md border bg-muted/30 p-2.5 space-y-2' : ''}>
                    {isSplit(l) && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Input aria-label={`Nome da piscina ${i + 1}`} placeholder="Nome (ex.: Piscina quente)" maxLength={40} className="h-9 w-48 font-medium"
                          value={s.name ?? ''} onChange={(e) => change(l, i, { name: e.target.value })} />
                        <span className="text-xs text-muted-foreground">guardião</span>
                        <Select value={s.guardian_ids?.[0] ?? ''} onValueChange={(v) => change(l, i, { guardian_ids: [v] })}>
                          <SelectTrigger className="h-9 w-44" aria-label={`Guardião da piscina ${i + 1}`}><SelectValue placeholder="Escolher…" /></SelectTrigger>
                          <SelectContent>{guardiansAt(l).map((g) => <SelectItem key={g.id} value={g.id}>{(g.profile?.name || 'Guardião').split(' ')[0]}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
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
                        <button type="button" aria-label={isSplit(l) ? 'Tirar piscina' : 'Tirar turno'} className="p-1 text-muted-foreground hover:text-destructive"
                          onClick={() => setDraft({ ...draft, [l.id]: rows.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></button>
                      )}
                    </div>
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {rows.length < 4 && (
                      <button type="button" className="text-xs text-primary flex items-center gap-1"
                        onClick={() => setDraft({ ...draft, [l.id]: [...rows, isSplit(l) ? { start: '', end: '', name: '', guardian_ids: [] } : { start: '', end: '' }] })}>
                        <Plus className="h-3 w-3" />{isSplit(l) ? 'outra piscina' : 'outro turno'}
                      </button>
                    )}
                    {isSplit(l) ? (
                      <button type="button" className="text-xs text-muted-foreground underline" onClick={() => unsplit(l)}>juntar num horário só</button>
                    ) : guardiansAt(l).length > 1 && (
                      <button type="button" className="text-xs text-primary flex items-center gap-1" onClick={() => split(l)}>
                        <Split className="h-3 w-3" />dividir por piscina
                      </button>
                    )}
                  </div>
                  {isSplit(l) && guardiansAt(l).filter((g) => !rows.some((s) => s.guardian_ids?.includes(g.id))).map((g) => (
                    <p key={g.id} className="text-xs text-amber-700 dark:text-amber-300">{g.profile?.name?.split(' ')[0]} ainda não está em nenhuma piscina.</p>
                  ))}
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
