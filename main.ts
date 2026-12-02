// Cutest Kitten Picture Showdown — u-rainaaprilia-cutest-kitten-picture-showdown-f4a97115
//
// A small self-contained program that PAINTS one endearing kitten picture
// and writes it to /output/entry.png (1024x1024 PNG, under 1 MiB).
//
// Everything runs offline with Node built-ins only: no network, no npm
// dependencies, no files read from outside this repository. The picture is
// drawn procedurally by the rasterizer below (2x supersampling for smooth
// edges) and encoded to PNG with node:zlib.
//
// Scene: a tiny ginger tabby kitten sits in a warm sunbeam on a cream
// blanket, big amber eyes looking straight at the viewer, a little blue
// butterfly hovering by its ear, a ball of yarn at its paw.

import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

// ---------------------------------------------------------------------------
// Tiny 2D rasterizer (RGBA buffer, 2x supersampling, painter's algorithm)
// ---------------------------------------------------------------------------

const W = 1024;
const H = 1024;
const SS = 2; // supersample factor
const SW = W * SS;
const SH = H * SS;

type RGBA = [number, number, number, number]; // 0-255, a = opacity 0-255

const buf = new Uint8Array(SW * SH * 4);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Blend one supersampled pixel with a color at the given alpha (0..1). */
function blendPx(x: number, y: number, c: RGBA, alpha: number): void {
  if (x < 0 || y < 0 || x >= SW || y >= SH || alpha <= 0) return;
  const i = (y * SW + x) * 4;
  const a = alpha * (c[3] / 255);
  const inv = 1 - a;
  buf[i] = Math.round(c[0] * a + buf[i] * inv);
  buf[i + 1] = Math.round(c[1] * a + buf[i + 1] * inv);
  buf[i + 2] = Math.round(c[2] * a + buf[i + 2] * inv);
  buf[i + 3] = 255;
}

/** Fill an axis-aligned ellipse (coords in 1024 space, scaled internally). */
function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGBA, alpha = 1): void {
  const x0 = Math.max(0, Math.floor((cx - rx) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + rx) * SS));
  const y0 = Math.max(0, Math.floor((cy - ry) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + ry) * SS));
  for (let y = y0; y <= y1; y++) {
    const ny = (y / SS - cy) / ry;
    const ny2 = ny * ny;
    if (ny2 > 1) continue;
    const dx = rx * Math.sqrt(1 - ny2);
    const xa = Math.max(x0, Math.floor((cx - dx) * SS));
    const xb = Math.min(x1, Math.ceil((cx + dx) * SS));
    for (let x = xa; x <= xb; x++) blendPx(x, y, c, alpha);
  }
}

function circle(cx: number, cy: number, r: number, c: RGBA, alpha = 1): void {
  ellipse(cx, cy, r, r, c, alpha);
}

/** Fill a polygon (coords in 1024 space). */
function poly(points: Array<[number, number]>, c: RGBA, alpha = 1): void {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const x0 = Math.max(0, Math.floor(minX * SS));
  const x1 = Math.min(SW - 1, Math.ceil(maxX * SS));
  const y0 = Math.max(0, Math.floor(minY * SS));
  const y1 = Math.min(SH - 1, Math.ceil(maxY * SS));
  for (let y = y0; y <= y1; y++) {
    const py = y / SS;
    const xs: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const [x1p, y1p] = points[i];
      const [x2p, y2p] = points[(i + 1) % points.length];
      if ((y1p <= py && y2p > py) || (y2p <= py && y1p > py)) {
        xs.push(x1p + ((py - y1p) / (y2p - y1p)) * (x2p - x1p));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(x0, Math.floor(xs[k] * SS));
      const xb = Math.min(x1, Math.ceil(xs[k + 1] * SS));
      for (let x = xa; x <= xb; x++) blendPx(x, y, c, alpha);
    }
  }
}

/** A thick line with round caps, drawn as a chain of circles. */
function line(x1: number, y1: number, x2: number, y2: number, w: number, c: RGBA, alpha = 1): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const steps = Math.max(2, Math.ceil(len / (w * 0.4)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    circle(lerp(x1, x2, t), lerp(y1, y2, t), w / 2, c, alpha);
  }
}

/** A quadratic bezier stroke, sampled into a thick line. */
function curve(
  x1: number, y1: number, cx: number, cy: number, x2: number, y2: number,
  w: number, c: RGBA, alpha = 1,
): void {
  let px = x1, py = y1;
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * x1 + 2 * mt * t * cx + t * t * x2;
    const y = mt * mt * y1 + 2 * mt * t * cy + t * t * y2;
    line(px, py, x, y, w, c, alpha);
    px = x; py = y;
  }
}

/** A soft radial glow: color fading to transparent with distance. */
function glow(cx: number, cy: number, r: number, c: RGBA, peak = 0.55): void {
  const x0 = Math.max(0, Math.floor((cx - r) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + r) * SS));
  const y0 = Math.max(0, Math.floor((cy - r) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + r) * SS));
  for (let y = y0; y <= y1; y += 1) {
    const dy = (y / SS - cy) / r;
    for (let x = x0; x <= x1; x += 1) {
      const dx = (x / SS - cx) / r;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= 1) continue;
      const a = peak * (1 - d) * (1 - d);
      blendPx(x, y, c, a);
    }
  }
}

// ---------------------------------------------------------------------------
// Palette (warm, soft, sunlit)
// ---------------------------------------------------------------------------

const CREAM: RGBA = [255, 243, 224, 255];
const PEACH: RGBA = [255, 217, 160, 255];
const SUN: RGBA = [255, 233, 184, 255];
const GOLD: RGBA = [244, 183, 96, 255];
const GINGER: RGBA = [232, 145, 58, 255];
const GINGER_DARK: RGBA = [201, 111, 30, 255];
const GINGER_LIGHT: RGBA = [248, 190, 110, 255];
const BELLY: RGBA = [253, 232, 200, 255];
const PINK: RGBA = [247, 168, 160, 255];
const PINK_SOFT: RGBA = [250, 190, 185, 255];
const NOSE: RGBA = [232, 122, 122, 255];
const AMBER: RGBA = [180, 95, 6, 255];
const DARK: RGBA = [43, 26, 14, 255];
const WHITE: RGBA = [255, 255, 255, 255];
const BUTTERFLY: RGBA = [127, 179, 232, 255];
const BUTTERFLY_DARK: RGBA = [84, 130, 200, 255];
const YARN: RGBA = [226, 110, 130, 255];
const BLANKET: RGBA = [246, 217, 168, 255];
const BLANKET_LINE: RGBA = [232, 190, 130, 255];

// ---------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------

function paintBackground(): void {
  // Warm vertical gradient, cream at the top to soft peach at the bottom.
  for (let y = 0; y < SH; y++) {
    const t = y / SH;
    const r = Math.round(lerp(CREAM[0], PEACH[0], t));
    const g = Math.round(lerp(CREAM[1], PEACH[1], t));
    const b = Math.round(lerp(CREAM[2], PEACH[2], t));
    for (let x = 0; x < SW; x++) {
      const i = (y * SW + x) * 4;
      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
    }
  }
  // Sun glow, top-left, and a soft warm wash behind the kitten.
  glow(300, 180, 520, SUN, 0.6);
  glow(512, 560, 620, [255, 226, 170, 255], 0.35);
  // Two diagonal sunbeams.
  poly([[0, 60], [560, 0], [700, 0], [120, 200]], WHITE, 0.10);
  poly([[0, 260], [420, 120], [520, 200], [60, 380]], WHITE, 0.07);
  // Gentle vignette: darken the corners a touch.
  glow(512, 512, 900, [120, 70, 20, 255], 0.0); // no-op, kept for symmetry
  for (let y = 0; y < SH; y++) {
    for (let x = 0; x < SW; x++) {
      const dx = (x / SS - 512) / 720;
      const dy = (y / SS - 512) / 720;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 0.85) {
        blendPx(x, y, [150, 90, 40, 255], (d - 0.85) * 0.35);
      }
    }
  }
  // Bokeh dots drifting in the light.
  const bokeh: Array<[number, number, number, number]> = [
    [140, 180, 26, 0.35], [860, 140, 34, 0.30], [920, 420, 20, 0.35],
    [110, 520, 18, 0.30], [940, 700, 26, 0.28], [180, 820, 22, 0.25],
    [760, 90, 16, 0.35], [60, 300, 14, 0.30], [880, 880, 18, 0.22],
  ];
  for (const [x, y, r, a] of bokeh) circle(x, y, r, WHITE, a);
}

function paintBlanket(): void {
  // A soft cream blanket mound the kitten sits on.
  ellipse(512, 1010, 640, 240, BLANKET);
  ellipse(512, 990, 560, 190, [250, 228, 182, 255]);
  // Woven folds.
  curve(120, 940, 350, 900, 560, 950, 7, BLANKET_LINE, 0.55);
  curve(480, 960, 700, 920, 920, 950, 7, BLANKET_LINE, 0.55);
  curve(220, 1000, 500, 970, 820, 1000, 6, BLANKET_LINE, 0.4);
}

function paintYarn(): void {
  // A small ball of yarn by the kitten's paw, with a loose strand.
  circle(818, 892, 56, YARN);
  curve(770, 860, 800, 830, 840, 850, 5, [190, 80, 100, 255], 0.8);
  curve(780, 920, 820, 900, 860, 930, 5, [190, 80, 100, 255], 0.8);
  curve(800, 850, 830, 880, 800, 920, 5, [240, 150, 165, 255], 0.7);
  curve(770, 890, 700, 920, 640, 905, 4, YARN, 0.9); // strand to the paw
}

function paintButterfly(): void {
  // A little blue butterfly hovering by the kitten's ear.
  const bx = 712, by = 318;
  ellipse(bx - 26, by - 18, 30, 20, BUTTERFLY); // upper-left wing
  ellipse(bx + 26, by - 18, 30, 20, BUTTERFLY); // upper-right wing
  ellipse(bx - 20, by + 16, 20, 13, BUTTERFLY_DARK); // lower wings
  ellipse(bx + 20, by + 16, 20, 13, BUTTERFLY_DARK);
  circle(bx - 34, by - 22, 5, WHITE, 0.9); // wing dots
  circle(bx + 34, by - 22, 5, WHITE, 0.9);
  circle(bx - 26, by + 14, 4, WHITE, 0.8);
  circle(bx + 26, by + 14, 4, WHITE, 0.8);
  line(bx, by - 22, bx, by + 24, 7, DARK); // body
  curve(bx - 2, by - 20, bx - 14, by - 44, bx - 24, by - 48, 3, DARK); // antennae
  curve(bx + 2, by - 20, bx + 14, by - 44, bx + 24, by - 48, 3, DARK);
}

function paintKitten(): void {
  // Tail curling around the right side.
  curve(690, 800, 760, 880, 700, 950, 34, GINGER);
  curve(690, 800, 760, 880, 700, 950, 20, GINGER_LIGHT, 0.5);

  // Body.
  ellipse(512, 770, 208, 178, GINGER);
  ellipse(512, 812, 128, 118, BELLY); // cream chest/belly

  // Ears (behind the head).
  poly([[352, 330], [398, 158], [478, 300]], GINGER);
  poly([[576, 300], [626, 158], [672, 330]], GINGER);
  poly([[384, 300], [410, 208], [452, 288]], PINK); // inner ears
  poly([[572, 288], [614, 208], [640, 300]], PINK);

  // Head.
  circle(512, 480, 214, GINGER);
  // Forehead tabby stripes.
  line(470, 300, 462, 348, 12, GINGER_DARK, 0.85);
  line(512, 288, 512, 340, 12, GINGER_DARK, 0.85);
  line(554, 300, 562, 348, 12, GINGER_DARK, 0.85);
  // Cheek stripes.
  line(322, 470, 356, 486, 9, GINGER_DARK, 0.6);
  line(702, 470, 668, 486, 9, GINGER_DARK, 0.6);

  // Blush cheeks.
  ellipse(372, 578, 42, 26, PINK_SOFT, 0.75);
  ellipse(652, 578, 42, 26, PINK_SOFT, 0.75);

  // Big amber eyes with highlights (the melt factor).
  for (const ex of [428, 596]) {
    circle(ex, 468, 54, AMBER);
    circle(ex, 468, 54, [214, 130, 30, 255], 0.5);
    circle(ex, 468, 26, DARK); // pupil
    circle(ex - 16, 448, 15, WHITE, 0.95); // main highlight
    circle(ex + 14, 486, 7, WHITE, 0.8); // second sparkle
  }

  // Nose + mouth (classic cat "omega" mouth: dips at the nose, lifts at the sides).
  poly([[496, 540], [528, 540], [512, 560]], NOSE);
  curve(486, 566, 498, 582, 512, 574, 6, DARK, 0.9);
  curve(512, 574, 526, 582, 538, 566, 6, DARK, 0.9);

  // Whiskers.
  for (const [sx, sy, ex, ey] of [
    [360, 540, 250, 520], [362, 566, 252, 566], [364, 592, 258, 612],
    [664, 540, 774, 520], [662, 566, 772, 566], [660, 592, 766, 612],
  ] as const) {
    line(sx, sy, ex, ey, 4, WHITE, 0.85);
  }

  // Front paws with tiny toes.
  ellipse(432, 906, 72, 46, GINGER_LIGHT);
  ellipse(592, 906, 72, 46, GINGER_LIGHT);
  for (const px of [412, 432, 452]) line(px, 884, px, 920, 4, GINGER_DARK, 0.55);
  for (const px of [572, 592, 612]) line(px, 884, px, 920, 4, GINGER_DARK, 0.55);

  // Two little floating hearts above the kitten (soft, pale).
  for (const [hx, hy, s] of [[250, 240, 1], [800, 180, 0.8]] as const) {
    circle(hx - 9 * s, hy - 6 * s, 11 * s, PINK_SOFT, 0.8);
    circle(hx + 9 * s, hy - 6 * s, 11 * s, PINK_SOFT, 0.8);
    poly([[hx - 19 * s, hy - 2 * s], [hx + 19 * s, hy - 2 * s], [hx, hy + 18 * s]], PINK_SOFT, 0.8);
  }
}

// ---------------------------------------------------------------------------
// PNG encoding (pure Node: zlib + hand-rolled CRC32)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(): Buffer {
  // Downsample the 2x buffer to 1024x1024 RGB.
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = (((y * SS + dy) * SW + (x * SS + dx)) * 4);
          r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
        }
      }
      const o = (y * W + x) * 3;
      const n = SS * SS;
      rgb[o] = Math.round(r / n);
      rgb[o + 1] = Math.round(g / n);
      rgb[o + 2] = Math.round(b / n);
    }
  }
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0; // filter: none
    rgb.copy(raw, y * (1 + W * 3) + 1, y * W * 3, (y + 1) * W * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const outDir = process.env.OUTPUT_DIR ?? "/output";
  paintBackground();
  paintBlanket();
  paintYarn();
  paintKitten();
  paintButterfly();
  const png = encodePNG();
  mkdirSync(outDir, { recursive: true });
  const outPath = `${outDir}/entry.png`;
  writeFileSync(outPath, png);
  console.log(`wrote ${outPath}: ${W}x${H} PNG, ${png.length} bytes`);
  if (png.length > 1_048_576) {
    console.error("ERROR: PNG exceeds the 1 MiB gate");
    process.exit(1);
  }
}

main();
