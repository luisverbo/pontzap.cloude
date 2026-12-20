import { useState, useEffect, useCallback, useMemo } from 'react';
import { MainLayout } from '@/components/layout/MainLayout';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { useEmployees } from '@/hooks/useEmployees';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MasterCompanyNotice } from '@/components/MasterCompanyNotice';
import { supabase } from '@/integrations/supabase/client';
import { getCompanyScope, NO_COMPANY_ID } from '@/lib/companyScope';
import { toast } from 'sonner';
import { MessagesSquare, RefreshCw, Check, CheckCheck, X, ChevronDown, ChevronRight, Send, Loader2, ThumbsUp } from 'lucide-react';

interface Msg {
  id: string;
  phone: string;
  recipient_name: string | null;
  kind: string | null;
  via: string;
  body: string | null;
  status: 'enviada' | 'entregue' | 'lida' | 'falhou';
  error: string | null;
  created_at: string;
  updated_at: string;
  acked_at: string | null;
}

const STATUS: Record<Msg['status'], { label: string; cls: string; icon: JSX.Element; help: string }> = {
  enviada: { label: 'Enviada', cls: 'bg-muted text-foreground', icon: <Check className="h-3.5 w-3.5" />, help: 'Saiu do sistema; ainda não chegou no celular (desligado ou sem internet).' },
  entregue: { label: 'Entregue', cls: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100', icon: <CheckCheck className="h-3.5 w-3.5" />, help: 'Chegou no celular da pessoa.' },
  lida: { label: 'Lida', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100', icon: <CheckCheck className="h-3.5 w-3.5 text-emerald-600" />, help: 'A pessoa abriu a mensagem (se ela desligou a confirmação de leitura, fica só "Entregue").' },
  falhou: { label: 'Não enviada', cls: 'bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-100', icon: <X className="h-3.5 w-3.5" />, help: 'Não chegou. O motivo aparece embaixo.' },
};

/** Motivo do erro em português simples. */
const explain = (e: string | null) => {
  if (!e) return '';
  if (/Sem WhatsApp/i.test(e)) return 'Sem WhatsApp no cadastro da pessoa.';
  if (/132001|does not exist|template name/i.test(e)) return 'O modelo de mensagem ainda não foi aprovado pela Meta.';
  if (/131026|undeliverable|not.*whatsapp/i.test(e)) return 'Esse número não tem WhatsApp (ou está errado).';
  if (/131047|re-engagement|24/i.test(e)) return 'Fora da janela de 24h e sem modelo aprovado.';
  if (/131049|healthy ecosystem|marketing/i.test(e)) return 'A Meta segurou a mensagem (limite de mensagens para esse número).';
  if (/190|token/i.test(e)) return 'Problema na conexão com a Meta (token). Avise o suporte.';
  return e;
};

const PERIODS = [['1', 'Hoje'], ['7', 'Últimos 7 dias'], ['30', 'Últimos 30 dias']] as const;

type Group = 'guardioes' | 'cobrem' | 'todos' | 'escolher';

/** Escrever um recado para os funcionários (ex.: "essa é a escala correta"). */
function Composer({ onSent }: { onSent: () => void }) {
  const { employees } = useEmployees();
  const active = employees.filter((e) => e.is_active);
  const [group, setGroup] = useState<Group>('guardioes');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const isCover = (e: any) => e.type === 'substitute' || !!e.partner_id;
  const targets = group === 'escolher' ? active.filter((e) => picked.has(e.id))
    : group === 'guardioes' ? active.filter((e) => !isCover(e))
      : group === 'cobrem' ? active.filter((e) => isCover(e)) : active;

  const send = async () => {
    if (!targets.length) { toast.error('Escolha pelo menos uma pessoa.'); return; }
    if (text.trim().length < 3) { toast.error('Escreva a mensagem.'); return; }
    if (!window.confirm(`Enviar esta mensagem para ${targets.length} pessoa(s) no WhatsApp?`)) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('company-message', { body: { employeeIds: targets.map((e) => e.id), text } });
      if (error) {
        let info: any = {};
        try { info = await (error as any).context?.json?.(); } catch { /* ignore */ }
        throw new Error(info?.error || error.message);
      }
      const r = data as any;
      const extra = [r.noPhone?.length ? `sem WhatsApp: ${r.noPhone.join(', ')}` : '', r.failed?.length ? `não saiu: ${r.failed.join(', ')}` : ''].filter(Boolean).join(' · ');
      toast.success(`${r.sent} mensagem(ns) enviada(s).${extra ? ` ${extra}.` : ''}`, { duration: 9000 });
      setText('');
      onSent();
    } catch (e: any) {
      toast.error(e?.message || 'Erro ao enviar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <p className="font-semibold">Escrever mensagem</p>
        <div className="flex flex-wrap gap-1.5">
          {([['guardioes', 'Guardiões'], ['cobrem', 'Folguistas e parceira'], ['todos', 'Todos'], ['escolher', 'Escolher']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setGroup(k)}
              className={`rounded-full border px-3 py-1 text-sm ${group === k ? 'bg-primary text-primary-foreground border-primary' : 'hover:border-primary'}`}>{l}</button>
          ))}
        </div>
        {group === 'escolher' ? (
          <div className="max-h-48 overflow-y-auto rounded-md border p-2 grid sm:grid-cols-2 gap-1">
            {active.map((e) => (
              <label key={e.id} className="flex items-center gap-2 text-sm">
                <Checkbox checked={picked.has(e.id)} onCheckedChange={(v) => { const n = new Set(picked); if (v) n.add(e.id); else n.delete(e.id); setPicked(n); }} />
                {e.profile?.name || 'Funcionário'}
              </label>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Vai para: {targets.map((e) => e.profile?.name?.split(' ')[0]).join(', ') || 'ninguém'}</p>
        )}
        <Textarea rows={3} maxLength={900} placeholder="Ex.: Pessoal, a escala enviada mais cedo estava errada. Vale a nova que vocês receberam agora."
          value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={send} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}Enviar para {targets.length}
          </Button>
          <p className="text-xs text-muted-foreground flex-1">
            Quem falou com o número nas últimas 24h recebe a mensagem como está (grátis). Os outros recebem pelo modelo
            "Aviso da empresa", com o seu texto dentro — esse modelo precisa estar aprovado na Meta.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

export default function WhatsAppMessages() {
  const [rows, setRows] = useState<Msg[]>([]);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<string>('7');
  const [statusF, setStatusF] = useState<string>('all');
  const [kindF, setKindF] = useState<string>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const scope = await getCompanyScope();
      const cid = scope.companyId === NO_COMPANY_ID ? null : scope.companyId;
      if (!cid) { setRows([]); return; }
      const since = new Date(Date.now() - (Number(period) - 1) * 86400000);
      since.setHours(0, 0, 0, 0);
      const { data, error } = await supabase.from('whatsapp_messages' as any)
        .select('id, phone, recipient_name, kind, via, body, status, error, created_at, updated_at, acked_at')
        .eq('company_id', cid).gte('created_at', since.toISOString())
        .order('created_at', { ascending: false }).limit(500);
      if (error) throw error;
      setRows((data || []) as any);
    } catch (e: any) {
      toast.error(`Erro ao carregar: ${e?.message || 'desconhecido'}`);
    } finally {
      setLoading(false);
    }
  }, [period]);
  useEffect(() => { load(); }, [load]);

  const kinds = useMemo(() => [...new Set(rows.map((r) => r.kind || 'Outros'))].sort(), [rows]);
  const shown = rows.filter((r) =>
    (statusF === 'all' || r.status === statusF)
    && (kindF === 'all' || (r.kind || 'Outros') === kindF)
    && (!q.trim() || `${r.recipient_name ?? ''} ${r.phone}`.toLowerCase().includes(q.trim().toLowerCase())));
  const count = (s: Msg['status']) => rows.filter((r) => r.status === s).length;

  return (
    <MainLayout>
      <div className="max-w-5xl mx-auto space-y-5 animate-fade-in pb-6">
        <PageHeader
          icon={<MessagesSquare className="h-6 w-6" />}
          title="Mensagens enviadas"
          description="Todo WhatsApp que o sistema mandou: para quem, o quê, e se chegou"
          actions={<Button variant="outline" onClick={load}><RefreshCw className="h-4 w-4 mr-2" />Atualizar</Button>}
        />
        <MasterCompanyNotice />

        <Composer onSent={load} />

        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {(['lida', 'entregue', 'enviada', 'falhou'] as const).map((s) => (
            <button key={s} type="button" onClick={() => setStatusF(statusF === s ? 'all' : s)}
              className={`rounded-lg border p-3 text-left transition-colors ${statusF === s ? 'border-primary ring-1 ring-primary' : 'hover:border-primary/50'}`}>
              <p className="text-xs text-muted-foreground flex items-center gap-1">{STATUS[s].icon}{STATUS[s].label}</p>
              <p className="text-2xl font-bold">{count(s)}</p>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>{PERIODS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={kindF} onValueChange={setKindF}>
            <SelectTrigger className="w-72"><SelectValue placeholder="Assunto" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os assuntos</SelectItem>
              {kinds.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input className="w-56" placeholder="Buscar nome ou número" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>

        {loading ? <Skeleton className="h-60 w-full" /> : shown.length === 0 ? (
          <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">
            Nenhuma mensagem neste período{statusF !== 'all' || kindF !== 'all' || q ? ' com esses filtros' : ''}.
            <br />O histórico começou a ser gravado agora — mensagens antigas não aparecem.
          </CardContent></Card>
        ) : (
          <Card>
            <CardContent className="p-0 divide-y">
              {shown.map((m) => {
                const st = STATUS[m.status];
                const isOpen = open === m.id;
                return (
                  <div key={m.id}>
                    <button type="button" onClick={() => setOpen(isOpen ? null : m.id)}
                      className="w-full text-left p-3 flex items-start gap-2 hover:bg-muted/40">
                      {isOpen ? <ChevronDown className="h-4 w-4 mt-1 shrink-0" /> : <ChevronRight className="h-4 w-4 mt-1 shrink-0" />}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2">
                          <span className="font-medium">{m.recipient_name || 'Sem nome'}</span>
                          <span className="text-xs text-muted-foreground">{m.phone}</span>
                        </div>
                        <p className="text-sm text-muted-foreground truncate">{m.kind || 'Mensagem'}</p>
                        {m.status === 'falhou' && <p className="text-xs text-red-700 dark:text-red-300">{explain(m.error)}</p>}
                      </div>
                      <div className="text-right shrink-0">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}>{st.icon}{st.label}</span>
                        {m.acked_at && <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-emerald-600 text-white px-2 py-0.5 text-xs font-medium"><ThumbsUp className="h-3 w-3" />Confirmou</span>}
                        <p className="text-[11px] text-muted-foreground mt-0.5">{new Date(m.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</p>
                      </div>
                    </button>
                    {isOpen && (
                      <div className="px-9 pb-3 space-y-2">
                        {m.body && <pre className="whitespace-pre-wrap text-sm bg-muted/50 rounded-md p-3 font-sans">{m.body}</pre>}
                        <p className="text-xs text-muted-foreground">
                          {st.help} · {m.via === 'template' ? 'Mandada pelo modelo aprovado (a pessoa não tinha conversado nas últimas 24h).' : 'Mandada como mensagem normal (grátis).'}
                          {m.updated_at !== m.created_at && ` · Última atualização: ${new Date(m.updated_at).toLocaleString('pt-BR')}`}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}
      </div>
    </MainLayout>
  );
}
