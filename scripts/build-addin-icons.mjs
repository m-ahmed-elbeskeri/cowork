#!/usr/bin/env node
// Generate the three PNG icon sizes (16, 32, 80) the Office add-in
// manifest declares, with no dependencies beyond Node's stdlib. The
// images are solid-colour rounded squares using the Cowork accent
// (#bf7743) with a small white "spark" mark in the centre.
//
// Run once after cloning (or whenever the icon design changes):
//
//   node scripts/build-addin-icons.mjs
//
// Output: office-addin/assets/icon-{16,32,80}.png

import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

// ─── CRC-32 table (eager — must be ready before any encodePng call) ──
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(typeStr, data) {
  const type = Buffer.from(typeStr, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([type, data])), 0);
  return Buffer.concat([length, type, data, crcBuf]);
}

// PNG encoder. Spec-compliant: signature, IHDR, IDAT (deflated raw
// pixels with per-row filter byte 0), IEND.
function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8);   // bit depth
  ihdr.writeUInt8(6, 9);   // colour type: truecolour + alpha
  ihdr.writeUInt8(0, 10);  // compression: deflate
  ihdr.writeUInt8(0, 11);  // filter: standard
  ihdr.writeUInt8(0, 12);  // interlace: none

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.slice(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ─── icon rendering ──────────────────────────────────────────────────

function insideRoundedSquare(x, y, size, r) {
  const max = size - 1;
  if (x < 0 || x > max || y < 0 || y > max) return false;
  const corner = (px, py) => {
    const dx = x - px, dy = y - py;
    return Math.sqrt(dx * dx + dy * dy) <= r;
  };
  if (x < r && y < r) return corner(r, r);
  if (x > max - r && y < r) return corner(max - r, r);
  if (x < r && y > max - r) return corner(r, max - r);
  if (x > max - r && y > max - r) return corner(max - r, max - r);
  return true;
}

const COWORK_ORANGE = [0xbf, 0x77, 0x43];
const WHITE = [0xff, 0xff, 0xff];

function renderIcon(size) {
  const buf = new Uint8Array(size * size * 4);
  const r = Math.max(2, Math.round(size * (14 / 80)));
  const cx = size / 2;
  const cy = size / 2;
  const sparkR = Math.max(1, Math.round(size * 0.07));
  const armLen = Math.max(2, Math.round(size * 0.22));
  const armWidth = Math.max(1, Math.round(size * 0.07));

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      let color = null;
      let alpha = 0;

      if (insideRoundedSquare(x, y, size, r)) {
        color = COWORK_ORANGE;
        alpha = 255;
      }

      const dx = x - cx + 0.5;
      const dy = y - cy + 0.5;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const onCircle = dist <= sparkR;
      const armX = Math.abs(dy) < armWidth / 2 && Math.abs(dx) <= armLen && Math.abs(dx) > sparkR;
      const armY = Math.abs(dx) < armWidth / 2 && Math.abs(dy) <= armLen && Math.abs(dy) > sparkR;
      if (alpha === 255 && (onCircle || armX || armY)) {
        color = WHITE;
      }

      if (color) {
        buf[idx]     = color[0];
        buf[idx + 1] = color[1];
        buf[idx + 2] = color[2];
        buf[idx + 3] = alpha;
      }
    }
  }
  return buf;
}

// ─── main ────────────────────────────────────────────────────────────

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, '..', 'office-addin', 'assets');
mkdirSync(OUT_DIR, { recursive: true });

const SIZES = [16, 32, 80];
for (const size of SIZES) {
  const pixels = renderIcon(size);
  const png = encodePng(size, size, pixels);
  const path = resolve(OUT_DIR, `icon-${size}.png`);
  writeFileSync(path, png);
  console.log(`wrote ${path} (${png.length} bytes)`);
}
