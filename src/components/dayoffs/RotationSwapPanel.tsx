import { useState, useEffect, useCallback } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { ArrowLeftRight, Loader2, Check, X } from 'lucide-react';

interface Swappable { day_off_id: string; date: string; fixed_offs: number[] }
interface MyRequest { id: string; requester_date: string; desired_date: string | null; status: string; acceptor_date: string | null }
interface Offer { id: string; their_date: string; my_date: string }

const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const label = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WD[d.getUTCDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
};
const isWeekend = (iso: string) => [0, 6].includes(new Date(`${iso}T00:00:00Z`).getUTCDay());
const todayIso = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

/** Os outros dias (seg–dom) da semana da folga, a partir de amanhã. */
function otherDaysOfWeek(iso: string, fixedOffs: number[]): string[] {
  const d = new Date(`${iso}T00:00:00Z`);
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000);
  const today = todayIso();
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const day = new Date(monday.getTime() + i * 86400000).toISOString().slice(0, 10);
    if (day === iso || day <= today) continue;
    if (fixedOffs.includes(new Date(`${day}T00:00:00Z`).getUTCDay())) continue;
    out.push(day);
  }
  return out;
}

async function callSwap(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('rotation-swap', { body });
  if (error) {
    let info: any = {};
    try { info = await (error as any).context?.json?.(); } catch { /* ignore */ }
    throw new Error(info?.error || error.message);
  }
  if ((data as any)?.error) throw new Error((data as any).error);
  return data as any;
}

/**
 * Troca de folga entre guardiões (Escala 5x2): pedir, aceitar ofertas de
 * colegas (sem saber quem pediu) e acompanhar os próprios pedidos.
 */
export function RotationSwapPanel({ onChanged }: { onChanged?: () => void }) {
  const [swappable, setSwappable] = useState<Swappable[]>([]);
  const [requests, setRequests] = useState<MyRequest[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const [asking, setAsking] = useState<Swappable | null>(null);
  const [mode, setMode] = useState<'specific' | 'any'>('specific');
  const [desired, setDesired] = useState('');
  const [ack, setAck] = useState(false);
  const [suspended, setSuspended] = useState(false);
  const SUSPENDED_MSG = 'A troca de folga está suspensa por enquanto. Fale com a empresa.';

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('my_rotation_swap_context' as any);
    if (error) { console.error(error); return; }
    const ctx = (data || {}) as any;
    setSwappable(ctx.swappable || []);
    setRequests(ctx.my_requests || []);
    setOffers(ctx.offers || []);
    const { data: sus } = await (supabase.rpc as any)('rotation_swaps_suspended');
    setSuspended(!!sus);
  }, []);

  useEffect(() => { load(); }, [load]);

  if (!swappable.length && !requests.length && !offers.length) return null;

  const openRequests = requests.filter((r) => r.status === 'open');
  const openDayOffIds = new Set(openRequests.map((r) => r.requester_date));

  const startAsk = (s: Swappable) => {
    if (suspended) { toast.info(SUSPENDED_MSG, { duration: 6000 }); return; }
    setAsking(s);
    setMode('specific');
    setDesired('');
    setAck(false);
  };

  const submit = async () => {
    if (!asking) return;
    if (mode === 'specific' && !desired) { toast.error('Escolha o dia que você quer folgar.'); return; }
    if (!ack) { toast.error('Confirme que a troca é por sua conta.'); return; }
    setBusy('ask');
    try {
      const r = await callSwap({
        action: 'request',
        dayOffId: asking.day_off_id,
        desiredDate: mode === 'specific' ? desired : null,
        ack: true,
      });
      toast.success(r.candidates > 0
        ? `Pedido enviado para ${r.candidates} colega(s). O primeiro que aceitar fica com a troca.`
        : 'Pedido registrado, mas agora ninguém pode trocar com você nesse dia. Ele fica aberto caso a escala mude.',
      { duration: 7000 });
      setAsking(null);
      load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  const act = async (action: 'accept' | 'decline' | 'cancel', swapId: string) => {
    if (suspended && action === 'accept') { toast.info(SUSPENDED_MSG, { duration: 6000 }); return; }
    setBusy(swapId);
    try {
      await callSwap({ action, swapId });
      toast.success(
        action === 'accept' ? 'Troca feita! Sua escala foi atualizada.'
          : action === 'decline' ? 'Ok, sua folga continua como estava.'
            : 'Pedido cancelado.',
      );
      await load();
      onChanged?.();
    } catch (e: any) {
      toast.error(e.message);
      load();
    } finally {
      setBusy(null);
    }
  };

  const dayOptions = asking ? otherDaysOfWeek(asking.date, asking.fixed_offs) : [];
  const losingWeekend = asking && isWeekend(asking.date);

  return (
    <div className="space-y-3">
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider px-1">Troca de folga</h2>
      {suspended && (
        <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 p-3 text-sm">
          ⏸️ <strong>Troca de folga suspensa por enquanto.</strong> A empresa está ajustando a escala nova. Fale com ela se precisar.
        </div>
      )}

      {/* Ofertas de colegas */}
      {offers.map((o) => (
        <Card key={o.id} className="border-primary/40 bg-primary/5">
          <CardContent className="p-4 space-y-3">
            <p className="text-sm">
              Um colega quer trocar a folga dele de <strong>{label(o.their_date)}</strong> pela sua de{' '}
              <strong>{label(o.my_date)}</strong>.
            </p>
            <p className="text-xs text-muted-foreground">
              Se aceitar: você passa a folgar {label(o.their_date)} e ele {label(o.my_date)}. A troca é na hora.
            </p>
            <div className="flex gap-2">
              <Button size="sm" className="flex-1" disabled={busy === o.id} onClick={() => act('accept', o.id)}>
                {busy === o.id ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Check className="h-4 w-4 mr-1.5" />}
                Aceito a troca
              </Button>
              <Button size="sm" variant="outline" className="flex-1" disabled={busy === o.id} onClick={() => act('decline', o.id)}>
                <X className="h-4 w-4 mr-1.5" /> Não quero
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}

      {/* Meus pedidos abertos */}
      {openRequests.map((r) => (
        <Card key={r.id}>
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="text-sm min-w-0">
              <p>Você pediu para trocar <strong>{label(r.requester_date)}</strong></p>
              <p className="text-xs text-muted-foreground">
                {r.desired_date ? `por ${label(r.desired_date)}` : 'por qualquer outro dia da semana'} · aguardando um colega
              </p>
            </div>
            <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => act('cancel', r.id)}>Cancelar</Button>
          </CardContent>
        </Card>
      ))}

      {requests.filter((r) => r.status === 'accepted').slice(0, 3).map((r) => (
        <p key={r.id} className="text-xs text-success px-1">
          ✓ Troca feita: {label(r.requester_date)} → {r.acceptor_date ? label(r.acceptor_date) : ''}
        </p>
      ))}

      {/* Minhas folgas trocáveis */}
      {swappable.length > 0 && (
        <Card>
          <CardContent className="p-4 space-y-2">
            <p className="text-xs text-muted-foreground">Suas folgas extras da escala — toque para pedir troca:</p>
            <div className="flex flex-wrap gap-2">
              {swappable.map((s) => (
                <Button
                  key={s.day_off_id}
                  size="sm"
                  variant="outline"
                  disabled={openDayOffIds.has(s.date)}
                  onClick={() => startAsk(s)}
                >
                  <ArrowLeftRight className="h-3.5 w-3.5 mr-1.5" />
                  {label(s.date)}
                  {openDayOffIds.has(s.date) && <Badge variant="secondary" className="ml-1.5">pedido aberto</Badge>}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!asking} onOpenChange={(o) => { if (!o) setAsking(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Trocar a folga de {asking ? label(asking.date) : ''}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setMode('specific')}
                className={`w-full text-left rounded-lg border p-3 text-sm ${mode === 'specific' ? 'border-primary bg-primary/5' : 'border-border'}`}
              >
                <strong>Quero folgar em um dia específico</strong>
                <span className="block text-xs text-muted-foreground">O pedido vai só para quem folga nesse dia.</span>
              </button>
              {mode === 'specific' && (
                <div className="flex flex-wrap gap-1.5 pl-1">
                  {dayOptions.length === 0 && <p className="text-xs text-muted-foreground">Nenhum outro dia disponível nesta semana.</p>}
                  {dayOptions.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDesired(d)}
                      className={`h-8 px-2.5 rounded-md text-xs border ${desired === d ? 'bg-primary text-primary-foreground border-primary' : 'border-border'}`}
                    >
                      {label(d)}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => setMode('any')}
                className={`w-full text-left rounded-lg border p-3 text-sm ${mode === 'any' ? 'border-primary bg-primary/5' : 'border-border'}`}
              >
                <strong>Troco por qualquer outro dia</strong>
                <span className="block text-xs text-muted-foreground">O pedido vai para todos que folgam nesta semana.</span>
              </button>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
              <Checkbox id="swap-ack" checked={ack} onCheckedChange={(v) => setAck(!!v)} className="mt-0.5" />
              <Label htmlFor="swap-ack" className="text-xs font-normal leading-snug cursor-pointer">
                Estou pedindo esta troca por conta própria.
                {losingWeekend && ' Sei que vou abrir mão do meu sábado/domingo de folga.'} A empresa não precisa
                aprovar e a troca fica registrada no meu nome.
              </Label>
            </div>

            <Button className="w-full" onClick={submit} disabled={busy === 'ask'}>
              {busy === 'ask' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Enviar pedido aos colegas
            </Button>
            <p className="text-[11px] text-muted-foreground text-center">Seus colegas não veem quem pediu.</p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
