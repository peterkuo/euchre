import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

function chunk(type, data) {
  const input = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), input, u32(crc32(input))]);
}

function roundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function rot(px, py, cx, cy, deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const x = px - cx, y = py - cy;
  return [cx + x * c - y * s, cy + x * s + y * c];
}

function inDiamond(x, y) {
  return Math.abs(x) * 1.18 + Math.abs(y) < 0.42;
}

function inHeart(x, y) {
  const sx = Math.abs(x);
  const hy = -y + 0.08;
  const lobe = Math.hypot(sx - 0.21, hy - 0.14) < 0.24;
  const body = hy > -0.44 && hy < 0.16 && sx < (hy + 0.44) * 0.80;
  return lobe || body;
}

function inStar(x, y) {
  const a = Math.abs(x), b = Math.abs(y);
  return (a + b * 2.8 < 0.42) || (b + a * 2.8 < 0.42) || (a + b < 0.22);
}

function renderPNG(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const bg = [0x2a, 0x4b, 0x3e];       // Deep pine felt
  const bgDark = [0x1a, 0x33, 0x29];
  const cardFront = [0xfb, 0xf9, 0xf4];
  const border = [0xc9, 0xc0, 0xae];
  const red = [0xb8, 0x32, 0x27];
  const gold = [0xd4, 0xa2, 0x38];
  const goldDark = [0x9f, 0x73, 0x1e];

  const ss = 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const rad = Math.hypot(u - 0.5, v - 0.5);
          const t = Math.min(1, rad / 0.72);
          let col = [
            bg[0] + (bgDark[0] - bg[0]) * t * 0.65,
            bg[1] + (bgDark[1] - bg[1]) * t * 0.65,
            bg[2] + (bgDark[2] - bg[2]) * t * 0.65
          ];

          // Subtle gold diamond emblem frame for Euchre Right/Left Bower pair
          const dm = Math.abs(u - 0.5) + Math.abs(v - 0.5);
          if (dm > 0.39 && dm < 0.42) col = goldDark;

          // Left tilted Diamond Jack (Left Bower)
          const [lx, ly] = rot(u, v, 0.38, 0.52, -13);
          const dLeft = roundedRect(lx, ly, 0.38, 0.52, 0.195, 0.275, 0.036);
          if (dLeft < 0) {
            col = dLeft > -0.011 ? border : cardFront;
            if (inDiamond((lx - 0.38) / 0.26, (ly - 0.52) / 0.26)) col = red;
          }

          // Right tilted Heart Jack (Right Bower) with gold trump border & star
          const [rx, ry] = rot(u, v, 0.61, 0.48, 11);
          const dShadow = roundedRect(rx - 0.016, ry - 0.02, 0.61, 0.48, 0.195, 0.275, 0.036);
          if (dShadow < 0 && roundedRect(rx, ry, 0.61, 0.48, 0.195, 0.275, 0.036) >= 0) {
            col = [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55];
          }
          const dRight = roundedRect(rx, ry, 0.61, 0.48, 0.195, 0.275, 0.036);
          if (dRight < 0) {
            col = dRight > -0.015 ? gold : cardFront;
            if (inHeart((rx - 0.61) / 0.25, (ry - 0.50) / 0.25)) col = red;
            if (inStar((rx - 0.61) / 0.20, (ry - 0.28) / 0.20)) col = gold;
          }

          rAcc += col[0]; gAcc += col[1]; bAcc += col[2];
        }
      }
      const off = y * (size * 3 + 1) + 1 + x * 3;
      raw[off] = Math.round(rAcc / (ss * ss));
      raw[off + 1] = Math.round(gAcc / (ss * ss));
      raw[off + 2] = Math.round(bAcc / (ss * ss));
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

mkdirSync('icons', { recursive: true });
for (const n of [180, 192, 512]) {
  writeFileSync(`icons/app-${n}.png`, renderPNG(n));
}
console.log('Generated euchre icons: 180, 192, 512');
