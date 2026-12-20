import { useState, useEffect, useMemo, useCallback } from 'react';
import { MainLayout } from '@/components/layout/MainLayout';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MasterCompanyNotice } from '@/components/MasterCompanyNotice';
import { supabase } from '@/integrations/supabase/client';
import { useEmployees } from '@/hooks/useEmployees';
import { useLocations } from '@/hooks/useLocations';
import { getCompanyScope, NO_COMPANY_ID } from '@/lib/companyScope';
import { spMinutesOfDay } from '@/lib/overtime';
import { buildPartnerReport, brl, type PartnerRates } from '@/lib/partnerReport';
import { toast } from 'sonner';
import { Handshake, Plus, Pencil, Link2, Copy, KeyRound, Users, Clock, FileText, Loader2, MessageCircle } from 'lucide-react';

interface Partner extends PartnerRates {
  id: string;
  name: string;
  cnpj: string | null;
  contact_name: string | null;
  whatsapp: string | null;
  is_active: boolean;
  portal_token: string;
  pin_hash: string | null;
  last_access_at: string | null;
  owner_employee_id: string | null;
  owner_can_add_staff: boolean;
  owner_sees_overtime: boolean;
  owner_sees_values: boolean;
  covered_guardian_ids: string[] | null;
}

const EMPTY = {
  name: '', cnpj: '', contact_name: '', whatsapp: '', is_active: true,
  pay_mode: 'diaria' as 'diaria' | 'mensal', daily_rate: '', monthly_rate: '', overtime_hour_rate: '', holiday_rate: '',
  owner_employee_id: '', owner_can_add_staff: false, owner_sees_overtime: false, owner_sees_values: false,
  covered_all: true, covered: [] as string[],
};
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const currentMonth = () => {
  const d = new Date(Date.now() - 3 * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const hhmm = (iso?: string) => {
  if (!iso) return '—';
  const m = spMinutesOfDay(iso);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(/\./g, '').replace(',', '.')));
const show = (v: number | null) => (v == null ? '' : String(v).replace('.', ','));
const portalUrl = (token: string) => `${window.location.origin}/parceiro/${token}`;

async function pinHash(token: string, pin: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${token}:${pin}`));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export default function Partners() {
  const { employees, loading: employeesLoading, refetch: refetchEmployees } = useEmployees() as any;
  const { locations, refetch: refetchLocations } = useLocations() as any;
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [partners, setPartners] = useState<Partner[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [editing, setEditing] = useState<Partner | 'new' | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [staffFor, setStaffFor] = useState<Partner | null>(null);
  const [staffSel, setStaffSel] = useState<Set<string>>(new Set());
  const [pinFor, setPinFor] = useState<Partner | null>(null);
  const [pin, setPin] = useState('');
  const [hoursOpen, setHoursOpen] = useState(false);
  const [hours, setHours] = useState<Record<string, { start: string; end: string }>>({});
  const [reportFor, setReportFor] = useState<Partner | null>(null);
  const [reportMonth, setReportMonth] = useState(currentMonth());
  const [report, setReport] = useState<ReturnType<typeof buildPartnerReport> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const scope = await getCompanyScope();
      const cid = scope.companyId === NO_COMPANY_ID ? null : scope.companyId;
      setCompanyId(cid);
      if (!cid) { setPartners([]); return; }
      const { data, error } = await supabase.from('partner_companies' as any).select('*').eq('company_id', cid).order('name');
      if (error) throw error;
      setPartners((data || []) as any);
    } catch (e: any) {
      toast.error(`Erro ao carregar: ${e?.message || 'desconhecido'}`);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const staffOf = (p: Partner) => (employees || []).filter((e: any) => e.partner_id === p.id && e.is_active);

  // ----------------------------------------------------------- cadastro
  const openForm = (p: Partner | 'new') => {
    setEditing(p);
    setForm(p === 'new' ? EMPTY : {
      name: p.name, cnpj: p.cnpj || '', contact_name: p.contact_name || '', whatsapp: p.whatsapp || '',
      is_active: p.is_active, pay_mode: p.pay_mode,
      daily_rate: show(p.daily_rate), monthly_rate: show(p.monthly_rate),
      overtime_hour_rate: show(p.overtime_hour_rate), holiday_rate: show(p.holiday_rate),
      owner_employee_id: p.owner_employee_id || '', owner_can_add_staff: !!p.owner_can_add_staff,
      owner_sees_overtime: !!p.owner_sees_overtime, owner_sees_values: !!p.owner_sees_values,
      covered_all: !Array.isArray(p.covered_guardian_ids), covered: p.covered_guardian_ids || [],
    });
  };

  const saveForm = async () => {
    if (!form.name.trim()) { toast.error('Informe o nome da empresa.'); return; }
    setBusy('form');
    try {
      const payload: any = {
        name: form.name.trim(), cnpj: form.cnpj.trim() || null, contact_name: form.contact_name.trim() || null,
        whatsapp: form.whatsapp.replace(/\D/g, '') || null, is_active: form.is_active, pay_mode: form.pay_mode,
        daily_rate: num(form.daily_rate), monthly_rate: num(form.monthly_rate),
        overtime_hour_rate: num(form.overtime_hour_rate), holiday_rate: num(form.holiday_rate),
        owner_employee_id: form.owner_employee_id || null, owner_can_add_staff: form.owner_can_add_staff,
        owner_sees_overtime: form.owner_sees_overtime, owner_sees_values: form.owner_sees_values,
        covered_guardian_ids: form.covered_all ? null : form.covered,
      };
      const taken = partners.find((x) => form.owner_employee_id && x.owner_employee_id === form.owner_employee_id
        && (editing === 'new' || x.id !== (editing as Partner)?.id));
      if (taken) { toast.error(`Essa pessoa já é responsável pela ${taken.name}.`); setBusy(null); return; }
      let partnerId = editing && editing !== 'new' ? editing.id : '';
      if (editing === 'new') {
        const { data: created, error } = await supabase.from('partner_companies' as any)
          .insert({ ...payload, company_id: companyId }).select('id').single();
        if (error) throw error;
        partnerId = (created as any).id;
        toast.success('Empresa parceira cadastrada. Agora vincule os funcionários dela em "Folguistas".');
      } else if (editing) {
        const { error } = await supabase.from('partner_companies' as any).update(payload).eq('id', editing.id);
        if (error) throw error;
        toast.success('Dados salvos.');
      }
      // O dono também trabalha pela empresa: entra na equipe dela (e, com isso,
      // em todos os condomínios).
      if (form.owner_employee_id && partnerId) {
        const { error } = await supabase.from('employees')
          .update({ partner_id: partnerId, type: 'substitute' } as any).eq('id', form.owner_employee_id);
        if (error) throw error;
        await refetchEmployees?.();
      }
      setEditing(null);
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  // ----------------------------------------------------------- folguistas
  const openStaff = (p: Partner) => {
    setStaffFor(p);
    setStaffSel(new Set(staffOf(p).map((e: any) => e.id)));
  };
  const saveStaff = async () => {
    if (!staffFor) return;
    setBusy('staff');
    try {
      const before = new Set<string>(staffOf(staffFor).map((e: any) => e.id as string));
      const add = [...staffSel].filter((id) => !before.has(id));
      const remove = [...before].filter((id) => !staffSel.has(id));
      if (add.length) {
        const { error } = await supabase.from('employees').update({ partner_id: staffFor.id, type: 'substitute' } as any).in('id', add);
        if (error) throw error;
      }
      if (remove.length) {
        const { error } = await supabase.from('employees').update({ partner_id: null } as any).in('id', remove);
        if (error) throw error;
      }
      toast.success('Folguistas da empresa atualizados.');
      setStaffFor(null);
      await refetchEmployees?.();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  // ----------------------------------------------------------- PIN / link
  const savePin = async () => {
    if (!pinFor) return;
    if (!/^\d{4,8}$/.test(pin)) { toast.error('O PIN precisa ter de 4 a 8 números.'); return; }
    setBusy('pin');
    try {
      const { error } = await supabase.from('partner_companies' as any)
        .update({ pin_hash: await pinHash(pinFor.portal_token, pin), failed_attempts: 0, locked_until: null }).eq('id', pinFor.id);
      if (error) throw error;
      toast.success('PIN definido. Envie o link e o PIN para o dono da empresa.');
      setPinFor(null);
      setPin('');
      await load();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };
  const copyLink = async (p: Partner) => {
    try { await navigator.clipboard.writeText(portalUrl(p.portal_token)); toast.success('Link copiado.'); }
    catch { toast.message(portalUrl(p.portal_token)); }
  };
  const whatsLink = (p: Partner) => {
    const text = `Olá! Este é o acesso da ${p.name} à escala de coberturas: ${portalUrl(p.portal_token)}\nO PIN eu te passo separado.`;
    return `https://wa.me/${(p.whatsapp || '').replace(/\D/g, '').replace(/^(?!55)/, '55')}?text=${encodeURIComponent(text)}`;
  };

  // ----------------------------------------------------------- horário por condomínio
  const openHours = () => {
    setHours(Object.fromEntries((locations || []).map((l: any) => [l.id, {
      start: l.cover_start_time ? String(l.cover_start_time).slice(0, 5) : '',
      end: l.cover_end_time ? String(l.cover_end_time).slice(0, 5) : '',
    }])));
    setHoursOpen(true);
  };
  const saveHours = async () => {
    setBusy('hours');
    try {
      for (const l of locations || []) {
        const h = hours[l.id];
        if (!h) continue;
        const curS = l.cover_start_time ? String(l.cover_start_time).slice(0, 5) : '';
        const curE = l.cover_end_time ? String(l.cover_end_time).slice(0, 5) : '';
        if (h.start === curS && h.end === curE) continue;
        const { error } = await supabase.from('locations')
          .update({ cover_start_time: h.start || null, cover_end_time: h.end || null } as any).eq('id', l.id);
        if (error) throw error;
      }
      toast.success('Horários salvos.');
      setHoursOpen(false);
      await refetchLocations?.();
    } catch (e: any) {
      toast.error(`Erro: ${e?.message || 'desconhecido'}`);
    } finally {
      setBusy(null);
    }
  };

  // ----------------------------------------------------------- relatório
  const runReport = useCallback(async (p: Partner, month: string) => {
    setReport(null);
    const staff = staffOf(p);
    if (!staff.length) { setReport(buildPartnerReport([], {}, [], new Map(), p)); return; }
    const [y, m] = month.split('-').map(Number);
    const startIso = new Date(Date.UTC(y, m - 1, 1, 3)).toISOString();
    const endIso = new Date(Date.UTC(y, m, 1, 3)).toISOString();
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const ids = staff.map((e: any) => e.id);
    const [{ data: recs }, { data: hols }, { data: cfg }] = await Promise.all([
      supabase.from('clock_records').select('employee_id, type, timestamp, location_id').in('employee_id', ids)
        .gte('timestamp', startIso).lt('timestamp', endIso).order('timestamp'),
      supabase.from('holidays' as any).select('date, name').gte('date', `${month}-01`).lte('date', last),
      supabase.from('overtime_config' as any).select('tolerance_minutes').eq('company_id', companyId).maybeSingle(),
    ]);
    const names = Object.fromEntries(staff.map((e: any) => [e.id, e.profile?.name || 'Folguista']));
    const holidays = new Map((hols || []).map((h: any) => [h.date, h.name]));
    setReport(buildPartnerReport((recs || []) as any, names, (locations || []) as any, holidays, p,
      Number((cfg as any)?.tolerance_minutes ?? 15)));
  }, [employees, locations, companyId]);

  useEffect(() => { if (reportFor) runReport(reportFor, reportMonth); }, [reportFor, reportMonth, runReport]);

  const monthOptions = useMemo(() => {
    const out: string[] = [];
    const [y, m] = currentMonth().split('-').map(Number);
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(y, m - 1 - i, 1));
      out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    return out;
  }, []);

  const candidates = (employees || []).filter((e: any) => e.is_active && (!e.partner_id || e.partner_id === staffFor?.id));
  const locsWithoutEnd = (locations || []).filter((l: any) => !l.cover_end_time).length;

  return (
    <MainLayout>
      <div className="max-w-5xl mx-auto space-y-5 animate-fade-in pb-6">
        <PageHeader
          icon={<Handshake className="h-6 w-6" />}
          title="Empresas Parceiras"
          description="Empresas contratadas para cobrir folgas: folguistas, valores, acesso do dono e pagamento"
          actions={
            <div className="flex gap-2 flex-wrap">
              <Button variant="outline" onClick={openHours}><Clock className="h-4 w-4 mr-2" />Horário por condomínio</Button>
              <Button onClick={() => openForm('new')}><Plus className="h-4 w-4 mr-2" />Nova parceira</Button>
            </div>
          }
        />
        <MasterCompanyNotice />

        {locsWithoutEnd > 0 && (
          <Card className="border-warning/40 bg-warning/5">
            <CardContent className="p-3 text-sm">
              {locsWithoutEnd} condomínio(s) sem horário de cobertura definido — sem ele o relatório não calcula hora extra.{' '}
              <button type="button" className="text-primary underline" onClick={openHours}>Definir agora</button>
            </CardContent>
          </Card>
        )}

        {loading || employeesLoading ? (
          <Skeleton className="h-40 w-full rounded-lg" />
        ) : partners.length === 0 ? (
          <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">
            Nenhuma empresa parceira ainda. Clique em <strong>Nova parceira</strong>.
          </CardContent></Card>
        ) : (
          <div className="space-y-3">
            {partners.map((p) => {
              const staff = staffOf(p);
              return (
                <Card key={p.id} className={p.is_active ? '' : 'opacity-60'}>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex flex-wrap items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">{p.name} {!p.is_active && <Badge variant="secondary">inativa</Badge>}</p>
                        <p className="text-xs text-muted-foreground">
                          {[p.cnpj && `CNPJ ${p.cnpj}`, p.contact_name, p.whatsapp].filter(Boolean).join(' · ') || 'Sem contato'}
                        </p>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => openForm(p)}><Pencil className="h-4 w-4 mr-1" />Editar</Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-xs">
                      <Badge variant="outline">{p.pay_mode === 'mensal' ? `Mensal ${p.monthly_rate != null ? brl(Number(p.monthly_rate)) : '—'}` : `Diária ${p.daily_rate != null ? brl(Number(p.daily_rate)) : '—'}`}</Badge>
                      <Badge variant="outline">Hora extra {p.overtime_hour_rate != null ? brl(Number(p.overtime_hour_rate)) : '—'}</Badge>
                      <Badge variant="outline">Feriado {p.holiday_rate != null ? brl(Number(p.holiday_rate)) : '—'}</Badge>
                      <Badge variant={staff.length ? 'info' : 'warning'}>{staff.length} folguista(s)</Badge>
                      {p.owner_employee_id
                        ? <Badge variant="success">Dono no app: {(employees || []).find((e: any) => e.id === p.owner_employee_id)?.profile?.name?.split(' ')[0] || '—'}</Badge>
                        : <Badge variant={p.pin_hash ? 'success' : 'warning'}>{p.pin_hash ? 'PIN definido' : 'sem dono no app e sem PIN'}</Badge>}
                      {p.last_access_at && <Badge variant="secondary">último acesso {new Date(p.last_access_at).toLocaleDateString('pt-BR')}</Badge>}
                    </div>
                    {staff.length > 0 && (
                      <p className="text-xs text-muted-foreground">{staff.map((e: any) => e.profile?.name).join(', ')}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => openStaff(p)}><Users className="h-4 w-4 mr-1" />Folguistas</Button>
                      <Button size="sm" variant="outline" onClick={() => { setPinFor(p); setPin(''); }}><KeyRound className="h-4 w-4 mr-1" />{p.pin_hash ? 'Trocar PIN' : 'Definir PIN'}</Button>
                      <Button size="sm" variant="outline" onClick={() => copyLink(p)}><Copy className="h-4 w-4 mr-1" />Copiar link</Button>
                      {p.whatsapp && (
                        <Button size="sm" variant="outline" asChild>
                          <a href={whatsLink(p)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4 mr-1" />Mandar link</a>
                        </Button>
                      )}
                      <Button size="sm" variant="outline" asChild>
                        <a href={portalUrl(p.portal_token)} target="_blank" rel="noreferrer"><Link2 className="h-4 w-4 mr-1" />Abrir portal</a>
                      </Button>
                      <Button size="sm" onClick={() => { setReportFor(p); setReportMonth(currentMonth()); }}><FileText className="h-4 w-4 mr-1" />Relatório do mês</Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="p-4 text-sm space-y-1">
            <p className="font-medium">Como funciona</p>
            <ol className="list-decimal pl-5 space-y-0.5 text-muted-foreground">
              <li>Cadastre os folguistas da parceira em <strong>Funcionários</strong> (eles entram no app e batem ponto como os seus) e vincule aqui em <strong>Folguistas</strong>.</li>
              <li>Defina o <strong>PIN</strong> e mande o link para o dono. Ele abre pelo celular, sem cadastro.</li>
              <li>Na <strong>Escala 5x2</strong>, marque a empresa como folguista e gere a escala. Depois: <strong>Enviar para a parceira analisar</strong> (ela escolhe quem vai em cada dia e confirma) ou <strong>Aprovar e publicar</strong> direto.</li>
              <li>Publicada, cada folguista recebe só os dias dele e o dono recebe a escala completa da empresa.</li>
            </ol>
          </CardContent>
        </Card>
      </div>

      {/* Cadastro */}
      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editing === 'new' ? 'Nova empresa parceira' : 'Editar empresa parceira'}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5"><Label>Nome da empresa</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5"><Label>CNPJ</Label>
                <Input value={form.cnpj} onChange={(e) => setForm({ ...form, cnpj: e.target.value })} /></div>
              <div className="space-y-1.5"><Label>Responsável</Label>
                <Input value={form.contact_name} onChange={(e) => setForm({ ...form, contact_name: e.target.value })} /></div>
            </div>
            <div className="space-y-1.5"><Label>WhatsApp do dono (recebe a escala)</Label>
              <Input value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} placeholder="21 99999-9999" /></div>
            <div className="rounded-md border p-3 space-y-3">
              <p className="text-sm font-medium">Valores combinados</p>
              <div className="space-y-1.5"><Label>Forma de pagamento</Label>
                <Select value={form.pay_mode} onValueChange={(v) => setForm({ ...form, pay_mode: v as any })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="diaria">Por diária (dias trabalhados)</SelectItem>
                    <SelectItem value="mensal">Valor fechado por mês</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5"><Label>Diária (R$)</Label>
                  <Input inputMode="decimal" value={form.daily_rate} onChange={(e) => setForm({ ...form, daily_rate: e.target.value })} placeholder="150,00" /></div>
                <div className="space-y-1.5"><Label>Mensal (R$)</Label>
                  <Input inputMode="decimal" value={form.monthly_rate} onChange={(e) => setForm({ ...form, monthly_rate: e.target.value })} placeholder="3000,00" /></div>
                <div className="space-y-1.5"><Label>Hora extra (R$/hora)</Label>
                  <Input inputMode="decimal" value={form.overtime_hour_rate} onChange={(e) => setForm({ ...form, overtime_hour_rate: e.target.value })} placeholder="25,00" /></div>
                <div className="space-y-1.5"><Label>Dia de feriado (R$)</Label>
                  <Input inputMode="decimal" value={form.holiday_rate} onChange={(e) => setForm({ ...form, holiday_rate: e.target.value })} placeholder="250,00" /></div>
              </div>
              <p className="text-xs text-muted-foreground">
                Pode preencher diária e mensal: o relatório usa a forma escolhida acima. Dia trabalhado em feriado é pago pelo valor de feriado
                {form.pay_mode === 'diaria' ? ' (no lugar da diária)' : ' (a mais, além do mensal)'}.
              </p>
            </div>
            <div className="rounded-md border p-3 space-y-3">
              <p className="text-sm font-medium">Painel do dono no aplicativo</p>
              <div className="space-y-1.5"><Label>Quem é o dono (entra com o login dele no app)</Label>
                <Select value={form.owner_employee_id || 'none'} onValueChange={(v) => setForm({ ...form, owner_employee_id: v === 'none' ? '' : v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Ninguém (só link + PIN)</SelectItem>
                    {(employees || []).filter((e: any) => e.is_active).map((e: any) => (
                      <SelectItem key={e.id} value={e.id}>{e.profile?.name || 'Funcionário'}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">
                Ele ganha a aba <strong>Minha Empresa</strong> no app: escala para aprovar, equipe e os pontos dos funcionários dele
                (dia, condomínio, hora que chegou e que saiu). O resto você escolhe:
              </p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.owner_sees_overtime} onCheckedChange={(v) => setForm({ ...form, owner_sees_overtime: !!v })} /> Ver as horas extras
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.owner_sees_values} onCheckedChange={(v) => setForm({ ...form, owner_sees_values: !!v })} /> Ver os valores (diária, hora extra, feriado e total do mês)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.owner_can_add_staff} onCheckedChange={(v) => setForm({ ...form, owner_can_add_staff: !!v })} /> Pode cadastrar funcionários dele pelo app
              </label>
            </div>
            <div className="rounded-md border p-3 space-y-2">
              <p className="text-sm font-medium">Guardiões que ela cobre quando ELA cria a escala</p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.covered_all} onCheckedChange={(v) => setForm({ ...form, covered_all: !!v })} /> Todos os guardiões fixos
              </label>
              {!form.covered_all && (
                <div className="max-h-48 overflow-y-auto space-y-1 pl-1">
                  {(employees || []).filter((e: any) => e.is_active && e.type !== 'substitute' && !e.partner_id).map((e: any) => (
                    <label key={e.id} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={form.covered.includes(e.id)} onCheckedChange={(v) => setForm({
                        ...form, covered: v ? [...form.covered, e.id] : form.covered.filter((x) => x !== e.id),
                      })} />
                      {e.profile?.name || 'Guardião'}
                    </label>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground">Ex.: tire quem é do Longbeach, se lá não entra na folga.</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={form.is_active} onCheckedChange={(v) => setForm({ ...form, is_active: !!v })} /> Empresa ativa
            </label>
            <Button className="w-full" onClick={saveForm} disabled={busy === 'form'}>
              {busy === 'form' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Salvar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Folguistas */}
      <Dialog open={!!staffFor} onOpenChange={(o) => { if (!o) setStaffFor(null); }}>
        <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Folguistas da {staffFor?.name}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">
            Marque quem é da empresa. Quem entra aqui já fica liberado para bater ponto em <strong>todos os condomínios</strong>
            (para tirar algum, edite os locais dele em Funcionários).
          </p>
          <div className="space-y-1 max-h-[50vh] overflow-y-auto">
            {candidates.length === 0 && <p className="text-sm text-muted-foreground">Nenhum funcionário disponível.</p>}
            {candidates.map((e: any) => (
              <label key={e.id} className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-muted/50 text-sm">
                <Checkbox checked={staffSel.has(e.id)} onCheckedChange={(v) => {
                  const n = new Set(staffSel); if (v) n.add(e.id); else n.delete(e.id); setStaffSel(n);
                }} />
                <span className="flex-1">{e.profile?.name || 'Funcionário'}</span>
                {e.type === 'substitute' && <Badge variant="secondary">Folguista</Badge>}
              </label>
            ))}
          </div>
          <Button className="w-full" onClick={saveStaff} disabled={busy === 'staff'}>
            {busy === 'staff' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Salvar
          </Button>
        </DialogContent>
      </Dialog>

      {/* PIN */}
      <Dialog open={!!pinFor} onOpenChange={(o) => { if (!o) setPinFor(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>PIN de acesso — {pinFor?.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <Input inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="4 a 8 números" autoFocus />
            <p className="text-xs text-muted-foreground">O dono da empresa usa este PIN para abrir o link. Mande o PIN separado do link. Trocar o PIN derruba o acesso antigo.</p>
            <Button className="w-full" onClick={savePin} disabled={busy === 'pin'}>
              {busy === 'pin' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Salvar PIN
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Horário por condomínio */}
      <Dialog open={hoursOpen} onOpenChange={setHoursOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Horário da cobertura por condomínio</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">
            Até que horas é o horário normal do folguista em cada condomínio. <strong>Passou do fim = hora extra</strong> da parceira
            (conta hora cheia, com a mesma tolerância das horas extras: 45 min já vira 1h). O folguista também vê esse horário na escala.
          </p>
          <div className="space-y-2">
            {(locations || []).map((l: any) => (
              <div key={l.id} className="flex items-center gap-2">
                <span className="text-sm flex-1 truncate">{l.name}</span>
                <Input type="time" className="w-28 h-9" value={hours[l.id]?.start || ''}
                  onChange={(e) => setHours({ ...hours, [l.id]: { ...(hours[l.id] || { start: '', end: '' }), start: e.target.value } })} />
                <span className="text-xs text-muted-foreground">até</span>
                <Input type="time" className="w-28 h-9" value={hours[l.id]?.end || ''}
                  onChange={(e) => setHours({ ...hours, [l.id]: { ...(hours[l.id] || { start: '', end: '' }), end: e.target.value } })} />
              </div>
            ))}
          </div>
          <Button className="w-full" onClick={saveHours} disabled={busy === 'hours'}>
            {busy === 'hours' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Salvar horários
          </Button>
        </DialogContent>
      </Dialog>

      {/* Relatório */}
      <Dialog open={!!reportFor} onOpenChange={(o) => { if (!o) { setReportFor(null); setReport(null); } }}>
        <DialogContent className="max-w-4xl w-[95vw] max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Relatório — {reportFor?.name}</DialogTitle></DialogHeader>
          <div className="flex items-center gap-2">
            <Select value={reportMonth} onValueChange={setReportMonth}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                {monthOptions.map((m) => <SelectItem key={m} value={m} className="capitalize">{MONTHS[Number(m.slice(5)) - 1]} de {m.slice(0, 4)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Badge variant="outline">{reportFor?.pay_mode === 'mensal' ? 'Pagamento mensal' : 'Pagamento por diária'}</Badge>
          </div>
          {!report ? <Skeleton className="h-40 w-full" /> : (
            <div className="space-y-4">
              <div className="grid gap-2 sm:grid-cols-4">
                <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Dias trabalhados</p><p className="text-xl font-bold">{report.totals.days}</p></CardContent></Card>
                <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Em feriado</p><p className="text-xl font-bold">{report.totals.holidayDays}</p></CardContent></Card>
                <Card><CardContent className="p-3"><p className="text-xs text-muted-foreground">Horas extras</p><p className="text-xl font-bold">{report.totals.extraHours}h</p></CardContent></Card>
                <Card className="border-primary/40"><CardContent className="p-3"><p className="text-xs text-muted-foreground">Total a pagar</p><p className="text-xl font-bold text-primary">{brl(report.totals.total)}</p></CardContent></Card>
              </div>
              <div className="rounded-md border p-3 text-sm space-y-1">
                <div className="flex justify-between"><span>{reportFor?.pay_mode === 'mensal' ? 'Valor do mês' : `${report.totals.normalDays} diária(s) × ${brl(Number(reportFor?.daily_rate || 0))}`}</span><span>{brl(report.totals.base)}</span></div>
                <div className="flex justify-between"><span>{report.totals.holidayDays} feriado(s) × {brl(Number(reportFor?.holiday_rate || 0))}</span><span>{brl(report.totals.holidayValue)}</span></div>
                <div className="flex justify-between"><span>{report.totals.extraHours} hora(s) extra(s) × {brl(Number(reportFor?.overtime_hour_rate || 0))}</span><span>{brl(report.totals.overtimeValue)}</span></div>
                <div className="flex justify-between font-semibold border-t pt-1"><span>Total</span><span>{brl(report.totals.total)}</span></div>
              </div>
              {report.days.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum ponto dos folguistas da empresa neste mês.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm min-w-[640px]">
                    <thead><tr className="text-left text-xs text-muted-foreground">
                      <th className="py-1.5 pr-2">Dia</th><th className="py-1.5 px-2">Folguista</th><th className="py-1.5 px-2">Condomínio</th>
                      <th className="py-1.5 px-2">Entrada</th><th className="py-1.5 px-2">Saída</th><th className="py-1.5 px-2">Hora extra</th><th className="py-1.5 px-2">Obs.</th>
                    </tr></thead>
                    <tbody>
                      {report.days.map((d) => (
                        <tr key={`${d.employeeId}|${d.date}`} className={`border-t ${d.holiday ? 'bg-amber-50 dark:bg-amber-950/30' : ''}`}>
                          <td className="py-1.5 pr-2 whitespace-nowrap">{d.date.slice(8, 10)}/{d.date.slice(5, 7)}</td>
                          <td className="py-1.5 px-2">{d.employeeName}</td>
                          <td className="py-1.5 px-2">{d.location}</td>
                          <td className="py-1.5 px-2 font-mono">{hhmm(d.entry)}</td>
                          <td className="py-1.5 px-2 font-mono">{hhmm(d.exit)}</td>
                          <td className="py-1.5 px-2">{d.extraHours ? <strong>{d.extraHours}h</strong> : '—'}{d.extraRawMinutes > 0 && <span className="text-xs text-muted-foreground"> ({d.extraRawMinutes} min)</span>}</td>
                          <td className="py-1.5 px-2 text-xs">
                            {[d.holiday && `Feriado: ${d.holiday}`, d.incomplete && 'Batida incompleta (não conta)', d.noEndTime && 'Condomínio sem horário definido'].filter(Boolean).join(' · ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </MainLayout>
  );
}
