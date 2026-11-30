import { useRef, useEffect, useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { Button } from '@/components/ui/button';
import { Download, Printer, Loader2 } from 'lucide-react';
import { jsPDF } from 'jspdf';
import { supabase } from '@/integrations/supabase/client';
import { getImpersonatedCompanyId } from '@/components/ImpersonationBar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { drawQrSheet, QR_SHEET_STYLES, type QrSheetStyle } from '@/lib/qrSheet';

interface LocationQRCodeProps {
  locationId: string;
  locationName: string;
  qrCode: string;
}

export function LocationQRCode({ locationId, locationName, qrCode }: LocationQRCodeProps) {
  const qrRef = useRef<HTMLDivElement>(null);
  const [companyName, setCompanyName] = useState<string>('PONTZAP');
  const [loading, setLoading] = useState(true);
  const [paperSize, setPaperSize] = useState<'full' | 'half'>('half');

  useEffect(() => {
    const fetchCompanyName = async () => {
      try {
        const impersonatedCompanyId = getImpersonatedCompanyId();
        
        if (impersonatedCompanyId) {
          const { data } = await supabase
            .from('companies')
            .select('name')
            .eq('id', impersonatedCompanyId)
            .single();
          if (data?.name) setCompanyName(data.name);
        } else {
          const { data: location } = await supabase
            .from('locations')
            .select('company_id')
            .eq('id', locationId)
            .single();
          
          if (location?.company_id) {
            const { data: company } = await supabase
              .from('companies')
              .select('name')
              .eq('id', location.company_id)
              .single();
            if (company?.name) setCompanyName(company.name);
          }
        }
      } catch (error) {
        console.error('Error fetching company name:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchCompanyName();
  }, [locationId]);

  const [style, setStyle] = useState<QrSheetStyle>('moldura');
  const [preview, setPreview] = useState<string | null>(null);

  const buildSheet = (scale: number) => {
    const canvas = qrRef.current?.querySelector('canvas');
    if (!canvas) return null;
    return drawQrSheet({
      qrCanvas: canvas,
      locationName,
      companyName,
      code: qrCode.substring(0, 8).toUpperCase(),
      style,
      size: paperSize,
      scale,
    });
  };

  // Prévia = exatamente o que vai para a impressão
  useEffect(() => {
    if (loading) return;
    const t = setTimeout(() => setPreview(buildSheet(1)?.toDataURL('image/png') ?? null), 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, style, paperSize, companyName, locationName, qrCode]);

  const fileBase = `qr-${locationName.replace(/\s+/g, '-').toLowerCase()}`;

  const downloadQRCode = () => {
    const sheet = buildSheet(2);
    if (!sheet) return;
    const link = document.createElement('a');
    link.download = `${fileBase}.png`;
    link.href = sheet.toDataURL('image/png');
    link.click();
  };

  const printQRCode = () => {
    // ~290 DPI: o QR sai nítido na impressão
    const sheet = buildSheet(3);
    if (!sheet) return;
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: paperSize === 'full' ? 'a4' : [210, 148.5], // A4 ou metade
    });
    const w = pdf.internal.pageSize.getWidth();
    const h = pdf.internal.pageSize.getHeight();
    pdf.addImage(sheet.toDataURL('image/png'), 'PNG', 0, 0, w, h);
    pdf.save(`${fileBase}.pdf`);
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center gap-4 p-6 bg-card rounded-xl border border-border">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-muted-foreground">Carregando...</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 p-5 bg-card rounded-xl border border-border">
      {/* QR em tamanho de trabalho (fonte do desenho), fora da vista */}
      <div ref={qrRef} className="absolute -left-[9999px]" aria-hidden>
        <QRCodeCanvas value={qrCode} size={400} level="H" includeMargin={false} />
      </div>

      {preview ? (
        <img
          src={preview}
          alt={`Folha do QR Code de ${locationName}`}
          className="w-full max-w-[300px] rounded-md border border-border shadow-sm bg-white"
        />
      ) : (
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      )}

      <div className="w-full space-y-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Estilo da folha</Label>
          <Select value={style} onValueChange={(v: QrSheetStyle) => setStyle(v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(QR_SHEET_STYLES) as QrSheetStyle[]).map((k) => (
                <SelectItem key={k} value={k}>
                  {QR_SHEET_STYLES[k].label} — {QR_SHEET_STYLES[k].hint}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs">Tamanho do papel</Label>
          <Select value={paperSize} onValueChange={(v: 'full' | 'half') => setPaperSize(v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="half">Metade A4 (A5)</SelectItem>
              <SelectItem value="full">A4 Completo</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={downloadQRCode}>
            <Download className="h-4 w-4 mr-2" />
            PNG
          </Button>
          <Button className="flex-1" onClick={printQRCode}>
            <Printer className="h-4 w-4 mr-2" />
            PDF
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground text-center">
          Os três estilos usam fundo claro para economizar tinta na impressão.
        </p>
      </div>
    </div>
  );
}
