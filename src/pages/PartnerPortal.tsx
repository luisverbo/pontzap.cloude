import { useState, useEffect, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { Loader2, Lock, CheckCircle2, CalendarRange, Clock } from 'lucide-react';

/**
 * Portal da empresa parceira — /parceiro/:token
 * O dono abre o link, digita o PIN, vê as coberturas da empresa dele e, com a
 * escala em análise, escolhe o folguista de cada dia e confirma.
 */

interface Slot { id: string; date: string; location: string; start: string | null; end: string | null; employee_id: string | null; employee_name: string | null }
interface Plan { id: string; month: string; month_label: string; status: string; editable: boolean; partner_note: string | null; slots: Slot[] }
interface Data { partner_name: string; company_name: string | null; company_phone: string | null; staff: { id: string; name: string }[]; plans: Plan[] }

const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const dayLabel = (d: string) => `${WD[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
const STATUS: Record<string, { label: string; cls: string }> = {
  partner_review: { label: 'Aguardando sua confirmação', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100' },
  partner_confirmed: { label: 'Você confirmou — aguardando aprovação da empresa', cls: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100' },
  published: { label: 'Escala aprovada', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100' },
};
const PIN_KEY = (t: string) => `pontzap-partner-pin-${t.slice(0, 12)}`;

export default function PartnerPortal() {
  const { token = '' } = useParams();
  const [pin, setPin] = useState(() => { try { return sessionStorage.getItem(PIN_KEY(token)) || ''; } catch { return ''; } });
  const [pinInput, setPinInput] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [needsPin, setNeedsPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const call = useCallback(async (body: Record<string, unknown>, usePin = pin) => {
    const { data: res, error: err } = await supabase.functions.invoke('partner-portal', { body: { token, pin: usePin, ...body } });
    let payload: any = res;
    if (err) { try { payload = await (err as any).context?.json?.(); } catch { payload = { error: err.message }; } }
    return payload || {};
  }, [token, pin]);

  const load = useCallback(async (usePin = pin) => {
    setLoading(true);
    const r = await call({ action: 'load' }, usePin);
    setLoading(false);
    if (r.needs_pin) { setNeedsPin(true); setData(null); if (r.error && usePin) setError(r.error); return; }
    if (r.error) { setError(r.error); return; }
    setError(null);
    setNeedsPin(false);
    setData(r);
    try { sessionStorage.setItem(PIN_KEY(token), usePin); } catch { /* ignore */ }
  }, [call, pin, token]);

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (missing && !window.confirm(`${missing} dia(s) ainda sem folguista escolhido. Confirmar mesmo assim?`)) return;
    setSaving(`confirm|${plan.id}`);
    const r = await call({ action: 'confirm', planId: plan.id, note: notes[plan.id] || '' });
    setSaving(null);
    if (r.error) { toast.error(r.error); return; }
    toast.success('Escala confirmada! A empresa foi avisada.');
    await load();
  };

  if (loading && !data) {
    return <div className="min-h-screen flex items-center justify-center bg-background"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  if (needsPin || (!data && !error)) {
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
    return <div className="min-h-screen flex items-center justify-center bg-background p-4"><p className="text-muted-foreground">{error}</p></div>;
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-3xl mx-auto p-4 space-y-4 pb-10">
        <div className="pt-2">
          <p className="text-xs text-muted-foreground">Escala de coberturas · {data.company_name}</p>
          <h1 className="text-xl font-bold">{data.partner_name}</h1>
          <p className="text-sm text-muted-foreground">{data.staff.length} folguista(s) cadastrado(s)</p>
        </div>

        {data.plans.length === 0 && (
          <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">
            Nenhuma escala enviada para a sua empresa ainda. Quando chegar, você recebe aviso no WhatsApp.
          </CardContent></Card>
        )}

        {data.plans.map((plan) => {
          const st = STATUS[plan.status] || { label: plan.status, cls: '' };
          const missing = plan.slots.filter((s) => !s.employee_id).length;
          return (
            <Card key={plan.id}>
              <CardContent className="p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <CalendarRange className="h-5 w-5 text-primary" />
                  <p className="font-semibold capitalize flex-1">{plan.month_label}</p>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {plan.slots.length} dia(s) de cobertura{missing ? ` · ${missing} sem folguista` : ''}.
                  {plan.editable ? ' Escolha quem vai em cada dia e confirme no final.' : ''}
                </p>
                <div className="divide-y rounded-md border">
                  {plan.slots.map((s) => (
                    <div key={s.id} className={`flex flex-wrap items-center gap-2 p-2.5 ${!s.employee_id ? 'bg-amber-50/60 dark:bg-amber-950/20' : ''}`}>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{dayLabel(s.date)} · {s.location}</p>
                        {s.start && s.end && <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock className="h-3 w-3" />{s.start} às {s.end}</p>}
                      </div>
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
                  ))}
                </div>
                {plan.editable && (
                  <div className="space-y-2">
                    <Textarea placeholder="Observação para a empresa (opcional)" value={notes[plan.id] || ''}
                      onChange={(e) => setNotes({ ...notes, [plan.id]: e.target.value })} rows={2} />
                    <Button className="w-full" onClick={() => confirm(plan)} disabled={saving === `confirm|${plan.id}`}>
                      {saving === `confirm|${plan.id}` ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-2" />}
                      Confirmar escala
                    </Button>
                    <p className="text-xs text-muted-foreground text-center">
                      Depois de confirmar, a empresa aprova e cada folguista recebe os dias dele no WhatsApp e no app.
                    </p>
                  </div>
                )}
                {plan.partner_note && !plan.editable && <p className="text-xs">Sua observação: <em>{plan.partner_note}</em></p>}
              </CardContent>
            </Card>
          );
        })}
        {data.company_phone && <p className="text-xs text-center text-muted-foreground">Dúvidas: fale com {data.company_name} · {data.company_phone}</p>}
      </div>
    </div>
  );
}
