// All of Nova Slice's artwork, painted once at start-up onto small off-screen
// canvases. Drawing a finished picture is far cheaper for a TV's processor than
// re-drawing gradients and glows every frame.
import { STAGE_H, STAGE_W } from '../../input';

export const PALETTE = [
  '#38e8ff', // cyan
  '#ff5fd2', // pink
  '#a6ff4d', // lime
  '#ffc233', // amber
  '#a98bff', // violet
  '#ffe066', // nova gold
  '#ff3d6e', // hazard red
  '#ffffff',
];
export const GEM_COLORS = 5;
export const COLOR_NOVA = 5;
export const COLOR_HAZARD = 6;
export const COLOR_WHITE = 7;

export const GEM_RADIUS = 78;
export const NOVA_RADIUS = 84;
export const HAZARD_RADIUS = 72;

export interface GemSprite {
  whole: HTMLCanvasElement;
  /** The two pieces left by a horizontal cut through the middle. */
  halves: [HTMLCanvasElement, HTMLCanvasElement];
  size: number;
}

export interface Sprites {
  gems: GemSprite[];
  nova: GemSprite;
  hazard: HTMLCanvasElement;
  hazardSize: number;
  /** Soft glowing dots, one per palette colour. */
  glows: HTMLCanvasElement[];
  /** Small crystal splinters, one per palette colour. */
  shards: HTMLCanvasElement[];
  background: HTMLCanvasElement;
  frenzyFrame: HTMLCanvasElement;
}

type Rgb = [number, number, number];
type Point = [number, number];

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w);
  c.height = Math.ceil(h);
  return c;
}

function context(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = c.getContext('2d');
  if (!g) throw new Error('This screen cannot draw 2D graphics.');
  return g;
}

function rgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function css(c: Rgb, alpha = 1): string {
  return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${alpha})`;
}

const WHITE: Rgb = [255, 255, 255];
const DEEP: Rgb = [18, 8, 58];

function regular(sides: number, startDeg: number, radius = 1, offsetY = 0): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < sides; i++) {
    const a = ((startDeg + (360 / sides) * i) * Math.PI) / 180;
    pts.push([Math.cos(a) * radius, Math.sin(a) * radius + offsetY]);
  }
  return pts;
}

const GEM_SHAPES: Point[][] = [
  regular(6, -90),
  [
    [0, -1.05],
    [0.76, 0],
    [0, 1.05],
    [-0.76, 0],
  ],
  regular(3, -90, 1.16, 0.14),
  regular(5, -90, 1.04, 0.03),
  regular(8, -67.5),
];

function star(points: number, inner: number): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < points * 2; i++) {
    const a = ((-90 + (180 / points) * i) * Math.PI) / 180;
    const r = i % 2 === 0 ? 1.08 : inner;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts;
}

function trace(g: CanvasRenderingContext2D, pts: Point[], cx: number, cy: number, r: number): void {
  g.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const x = cx + pts[i][0] * r;
    const y = cy + pts[i][1] * r;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
}

/** Brightness of a facet facing direction (nx, ny), lit from the upper left. */
function lit(nx: number, ny: number): number {
  const len = Math.hypot(nx, ny) || 1;
  return (nx / len) * -0.55 + (ny / len) * -0.83;
}

function shade(base: Rgb, light: number): Rgb {
  return light >= 0 ? mix(base, WHITE, 0.6 * light) : mix(base, mix(base, DEEP, 0.8), -light);
}

function sparkle(g: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  g.fillStyle = 'rgba(255,255,255,0.95)';
  g.beginPath();
  g.moveTo(x, y - size);
  g.quadraticCurveTo(x, y, x + size, y);
  g.quadraticCurveTo(x, y, x, y + size);
  g.quadraticCurveTo(x, y, x - size, y);
  g.quadraticCurveTo(x, y, x, y - size);
  g.fill();
}

function paintGemBody(g: CanvasRenderingContext2D, shape: Point[], c: number, r: number, base: Rgb): void {
  const n = shape.length;
  const inner = shape.map((p) => [p[0] * 0.52, p[1] * 0.52] as Point);
  g.lineJoin = 'round';
  // Sloping facets around the rim.
  for (let i = 0; i < n; i++) {
    const a = shape[i];
    const b = shape[(i + 1) % n];
    const qa = inner[i];
    const qb = inner[(i + 1) % n];
    g.fillStyle = css(shade(base, lit(a[0] + b[0], a[1] + b[1])));
    g.beginPath();
    g.moveTo(c + a[0] * r, c + a[1] * r);
    g.lineTo(c + b[0] * r, c + b[1] * r);
    g.lineTo(c + qb[0] * r, c + qb[1] * r);
    g.lineTo(c + qa[0] * r, c + qa[1] * r);
    g.closePath();
    g.fill();
  }
  // The flat face on top.
  const face = g.createLinearGradient(c - r * 0.5, c - r * 0.5, c + r * 0.5, c + r * 0.5);
  face.addColorStop(0, css(mix(base, WHITE, 0.8)));
  face.addColorStop(1, css(mix(base, WHITE, 0.12)));
  g.fillStyle = face;
  trace(g, inner, c, c, r);
  g.fill();
  // Edges.
  g.strokeStyle = 'rgba(255,255,255,0.32)';
  g.lineWidth = 2;
  g.beginPath();
  for (let i = 0; i < n; i++) {
    g.moveTo(c + shape[i][0] * r, c + shape[i][1] * r);
    g.lineTo(c + inner[i][0] * r, c + inner[i][1] * r);
  }
  g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.6)';
  g.lineWidth = 2.5;
  trace(g, inner, c, c, r);
  g.stroke();
  g.strokeStyle = css(mix(base, WHITE, 0.65));
  g.lineWidth = 4;
  trace(g, shape, c, c, r);
  g.stroke();
  sparkle(g, c - r * 0.3, c - r * 0.34, r * 0.2);
}

function paintStarBody(g: CanvasRenderingContext2D, shape: Point[], c: number, r: number, base: Rgb): void {
  const n = shape.length;
  g.lineJoin = 'round';
  for (let i = 0; i < n; i++) {
    const a = shape[i];
    const b = shape[(i + 1) % n];
    // Alternate bright and shaded sides so each arm reads as a ridge.
    const light = lit(a[0] + b[0], a[1] + b[1]) * 0.6 + (i % 2 === 0 ? 0.3 : -0.25);
    g.fillStyle = css(shade(base, Math.max(-1, Math.min(1, light))));
    g.beginPath();
    g.moveTo(c, c);
    g.lineTo(c + a[0] * r, c + a[1] * r);
    g.lineTo(c + b[0] * r, c + b[1] * r);
    g.closePath();
    g.fill();
  }
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  g.lineWidth = 4;
  trace(g, shape, c, c, r);
  g.stroke();
  const core = g.createRadialGradient(c, c, 0, c, c, r * 0.5);
  core.addColorStop(0, 'rgba(255,255,255,0.95)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = core;
  g.beginPath();
  g.arc(c, c, r * 0.5, 0, Math.PI * 2);
  g.fill();
  sparkle(g, c - r * 0.42, c - r * 0.5, r * 0.18);
}

function buildGem(
  shape: Point[],
  r: number,
  base: Rgb,
  glowAlpha: number,
  paint: (g: CanvasRenderingContext2D, shape: Point[], c: number, r: number, base: Rgb) => void,
): GemSprite {
  const size = Math.ceil(r * 3.3);
  const c = size / 2;

  const body = canvas(size, size);
  paint(context(body), shape, c, r, base);

  const whole = canvas(size, size);
  const g = context(whole);
  const halo = g.createRadialGradient(c, c, r * 0.55, c, c, r * 1.62);
  halo.addColorStop(0, css(base, glowAlpha));
  halo.addColorStop(1, css(base, 0));
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);
  g.drawImage(body, 0, 0);

  const halves = [0, 1].map((side) => {
    const half = canvas(size, size);
    const hg = context(half);
    hg.save();
    hg.beginPath();
    hg.rect(0, side === 0 ? 0 : c, size, c);
    hg.clip();
    hg.drawImage(body, 0, 0);
    hg.restore();
    // The freshly cut face catches the light.
    hg.globalCompositeOperation = 'source-atop';
    const cut = hg.createLinearGradient(0, c - 14, 0, c + 14);
    cut.addColorStop(0, 'rgba(255,255,255,0)');
    cut.addColorStop(0.5, 'rgba(255,255,255,0.95)');
    cut.addColorStop(1, 'rgba(255,255,255,0)');
    hg.fillStyle = cut;
    hg.fillRect(0, c - 14, size, 28);
    return half;
  }) as [HTMLCanvasElement, HTMLCanvasElement];

  return { whole, halves, size };
}

function buildHazard(r: number): HTMLCanvasElement {
  const size = Math.ceil(r * 3.6);
  const c = size / 2;
  const sprite = canvas(size, size);
  const g = context(sprite);
  const red = rgb(PALETTE[COLOR_HAZARD]);

  const halo = g.createRadialGradient(c, c, r * 0.6, c, c, r * 1.75);
  halo.addColorStop(0, css(red, 0.55));
  halo.addColorStop(1, css(red, 0));
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  // Spikes.
  const spikes = 9;
  for (let i = 0; i < spikes; i++) {
    const a = (i / spikes) * Math.PI * 2;
    const tipX = c + Math.cos(a) * r * 1.36;
    const tipY = c + Math.sin(a) * r * 1.36;
    const grad = g.createLinearGradient(c, c, tipX, tipY);
    grad.addColorStop(0.55, '#2a0b3d');
    grad.addColorStop(1, PALETTE[COLOR_HAZARD]);
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(c + Math.cos(a - 0.24) * r * 0.86, c + Math.sin(a - 0.24) * r * 0.86);
    g.lineTo(tipX, tipY);
    g.lineTo(c + Math.cos(a + 0.24) * r * 0.86, c + Math.sin(a + 0.24) * r * 0.86);
    g.closePath();
    g.fill();
  }

  // Body.
  const body = g.createRadialGradient(c - r * 0.25, c - r * 0.3, r * 0.05, c, c, r * 0.92);
  body.addColorStop(0, '#5b2a86');
  body.addColorStop(0.6, '#1a0730');
  body.addColorStop(1, '#07020f');
  g.fillStyle = body;
  g.beginPath();
  g.arc(c, c, r * 0.92, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = css(red, 0.95);
  g.lineWidth = 4;
  g.stroke();

  // A swirl and a hot core.
  g.strokeStyle = 'rgba(190,120,255,0.5)';
  g.lineWidth = 5;
  g.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    g.beginPath();
    g.arc(c, c, r * 0.58, a, a + 1.2);
    g.stroke();
  }
  const core = g.createRadialGradient(c, c, 0, c, c, r * 0.36);
  core.addColorStop(0, 'rgba(255,235,240,1)');
  core.addColorStop(0.35, css(red, 0.95));
  core.addColorStop(1, css(red, 0));
  g.fillStyle = core;
  g.beginPath();
  g.arc(c, c, r * 0.36, 0, Math.PI * 2);
  g.fill();
  return sprite;
}

function buildGlow(color: Rgb): HTMLCanvasElement {
  const size = 128;
  const sprite = canvas(size, size);
  const g = context(sprite);
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.16, css(mix(color, WHITE, 0.35), 0.95));
  grad.addColorStop(0.45, css(color, 0.3));
  grad.addColorStop(1, css(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return sprite;
}

function buildShard(color: Rgb): HTMLCanvasElement {
  const size = 48;
  const sprite = canvas(size, size);
  const g = context(sprite);
  const grad = g.createLinearGradient(8, 6, 40, 42);
  grad.addColorStop(0, css(mix(color, WHITE, 0.8)));
  grad.addColorStop(1, css(mix(color, DEEP, 0.25)));
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(24, 3);
  g.lineTo(43, 38);
  g.lineTo(9, 44);
  g.closePath();
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.7)';
  g.lineWidth = 2;
  g.stroke();
  return sprite;
}

/** A small repeatable random-number generator, so the sky looks the same every time. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildBackground(): HTMLCanvasElement {
  const sprite = canvas(STAGE_W, STAGE_H);
  const g = context(sprite);
  const sky = g.createLinearGradient(0, 0, 0, STAGE_H);
  sky.addColorStop(0, '#050416');
  sky.addColorStop(0.5, '#0d0a2e');
  sky.addColorStop(1, '#1d1049');
  g.fillStyle = sky;
  g.fillRect(0, 0, STAGE_W, STAGE_H);

  g.globalCompositeOperation = 'lighter';
  const clouds: Array<[number, number, number, string, number]> = [
    [300, 240, 560, '#3b2bd6', 0.3],
    [1640, 300, 620, '#0f6fb8', 0.24],
    [1000, 930, 720, '#7a1fa2', 0.26],
    [1520, 860, 430, '#0aa3a3', 0.13],
    [480, 820, 400, '#c02a8a', 0.11],
  ];
  for (const [x, y, r, color, alpha] of clouds) {
    const c = rgb(color);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, css(c, alpha));
    grad.addColorStop(1, css(c, 0));
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }

  const rand = seeded(7);
  for (let i = 0; i < 280; i++) {
    const x = rand() * STAGE_W;
    const y = rand() * STAGE_H;
    const size = 0.6 + rand() * rand() * 2.4;
    const tint = rand();
    const color: Rgb = tint < 0.6 ? [255, 255, 255] : tint < 0.82 ? [170, 215, 255] : [255, 190, 235];
    g.fillStyle = css(color, 0.3 + rand() * 0.7);
    g.beginPath();
    g.arc(x, y, size, 0, Math.PI * 2);
    g.fill();
    if (size > 2.3) {
      g.strokeStyle = css(color, 0.5);
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x - size * 5, y);
      g.lineTo(x + size * 5, y);
      g.moveTo(x, y - size * 5);
      g.lineTo(x, y + size * 5);
      g.stroke();
    }
  }

  // A pool of light where the player stands.
  g.save();
  g.translate(STAGE_W / 2, STAGE_H + 30);
  g.scale(1, 0.3);
  const floor = g.createRadialGradient(0, 0, 0, 0, 0, 820);
  floor.addColorStop(0, 'rgba(110,96,255,0.5)');
  floor.addColorStop(1, 'rgba(110,96,255,0)');
  g.fillStyle = floor;
  g.beginPath();
  g.arc(0, 0, 820, 0, Math.PI * 2);
  g.fill();
  g.restore();

  g.globalCompositeOperation = 'source-over';
  const edge = g.createRadialGradient(STAGE_W / 2, STAGE_H / 2, 560, STAGE_W / 2, STAGE_H / 2, 1220);
  edge.addColorStop(0, 'rgba(0,0,12,0)');
  edge.addColorStop(1, 'rgba(0,0,12,0.6)');
  g.fillStyle = edge;
  g.fillRect(0, 0, STAGE_W, STAGE_H);
  return sprite;
}

function buildFrenzyFrame(): HTMLCanvasElement {
  // Painted at a quarter of the stage size and stretched: it is only a soft glow.
  const w = STAGE_W / 4;
  const h = STAGE_H / 4;
  const sprite = canvas(w, h);
  const g = context(sprite);
  g.globalCompositeOperation = 'lighter';
  const band = 46;
  const edges: Array<[number, number, number, number, number, number, number, number]> = [
    [0, 0, 0, band, 0, 0, w, band],
    [0, h, 0, h - band, 0, h - band, w, band],
    [0, 0, band, 0, 0, 0, band, h],
    [w, 0, w - band, 0, w - band, 0, band, h],
  ];
  for (const [x0, y0, x1, y1, rx, ry, rw, rh] of edges) {
    const grad = g.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, 'rgba(255,205,70,0.75)');
    grad.addColorStop(1, 'rgba(255,205,70,0)');
    g.fillStyle = grad;
    g.fillRect(rx, ry, rw, rh);
  }
  return sprite;
}

export function buildSprites(): Sprites {
  const colors = PALETTE.map(rgb);
  return {
    gems: GEM_SHAPES.map((shape, i) => buildGem(shape, GEM_RADIUS, colors[i], 0.42, paintGemBody)),
    nova: buildGem(star(5, 0.5), NOVA_RADIUS, colors[COLOR_NOVA], 0.7, paintStarBody),
    hazard: buildHazard(HAZARD_RADIUS),
    hazardSize: Math.ceil(HAZARD_RADIUS * 3.6),
    glows: colors.map(buildGlow),
    shards: colors.map(buildShard),
    background: buildBackground(),
    frenzyFrame: buildFrenzyFrame(),
  };
}
