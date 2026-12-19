// Brewed to Perfection: A Sleepy Owl Barista's First Latte Art
// Procedural storybook illustration rendered with a tiny SDF rasterizer.
// Node standard library only, no network. Writes a 1024x1024 PNG (entry.png)
// into MAKEFUN_OUTPUT_DIR (or ./output when the env var is unset).

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

// ---------------------------------------------------------------- canvas ---
const W = 1024;
const H = 1024;
const S = 2; // supersampling factor, box-downsampled at the end
const BW = W * S;
const BH = H * S;
const buf = new Uint8ClampedArray(BW * BH * 4);

type RGBA = [number, number, number, number];
type ColorFn = (x: number, y: number) => RGBA;
type Pt = [number, number];

function hex(h: string, a: number = 1): RGBA {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}
function mix(c1: RGBA, c2: RGBA, t: number): RGBA {
  const k = Math.max(0, Math.min(1, t));
  return [
    c1[0] + (c2[0] - c1[0]) * k,
    c1[1] + (c2[1] - c1[1]) * k,
    c1[2] + (c2[2] - c1[2]) * k,
    c1[3] + (c2[3] - c1[3]) * k,
  ];
}
function vgrad(y0: number, y1: number, c1: RGBA, c2: RGBA): ColorFn {
  return (_x: number, y: number): RGBA => mix(c1, c2, (y - y0) / (y1 - y0));
}
function hgrad(x0: number, x1: number, c1: RGBA, c2: RGBA): ColorFn {
  return (x: number, _y: number): RGBA => mix(c1, c2, (x - x0) / (x1 - x0));
}
function solid(c: RGBA): ColorFn {
  return (): RGBA => c;
}

function blendPixel(bx: number, by: number, c: RGBA, cover: number): void {
  const a = c[3] * cover;
  if (a <= 0.001) return;
  const i = (by * BW + bx) * 4;
  const ia = 1 - a;
  buf[i] = c[0] * a + buf[i] * ia;
  buf[i + 1] = c[1] * a + buf[i + 1] * ia;
  buf[i + 2] = c[2] * a + buf[i + 2] * ia;
  buf[i + 3] = 255;
}

// Fill wherever sdf(x,y) < 0 (design coords), soft = AA falloff width.
function fillSDF(
  x0: number, y0: number, x1: number, y1: number,
  sdf: (x: number, y: number) => number,
  color: ColorFn,
  soft: number = 1.4,
): void {
  const bx0 = Math.max(0, Math.floor(x0 * S));
  const by0 = Math.max(0, Math.floor(y0 * S));
  const bx1 = Math.min(BW - 1, Math.ceil(x1 * S));
  const by1 = Math.min(BH - 1, Math.ceil(y1 * S));
  for (let by = by0; by <= by1; by++) {
    const y = (by + 0.5) / S;
    for (let bx = bx0; bx <= bx1; bx++) {
      const x = (bx + 0.5) / S;
      const d = sdf(x, y);
      if (d > soft) continue;
      const cover = Math.max(0, Math.min(1, 0.5 - d / (2 * soft) + 0.5));
      blendPixel(bx, by, color(x, y), cover);
    }
  }
}

function ellipse(
  cx: number, cy: number, rx: number, ry: number,
  color: ColorFn, rot: number = 0, soft: number = 1.4,
): void {
  const cos = Math.cos(-rot);
  const sin = Math.sin(-rot);
  const ext = Math.max(rx, ry) + soft + 2;
  fillSDF(cx - ext, cy - ext, cx + ext, cy + ext, (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    const k = Math.sqrt((lx / rx) * (lx / rx) + (ly / ry) * (ly / ry));
    return (k - 1) * Math.min(rx, ry);
  }, color, soft);
}

function circle(cx: number, cy: number, r: number, color: ColorFn, soft: number = 1.4): void {
  ellipse(cx, cy, r, r, color, 0, soft);
}

function roundRect(
  cx: number, cy: number, w: number, h: number, r: number,
  color: ColorFn, rot: number = 0, soft: number = 1.4,
): void {
  const cos = Math.cos(-rot);
  const sin = Math.sin(-rot);
  const ext = Math.max(w, h) / 2 + soft + 2;
  fillSDF(cx - ext, cy - ext, cx + ext, cy + ext, (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const lx = Math.abs(dx * cos - dy * sin) - (w / 2 - r);
    const ly = Math.abs(dx * sin + dy * cos) - (h / 2 - r);
    const ax = Math.max(lx, 0);
    const ay = Math.max(ly, 0);
    return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(lx, ly), 0) - r;
  }, color, soft);
}

// Scanline polygon fill (2x supersampling supplies the anti-aliasing).
function poly(points: Pt[], color: ColorFn): void {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const by0 = Math.max(0, Math.floor(minY * S));
  const by1 = Math.min(BH - 1, Math.ceil(maxY * S));
  const n = points.length;
  for (let by = by0; by <= by1; by++) {
    const y = (by + 0.5) / S;
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = points[i];
      const b = points[(i + 1) % n];
      if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
        xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const bx0 = Math.max(0, Math.round(xs[k] * S));
      const bx1 = Math.min(BW - 1, Math.round(xs[k + 1] * S));
      for (let bx = bx0; bx <= bx1; bx++) {
        blendPixel(bx, by, color((bx + 0.5) / S, y), 1);
      }
    }
  }
}

function segDist(x: number, y: number, a: Pt, b: Pt): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  let t = len2 === 0 ? 0 : ((x - a[0]) * abx + (y - a[1]) * aby) / len2;
  t = Math.max(0, Math.min(1, t));
  const dx = x - (a[0] + abx * t);
  const dy = y - (a[1] + aby * t);
  return Math.sqrt(dx * dx + dy * dy);
}

// Stroke a polyline with round caps/joins; width may taper via widthFn(t).
function stroke(
  points: Pt[], width: number, color: ColorFn,
  widthFn?: (t: number) => number,
): void {
  const segs = points.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = points[i];
    const b = points[i + 1];
    const w = widthFn ? widthFn(i / segs) : width;
    const ext = w / 2 + 3;
    fillSDF(
      Math.min(a[0], b[0]) - ext, Math.min(a[1], b[1]) - ext,
      Math.max(a[0], b[0]) + ext, Math.max(a[1], b[1]) + ext,
      (x, y) => segDist(x, y, a, b) - w / 2,
      color,
    );
  }
}

function cubic(a: Pt, b: Pt, c: Pt, d: Pt, steps: number = 24): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([
      u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0],
      u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1],
    ]);
  }
  return pts;
}

function arcPts(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, steps: number = 32): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + Math.cos(t) * rx, cy + Math.sin(t) * ry]);
  }
  return pts;
}

// Soft radial glow.
function glow(cx: number, cy: number, r: number, c: RGBA): void {
  fillSDF(cx - r, cy - r, cx + r, cy + r, (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return Math.sqrt(dx * dx + dy * dy) - r;
  }, (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const t = Math.min(1, Math.sqrt(dx * dx + dy * dy) / r);
    return [c[0], c[1], c[2], c[3] * (1 - t) * (1 - t)];
  }, 2);
}

// Deterministic pseudo-random for feather/bean scatter.
let seed = 1234567;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

// ------------------------------------------------------- vector lettering --
// Tiny stroke font, glyph box 0..1 x 0..1 (y down). Only the letters we use.
const GLYPHS: Record<string, Pt[][]> = {
  F: [[[0.15, 0], [0.15, 1]], [[0.15, 0], [0.85, 0]], [[0.15, 0.48], [0.7, 0.48]]],
  I: [[[0.5, 0], [0.5, 1]], [[0.2, 0], [0.8, 0]], [[0.2, 1], [0.8, 1]]],
  R: [
    [[0.18, 0], [0.18, 1]],
    [[0.18, 0], [0.62, 0], [0.82, 0.16], [0.82, 0.34], [0.62, 0.5], [0.18, 0.5]],
    [[0.55, 0.5], [0.85, 1]],
  ],
  S: [[[0.82, 0.14], [0.6, 0], [0.32, 0.02], [0.16, 0.18], [0.2, 0.38], [0.45, 0.5], [0.72, 0.6], [0.84, 0.78], [0.68, 0.98], [0.36, 1], [0.14, 0.86]]],
  T: [[[0.08, 0], [0.92, 0]], [[0.5, 0], [0.5, 1]]],
  D: [
    [[0.18, 0], [0.18, 1]],
    [[0.18, 0], [0.55, 0], [0.85, 0.28], [0.85, 0.72], [0.55, 1], [0.18, 1]],
  ],
  A: [[[0.05, 1], [0.5, 0], [0.95, 1]], [[0.26, 0.64], [0.74, 0.64]]],
  Y: [[[0.05, 0], [0.5, 0.48], [0.95, 0]], [[0.5, 0.48], [0.5, 1]]],
  Z: [[[0.12, 0], [0.88, 0], [0.12, 1], [0.88, 1]]],
  O: [[[0.5, 0], [0.82, 0.08], [0.95, 0.35], [0.95, 0.65], [0.82, 0.92], [0.5, 1], [0.18, 0.92], [0.05, 0.65], [0.05, 0.35], [0.18, 0.08], [0.5, 0]]],
  W: [[[0.02, 0], [0.2, 1], [0.5, 0.3], [0.8, 1], [0.98, 0]]],
  L: [[[0.2, 0], [0.2, 1], [0.85, 1]]],
  '!': [[[0.5, 0], [0.5, 0.68]]],
  ' ': [],
};

function drawText(text: string, cx: number, cy: number, size: number, color: RGBA, weight: number = 0.14): void {
  const adv = size * 0.78;
  const totalW = adv * text.length - size * 0.18;
  let x = cx - totalW / 2;
  for (const ch of text) {
    const glyph = GLYPHS[ch] || [];
    for (const line of glyph) {
      const pts: Pt[] = line.map((p) => [x + p[0] * size * 0.6, cy - size / 2 + p[1] * size]);
      stroke(pts, size * weight, solid(color));
    }
    if (ch === '!') circle(x + size * 0.3, cy + size * 0.42, size * weight * 0.62, solid(color));
    x += adv;
  }
}

// ------------------------------------------------------------------ scene --
function drawBackground(): void {
  // Warm cafe wall, deep brown at the edges so the owl pops.
  poly([[0, 0], [W, 0], [W, H], [0, H]], vgrad(0, H, hex('#4a2c1e'), hex('#2b1810')));
  glow(470, 430, 620, hex('#ffb36b', 0.34));
  glow(760, 300, 380, hex('#ffcf8f', 0.20));

  // Wall panel slats, very subtle.
  for (let x = 40; x < W; x += 86) {
    stroke([[x, 0], [x, 880]], 3, solid(hex('#000000', 0.13)));
    stroke([[x + 4, 0], [x + 4, 880]], 2, solid(hex('#ffdcb0', 0.05)));
  }

  // Arched night window, left: deep teal glass, moon, sleepy stars.
  const win: Pt[] = [
    ...arcPts(150, 250, 108, 150, Math.PI, 2 * Math.PI, 28),
    [258, 560], [42, 560],
  ];
  poly(win, vgrad(100, 560, hex('#173f4a'), hex('#0d2a36')));
  circle(196, 196, 30, solid(hex('#f7e7bd')));
  circle(184, 186, 26, solid(hex('#173f4a', 0.92)));
  for (let i = 0; i < 26; i++) {
    const sx = 58 + rnd() * 184;
    const sy = 130 + rnd() * 380;
    circle(sx, sy, 1.6 + rnd() * 2.2, solid(hex('#ffe9bb', 0.35 + rnd() * 0.5)));
  }
  stroke(arcPts(150, 250, 108, 150, Math.PI, 2 * Math.PI, 28), 13, solid(hex('#6b4226')));
  stroke([[42, 250], [42, 560]], 13, solid(hex('#6b4226')));
  stroke([[258, 250], [258, 560]], 13, solid(hex('#6b4226')));
  stroke([[150, 104], [150, 560]], 8, solid(hex('#5d3820')));
  stroke([[42, 380], [258, 380]], 8, solid(hex('#5d3820')));
  roundRect(150, 572, 252, 22, 8, solid(hex('#7a4c2a')));

  // Shelf with jars and cups, top right.
  roundRect(838, 212, 330, 16, 6, solid(hex('#6b4226')));
  const jarCols = ['#c96f4a', '#7fae9b', '#d9a441', '#a85751'];
  for (let i = 0; i < 4; i++) {
    const jx = 716 + i * 82;
    roundRect(jx, 164, 56, 82, 12, vgrad(124, 206, hex(jarCols[i]), hex('#3c2212')));
    roundRect(jx, 164, 56, 82, 12, (x) => hex('#ffffff', Math.max(0, 0.16 - Math.abs(x - (jx - 14)) / 160)));
    roundRect(jx, 118, 60, 16, 6, solid(hex('#54331d')));
    roundRect(jx, 176, 34, 26, 5, solid(hex('#f4ead2', 0.85)));
    stroke([[jx - 11, 170], [jx + 11, 170]], 4, solid(hex('#6e4426', 0.8)));
    stroke([[jx - 11, 182], [jx + 6, 182]], 4, solid(hex('#6e4426', 0.6)));
  }

  // Hanging lamps with warm shades.
  for (const lx of [392, 668]) {
    glow(lx, 140, 150, hex('#ffc478', 0.42));
    stroke([[lx, 0], [lx, 68]], 5, solid(hex('#241207')));
    poly([[lx - 56, 128], [lx + 56, 128], [lx + 26, 68], [lx - 26, 68]],
      vgrad(68, 128, hex('#e08a3c'), hex('#b35f22')));
    ellipse(lx, 130, 56, 13, solid(hex('#ffd9a0')));
    circle(lx, 134, 15, solid(hex('#fff3d0')));
  }

  // Chalkboard sign: FIRST DAY! with a wobbly chalk heart.
  roundRect(852, 356, 286, 168, 14, solid(hex('#54331d')));
  roundRect(852, 356, 262, 144, 10, vgrad(284, 428, hex('#2e4038'), hex('#22322b')));
  drawText('FIRST', 852, 330, 44, hex('#f4ead2', 0.95), 0.15);
  drawText('DAY!', 852, 392, 44, hex('#ffd9a0', 0.95), 0.15);

  // Bunting across the top, muted flags.
  const flagCols = ['#c96f4a', '#d9a441', '#7fae9b', '#a85751', '#e3cfa3'];
  const rope = cubic([286, 44], [470, 96], [700, 96], [1010, 30], 40);
  stroke(rope, 3.5, solid(hex('#1d0f06', 0.8)));
  for (let i = 1; i < 13; i++) {
    const p = rope[Math.floor((i / 13) * (rope.length - 1))];
    poly([[p[0] - 19, p[1]], [p[0] + 19, p[1]], [p[0], p[1] + 40]],
      solid(hex(flagCols[i % flagCols.length], 0.92)));
  }
}

function drawCounter(): void {
  // Counter front + top surface the cup sits on.
  poly([[0, 884], [W, 884], [W, H], [0, H]], vgrad(884, H, hex('#5d3820'), hex('#3c2212')));
  for (let x = 70; x < W; x += 128) {
    stroke([[x, 900], [x, H]], 4, solid(hex('#000000', 0.22)));
  }
  poly([[0, 856], [W, 856], [W, 892], [0, 892]], vgrad(856, 892, hex('#96683c'), hex('#7a4c2a')));
  stroke([[0, 858], [W, 858]], 4, solid(hex('#c99a63', 0.8)));
  glow(720, 900, 300, hex('#ffb36b', 0.16));
}

function bean(x: number, y: number, r: number, rot: number): void {
  ellipse(x, y + 3, r, r * 0.72, solid(hex('#000000', 0.28)), rot, 3);
  ellipse(x, y, r, r * 0.72, vgrad(y - r, y + r, hex('#6e4426'), hex('#452712')), rot);
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const pts: Pt[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = -1 + (i / 10) * 2;
    const lx = t * r * 0.78;
    const ly = Math.sin(t * 2.2) * r * 0.18;
    pts.push([x + lx * c - ly * s, y + lx * s + ly * c]);
  }
  stroke(pts, r * 0.16, solid(hex('#2c1708', 0.9)));
}

// The owl: one big round storybook body, face disc, apron, wings.
// Draw order: ear tufts -> body -> belly -> face -> eyes/beak -> apron.
function drawOwl(): void {
  const cx = 438;
  // Soft shadow behind the body.
  ellipse(cx + 16, 580, 286, 336, solid(hex('#000000', 0.30)), 0, 26);

  // Ear tufts: pointy triangles, the left one flopping outward, sleepy-style.
  poly(cubic([258, 330], [214, 258], [210, 196], [238, 146], 16)
    .concat(cubic([238, 146], [292, 178], [330, 250], [330, 334], 12)),
    vgrad(146, 334, hex('#8a5a33'), hex('#5d3820')));
  poly(cubic([618, 330], [664, 262], [672, 198], [644, 146], 16)
    .concat(cubic([644, 146], [588, 180], [552, 252], [552, 334], 12)),
    vgrad(146, 334, hex('#8a5a33'), hex('#5d3820')));
  // Tuft tips darker.
  stroke(cubic([228, 202], [232, 172], [238, 158], [252, 176], 10), 14, solid(hex('#452712', 0.85)));
  stroke(cubic([656, 202], [652, 172], [646, 158], [632, 176], 10), 14, solid(hex('#452712', 0.85)));

  // Body.
  ellipse(cx, 556, 272, 330, vgrad(226, 886, hex('#96683c'), hex('#6e4426')));
  // Rim light on the right shoulder, shade on the left.
  ellipse(cx + 196, 470, 92, 250, solid(hex('#ffcf8f', 0.20)), -0.18, 30);
  ellipse(cx - 216, 560, 84, 260, solid(hex('#2c1708', 0.26)), 0.14, 30);

  // Feather scallops on the body sides.
  for (let i = 0; i < 90; i++) {
    const ang = rnd() * Math.PI * 2;
    const rr = 0.72 + rnd() * 0.24;
    const fx = cx + Math.cos(ang) * 272 * rr;
    const fy = 556 + Math.sin(ang) * 330 * rr;
    if (fy < 330) continue;
    const light = rnd() > 0.5;
    stroke(arcPts(fx, fy, 17, 12, 0.15 * Math.PI, 0.85 * Math.PI, 10), 4.5,
      solid(hex(light ? '#c99a63' : '#54331d', 0.35)));
  }

  // Belly (mostly covered by the apron, peeks at the sides).
  ellipse(cx, 700, 196, 220, vgrad(500, 910, hex('#e8cf9f'), hex('#cfa96f')));

  // Face disc: two overlapping cream lobes, classic owl heart shape.
  ellipse(cx - 92, 408, 128, 150, vgrad(258, 558, hex('#f3e2ba'), hex('#e0c48d')));
  ellipse(cx + 92, 408, 128, 150, vgrad(258, 558, hex('#f6e7c4'), hex('#e3c892')));
  ellipse(cx, 492, 120, 92, solid(hex('#eed9ac')));
  // Disc edge feather ticks.
  for (let i = 0; i < 34; i++) {
    const ang = (i / 34) * Math.PI * 2;
    const fx = cx + Math.cos(ang) * 208;
    const fy = 420 + Math.sin(ang) * 158;
    if (fy > 545) continue;
    stroke([[fx, fy], [fx + Math.cos(ang) * 14, fy + Math.sin(ang) * 14]], 5,
      solid(hex('#7c4f2c', 0.55)));
  }

  // Messy head feathers sticking up (he just woke up).
  const mess: Pt[][] = [
    cubic([402, 256], [394, 214], [372, 196], [346, 200], 14),
    cubic([438, 246], [442, 200], [464, 180], [490, 186], 14),
    cubic([474, 254], [498, 216], [526, 208], [544, 222], 14),
    cubic([372, 270], [346, 240], [320, 236], [306, 252], 14),
  ];
  for (const m of mess) stroke(m, 16, solid(hex('#7c4f2c')), (t) => 16 - t * 10);
  for (const m of mess) stroke(m, 6, solid(hex('#c99a63', 0.8)), (t) => 6 - t * 3.5);

  // Cheeks.
  ellipse(cx - 158, 492, 42, 26, solid(hex('#e88f6d', 0.50)), 0, 12);
  ellipse(cx + 158, 492, 42, 26, solid(hex('#e88f6d', 0.50)), 0, 12);

  drawEyes(cx);
  drawBeak(cx);
  drawApron(cx);
}

function drawEyes(cx: number): void {
  const ly = 412;
  const lx = cx - 94;
  const rx = cx + 94;

  // Eye rings (dark outline discs behind the amber irises).
  circle(lx, ly, 66, solid(hex('#452712')));
  circle(rx, ly, 66, solid(hex('#452712')));

  // Right eye: wide open, pupil locked down-right on the cup. Determined.
  circle(rx, ly, 58, vgrad(ly - 58, ly + 58, hex('#f2a93b'), hex('#d97e1e')));
  circle(rx + 17, ly + 19, 30, solid(hex('#1d0f06')));
  circle(rx + 27, ly + 6, 11, solid(hex('#ffffff', 0.95)));
  circle(rx + 4, ly + 34, 5.5, solid(hex('#ffffff', 0.7)));
  // Raised determined brow over the wide eye.
  stroke(cubic([rx - 52, ly - 82], [rx - 6, ly - 104], [rx + 44, ly - 96], [rx + 60, ly - 74], 16),
    13, solid(hex('#54331d')));

  // Left eye: half-mast. Amber iris, then a heavy lid sliding down over it.
  circle(lx, ly, 58, vgrad(ly - 58, ly + 58, hex('#e89a30'), hex('#c96f1a')));
  circle(lx + 12, ly + 24, 27, solid(hex('#1d0f06')));
  circle(lx + 20, ly + 14, 8, solid(hex('#ffffff', 0.85)));
  // The lid: face-toned shape covering the top ~62% with a droopy curve.
  fillSDF(lx - 70, ly - 70, lx + 70, ly + 70, (x, y) => {
    const dx = x - lx;
    const dy = y - ly;
    const inEye = Math.sqrt(dx * dx + dy * dy) - 63;
    const lidLine = ly + 16 - Math.cos((dx / 63) * Math.PI * 0.5) * 26;
    return Math.max(inEye, y - lidLine);
  }, vgrad(ly - 63, ly + 20, hex('#c99a63'), hex('#a87a48')));
  // Lid crease + lash line along the droopy edge.
  const lash: Pt[] = [];
  for (let i = 0; i <= 20; i++) {
    const dx = -58 + (i / 20) * 116;
    lash.push([lx + dx, ly + 16 - Math.cos((dx / 63) * Math.PI * 0.5) * 26]);
  }
  stroke(lash, 8, solid(hex('#33200f')));
  for (let i = 0; i < 5; i++) {
    const dx = -44 + i * 22;
    const y = ly + 16 - Math.cos((dx / 63) * Math.PI * 0.5) * 26;
    stroke([[lx + dx, y + 2], [lx + dx - 3, y + 15]], 5, solid(hex('#33200f')));
  }
  // Droopy brow over the sleepy eye, angled down toward the beak.
  stroke(cubic([lx - 56, ly - 66], [lx - 10, ly - 84], [lx + 40, ly - 72], [lx + 58, ly - 52], 16),
    13, solid(hex('#54331d')));

  // Eye bags under both eyes: tired little arcs.
  stroke(arcPts(lx, ly + 44, 44, 30, 0.18 * Math.PI, 0.82 * Math.PI, 18), 6,
    solid(hex('#a87a48', 0.75)));
  stroke(arcPts(rx, ly + 44, 44, 30, 0.18 * Math.PI, 0.82 * Math.PI, 18), 6,
    solid(hex('#a87a48', 0.6)));
  stroke(arcPts(lx, ly + 58, 36, 24, 0.2 * Math.PI, 0.8 * Math.PI, 18), 5,
    solid(hex('#a87a48', 0.45)));
}

function drawBeak(cx: number): void {
  // Small orange beak, slightly open with concentration; tongue pokes out.
  poly([[cx - 36, 482], [cx + 36, 482], [cx + 5, 538], [cx - 9, 536]],
    vgrad(482, 538, hex('#f2a93b'), hex('#d97e1e')));
  stroke([[cx - 34, 484], [cx + 34, 484]], 7, solid(hex('#a85a10', 0.8)));
  ellipse(cx + 32, 526, 15, 23, solid(hex('#e88f9d')), 0.55);
  stroke(cubic([cx + 24, 508], [cx + 37, 522], [cx + 37, 536], [cx + 29, 545], 10), 4.5,
    solid(hex('#c96a7d', 0.9)));
}

function drawApron(cx: number): void {
  // Neck strap: a shallow V from the bib corners up under the beak.
  stroke(cubic([cx - 80, 568], [cx - 72, 544], [cx - 62, 534], [cx - 52, 530], 12), 14,
    solid(hex('#1f6f66')));
  stroke(cubic([cx + 80, 568], [cx + 72, 544], [cx + 62, 534], [cx + 52, 530], 12), 14,
    solid(hex('#1f6f66')));
  stroke(cubic([cx - 52, 530], [cx - 24, 556], [cx + 14, 550], [cx + 52, 530], 14), 11,
    solid(hex('#1f6f66')));
  // Bib + skirt: teal apron, the saturated focal against the warm browns.
  const apron: Pt[] = [
    [cx - 88, 560], [cx + 88, 560],
    [cx + 150, 700], [cx + 168, 892],
    [cx - 168, 892], [cx - 150, 700],
  ];
  poly(apron, vgrad(560, 892, hex('#2a9d8f'), hex('#1f6f66')));
  // Side shade + center light.
  poly([[cx + 88, 560], [cx + 150, 700], [cx + 168, 892], [cx + 104, 892], [cx + 96, 700]],
    solid(hex('#14524b', 0.45)));
  ellipse(cx - 30, 720, 86, 170, solid(hex('#7fd4c4', 0.20)), 0.1, 26);
  // Stitching.
  const stitch: Pt[] = [
    [cx - 76, 576], [cx + 76, 576], [cx + 136, 702], [cx + 152, 878],
    [cx - 152, 878], [cx - 136, 702], [cx - 76, 576],
  ];
  for (let i = 0; i < stitch.length - 1; i++) {
    const a = stitch[i];
    const b = stitch[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dashes = Math.floor(len / 26);
    for (let d = 0; d < dashes; d++) {
      const t0 = d / dashes;
      const t1 = t0 + 0.55 / dashes;
      stroke([
        [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0],
        [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1],
      ], 4, solid(hex('#d8f3ec', 0.75)));
    }
  }
  // Waist ties.
  stroke(cubic([cx - 150, 700], [cx - 196, 716], [cx - 204, 756], [cx - 178, 788], 16), 13,
    solid(hex('#1f6f66')));
  stroke(cubic([cx + 150, 700], [cx + 192, 712], [cx + 198, 744], [cx + 176, 772], 16), 13,
    solid(hex('#1f6f66')));
  // Pocket with a spoon poking out.
  stroke([[cx + 44, 742], [cx + 66, 692]], 9, solid(hex('#cfd8dc')));
  ellipse(cx + 72, 680, 15, 21, vgrad(659, 701, hex('#eceff1'), hex('#b0bec5')), 0.42);
  roundRect(cx - 6, 798, 168, 118, 16, vgrad(739, 857, hex('#238276'), hex('#1a5c54')));
  stroke([[cx - 90, 752], [cx + 78, 752]], 7, solid(hex('#14524b')));
  stroke([[cx - 6, 756], [cx - 6, 850]], 5, solid(hex('#14524b', 0.7)));
  // Buttons.
  circle(cx - 62, 592, 10, solid(hex('#f4ead2')));
  circle(cx + 62, 592, 10, solid(hex('#f4ead2')));
  // Name tag.
  roundRect(cx + 58, 640, 118, 46, 9, solid(hex('#f7efdb')));
  drawText('OWL', cx + 58, 641, 30, hex('#1f6f66'), 0.17);
  // Tiny crooked heart embroidered on the bib, foreshadowing the gag.
  heartPath(cx - 58, 648, 21, 0.38, hex('#ffd9a0', 0.95));
}

// Parametric heart, deliberately lopsided: fat left lobe, skinny right lobe,
// tip kicked sideways. squash flattens it for the coffee-surface perspective.
function heartPath(cx: number, cy: number, size: number, squash: number, color: RGBA, rot: number = 0): void {
  const pts: Pt[] = [];
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  for (let i = 0; i <= 72; i++) {
    const t = (i / 72) * Math.PI * 2;
    let hx = 16 * Math.pow(Math.sin(t), 3);
    let hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    hx = hx < 0 ? hx * 1.38 : hx * 0.56; // one lobe way bigger than the other
    if (hx > 0) hy -= 2.4; // skinny lobe also droops lower than its fat partner
    hy -= Math.exp(-(hx * hx) / 14) * 3.2; // deepen the top notch so it reads as a heart
    const kick = hy < -6 ? (hy + 6) * 0.85 : 0; // tip leans hard to one side
    const lx = (hx + kick) * (size / 16);
    const ly = -hy * (size / 16) * squash;
    pts.push([cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]);
  }
  poly(pts, solid(color));
}

// Left wing rests on the counter; right wing reaches out holding the pitcher.
function drawWings(): void {
  // Left wing, droopy and tired, tip feathers splayed on the counter.
  const lw: Pt[] = cubic([232, 600], [168, 680], [164, 792], [224, 866], 20)
    .concat(cubic([224, 866], [268, 872], [292, 830], [296, 742], 14))
    .concat(cubic([296, 742], [298, 662], [272, 612], [232, 600], 10));
  poly(lw, vgrad(600, 872, hex('#7c4f2c'), hex('#54331d')));
  for (let i = 0; i < 4; i++) {
    stroke(cubic([212 + i * 22, 700], [196 + i * 24, 786], [202 + i * 24, 838], [224 + i * 22, 862], 14),
      6, solid(hex('#3c2212', 0.65)));
  }
  ellipse(214, 668, 40, 92, solid(hex('#c99a63', 0.28)), 0.24, 18);

  // Right wing reaching to the pitcher: thick tapered arm of feathers.
  const arm = cubic([618, 648], [668, 612], [692, 586], [712, 556], 20);
  stroke(arm, 96, vgrad(540, 700, hex('#7c4f2c'), hex('#54331d')),
    (t) => 96 - t * 34);
  stroke(cubic([622, 622], [668, 584], [692, 560], [708, 536], 16), 20,
    solid(hex('#c99a63', 0.35)));
  for (let i = 0; i < 5; i++) {
    const t = i / 5;
    const p = arm[Math.floor(t * (arm.length - 1))];
    stroke(arcPts(p[0], p[1] + 16, 30 - t * 8, 20, 0.1 * Math.PI, 0.9 * Math.PI, 12), 6,
      solid(hex('#3c2212', 0.55)));
  }
}

function rotPt(p: Pt, cx: number, cy: number, ang: number): Pt {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const dx = p[0] - cx;
  const dy = p[1] - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}

// Stainless milk pitcher, tipped toward the cup, wing feathers gripping it.
function drawPitcher(): void {
  const cx = 752;
  const cy = 566;
  const ang = 0.62; // tipped clockwise, spout down toward the cup
  const R = (pts: Pt[]): Pt[] => pts.map((p) => rotPt(p, cx, cy, ang));

  glow(cx, cy, 150, hex('#ffffff', 0.10));
  // Handle (behind body).
  stroke(R(arcPts(cx - 66, cy + 6, 42, 56, Math.PI * 0.55, Math.PI * 1.5, 24)), 17,
    vgrad(cy - 80, cy + 80, hex('#b0bec5'), hex('#78909c')));
  // Body: tapered jug with a sharp pinched spout on the right.
  const body: Pt[] = R([
    [cx - 62, cy - 78], [cx + 38, cy - 84], [cx + 98, cy - 66],
    [cx + 70, cy - 34], [cx + 58, cy + 66], [cx + 40, cy + 92],
    [cx - 44, cy + 92], [cx - 62, cy + 62],
  ]);
  poly(body, hgrad(cx - 70, cx + 80, hex('#90a4ae'), hex('#eceff1')));
  poly(R([[cx - 62, cy - 78], [cx - 26, cy - 80], [cx - 20, cy + 92], [cx - 44, cy + 92], [cx - 62, cy + 62]]),
    solid(hex('#607d8b', 0.55)));
  poly(R([[cx + 18, cy - 82], [cx + 40, cy - 80], [cx + 34, cy + 92], [cx + 12, cy + 92]]),
    solid(hex('#ffffff', 0.65)));
  // Rim + milk surface visible at the spout.
  const rimC = rotPt([cx - 8, cy - 80], cx, cy, ang);
  ellipse(rimC[0], rimC[1], 58, 17, solid(hex('#cfd8dc')), ang);
  const milkC = rotPt([cx + 2, cy - 79], cx, cy, ang);
  ellipse(milkC[0], milkC[1], 46, 12, solid(hex('#fffaf0')), ang);
  // Base ring.
  const baseC = rotPt([cx - 2, cy + 90], cx, cy, ang);
  ellipse(baseC[0], baseC[1], 46, 13, solid(hex('#78909c')), ang);

  // Feather fingers wrapped around the jug, curling with the curve of it.
  for (let i = 0; i < 3; i++) {
    const f = cubic(
      [cx - 100 + i * 6, cy - 14 + i * 36],
      [cx - 62, cy - 2 + i * 36],
      [cx - 36, cy + 14 + i * 33],
      [cx - 16, cy + 34 + i * 28], 14);
    stroke(f, 27 - i * 3, vgrad(cy - 20, cy + 90, hex('#7c4f2c'), hex('#54331d')),
      (t) => (27 - i * 3) * (1 - t * 0.35));
    stroke(f, 7, solid(hex('#c99a63', 0.5)));
  }
}

// The pour: a wobbly milk stream with droplets, landing off-center (of course).
function drawStream(): void {
  // Starts right at the spout tip and arcs down onto the heart's skinny lobe.
  const stream = cubic([866, 576], [862, 660], [828, 736], [784, 790], 28);
  stroke(stream, 16, solid(hex('#fff6e6', 0.5)), (t) => 16 - t * 8);
  stroke(stream, 9.5, solid(hex('#fffaf0')), (t) => 9.5 - t * 4.5);
  circle(868, 642, 5.5, solid(hex('#fffaf0')));
  circle(844, 706, 5, solid(hex('#fffaf0')));
  circle(814, 758, 4.5, solid(hex('#fffaf0', 0.9)));
  circle(878, 612, 4, solid(hex('#fffaf0', 0.85)));
}

// Foreground cup: big coral mug, coffee surface, THE crooked heart.
function drawCup(): void {
  const cx = 716;
  // Saucer.
  ellipse(cx, 972, 252, 44, solid(hex('#000000', 0.35)), 0, 14);
  ellipse(cx, 962, 246, 42, vgrad(920, 1004, hex('#f7efdb'), hex('#d9c49a')));
  ellipse(cx, 958, 176, 29, solid(hex('#e8dcc0')));

  // Handle.
  stroke(arcPts(cx + 196, 884, 74, 66, -Math.PI * 0.52, Math.PI * 0.55, 30), 34,
    vgrad(812, 956, hex('#e4572e'), hex('#c23e1c')));
  stroke(arcPts(cx + 196, 884, 74, 66, -Math.PI * 0.52, Math.PI * 0.1, 20), 12,
    solid(hex('#ff9d76', 0.8)));

  // Mug body.
  const body: Pt[] = cubic([cx - 208, 806], [cx - 204, 916], [cx - 150, 968], [cx - 84, 972], 18)
    .concat([[cx + 84, 972]])
    .concat(cubic([cx + 150, 968], [cx + 204, 916], [cx + 208, 806], [cx + 208, 806], 18));
  poly(body, vgrad(806, 972, hex('#f0683c'), hex('#c23e1c')));
  ellipse(cx - 128, 892, 52, 78, solid(hex('#ffb08a', 0.38)), 0.12, 20);
  ellipse(cx + 158, 896, 44, 74, solid(hex('#7a2410', 0.35)), -0.1, 20);

  // Rim + coffee surface.
  ellipse(cx, 806, 212, 62, vgrad(744, 868, hex('#fff6e6'), hex('#e8dcc0')));
  ellipse(cx, 806, 192, 52, vgrad(754, 858, hex('#6e4426'), hex('#452712')));
  ellipse(cx - 60, 788, 110, 26, solid(hex('#96683c', 0.5)), -0.06, 10);

  // THE crooked heart: huge, lopsided, tip kicked, slightly rotated.
  // Soft foam halo first, then the heart, then a dragged tail + splatter.
  ellipse(cx + 8, 806, 122, 40, solid(hex('#fffaf0', 0.32)), -0.12, 12);
  heartPath(cx + 8, 802, 112, 0.48, hex('#fffaf0'), -0.13);
  heartPath(cx, 797, 90, 0.48, hex('#fff3dc', 0.9), -0.13);
  // Dragged foam tail where the pour wandered off.
  stroke(cubic([cx + 78, 792], [cx + 116, 784], [cx + 140, 792], [cx + 154, 804], 16), 12,
    solid(hex('#fffaf0', 0.9)), (t) => 12 - t * 7.5);
  circle(cx + 176, 814, 7, solid(hex('#fffaf0', 0.9)));
  circle(cx - 142, 826, 9, solid(hex('#fffaf0', 0.85)));
  circle(cx - 162, 812, 6, solid(hex('#fffaf0', 0.8)));
  circle(cx + 120, 832, 6, solid(hex('#fffaf0', 0.8)));
  circle(cx - 96, 842, 5, solid(hex('#fffaf0', 0.75)));
  // A tiny second blob-heart that gave up halfway.
  heartPath(cx - 128, 796, 26, 0.45, hex('#fffaf0', 0.85));
}

function drawSteamAndZzz(): void {
  // Steam curls drifting left of the stream.
  const curls: Pt[][] = [
    cubic([596, 736], [564, 698], [618, 668], [590, 616], 24),
    cubic([654, 726], [630, 690], [678, 660], [654, 612], 24),
  ];
  for (const c of curls) {
    stroke(c, 11, solid(hex('#ffffff', 0.08)));
    stroke(c, 5, solid(hex('#ffffff', 0.14)));
  }
  // Sleepy Zzz floating up from the droopy side.
  drawText('Z', 196, 330, 40, hex('#ffe9bb', 0.75), 0.16);
  drawText('Z', 152, 262, 58, hex('#ffe9bb', 0.85), 0.16);
  drawText('Z', 104, 176, 80, hex('#ffe9bb', 0.95), 0.16);
}

function drawForeground(): void {
  // Scattered beans on the counter.
  bean(120, 938, 21, 0.5);
  bean(176, 968, 17, -0.4);
  bean(84, 982, 15, 1.1);
  bean(330, 962, 18, 0.2);
  bean(392, 986, 14, -0.8);
  bean(958, 946, 19, 0.7);
  bean(916, 982, 15, -0.2);
  // A small croissant on a plate, bottom left, for cafe coziness.
  ellipse(158, 888, 96, 24, solid(hex('#000000', 0.3)), 0, 10);
  ellipse(158, 880, 94, 23, vgrad(857, 903, hex('#f7efdb'), hex('#d9c49a')));
  const crois = arcPts(158, 888, 62, 40, Math.PI * 1.05, Math.PI * 1.95, 26);
  stroke(crois, 40, vgrad(828, 888, hex('#e0a458'), hex('#b8772e')), (t) => 22 + Math.sin(t * Math.PI) * 26);
  for (let i = 1; i < 5; i++) {
    const p = crois[Math.floor((i / 5) * (crois.length - 1))];
    stroke([[p[0], p[1] - 16], [p[0] + 4, p[1] + 14]], 6, solid(hex('#8a5518', 0.7)));
  }
  // Vignette to focus the center.
  fillSDF(0, 0, W, H, (x, y) => {
    const dx = (x - 512) / 640;
    const dy = (y - 500) / 640;
    return Math.sqrt(dx * dx + dy * dy) - 1.18;
  }, (x, y) => {
    const dx = (x - 512) / 640;
    const dy = (y - 500) / 640;
    const t = Math.max(0, Math.sqrt(dx * dx + dy * dy) - 0.72);
    return [10, 4, 0, Math.min(0.42, t * 0.55)];
  }, 2);
}

// -------------------------------------------------------------- PNG write --
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(): Buffer {
  // Box-downsample 2x -> 1x.
  const px = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      for (let ch = 0; ch < 4; ch++) {
        const i00 = ((y * S) * BW + x * S) * 4 + ch;
        const i10 = i00 + 4;
        const i01 = i00 + BW * 4;
        const i11 = i01 + 4;
        px[o + ch] = (buf[i00] + buf[i10] + buf[i01] + buf[i11]) >> 2;
      }
    }
  }
  // Scanlines with Sub filter for better compression.
  const raw = Buffer.alloc(H * (1 + W * 4));
  for (let y = 0; y < H; y++) {
    const ro = y * (1 + W * 4);
    raw[ro] = 1;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      for (let ch = 0; ch < 4; ch++) {
        const left = x > 0 ? px[i - 4 + ch] : 0;
        raw[ro + 1 + x * 4 + ch] = (px[i + ch] - left) & 0xff;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function main(): void {
  drawBackground();
  drawOwl();
  drawCounter();
  drawWings();
  drawPitcher();
  drawCup();
  drawStream();
  drawSteamAndZzz();
  drawForeground();

  const outDir = process.env.MAKEFUN_OUTPUT_DIR || path.join(process.cwd(), 'output');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'entry.png');
  fs.writeFileSync(outPath, encodePNG());
  console.log('wrote ' + outPath);
}

main();
