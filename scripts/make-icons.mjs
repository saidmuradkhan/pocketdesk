// Generates every PNG icon the app needs (no image tools required).
// Design: rounded gradient square with a 3×3 deck of keys, one highlighted.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');

// ---- tiny PNG encoder (RGBA, 8-bit) ----
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- drawing with signed distance fields (smooth edges at any size) ----
const roundRect = (px, py, cx, cy, hw, hh, r) => {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const cover = (d, px) => Math.min(1, Math.max(0, 0.5 - d / px));
const mix = (a, b, t) => a + (b - a) * t;
// Straight-alpha "source over" compositing.
const over = (dst, rgb, a) => {
  const outA = a + dst[3] * (1 - a);
  if (outA <= 0) return;
  for (let k = 0; k < 3; k++) dst[k] = (rgb[k] * a + dst[k] * dst[3] * (1 - a)) / outA;
  dst[3] = outA;
};

/**
 * @param {number} size
 * @param {{ bg?: boolean, mono?: boolean, pad?: number }} o
 *   bg: draw gradient background; mono: black glyph only (macOS tray template)
 */
function draw(size, o = {}) {
  const { bg = true, mono = false, pad = 0 } = o;
  const buf = Buffer.alloc(size * size * 4);
  const px = 1 / size; // one pixel in unit space
  const A = [109, 93, 252]; // #6d5dfc
  const B = [59, 130, 246]; // #3b82f6
  const HL = [255, 214, 102];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const c = [0, 0, 0, 0];
      const inset = 0.5 - pad;
      if (bg) {
        const d = roundRect(u, v, 0.5, 0.5, inset, inset, 0.22 * inset * 2);
        const t = (u + v) / 2;
        over(c, [mix(A[0], B[0], t), mix(A[1], B[1], t), mix(A[2], B[2], t)], cover(d, px));
      }
      // 3×3 keys
      // keep keys inside the maskable-icon safe zone when the background bleeds off the edge
      const area = bg ? Math.min(0.56 * inset * 2, 0.52) : 0.9;
      const cell = area / 3;
      const key = cell * 0.78;
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          const cx = 0.5 + (i - 1) * cell;
          const cy = 0.5 + (j - 1) * cell;
          const d = roundRect(u, v, cx, cy, key / 2, key / 2, key * 0.22);
          const a = cover(d, px);
          if (a <= 0) continue;
          if (mono) over(c, [0, 0, 0], a);
          else over(c, i === 2 && j === 0 ? HL : [255, 255, 255], a * (i === 2 && j === 0 ? 1 : 0.92));
        }
      }
      const o4 = (y * size + x) * 4;
      // un-premultiply is unnecessary: colours were blended over transparent with alpha tracked separately
      buf[o4] = Math.round(c[0]);
      buf[o4 + 1] = Math.round(c[1]);
      buf[o4 + 2] = Math.round(c[2]);
      buf[o4 + 3] = Math.round(c[3] * 255);
    }
  }
  return png(size, buf);
}

const out = (rel, data) => {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  console.log('wrote', rel);
};

out('build/icon.png', draw(1024, { pad: 0.06 }));
out('assets/icon.png', draw(256));
out('assets/tray.png', draw(32, { pad: 0 }));
out('assets/tray@2x.png', draw(64, { pad: 0 }));
out('assets/trayTemplate.png', draw(18, { bg: false, mono: true }));
out('assets/trayTemplate@2x.png', draw(36, { bg: false, mono: true }));
out('web/public/icon-192.png', draw(192));
out('web/public/icon-512.png', draw(512));
out('web/public/maskable-512.png', draw(512, { pad: -0.2 }));
out('web/public/apple-touch-icon.png', draw(180, { pad: -0.2 }));

// Android launcher icons (legacy square icons work on every launcher).
for (const [dir, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
  out(`android/app/src/main/res/mipmap-${dir}/ic_launcher.png`, draw(size, { pad: 0.04 }));
}
