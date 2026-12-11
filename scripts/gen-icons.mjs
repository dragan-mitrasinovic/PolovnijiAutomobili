// Generates the app icons, favicon and link-preview image into web/public.
// Run with `npm run icons` after changing the artwork. Output is committed.
import { readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const OUT = 'web/public';

// A friendly car with a falling-price tag, on the app's blue.
const car = `
  <g>
    <path d="M118 300 L150 214 C158 192 176 180 200 180 L312 180 C336 180 354 192 362 214 L394 300 Z" fill="#ffffff"/>
    <path d="M168 290 L190 226 C194 214 202 208 214 208 L298 208 C310 208 318 214 322 226 L344 290 Z" fill="#cdd7ff"/>
    <rect x="92" y="286" width="328" height="88" rx="34" fill="#ffffff"/>
    <circle cx="164" cy="374" r="40" fill="#12162b"/><circle cx="164" cy="374" r="17" fill="#e3e8ff"/>
    <circle cx="348" cy="374" r="40" fill="#12162b"/><circle cx="348" cy="374" r="17" fill="#e3e8ff"/>
    <rect x="112" y="312" width="44" height="20" rx="10" fill="#f2a516"/>
    <rect x="356" y="312" width="44" height="20" rx="10" fill="#f2a516"/>
  </g>
  <g transform="translate(330 70) rotate(14)">
    <path d="M0 22 C0 10 10 0 22 0 L104 0 C116 0 126 10 126 22 L126 92 C126 104 116 114 104 114 L22 114 C10 114 0 104 0 92 Z" fill="#1f9d6f"/>
    <path d="M63 28 L63 76 M42 58 L63 80 L84 58" stroke="#ffffff" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </g>`;

const icon = (pad = 0, round = true) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4766f0"/><stop offset="1" stop-color="#1f35a8"/></linearGradient></defs>
  <rect width="512" height="512" rx="${round && !pad ? 112 : 0}" fill="url(#bg)"/>
  <g transform="translate(${pad} ${pad + 10}) scale(${(512 - 2 * pad) / 512})">${car}</g>
</svg>`;

function png(svg, size, file) {
  const out = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(`${OUT}/${file}`, out);
}

writeFileSync(`${OUT}/favicon.svg`, icon());
png(icon(), 32, 'favicon-32.png');
png(icon(0, false), 180, 'apple-touch-icon.png');
png(icon(), 192, 'icon-192.png');
png(icon(), 512, 'icon-512.png');
png(icon(72, false), 512, 'icon-maskable-512.png');

// Link preview: the icon and the name, drawn as shapes (no font files needed).
const font = readFileSync('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2');
void font;
const og = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3f4f9"/><stop offset="1" stop-color="#dfe5ff"/></linearGradient></defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <g transform="translate(120 155) scale(0.62)">${icon().replace(/<\/?svg[^>]*>/g, '')}</g>
  <g font-family="DejaVu Sans, Verdana, Arial, sans-serif" fill="#161b33">
    <text x="490" y="300" font-size="76" font-weight="800">Polovniji</text>
    <text x="490" y="380" font-size="76" font-weight="800" fill="#2f4fd8">Automobili</text>
    <text x="492" y="450" font-size="30" fill="#545b78">Bez plaćenih na vrhu. Sa istorijom cena.</text>
  </g>
</svg>`;
png(og, 1200, 'og.png');
console.log('icons written to', OUT);
