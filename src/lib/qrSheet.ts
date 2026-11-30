/**
 * Folha do QR Code de um local, para imprimir e colar no condomínio.
 *
 * Três estilos, todos pensados para gastar pouca tinta (a versão antiga, com
 * fundo azul-marinho na página inteira, cobria ~78% da folha):
 *   - moldura: fundo branco, linha verde fina em volta        (~14% da tinta antiga)
 *   - cinza:   fundo cinza bem claro, QR em quadro branco      (~17%)
 *   - faixa:   branco com uma faixa verde só no topo           (~21%)
 *
 * O desenho é feito num canvas (PNG) e o PDF usa esse mesmo canvas em alta
 * resolução — assim os dois arquivos saem sempre iguais.
 */

export type QrSheetStyle = 'moldura' | 'cinza' | 'faixa';
export type QrSheetSize = 'full' | 'half';

export const QR_SHEET_STYLES: Record<QrSheetStyle, { label: string; hint: string }> = {
  moldura: { label: 'Branco com moldura', hint: 'Gasta menos tinta' },
  cinza: { label: 'Fundo cinza claro', hint: 'Suave, pouca tinta' },
  faixa: { label: 'Faixa verde no topo', hint: 'Mais marcante' },
};

export interface QrSheetOptions {
  qrCanvas: HTMLCanvasElement;
  locationName: string;
  companyName: string;
  code: string;
  style: QrSheetStyle;
  size: QrSheetSize;
  /** Multiplicador de resolução (1 = 96 DPI). Use 3 para imprimir. */
  scale?: number;
}

const BRAND = '#0d9488';
const COLORS = {
  company: '#4b5563',
  location: '#111827',
  code: '#6b7280',
  hint: '#4b5563',
  qrBorder: '#d1d5db',
};

/** Escreve centralizado diminuindo a fonte até caber na largura. */
function fitText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, weight: string, maxPx: number, minPx = 14) {
  let px = maxPx;
  ctx.font = `${weight} ${px}px Arial, sans-serif`;
  while (px > minPx && ctx.measureText(text).width > maxWidth) {
    px -= 1;
    ctx.font = `${weight} ${px}px Arial, sans-serif`;
  }
  ctx.fillText(text, x, y);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export function drawQrSheet(opts: QrSheetOptions): HTMLCanvasElement {
  const { qrCanvas, locationName, companyName, code, style, size } = opts;
  const scale = opts.scale ?? 1;

  // A4 a 96 DPI: 794 x 1123; metade (A5 deitado no A4): 794 x 561
  const W = 794;
  const H = size === 'full' ? 1123 : 561;
  const full = size === 'full';

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = false; // QR nítido ao ampliar
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const cx = W / 2;
  const textMax = W - 140;

  // ---------- fundo ----------
  ctx.fillStyle = style === 'cinza' ? '#f3f4f6' : '#ffffff';
  ctx.fillRect(0, 0, W, H);

  if (style === 'moldura') {
    const inset = full ? 30 : 18;
    ctx.strokeStyle = BRAND;
    ctx.lineWidth = 3;
    roundRect(ctx, inset, inset, W - inset * 2, H - inset * 2, full ? 24 : 16);
    ctx.stroke();
  }

  // ---------- faixa do topo (estilo faixa) ----------
  let top = 0;
  if (style === 'faixa') {
    const band = full ? 120 : 72;
    ctx.fillStyle = BRAND;
    ctx.fillRect(0, 0, W, band);
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${full ? 30 : 24}px Arial, sans-serif`;
    ctx.fillText('PONTZAP', cx, full ? 56 : 34);
    if (companyName && companyName !== 'PONTZAP') {
      fitText(ctx, companyName, cx, full ? 90 : 58, textMax, 'normal', full ? 18 : 15);
    }
    top = band;
  }

  // ---------- QR ----------
  const qrSize = full ? 400 : style === 'faixa' ? 250 : 280;
  const pad = full ? 30 : 22;
  const box = qrSize + pad * 2;
  const qrY = style === 'faixa' ? top + (full ? 90 : 28) : full ? 180 : 60;
  const qrX = (W - box) / 2;

  ctx.fillStyle = '#ffffff';
  roundRect(ctx, qrX, qrY, box, box, full ? 20 : 16);
  ctx.fill();
  if (style !== 'cinza') {
    ctx.strokeStyle = COLORS.qrBorder;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.drawImage(qrCanvas, qrX + pad, qrY + pad, qrSize, qrSize);

  // ---------- textos ----------
  let y = qrY + box + (full ? 70 : 38);

  if (style !== 'faixa') {
    ctx.fillStyle = BRAND;
    ctx.font = `bold ${full ? 26 : 20}px Arial, sans-serif`;
    ctx.fillText('PONTZAP', cx, y);
    if (companyName && companyName !== 'PONTZAP') {
      y += full ? 34 : 24;
      ctx.fillStyle = COLORS.company;
      fitText(ctx, companyName, cx, y, textMax, 'normal', full ? 19 : 15);
    }
    y += full ? 44 : 32;
  }

  ctx.fillStyle = COLORS.location;
  fitText(ctx, locationName, cx, y, textMax, 'bold', full ? 34 : 26, 16);

  y += full ? 36 : 26;
  ctx.fillStyle = COLORS.code;
  ctx.font = `${full ? 17 : 14}px Arial, sans-serif`;
  ctx.fillText(`Código: ${code}`, cx, y);

  y += full ? 28 : 21;
  ctx.fillStyle = COLORS.hint;
  ctx.font = `${full ? 15 : 13}px Arial, sans-serif`;
  ctx.fillText('Escaneie este QR Code para registrar o ponto', cx, y);

  return canvas;
}
