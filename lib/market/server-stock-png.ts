import { deflateSync, inflateSync } from 'node:zlib';
import { fetchTickerLogoBuffer } from '@/lib/market/og-fetcher';
import { detectMarketSentiment } from '@/lib/market/sentiment';
import { type MarketArticle, parseAffectedTickers } from '@/lib/market/types';

// ============================================================================
// Zero-dependency Pure Node.js PNG Encoder & Decoder (Alpine Docker safe)
// Renders a pure 1200x675 Stock Chart + Company Logo PNG WITHOUT any headline
// text overlay, WITHOUT Graphic Studio bottom panel, and WITHOUT watermarks.
// ============================================================================

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function encodeRgbaToPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const rawScanlines = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride);
    rawScanlines[rowStart] = 0; // Filter type 0 (None)
    rawScanlines.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }

  const compressed = deflateSync(rawScanlines, { level: 6 });
  const cIhdr = makeChunk('IHDR', ihdr);
  const cIdat = makeChunk('IDAT', new Uint8Array(compressed));
  const cIend = makeChunk('IEND', new Uint8Array(0));

  const totalLen = PNG_SIG.length + cIhdr.length + cIdat.length + cIend.length;
  const out = Buffer.allocUnsafe(totalLen);
  let pos = 0;
  out.set(PNG_SIG, pos);
  pos += PNG_SIG.length;
  out.set(cIhdr, pos);
  pos += cIhdr.length;
  out.set(cIdat, pos);
  pos += cIdat.length;
  out.set(cIend, pos);
  return out;
}

type DecodedRgba = { width: number; height: number; data: Uint8Array };

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgba(pngBytes: Uint8Array): DecodedRgba | null {
  try {
    if (pngBytes.length < 33) return null;
    for (let i = 0; i < 8; i++) {
      if (pngBytes[i] !== PNG_SIG[i]) return null;
    }

    const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    let palette: Uint8Array | null = null;
    let trns: Uint8Array | null = null;
    const idatParts: Uint8Array[] = [];

    while (offset + 8 <= pngBytes.length) {
      const len = view.getUint32(offset, false);
      const type = String.fromCharCode(
        pngBytes[offset + 4],
        pngBytes[offset + 5],
        pngBytes[offset + 6],
        pngBytes[offset + 7],
      );
      const dataStart = offset + 8;
      const dataEnd = dataStart + len;
      if (dataEnd + 4 > pngBytes.length) break;
      const chunkData = pngBytes.subarray(dataStart, dataEnd);

      if (type === 'IHDR') {
        width = view.getUint32(dataStart, false);
        height = view.getUint32(dataStart + 4, false);
        bitDepth = chunkData[8];
        colorType = chunkData[9];
        interlace = chunkData[12];
      } else if (type === 'PLTE') {
        palette = chunkData;
      } else if (type === 'tRNS') {
        trns = chunkData;
      } else if (type === 'IDAT') {
        idatParts.push(chunkData);
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }

    if (!width || !height || width > 2500 || height > 2500 || bitDepth !== 8 || interlace !== 0) {
      return null;
    }

    const channels =
      colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 || colorType === 3 ? 1 : 0;
    if (!channels) return null;

    let totalIdat = 0;
    for (const p of idatParts) totalIdat += p.length;
    const mergedIdat = new Uint8Array(totalIdat);
    let pos = 0;
    for (const p of idatParts) {
      mergedIdat.set(p, pos);
      pos += p.length;
    }

    const inflated = new Uint8Array(inflateSync(mergedIdat));
    const bpp = channels;
    const rowBytes = width * bpp;
    if (inflated.length < height * (1 + rowBytes)) return null;

    const recon = new Uint8Array(height * rowBytes);
    for (let y = 0; y < height; y++) {
      const filter = inflated[y * (1 + rowBytes)];
      const srcOff = y * (1 + rowBytes) + 1;
      const dstOff = y * rowBytes;
      const prevOff = (y - 1) * rowBytes;

      for (let x = 0; x < rowBytes; x++) {
        const raw = inflated[srcOff + x];
        const a = x >= bpp ? recon[dstOff + x - bpp] : 0;
        const b = y > 0 ? recon[prevOff + x] : 0;
        const c = x >= bpp && y > 0 ? recon[prevOff + x - bpp] : 0;
        let val = raw;
        if (filter === 1) val = (raw + a) & 0xff;
        else if (filter === 2) val = (raw + b) & 0xff;
        else if (filter === 3) val = (raw + ((a + b) >>> 1)) & 0xff;
        else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
        recon[dstOff + x] = val;
      }
    }

    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const di = i * 4;
      if (colorType === 6) {
        const si = i * 4;
        rgba[di] = recon[si];
        rgba[di + 1] = recon[si + 1];
        rgba[di + 2] = recon[si + 2];
        rgba[di + 3] = recon[si + 3];
      } else if (colorType === 2) {
        const si = i * 3;
        rgba[di] = recon[si];
        rgba[di + 1] = recon[si + 1];
        rgba[di + 2] = recon[si + 2];
        rgba[di + 3] = 255;
      } else if (colorType === 4) {
        const si = i * 2;
        rgba[di] = recon[si];
        rgba[di + 1] = recon[si];
        rgba[di + 2] = recon[si];
        rgba[di + 3] = recon[si + 1];
      } else if (colorType === 0) {
        const g = recon[i];
        rgba[di] = g;
        rgba[di + 1] = g;
        rgba[di + 2] = g;
        rgba[di + 3] = 255;
      } else if (colorType === 3 && palette) {
        const idx = recon[i];
        const pi = idx * 3;
        rgba[di] = palette[pi] ?? 0;
        rgba[di + 1] = palette[pi + 1] ?? 0;
        rgba[di + 2] = palette[pi + 2] ?? 0;
        rgba[di + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }

    return { width, height, data: rgba };
  } catch {
    return null;
  }
}

// ============================================================================
// Pixel Buffer Drawing Helpers (Anti-aliased primitives + 5x7 crisp bitmap font)
// ============================================================================

const GLYPHS_5X7: Record<string, string[]> = {
  $: ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

function blendPixel(
  buf: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
) {
  if (x < 0 || y < 0 || x >= width || y >= height || alpha <= 0) return;
  const idx = (y * width + x) * 4;
  const a = Math.min(1, alpha);
  const inv = 1 - a;
  buf[idx] = Math.round(r * a + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * a + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * a + buf[idx + 2] * inv);
  buf[idx + 3] = 255;
}

function drawFilledRoundRect(
  buf: Uint8Array,
  W: number,
  H: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  radius: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
) {
  const x0 = Math.max(0, Math.floor(rx - 1));
  const y0 = Math.max(0, Math.floor(ry - 1));
  const x1 = Math.min(W - 1, Math.ceil(rx + rw + 1));
  const y1 = Math.min(H - 1, Math.ceil(ry + rh + 1));
  const cx0 = rx + radius;
  const cy0 = ry + radius;
  const cx1 = rx + rw - radius;
  const cy1 = ry + rh - radius;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const nx = px < cx0 ? cx0 : px > cx1 ? cx1 : px;
      const ny = py < cy0 ? cy0 : py > cy1 ? cy1 : py;
      const dist = Math.hypot(px - nx, py - ny) - radius;
      if (dist <= 0.5) {
        const cov = Math.max(0, Math.min(1, 0.5 - dist));
        blendPixel(buf, W, H, x, y, r, g, b, alpha * cov);
      }
    }
  }
}

function drawThickSegment(
  buf: Uint8Array,
  W: number,
  H: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
) {
  const half = thickness / 2;
  const pad = Math.ceil(half + 2);
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + pad));
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy || 1;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
      const projX = x0 + t * dx;
      const projY = y0 + t * dy;
      const dist = Math.hypot(px - projX, py - projY);
      if (dist <= half + 1) {
        const cov = Math.max(0, Math.min(1, half + 0.5 - dist));
        blendPixel(buf, W, H, x, y, r, g, b, alpha * cov);
      }
    }
  }
}

function drawGlyphText(
  buf: Uint8Array,
  W: number,
  H: number,
  text: string,
  startX: number,
  startY: number,
  scale: number,
  r: number,
  g: number,
  b: number,
  alpha = 1,
) {
  const upper = text.toUpperCase();
  let cursorX = startX;
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    const glyph = GLYPHS_5X7[ch] || GLYPHS_5X7[' '];
    for (let gy = 0; gy < 7; gy++) {
      const row = glyph[gy];
      for (let gx = 0; gx < 5; gx++) {
        if (row[gx] === '1') {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              blendPixel(
                buf,
                W,
                H,
                Math.round(cursorX + gx * scale + sx),
                Math.round(startY + gy * scale + sy),
                r,
                g,
                b,
                alpha,
              );
            }
          }
        }
      }
    }
    cursorX += 6 * scale;
  }
}

function compositeDecodedImageBilinear(
  dst: Uint8Array,
  W: number,
  H: number,
  src: DecodedRgba,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  for (let y = 0; y < dh; y++) {
    const ty = Math.round(dy + y);
    if (ty < 0 || ty >= H) continue;
    const sy = ((y + 0.5) * src.height) / dh - 0.5;
    const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(src.height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));

    for (let x = 0; x < dw; x++) {
      const tx = Math.round(dx + x);
      if (tx < 0 || tx >= W) continue;
      const sx = ((x + 0.5) * src.width) / dw - 0.5;
      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(src.width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const r = src.data[i00] * w00 + src.data[i10] * w10 + src.data[i01] * w01 + src.data[i11] * w11;
      const g =
        src.data[i00 + 1] * w00 + src.data[i10 + 1] * w10 + src.data[i01 + 1] * w01 + src.data[i11 + 1] * w11;
      const b =
        src.data[i00 + 2] * w00 + src.data[i10 + 2] * w10 + src.data[i01 + 2] * w01 + src.data[i11 + 2] * w11;
      const a =
        (src.data[i00 + 3] * w00 + src.data[i10 + 3] * w10 + src.data[i01 + 3] * w01 + src.data[i11 + 3] * w11) /
        255;

      if (a > 0.005) {
        blendPixel(dst, W, H, tx, ty, r, g, b, a);
      }
    }
  }
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function nextRand(state: { s: number }): number {
  let x = state.s || 123456789;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.s = x >>> 0;
  return (state.s % 10000) / 10000;
}

export async function generateServerStockHeroPng(article: MarketArticle): Promise<Buffer> {
  const W = 1200;
  const H = 675;
  const buf = new Uint8Array(W * H * 4);

  const sentiment = detectMarketSentiment(article);
  const theme =
    sentiment === 'bullish'
      ? {
          bg0: [7, 21, 33] as const,
          bg1: [11, 39, 41] as const,
          bg2: [14, 64, 52] as const,
          accent: [52, 211, 153] as const,
          upward: true as boolean | null,
        }
      : sentiment === 'bearish'
        ? {
            bg0: [11, 17, 32] as const,
            bg1: [34, 17, 38] as const,
            bg2: [72, 18, 37] as const,
            accent: [251, 113, 133] as const,
            upward: false as boolean | null,
          }
        : {
            bg0: [9, 20, 38] as const,
            bg1: [16, 34, 60] as const,
            bg2: [23, 52, 88] as const,
            accent: [56, 189, 248] as const,
            upward: null as boolean | null,
          };

  // 1. Diagonal gradient + radial spotlight glow
  const spotX = W * 0.73;
  const spotY = H * 0.44;
  for (let y = 0; y < H; y++) {
    const ty = y / H;
    for (let x = 0; x < W; x++) {
      const tx = x / W;
      const t = Math.min(1, tx * 0.62 + ty * 0.38);
      let r: number, g: number, b: number;
      if (t < 0.55) {
        const k = t / 0.55;
        r = theme.bg0[0] + (theme.bg1[0] - theme.bg0[0]) * k;
        g = theme.bg0[1] + (theme.bg1[1] - theme.bg0[1]) * k;
        b = theme.bg0[2] + (theme.bg1[2] - theme.bg0[2]) * k;
      } else {
        const k = (t - 0.55) / 0.45;
        r = theme.bg1[0] + (theme.bg2[0] - theme.bg1[0]) * k;
        g = theme.bg1[1] + (theme.bg2[1] - theme.bg1[1]) * k;
        b = theme.bg1[2] + (theme.bg2[2] - theme.bg1[2]) * k;
      }

      const dist = Math.hypot(x - spotX, y - spotY);
      if (dist < 430) {
        const glow = Math.pow(1 - dist / 430, 2) * 0.24;
        r = r * (1 - glow) + theme.accent[0] * glow;
        g = g * (1 - glow) + theme.accent[1] * glow;
        b = b * (1 - glow) + theme.accent[2] * glow;
      }

      const idx = (y * W + x) * 4;
      buf[idx] = Math.round(r);
      buf[idx + 1] = Math.round(g);
      buf[idx + 2] = Math.round(b);
      buf[idx + 3] = 255;
    }
  }

  // 2. Subtle market terminal grid
  for (let gx = 90; gx < W; gx += 100) {
    for (let y = 0; y < H; y++) blendPixel(buf, W, H, gx, y, 255, 255, 255, 0.05);
  }
  for (let gy = 85; gy < H; gy += 85) {
    for (let x = 0; x < W; x++) blendPixel(buf, W, H, x, gy, 255, 255, 255, 0.05);
  }

  // 3. Seeded procedural chart curve & candlesticks matching news sentiment
  const rng = { s: hashSeed(`${String(article.id)}-${article.ai_title || article.title || ''}`) };
  const steps = 26;
  const pts: { x: number; y: number }[] = [];
  let curY =
    theme.upward === true ? H * 0.78 : theme.upward === false ? H * 0.28 : H * 0.52;
  const drift = theme.upward === true ? -10.5 : theme.upward === false ? 10.2 : 0.2;

  for (let i = 0; i <= steps; i++) {
    const x = (W / steps) * i;
    curY = Math.max(105, Math.min(H - 85, curY + drift + (nextRand(rng) - 0.48) * 52));
    pts.push({ x, y: curY });
  }

  // Translucent area fill under trend curve
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const xStart = Math.max(0, Math.floor(p0.x));
    const xEnd = Math.min(W - 1, Math.floor(p1.x));
    for (let x = xStart; x <= xEnd; x++) {
      const k = p1.x > p0.x ? (x - p0.x) / (p1.x - p0.x) : 0;
      const lineY = Math.round(p0.y + (p1.y - p0.y) * k);
      for (let y = lineY; y < H; y++) {
        const fade = Math.max(0, 1 - (y - lineY) / (H - 80)) * 0.18;
        blendPixel(buf, W, H, x, y, theme.accent[0], theme.accent[1], theme.accent[2], fade);
      }
    }
  }

  // Candlesticks along right side
  for (let i = 9; i < pts.length - 1; i++) {
    const p = pts[i];
    const open = p.y + (nextRand(rng) - 0.5) * 32;
    const close = pts[i + 1].y;
    const high = Math.min(open, close) - nextRand(rng) * 24;
    const low = Math.max(open, close) + nextRand(rng) * 24;
    const bull = close <= open;
    const cr = bull ? 52 : 251;
    const cg = bull ? 211 : 113;
    const cb = bull ? 153 : 133;
    drawThickSegment(buf, W, H, p.x, high, p.x, low, 2, cr, cg, cb, 0.34);
    const bodyTop = Math.min(open, close);
    const bodyH = Math.max(6, Math.abs(close - open));
    drawFilledRoundRect(buf, W, H, p.x - 8, bodyTop, 16, bodyH, 3, cr, cg, cb, 0.3);
  }

  // Glowing trend curve (outer glow + crisp inner core)
  for (let i = 0; i < pts.length - 1; i++) {
    drawThickSegment(
      buf,
      W,
      H,
      pts[i].x,
      pts[i].y,
      pts[i + 1].x,
      pts[i + 1].y,
      14,
      theme.accent[0],
      theme.accent[1],
      theme.accent[2],
      0.18,
    );
    drawThickSegment(
      buf,
      W,
      H,
      pts[i].x,
      pts[i].y,
      pts[i + 1].x,
      pts[i + 1].y,
      4.5,
      theme.accent[0],
      theme.accent[1],
      theme.accent[2],
      0.96,
    );
  }

  // 4. Pure visual company logo card & clean ticker symbol (NO headline text overlay!)
  const tickers = parseAffectedTickers(article.affected_tickers);
  const primaryTicker = tickers[0] || '';
  let decodedLogo: DecodedRgba | null = null;

  if (primaryTicker) {
    const fetchedLogo = await fetchTickerLogoBuffer(primaryTicker);
    if (fetchedLogo && fetchedLogo.contentType === 'image/png') {
      decodedLogo = decodePngToRgba(new Uint8Array(fetchedLogo.buffer));
    }
  }

  if (primaryTicker) {
    const cardSize = 210;
    const cardX = 96;
    const cardY = Math.round((H - cardSize) / 2);

    // Subtle drop shadow + crisp white logo card
    drawFilledRoundRect(buf, W, H, cardX + 4, cardY + 12, cardSize, cardSize, 42, 0, 0, 0, 0.35);
    drawFilledRoundRect(buf, W, H, cardX, cardY, cardSize, cardSize, 42, 255, 255, 255, 0.98);

    if (decodedLogo) {
      const pad = 32;
      const maxBox = cardSize - pad * 2;
      const ratio = Math.min(maxBox / decodedLogo.width, maxBox / decodedLogo.height);
      const dw = Math.max(1, Math.round(decodedLogo.width * ratio));
      const dh = Math.max(1, Math.round(decodedLogo.height * ratio));
      compositeDecodedImageBilinear(
        buf,
        W,
        H,
        decodedLogo,
        cardX + (cardSize - dw) / 2,
        cardY + (cardSize - dh) / 2,
        dw,
        dh,
      );
    } else {
      const mono = `$${primaryTicker.slice(0, 4)}`;
      const scale = 6;
      const textW = (mono.length * 6 - 1) * scale;
      drawGlyphText(
        buf,
        W,
        H,
        mono,
        cardX + (cardSize - textW) / 2,
        cardY + (cardSize - 7 * scale) / 2,
        scale,
        24,
        35,
        58,
        1,
      );
    }

    // Large crisp ticker badge beside logo card
    const textX = cardX + cardSize + 44;
    drawGlyphText(buf, W, H, 'US EQUITIES', textX, cardY + 26, 3, 200, 214, 232, 0.75);
    drawGlyphText(buf, W, H, `$${primaryTicker}`, textX, cardY + 68, 10, 255, 255, 255, 0.98);

    if (tickers.length > 1) {
      let chipX = textX;
      const chipY = cardY + 160;
      for (const sec of tickers.slice(1, 5)) {
        const label = `$${sec.replace(/[^A-Z0-9.-]/gi, '').slice(0, 6)}`;
        const scale = 3;
        const tw = (label.length * 6 - 1) * scale;
        const pw = tw + 30;
        drawFilledRoundRect(buf, W, H, chipX, chipY, pw, 42, 12, 255, 255, 255, 0.14);
        drawGlyphText(buf, W, H, label, chipX + 15, chipY + 11, scale, 240, 246, 255, 0.92);
        chipX += pw + 12;
      }
    }
  } else {
    drawGlyphText(buf, W, H, 'WALL STREET', 96, 245, 4, 200, 214, 232, 0.78);
    drawGlyphText(buf, W, H, 'US MARKET', 96, 295, 10, 255, 255, 255, 0.98);
  }

  return encodeRgbaToPng(W, H, buf);
}
