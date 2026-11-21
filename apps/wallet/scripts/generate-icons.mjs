/**
 * Generates the Wallet icons (a friendly pumpkin) without any external asset or dependency.
 * Run: node scripts/generate-icons.mjs   (from apps/wallet). Output goes to public/.
 * The generated files are committed, so the build does not need to run this script.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

const BG = [0x1b, 0x10, 0x26];
const PUMPKIN = [0xff, 0x9a, 0x3c];
const RIB = [0xe5, 0x7f, 0x22];
const STEM = [0x8f, 0xe3, 0x88];

const ellipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const rect = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
function triangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const d = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
  const d1 = d(x, y, ax, ay, bx, by);
  const d2 = d(x, y, bx, by, cx, cy);
  const d3 = d(x, y, cx, cy, ax, ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/** Colour of the pumpkin scene at a point of the unit square. */
function scene(x, y) {
  if (rect(x, y, 0.455, 0.19, 0.545, 0.33)) return STEM;
  if (ellipse(x, y, 0.5, 0.58, 0.37, 0.3)) {
    const carved =
      triangle(x, y, [0.32, 0.54], [0.46, 0.54], [0.39, 0.4]) ||
      triangle(x, y, [0.54, 0.54], [0.68, 0.54], [0.61, 0.4]) ||
      rect(x, y, 0.37, 0.64, 0.63, 0.72);
    if (carved) return BG;
    const rib = ellipse(x, y, 0.5, 0.58, 0.13, 0.3) && !ellipse(x, y, 0.5, 0.58, 0.115, 0.285);
    return rib ? RIB : PUMPKIN;
  }
  return null;
}

function render(size, scale) {
  const AA = 3;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < AA; sy++) {
        for (let sx = 0; sx < AA; sx++) {
          const u = (px + (sx + 0.5) / AA) / size;
          const v = (py + (sy + 0.5) / AA) / size;
          const c = scene((u - 0.5) / scale + 0.5, (v - 0.5) / scale + 0.5) ?? BG;
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const n = AA * AA;
      const o = py * (size * 4 + 1) + 1 + px * 4;
      raw[o] = Math.round(r / n);
      raw[o + 1] = Math.round(g / n);
      raw[o + 2] = Math.round(b / n);
      raw[o + 3] = 255;
    }
  }
  return raw;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size, scale) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(render(size, scale))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Trick or Trust pumpkin">
  <rect width="512" height="512" fill="${hex(BG)}"/>
  <rect x="233" y="97" width="46" height="72" fill="${hex(STEM)}"/>
  <ellipse cx="256" cy="297" rx="190" ry="154" fill="${hex(PUMPKIN)}"/>
  <ellipse cx="256" cy="297" rx="67" ry="154" fill="none" stroke="${hex(RIB)}" stroke-width="15"/>
  <polygon points="164,276 236,276 200,205" fill="${hex(BG)}"/>
  <polygon points="276,276 348,276 312,205" fill="${hex(BG)}"/>
  <rect x="190" y="328" width="132" height="41" fill="${hex(BG)}"/>
</svg>
`;

mkdirSync('public/icons', { recursive: true });
writeFileSync('public/icons/icon-192.png', png(192, 1));
writeFileSync('public/icons/icon-512.png', png(512, 1));
// Maskable: the pumpkin stays inside the central safe zone (80% circle) of a full-bleed background.
writeFileSync('public/icons/maskable-512.png', png(512, 0.68));
writeFileSync('public/icons/icon.svg', svg);
console.log('icons written to public/icons');
