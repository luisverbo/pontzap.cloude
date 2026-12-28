import { Fragment, useState, useEffect, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { Loader2, Lock, CheckCircle2, Clock, ChevronDown, ChevronRight, Download, Shuffle, Plus, Send } from 'lucide-react';
import { solveRotation, weeksFrom } from '@/lib/rotationSolver';

/**
 * Portal da empresa parceira — /parceiro/:token
 * O dono abre o link, digita o PIN, vê as coberturas da empresa dele e, com a
 * escala em análise, escolhe o folguista de cada dia e confirma.
 */

interface Slot { id: string; date: string; guardian?: string; guardian_off?: number[]; location: string; start: string | null; end: string | null; hours?: string | null; employee_id: string | null; employee_name: string | null }
interface Plan { id: string; month: string; month_label: string; start_date: string; end_date: string; status: string; editable: boolean; partner_note: string | null; slots: Slot[] }
interface Perms { can_add_staff: boolean; sees_overtime: boolean; sees_values: boolean }
interface Data { partner_name: string; company_name: string | null; company_phone: string | null; owner_mode?: boolean; perms?: Perms; staff: { id: string; name: string }[]; plans: Plan[]; taken?: { start_date: string; end_date: string }[] }
interface PunchDay { date: string; employee: string; location: string; entry: string | null; exit: string | null; holiday: string | null; complete: boolean; working_now?: boolean; counts?: boolean; extra_hours?: number }
interface Punches {
  month: string; days: PunchDay[];
  totals: { days: number; holiday_days: number; extra_hours?: number };
  values?: { pay_mode: string; daily_rate: number; monthly_rate: number; overtime_hour_rate: number; holiday_rate: number; normal_days: number; special_days?: number; base: number; holiday_value: number; overtime_value: number; total: number };
}
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const thisMonth = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 7);
const lastMonths = () => {
  const [y, m] = thisMonth().split('-').map(Number);
  return Array.from({ length: 4 }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
};

const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const dayLabel = (d: string) => `${WD[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
const STATUS: Record<string, { label: string; cls: string }> = {
  partner_review: { label: 'Sua vez: escolha e envie de volta', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100' },
  partner_confirmed: { label: 'Enviada · esperando a empresa aprovar', cls: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100' },
  published: { label: 'Aprovada', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100' },
};
const WD_FULL = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
/** Escala aprovada em PDF (A4) para imprimir ou repassar. */
async function downloadPlanPdf(plan: Plan, partnerName: string, companyName: string | null) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const header = () => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
    doc.text('Escala de coberturas', 14, 16);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    doc.text(plan.month_label, W - 14, 16, { align: 'right' });
    doc.setFontSize(9);
    doc.text(`${partnerName}${companyName ? `  ·  contratante: ${companyName}` : ''}`, 14, 22);
    doc.setDrawColor(200); doc.line(14, 25, W - 14, 25);
    doc.setFillColor(240, 240, 240); doc.rect(14, 28, W - 28, 7, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
    doc.text('Dia', 16, 33); doc.text('Condomínio', 52, 33); doc.text('Horário', 122, 33); doc.text('Funcionário', 150, 33);
    doc.setFont('helvetica', 'normal');
    return 40;
  };
  let y = header();
  const slots = [...plan.slots].sort((a, b) => a.date.localeCompare(b.date) || a.location.localeCompare(b.location));
  slots.forEach((s, i) => {
    if (y > H - 18) { doc.addPage(); y = header(); }
    const wd = new Date(`${s.date}T12:00:00Z`).getUTCDay();
    if (wd === 0 || wd === 6) { doc.setFillColor(236, 247, 245); doc.rect(14, y - 4.5, W - 28, 6.5, 'F'); }
    else if (i % 2) { doc.setFillColor(250, 250, 250); doc.rect(14, y - 4.5, W - 28, 6.5, 'F'); }
    doc.setFontSize(9);
    doc.text(`${s.date.slice(8, 10)}/${s.date.slice(5, 7)}  ${WD_FULL[wd]}`, 16, y);
    doc.text(doc.splitTextToSize(s.location, 66)[0], 52, y);
    const hours = (s.hours || '—').replace(' ou ', ' / ');
    if (hours.length > 14) { // dois turnos, piscina ou hora extra: letra menor em 2 linhas
      doc.setFontSize(5.5);
      const lines: string[] = doc.splitTextToSize(hours, 27).slice(0, 3);
      doc.text(lines, 122, y - (lines.length - 1) * 1.1);
    } else doc.text(hours, 122, y);
    doc.setFontSize(9);
    doc.text(doc.splitTextToSize(s.employee_name || 'a definir', 44)[0], 150, y);
    y += 6.5;
  });
  doc.setFontSize(9); doc.setFont('helvetica', 'bold');
  doc.text(`Total: ${slots.length} dia(s) de cobertura`, 14, y + 4);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(120);
  doc.text(`Escala aprovada · gerado pelo PONTZAP em ${new Date().toLocaleString('pt-BR')}`, W / 2, H - 6, { align: 'center' });
  doc.save(`escala-${plan.start_date}.pdf`);
}

interface CtxGuardian { id: string; name: string; location_id: string | null; location: string; off_weekdays: number[]; blocked: string[]; sundays?: string[] }
interface Draft { guardianId: string; date: string; employeeId: string | null }
const addDaysIso = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const mondayIso = (d: string) => addDaysIso(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
const weekOf = (d: string) => Array.from({ length: 7 }, (_, i) => addDaysIso(mondayIso(d), i));
const nextMondayIso = () => {
  const t = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
  return addDaysIso(t, (8 - new Date(`${t}T12:00:00Z`).getUTCDay()) % 7);
};
const PIN_KEY = (t: string) => `pontzap-partner-pin-${t.slice(0, 12)}`;

/** authMode: dono logado no app (sem link/PIN) — usado em /minha-parceira. */
export default function PartnerPortal({ authMode = false, embedded }: { authMode?: boolean; embedded?: (node: React.ReactNode) => React.ReactNode }) {
  const params = useParams();
  const token = authMode ? '' : (params.token || '');
  const [tab, setTab] = useState<'escala' | 'pontos' | 'equipe'>('escala');
  const [punchMonth, setPunchMonth] = useState(thisMonth());
  const [punches, setPunches] = useState<Punches | null>(null);
  const [staffForm, setStaffForm] = useState({ name: '', email: '', phone: '', password: '' });
  const [pin, setPin] = useState(() => { try { return sessionStorage.getItem(PIN_KEY(token)) || ''; } catch { return ''; } });
  const [pinInput, setPinInput] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [needsPin, setNeedsPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const call = useCallback(async (body: Record<string, unknown>, usePin = pin) => {
    const { data: res, error: err } = await supabase.functions.invoke('partner-portal', {
      body: authMode ? body : { token, pin: usePin, ...body },
    });
    let payload: any = res;
    if (err) { try { payload = await (err as any).context?.json?.(); } catch { payload = { error: err.message }; } }
    return payload || {};
  }, [token, pin, authMode]);

  const load = useCallback(async (usePin = pin) => {
    setLoading(true);
    const r = await call({ action: 'load' }, usePin);
    setLoading(false);
    if (r.needs_pin) { setNeedsPin(true); setData(null); if (r.error && usePin) setError(r.error); return; }
    if (r.error) { setError(r.error); return; }
    setError(null);
    setNeedsPin(false);
    setData(r);
    if (!authMode) { try { sessionStorage.setItem(PIN_KEY(token), usePin); } catch { /* ignore */ } }
  }, [call, pin, token]);

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tab !== 'pontos' || !data) return;
    let alive = true;
    setPunches(null);
    call({ action: 'punches', month: punchMonth }).then((r) => {
      if (!alive) return;
      if (r.error) { toast.error(r.error); return; }
      setPunches(r);
    });
    return () => { alive = false; };
  }, [tab, punchMonth, data?.partner_name]); // eslint-disable-line react-hooks/exhaustive-deps

  const addStaff = async () => {
    setSaving('staff');
    const r = await call({ action: 'add_staff', ...staffForm });
    setSaving(null);
    if (r.error) { toast.error(r.error); return; }
    toast.success('Funcionário cadastrado. Ele já pode entrar no app com o e-mail e a senha.');
    setStaffForm({ name: '', email: '', phone: '', password: '' });
    await load();
  };

  // ---------------- criar escala
  const [builder, setBuilder] = useState(false);
  const [bStart, setBStart] = useState('');
  const [bSpan, setBSpan] = useState('1');
  const [openPlans, setOpenPlans] = useState<Record<string, boolean>>({});
  const [ctx, setCtx] = useState<{ guardians: CtxGuardian[] } | null>(null);
  const [draft, setDraft] = useState<Draft[] | null>(null);
  const [bNote, setBNote] = useState('');
  // Semanas livres: as que já têm escala não aparecem para escolher
  const isTaken = (from: string, to: string) => (data?.taken || []).some((t) => t.start_date <= to && t.end_date >= from);
  const startOptions = Array.from({ length: 12 }, (_, i) => addDaysIso(nextMondayIso(), i * 7));
  const startMonday = bStart || startOptions.find((m) => !isTaken(m, addDaysIso(m, 6))) || startOptions[0];
  const chosenWeeks = weeksFrom(startMonday, Number(bSpan));
  const bEnd = chosenWeeks[chosenWeeks.length - 1].dates[6];
  const bConflict = isTaken(startMonday, bEnd);

  const generate = async () => {
    if (bConflict) return;
    setSaving('gen');
    const r = await call({ action: 'plan_context', weekStarts: chosenWeeks.map((w) => w.dates[0]) });
    setSaving(null);
    if (r.error) { toast.error(r.error); return; }
    const guardians: CtxGuardian[] = r.guardians || [];
    if (!guardians.length) { toast.error('Nenhum guardião liberado para a sua empresa cobrir. Fale com a empresa.'); return; }
    setCtx({ guardians });
    const staffN = Math.max(1, (data?.staff || []).length);
    const period = new Set(chosenWeeks.flatMap((w) => w.dates));
    const sunMonths = [...new Set(chosenWeeks.map((w) => w.dates[6].slice(0, 7)))];
    const [yy, mm] = sunMonths[0].split('-').map(Number);
    const lastM = new Date(Date.UTC(yy, mm - 2, 1)).toISOString().slice(0, 7);
    const prevM = new Date(Date.UTC(yy, mm - 3, 1)).toISOString().slice(0, 7);
    const res = solveRotation(startMonday.slice(0, 7),
      guardians.map((g) => {
        const sun = g.sundays || [];
        const last = sun.filter((d) => d.startsWith(lastM)).length;
        const prev = sun.filter((d) => d.startsWith(prevM)).length;
        return {
          id: g.id, name: g.name, locationId: g.location_id, offWeekdays: g.off_weekdays, blockedDates: g.blocked,
          sundaysUsed: sun.filter((d) => sunMonths.includes(d.slice(0, 7)) && !period.has(d)),
          sundayPriority: last ? 2 * last + prev : 0,
        };
      }),
      [{ id: 'empresa', name: data?.partner_name || 'Empresa', daysPerWeek: 7, offWeekdays: [], perDay: Math.max(staffN, Math.ceil(guardians.length / 5)), company: true }],
      { weeks: chosenWeeks });
    setDraft(res.assignments.filter((a) => period.has(a.date))
      .map((a) => ({ guardianId: a.guardianId, date: a.date, employeeId: null }))
      .sort((a, b) => a.date.localeCompare(b.date)));
  };

  const submitDraft = async () => {
    if (!draft) return;
    setSaving('submit');
    const r = await call({ action: 'submit_plan', weekStarts: chosenWeeks.map((w) => w.dates[0]), assignments: draft, note: bNote });
    setSaving(null);
    if (r.error) { toast.error(r.error); return; }
    toast.success('Escala enviada para a empresa aprovar.');
    setBuilder(false); setDraft(null); setBNote('');
    await load();
  };

  const move = async (slot: Slot, newDate: string) => {
    setSaving(slot.id);
    const r = await call({ action: 'move', dayOffId: slot.id, newDate });
    setSaving(null);
    if (r.error) { toast.error(r.error); return; }
    await load();
  };

  const wrap = (node: React.ReactNode) => (embedded ? <>{embedded(node)}</> : <div className="min-h-screen bg-background">{node}</div>);

  const submitPin = async () => {
    setPin(pinInput);
    await load(pinInput);
  };

  const assign = async (slot: Slot, employeeId: string | null) => {
    setSaving(slot.id);
    const r = await call({ action: 'assign', dayOffId: slot.id, employeeId });
    setSaving(null);
    if (r.error) { toast.error(r.error); return; }
    await load();
  };

  const confirm = async (plan: Plan) => {
    const missing = plan.slots.filter((s) => !s.employee_id).length;
    if (missing && !window.confirm(`${missing} dia(s) ainda sem folguista escolhido. Enviar mesmo assim?`)) return;
    setSaving(`confirm|${plan.id}`);
    const r = await call({ action: 'confirm', planId: plan.id, note: notes[plan.id] || '' });
    setSaving(null);
    if (r.error) { toast.error(r.error); return; }
    toast.success('Escala enviada de volta. A empresa foi avisada para aprovar.');
    await load();
  };

  if (loading && !data) {
    return wrap(<div className="min-h-[50vh] flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>);
  }

  if (!authMode && (needsPin || (!data && !error))) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="w-full max-w-sm">
          <CardContent className="p-6 space-y-4 text-center">
            <Lock className="h-10 w-10 mx-auto text-primary" />
            <div>
              <p className="font-semibold text-lg">Escala de coberturas</p>
              <p className="text-sm text-muted-foreground">Digite o PIN que a empresa te passou.</p>
            </div>
            <Input inputMode="numeric" maxLength={8} value={pinInput} autoFocus className="text-center text-xl tracking-widest"
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter') submitPin(); }} />
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button className="w-full" onClick={submitPin} disabled={pinInput.length < 4 || loading}>
              {loading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Entrar
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!data) {
    return wrap(<div className="min-h-[50vh] flex items-center justify-center p-4"><p className="text-muted-foreground">{error || 'Painel não disponível.'}</p></div>);
  }
  const perms = data.perms || { can_add_staff: false, sees_overtime: false, sees_values: false };

  return wrap(
      <div className="max-w-3xl mx-auto p-4 space-y-4 pb-10">
        <div className="pt-2">
          <p className="text-xs text-muted-foreground">Escala de coberturas · {data.company_name}</p>
          <h1 className="text-xl font-bold">{data.partner_name}</h1>
          <p className="text-sm text-muted-foreground">{data.staff.length} folguista(s) cadastrado(s)</p>
        </div>

        <div className="flex gap-1 rounded-lg bg-muted p-1">
          {([['escala', 'Escala'], ['pontos', 'Pontos'], ['equipe', 'Equipe']] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`flex-1 rounded-md py-1.5 text-sm font-medium ${tab === k ? 'bg-background shadow' : 'text-muted-foreground'}`}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'pontos' && (
          <div className="space-y-3">
            <Select value={punchMonth} onValueChange={setPunchMonth}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                {lastMonths().map((m) => <SelectItem key={m} value={m} className="capitalize">{MONTHS[Number(m.slice(5)) - 1]} de {m.slice(0, 4)}</SelectItem>)}
              </SelectContent>
            </Select>
            {!punches ? <div className="py-8 text-center"><Loader2 className="h-6 w-6 animate-spin text-primary inline" /></div> : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Dias trabalhados</p><p className="text-xl font-bold">{punches.totals.days}</p></CardContent></Card>
                  <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Em feriado</p><p className="text-xl font-bold">{punches.totals.holiday_days}</p></CardContent></Card>
                  {punches.totals.extra_hours !== undefined && (
                    <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Horas extras</p><p className="text-xl font-bold">{punches.totals.extra_hours}h</p></CardContent></Card>
                  )}
                  {punches.values && (
                    <Card className="border-primary/40"><CardContent className="p-3"><p className="text-xs text-muted-foreground">Total do mês</p><p className="text-xl font-bold text-primary">{brl(punches.values.total)}</p></CardContent></Card>
                  )}
                </div>
                {punches.values && (
                  <div className="rounded-md border p-3 text-sm space-y-1">
                    <div className="flex justify-between"><span>{punches.values.pay_mode === 'mensal' ? 'Valor do mês' : `${punches.values.normal_days} diária(s) × ${brl(punches.values.daily_rate)}`}</span><span>{brl(punches.values.base)}</span></div>
                    <div className="flex justify-between"><span>{punches.values.special_days ? `Adicional de ${punches.totals.holiday_days} feriado(s)` : `${punches.totals.holiday_days} feriado(s) × ${brl(punches.values.holiday_rate)} a mais`}</span><span>{brl(punches.values.holiday_value)}</span></div>
                    <div className="flex justify-between"><span>Horas extras × {brl(punches.values.overtime_hour_rate)}</span><span>{brl(punches.values.overtime_value)}</span></div>
                    <p className="text-xs text-muted-foreground pt-1">Prévia pelo ponto batido. O valor final é o que a empresa fechar.</p>
                  </div>
                )}
                {punches.days.length === 0 ? (
                  <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">Nenhum ponto neste mês.</CardContent></Card>
                ) : (
                  <div className="divide-y rounded-md border">
                    {punches.days.map((d, i) => (
                      <div key={i} className={`p-2.5 text-sm ${d.holiday ? 'bg-amber-50/70 dark:bg-amber-950/20' : ''}`}>
                        <div className="flex flex-wrap items-center gap-x-2">
                          <span className="font-medium">{dayLabel(d.date)}</span>
                          <span className="flex-1 truncate">{d.employee}</span>
                          <span className="font-mono">{d.entry || '—'} → {d.exit || '—'}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {d.location}
                          {d.holiday ? ` · Feriado: ${d.holiday}` : ''}
                          {d.working_now ? ' · trabalhando agora' : !d.complete ? ' · batida incompleta' : ''}
                          {d.counts === false ? ' · fora da escala da empresa (não conta)' : ''}
                          {d.extra_hours ? ` · ${d.extra_hours}h extra` : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'equipe' && (
          <div className="space-y-3">
            <Card><CardContent className="p-4 space-y-1">
              {data.staff.length === 0 && <p className="text-sm text-muted-foreground">Nenhum funcionário vinculado ainda.</p>}
              {data.staff.map((p) => <p key={p.id} className="text-sm">• {p.name}</p>)}
            </CardContent></Card>
            {perms.can_add_staff ? (
              <Card><CardContent className="p-4 space-y-2">
                <p className="font-medium text-sm">Cadastrar funcionário</p>
                <Input placeholder="Nome completo" value={staffForm.name} onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })} />
                <Input placeholder="E-mail (login no app)" type="email" value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })} />
                <Input placeholder="WhatsApp (recebe a escala)" inputMode="tel" value={staffForm.phone} onChange={(e) => setStaffForm({ ...staffForm, phone: e.target.value })} />
                <Input placeholder="Senha (mínimo 6)" value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })} />
                <Button className="w-full" onClick={addStaff} disabled={saving === 'staff'}>
                  {saving === 'staff' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Cadastrar
                </Button>
                <p className="text-xs text-muted-foreground">Ele entra no app PONTZAP com esse e-mail e senha e bate o ponto no condomínio do dia.</p>
              </CardContent></Card>
            ) : (
              <p className="text-xs text-muted-foreground text-center">Para incluir ou tirar funcionário, fale com {data.company_name}.</p>
            )}
          </div>
        )}

        {tab === 'escala' && !builder && (
          <Button variant="outline" className="w-full" onClick={() => setBuilder(true)}>
            <Plus className="h-4 w-4 mr-2" />Criar uma escala e enviar para a empresa
          </Button>
        )}

        {tab === 'escala' && builder && (
          <Card className="border-primary/40">
            <CardContent className="p-4 space-y-3">
              <p className="font-semibold">Nova escala</p>
              <div className="grid gap-2 sm:grid-cols-3">
                <Select value={startMonday} onValueChange={(v) => { setBStart(v); setDraft(null); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{startOptions.map((m) => {
                    const busy = isTaken(m, addDaysIso(m, 6));
                    return <SelectItem key={m} value={m} disabled={busy}>A partir de {dayLabel(m)}{busy ? ' · já tem escala' : ''}</SelectItem>;
                  })}</SelectContent>
                </Select>
                <Select value={bSpan} onValueChange={(v) => { setBSpan(v); setDraft(null); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">1 semana</SelectItem>
                    <SelectItem value="2">15 dias (2 semanas)</SelectItem>
                    <SelectItem value="3">3 semanas</SelectItem>
                    <SelectItem value="4">1 mês (4 semanas)</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-sm self-center">até <strong>{dayLabel(bEnd)}</strong></p>
              </div>
              {bConflict && <p className="text-sm text-destructive">Já existe escala em parte desse período. Diminua o tempo ou escolha outra semana.</p>}
              <div className="flex gap-2">
                <Button onClick={generate} disabled={saving === 'gen' || bConflict}>
                  {saving === 'gen' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Shuffle className="h-4 w-4 mr-2" />}
                  {draft ? 'Gerar de novo' : 'Gerar'}
                </Button>
                <Button variant="ghost" onClick={() => { setBuilder(false); setDraft(null); }}>Cancelar</Button>
              </div>
              {draft && ctx && (
                <div className="space-y-3">
                  {chosenWeeks.map((w) => {
                    const rows = draft.map((d, i) => ({ d, i })).filter(({ d }) => w.dates.includes(d.date))
                      .sort((a, b) => a.d.date.localeCompare(b.d.date));
                    return (
                      <div key={w.dates[0]}>
                        <p className="text-xs font-semibold uppercase text-muted-foreground mb-1">Semana {w.dates[0].slice(8, 10)}/{w.dates[0].slice(5, 7)} a {w.dates[6].slice(8, 10)}/{w.dates[6].slice(5, 7)}</p>
                        <div className="divide-y rounded-md border">
                          {rows.length === 0 && <p className="p-2.5 text-xs text-muted-foreground">Sem folgas nesta semana.</p>}
                          {rows.map(({ d, i }) => {
                            const g = ctx.guardians.find((x) => x.id === d.guardianId)!;
                            const opts = w.dates.filter((x) => !g.off_weekdays.includes(new Date(`${x}T12:00:00Z`).getUTCDay()) && !g.blocked.includes(x));
                            return (
                              <div key={`${d.guardianId}|${w.dates[0]}`} className="flex flex-wrap items-center gap-2 p-2.5">
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm font-medium">{g.location}</p>
                                  <p className="text-xs text-muted-foreground">folga de {g.name}</p>
                                  {(() => {
                                    if (new Date(`${d.date}T12:00:00Z`).getUTCDay() !== 0) return null;
                                    const others = [
                                      ...(g.sundays || []).filter((x) => x.startsWith(d.date.slice(0, 7)) && !chosenWeeks.some((cw) => cw.dates.includes(x))),
                                      ...draft.filter((x, j) => j !== i && x.guardianId === g.id && new Date(`${x.date}T12:00:00Z`).getUTCDay() === 0 && x.date.startsWith(d.date.slice(0, 7))).map((x) => x.date),
                                    ];
                                    return others.length
                                      ? <p className="text-xs font-medium text-red-700 dark:text-red-300">⚠️ Já folgou domingo {others.map((x) => `${x.slice(8, 10)}/${x.slice(5, 7)}`).join(', ')} neste mês — a empresa vai ver este aviso.</p>
                                      : null;
                                  })()}
                                </div>
                                <Select value={d.date} onValueChange={(v) => setDraft(draft.map((x, j) => (j === i ? { ...x, date: v } : x)))}>
                                  <SelectTrigger className="w-32 h-9"><SelectValue /></SelectTrigger>
                                  <SelectContent>{opts.map((x) => <SelectItem key={x} value={x}>{dayLabel(x)}</SelectItem>)}</SelectContent>
                                </Select>
                                <Select value={d.employeeId || 'none'} onValueChange={(v) => setDraft(draft.map((x, j) => (j === i ? { ...x, employeeId: v === 'none' ? null : v } : x)))}>
                                  <SelectTrigger className="w-40 h-9"><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="none">Funcionário…</SelectItem>
                                    {data.staff.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                                  </SelectContent>
                                </Select>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                  <Textarea placeholder="Observação para a empresa (opcional)" value={bNote} onChange={(e) => setBNote(e.target.value)} rows={2} />
                  <Button className="w-full" onClick={submitDraft} disabled={saving === 'submit'}>
                    {saving === 'submit' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
                    Enviar para a empresa aprovar
                  </Button>
                  <p className="text-xs text-muted-foreground text-center">
                    A empresa recebe e aprova, ou devolve para você mudar.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {tab === 'escala' && data.plans.length === 0 && !builder && (
          <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">
            Nenhuma escala enviada para a sua empresa ainda. Quando chegar, você recebe aviso no WhatsApp.
          </CardContent></Card>
        )}

        {tab === 'escala' && data.plans.map((plan) => {
          const st = STATUS[plan.status] || { label: plan.status, cls: '' };
          const missing = plan.slots.filter((s) => !s.employee_id).length;
          const open = openPlans[plan.id] ?? plan.status === 'partner_review';
          return (
            <Card key={plan.id}>
              <CardContent className="p-4 space-y-3">
                <button type="button" aria-expanded={open} onClick={() => setOpenPlans({ ...openPlans, [plan.id]: !open })} className="flex w-full items-center gap-3 text-left">
                  {open ? <ChevronDown className="h-5 w-5 shrink-0 text-primary" /> : <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />}
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold">Escala de {plan.month_label}</span>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
                    </span>
                    <span className="block text-xs text-muted-foreground">{plan.slots.length} dia(s) de cobertura{missing ? ` · ${missing} sem funcionário escolhido` : ''}</span>
                  </span>
                </button>
                {open && (<>
                {plan.status === 'partner_review' && <p className="text-sm">Escolha quem vai em cada dia. Se precisar, troque o dia. No final, envie de volta para a empresa aprovar.</p>}
                <div className="divide-y rounded-md border">
                  {plan.slots.map((s, i) => (<Fragment key={s.id}>
                    {plan.slots[0].date.slice(0, 7) !== plan.slots[plan.slots.length - 1].date.slice(0, 7)
                      && s.date.slice(0, 7) !== plan.slots[i - 1]?.date.slice(0, 7) && (
                      <p className="bg-muted/60 px-2.5 py-1.5 text-xs font-semibold first-letter:uppercase">{MONTHS[Number(s.date.slice(5, 7)) - 1]} · entra no pagamento de {MONTHS[Number(s.date.slice(5, 7)) - 1]}</p>
                    )}
                    <div className={`flex flex-wrap items-center gap-2 p-2.5 ${!s.employee_id ? 'bg-amber-50/60 dark:bg-amber-950/20' : ''}`}>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{dayLabel(s.date)} · {s.location}</p>
                        {s.guardian && <p className="text-xs text-muted-foreground">folga de {s.guardian}</p>}
                        {s.hours && <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock className="h-3 w-3" />{s.hours}</p>}
                      </div>
                      {plan.editable && (
                        <Select value={s.date} onValueChange={(v) => move(s, v)} disabled={saving === s.id}>
                          <SelectTrigger className="w-32 h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {weekOf(s.date).filter((x) => x === s.date || !(s.guardian_off || []).includes(new Date(`${x}T12:00:00Z`).getUTCDay()))
                              .map((x) => <SelectItem key={x} value={x}>{dayLabel(x)}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      )}
                      {plan.editable ? (
                        <Select value={s.employee_id || 'none'} onValueChange={(v) => assign(s, v === 'none' ? null : v)} disabled={saving === s.id}>
                          <SelectTrigger className="w-48 h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">Escolher folguista…</SelectItem>
                            {data.staff.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Badge variant={s.employee_id ? 'secondary' : 'warning'}>{s.employee_name || 'sem folguista'}</Badge>
                      )}
                    </div>
                  </Fragment>))}
                </div>
                {plan.status === 'partner_review' && (
                  <div className="space-y-2">
                    <Textarea placeholder="Observação para a empresa (opcional)" value={notes[plan.id] || ''}
                      onChange={(e) => setNotes({ ...notes, [plan.id]: e.target.value })} rows={2} />
                    <Button className="w-full" onClick={() => confirm(plan)} disabled={saving === `confirm|${plan.id}`}>
                      {saving === `confirm|${plan.id}` ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-2" />}
                      Enviar de volta para a empresa aprovar
                    </Button>
                    <p className="text-xs text-muted-foreground text-center">
                      Depois que você enviar, a empresa aprova e cada folguista recebe os dias dele no WhatsApp e no app.
                    </p>
                  </div>
                )}
                {plan.partner_note && !plan.editable && <p className="text-xs">Sua observação: <em>{plan.partner_note}</em></p>}
                {plan.status === 'published' && (
                  <Button variant="outline" className="w-full" onClick={() => downloadPlanPdf(plan, data.partner_name, data.company_name)}>
                    <Download className="h-4 w-4 mr-2" />Baixar escala em PDF
                  </Button>
                )}
                {plan.status === 'partner_confirmed' && (
                  <p className="text-xs text-muted-foreground text-center">
                    Enviada para a empresa aprovar. Se você mudar algo agora, você precisa enviar de volta outra vez.
                    O PDF fica disponível depois da aprovação.
                  </p>
                )}
                </>)}
              </CardContent>
            </Card>
          );
        })}
        {data.company_phone && <p className="text-xs text-center text-muted-foreground">Dúvidas: fale com {data.company_name} · {data.company_phone}</p>}
      </div>,
  );
}
