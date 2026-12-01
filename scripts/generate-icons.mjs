// Gera o ícone do PONTZAP (estilo 3D) em vários formatos.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)(process.env.PW);
import fs from 'fs';

const glyph = (s = 1) => `
<g transform="translate(512 512) scale(${s}) translate(-512 -512)">
  <!-- sombra projetada -->
  <g filter="url(#drop)">
    <path d="${bubble}" fill="url(#bubbleFill)"/>
  </g>
  <!-- borda clara de cima (bevel) -->
  <path d="${bubble}" fill="none" stroke="url(#rim)" stroke-width="10" opacity=".9"/>
  <!-- mostrador -->
  <circle cx="512" cy="492" r="196" fill="url(#face)"/>
  <circle cx="512" cy="492" r="196" fill="none" stroke="url(#faceRing)" stroke-width="22"/>
  <!-- marcações -->
  ${[0, 90, 180, 270].map((a) => `<rect x="503" y="318" width="18" height="40" rx="9" fill="#0f766e" opacity=".55" transform="rotate(${a} 512 492)"/>`).join('')}
  <!-- ponteiros com sombra -->
  <g filter="url(#handShadow)">
    <path d="M512 492 L512 368" stroke="url(#hand)" stroke-width="40" stroke-linecap="round"/>
    <path d="M512 492 L604 556" stroke="url(#hand)" stroke-width="40" stroke-linecap="round"/>
    <circle cx="512" cy="492" r="30" fill="#0b5f59"/>
    <circle cx="512" cy="492" r="12" fill="#5eead4"/>
  </g>
  <!-- check de "ponto batido" -->
  <g filter="url(#drop2)">
    <circle cx="700" cy="676" r="92" fill="url(#check)"/>
    <circle cx="700" cy="676" r="92" fill="none" stroke="#ffffff" stroke-width="14"/>
    <path d="M656 678 L690 712 L748 650" fill="none" stroke="#fff" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
</g>`;

// balão (círculo + rabinho) — um só contorno
const bubble = 'M512 222 C677 222 802 347 802 492 C802 637 677 762 512 762 C463 762 417 751 377 731 L262 768 C246 773 232 758 238 742 L274 640 C240 595 222 545 222 492 C222 347 347 222 512 222 Z';

const defs = `
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#34e0c4"/>
    <stop offset=".55" stop-color="#14a896"/>
    <stop offset="1" stop-color="#0a5e57"/>
  </linearGradient>
  <radialGradient id="glow" cx=".28" cy=".18" r=".75">
    <stop offset="0" stop-color="#ffffff" stop-opacity=".45"/>
    <stop offset=".5" stop-color="#ffffff" stop-opacity=".06"/>
    <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="bubbleFill" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffffff"/>
    <stop offset="1" stop-color="#d7f5ef"/>
  </linearGradient>
  <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffffff"/>
    <stop offset=".5" stop-color="#ffffff" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="face" cx=".4" cy=".35" r=".8">
    <stop offset="0" stop-color="#ffffff"/>
    <stop offset="1" stop-color="#e3f8f4"/>
  </radialGradient>
  <linearGradient id="faceRing" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#2cc9b0"/>
    <stop offset="1" stop-color="#0d7a70"/>
  </linearGradient>
  <linearGradient id="hand" gradientUnits="userSpaceOnUse" x1="0" y1="360" x2="0" y2="560">
    <stop offset="0" stop-color="#139c8c"/>
    <stop offset="1" stop-color="#0b5f59"/>
  </linearGradient>
  <linearGradient id="check" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#4ade80"/>
    <stop offset="1" stop-color="#15803d"/>
  </linearGradient>
  <filter id="drop" x="-30%" y="-30%" width="160%" height="170%">
    <feDropShadow dx="0" dy="26" stdDeviation="24" flood-color="#053f3a" flood-opacity=".45"/>
  </filter>
  <filter id="drop2" x="-50%" y="-50%" width="200%" height="200%">
    <feDropShadow dx="0" dy="12" stdDeviation="12" flood-color="#052e16" flood-opacity=".45"/>
  </filter>
  <filter id="handShadow" x="-50%" y="-50%" width="200%" height="200%">
    <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#053f3a" flood-opacity=".35"/>
  </filter>
</defs>`;

const background = `
  <rect width="1024" height="1024" fill="url(#bg)"/>
  <rect width="1024" height="1024" fill="url(#glow)"/>
`;

const svg = ({ bg = true, scale = 1, size = 1024, splash = false } = {}) => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
${defs}
${bg ? background : ''}
${glyph(scale)}
</svg>`;

const out = process.argv[2];
const b = await chromium.launch();
const p = await b.newPage();
async function render(name, html, size, transparent = false) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(`<html><body style="margin:0;background:transparent">${html}</body></html>`);
  await p.screenshot({ path: `${out}/${name}`, omitBackground: transparent, clip: { x: 0, y: 0, width: size, height: size } });
}
// ícone completo (iPhone/PWA/Android legado): fundo inteiro, sem borda branca
await render('icon-only.png', svg({ size: 1024, scale: 1.16 }), 1024);
// Android adaptativo: frente transparente (dentro da área segura) + fundo
await render('icon-foreground.png', svg({ bg: false, size: 1024, scale: 0.86 }), 1024, true);
await render('icon-background.png', `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${defs}${background}</svg>`, 1024);
// PWA "maskable": o desenho um pouco menor para nunca ser cortado
await render('maskable-512.png', svg({ size: 512, scale: 0.94 }), 512);
await render('pwa-512.png', svg({ size: 512, scale: 1.16 }), 512);
await render('pwa-192.png', svg({ size: 192, scale: 1.16 }), 192);
await render('apple-180.png', svg({ size: 180, scale: 1.16 }), 180);
await render('favicon-64.png', svg({ size: 64, scale: 1.2 }), 64);
// splash 2732x2732: fundo da marca com o ícone no centro
await p.setViewportSize({ width: 2732, height: 2732 });
await p.setContent(`<html><body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732" viewBox="0 0 2732 2732">${defs}
  <rect width="2732" height="2732" fill="url(#bg)"/><rect width="2732" height="2732" fill="url(#glow)"/>
  <g transform="translate(1366 1290) scale(.9) translate(-512 -512)">${glyph(1)}</g>
  <text x="1366" y="1900" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="190" fill="#ffffff" letter-spacing="10">PONTZAP</text>
</svg></body></html>`);
await p.screenshot({ path: `${out}/splash.png`, clip: { x: 0, y: 0, width: 2732, height: 2732 } });
await b.close();
console.log('ok');
