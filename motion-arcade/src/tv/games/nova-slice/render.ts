// Draws a Nova Slice round: gems, pieces, sparks, and the score display.
import { clamp } from '../../filters';
import { STAGE_H, STAGE_W } from '../../input';
import { FRENZY_SECONDS, GEM, HAZARD, NOVA, ROUND_SECONDS, type NovaSlice } from './game';
import { COLOR_HAZARD, COLOR_NOVA, PALETTE, type Sprites } from './sprites';
import type { View } from '../../view';

const FONT = '"Fredoka Variable", "Fredoka", system-ui, "Segoe UI", Roboto, sans-serif';
const INK = 'rgba(8, 6, 30, 0.9)';

function font(weight: number, px: number): string {
  return `${weight} ${px}px ${FONT}`;
}

interface Stamp {
  canvas: HTMLCanvasElement;
  /** Size in stage pixels. */
  w: number;
  h: number;
  /** Space left around the text for its outline. */
  pad: number;
}

// Outlined text is the slowest thing to draw on a TV. Each distinct piece of
// text is therefore drawn once onto a small canvas and stamped from there.
const stamps = new Map<string, Stamp>();
const MAX_STAMPS = 90;
let stampScale = 0;

/** Forgets the stamped text; call when the font or the drawing resolution changes. */
export function clearTextCache(): void {
  stamps.clear();
}

function stamp(g: CanvasRenderingContext2D, text: string, px: number, color: string, weight: number, scale: number): Stamp {
  if (scale !== stampScale) {
    stamps.clear();
    stampScale = scale;
  }
  const key = `${weight}|${px}|${color}|${text}`;
  const hit = stamps.get(key);
  if (hit) return hit;
  if (stamps.size >= MAX_STAMPS) {
    // Drop the oldest; scores and pop-ups come and go, labels get remade.
    const oldest = stamps.keys().next();
    if (!oldest.done) stamps.delete(oldest.value);
  }

  const outline = Math.max(6, px * 0.16);
  const pad = Math.ceil(outline / 2 + 3);
  g.font = font(weight, px);
  const w = Math.ceil(g.measureText(text).width) + pad * 2;
  const h = Math.ceil(px * 1.24) + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(w * scale));
  canvas.height = Math.max(1, Math.ceil(h * scale));
  const c = canvas.getContext('2d');
  if (c) {
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.font = font(weight, px);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    c.lineWidth = outline;
    c.strokeStyle = INK;
    c.strokeText(text, w / 2, h / 2);
    c.fillStyle = color;
    c.fillText(text, w / 2, h / 2);
  }
  const made = { canvas, w, h, pad };
  stamps.set(key, made);
  return made;
}

/**
 * Text with a dark outline, readable over anything. `zoom` scales it for
 * animation without drawing the text again.
 */
export function label(
  g: CanvasRenderingContext2D,
  view: View,
  text: string,
  x: number,
  y: number,
  px: number,
  color: string,
  align: CanvasTextAlign = 'center',
  weight = 700,
  zoom = 1,
): void {
  const s = stamp(g, text, px, color, weight, view.scale);
  const w = s.w * zoom;
  const h = s.h * zoom;
  const left = align === 'left' ? x - s.pad * zoom : align === 'right' ? x - w + s.pad * zoom : x - w / 2;
  g.drawImage(s.canvas, left, y - h / 2, w, h);
}

/** Everything that lives in the play field. Drawn under the player's hands. */
export function renderWorld(g: CanvasRenderingContext2D, game: NovaSlice, sprites: Sprites, view: View, seconds: number): void {
  // Falling pieces of sliced gems.
  for (const h of game.halves) {
    if (h.life <= 0) continue;
    const sprite = h.kind === NOVA ? sprites.nova : sprites.gems[h.look];
    g.globalAlpha = clamp(h.life / 0.3, 0, 1);
    view.place(g, h.x, h.y, h.rot);
    g.drawImage(sprite.halves[h.side], -sprite.size / 2, -sprite.size / 2);
  }
  g.globalAlpha = 1;

  for (const b of game.bodies) {
    if (!b.alive) continue;
    if (b.kind === HAZARD) {
      // A throbbing warning glow.
      const pulse = 0.5 + 0.5 * Math.sin(seconds * 9);
      const size = b.r * (3.4 + pulse * 0.9);
      view.reset(g);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.25 + 0.3 * pulse;
      g.drawImage(sprites.glows[COLOR_HAZARD], b.x - size / 2, b.y - size / 2, size, size);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      view.place(g, b.x, b.y, b.rot);
      g.drawImage(sprites.hazard, -sprites.hazardSize / 2, -sprites.hazardSize / 2);
    } else if (b.kind === NOVA) {
      const pulse = 0.5 + 0.5 * Math.sin(seconds * 7);
      const size = b.r * (4.2 + pulse * 1.2);
      view.reset(g);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.45 + 0.3 * pulse;
      g.drawImage(sprites.glows[COLOR_NOVA], b.x - size / 2, b.y - size / 2, size, size);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      view.place(g, b.x, b.y, b.rot);
      g.drawImage(sprites.nova.whole, -sprites.nova.size / 2, -sprites.nova.size / 2);
    } else if (b.kind === GEM) {
      const sprite = sprites.gems[b.look];
      view.place(g, b.x, b.y, b.rot);
      g.drawImage(sprite.whole, -sprite.size / 2, -sprite.size / 2);
    }
  }
  view.reset(g);

  game.particles.render(g, sprites, view);

  // Shock rings.
  for (const r of game.rings) {
    if (r.life <= 0) continue;
    const t = 1 - r.life / r.span;
    const ease = 1 - (1 - t) * (1 - t);
    g.globalAlpha = (1 - t) * 0.9;
    g.strokeStyle = PALETTE[r.color];
    g.lineWidth = 10 * (1 - t) + 2;
    g.beginPath();
    g.arc(r.x, r.y, r.from + (r.to - r.from) * ease, 0, Math.PI * 2);
    g.stroke();
  }
  g.globalAlpha = 1;
}

/** Score pop-ups, the clock, and banners. Drawn over everything, and never shaken. */
export function renderHud(g: CanvasRenderingContext2D, game: NovaSlice, sprites: Sprites, view: View, best: number, seconds: number): void {
  view.steady(g);

  if (game.frenzy > 0) {
    const pulse = 0.5 + 0.5 * Math.sin(seconds * 10);
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = (0.55 + 0.35 * pulse) * clamp(game.frenzy / 0.5, 0, 1);
    g.drawImage(sprites.frenzyFrame, 0, 0, STAGE_W, STAGE_H);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }

  if (game.flash > 0) {
    g.globalAlpha = game.flash * (game.flashColor === COLOR_HAZARD ? 0.4 : 0.5);
    g.fillStyle = PALETTE[game.flashColor];
    g.fillRect(0, 0, STAGE_W, STAGE_H);
    g.globalAlpha = 1;
  }

  for (const p of game.popups) {
    if (p.life <= 0) continue;
    const t = 1 - p.life / p.span;
    const pop = t < 0.15 ? 0.6 + (t / 0.15) * 0.55 : 1.15 - Math.min(0.15, (t - 0.15) * 0.6);
    g.globalAlpha = t > 0.7 ? (1 - t) / 0.3 : 1;
    label(g, view, p.text, p.x, p.y, p.size * 1.15, PALETTE[p.color], 'center', 700, pop / 1.15);
  }
  g.globalAlpha = 1;

  if (game.phase === 'countdown') {
    const n = Math.ceil(game.countdown);
    const t = 1 - (game.countdown - (n - 1)); // 0..1 through this number
    g.globalAlpha = t < 0.75 ? 1 : (1 - t) / 0.25;
    label(g, view, String(n), STAGE_W / 2, 400, 375, '#ffffff', 'center', 700, 1 - 0.2 * Math.min(1, t * 4));
    g.globalAlpha = 1;
    label(g, view, 'Get ready!', STAGE_W / 2, 640, 64, '#38e8ff', 'center', 600);
    return;
  }
  if (game.phase === 'idle') return;

  // Score, top left.
  label(g, view, 'SCORE', 96, 70, 30, '#c9c8dc', 'left', 600);
  label(g, view, String(game.score), 92, 138, 100, '#ffffff', 'left');
  // Best, top right.
  label(g, view, 'BEST', STAGE_W - 96, 70, 30, '#c9c8dc', 'right', 600);
  label(g, view, String(Math.max(best, game.score)), STAGE_W - 92, 132, 72, '#ffe066', 'right');

  // Clock, top centre: a ring that drains.
  const cx = STAGE_W / 2;
  const cy = 112;
  const left = game.timeLeft;
  const urgent = left <= 10 && game.phase === 'playing';
  const beat = urgent ? 1 + 0.07 * Math.max(0, Math.sin(seconds * Math.PI * 2)) : 1;
  g.lineCap = 'round';
  g.fillStyle = 'rgba(8,6,30,0.55)';
  g.beginPath();
  g.arc(cx, cy, 74 * beat, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.16)';
  g.lineWidth = 12;
  g.beginPath();
  g.arc(cx, cy, 66 * beat, 0, Math.PI * 2);
  g.stroke();
  if (left > 0) {
    g.strokeStyle = urgent ? '#ff5f7a' : game.frenzy > 0 ? '#ffe066' : '#38e8ff';
    g.beginPath();
    g.arc(cx, cy, 66 * beat, -Math.PI / 2, -Math.PI / 2 + (left / ROUND_SECONDS) * Math.PI * 2);
    g.stroke();
  }
  label(g, view, String(Math.ceil(left)), cx, cy + 3, 70, urgent ? '#ff8fa3' : '#ffffff', 'center', 700, (64 * beat) / 70);

  if (game.frenzy > 0) {
    const grow = 1 + 0.06 * Math.sin(seconds * 12);
    const enter = clamp(game.bannerAge / 0.25, 0, 1);
    label(g, view, 'SUPERNOVA!  x2', cx, 250, 98, '#ffe066', 'center', 700, (92 * grow * (0.5 + 0.5 * enter)) / 98);
    // How much double-points time is left.
    const w = 420;
    g.fillStyle = 'rgba(8,6,30,0.6)';
    g.fillRect(cx - w / 2, 312, w, 12);
    g.fillStyle = '#ffe066';
    g.fillRect(cx - w / 2, 312, w * clamp(game.frenzy / FRENZY_SECONDS, 0, 1), 12);
  } else if (game.phase === 'playing' && game.bannerAge < 0.9 && game.clock < 1.5) {
    const t = game.bannerAge / 0.9;
    g.globalAlpha = t > 0.6 ? (1 - t) / 0.4 : 1;
    label(g, view, 'GO!', cx, 420, 312, '#a6ff4d', 'center', 700, (0.8 + 0.4 * Math.min(1, t * 3)) / 1.2);
    g.globalAlpha = 1;
  }

  if (game.phase === 'ending' || game.phase === 'done') {
    const t = clamp(game.bannerAge / 0.35, 0, 1);
    label(g, view, "TIME'S UP!", cx, 440, 200, '#ffffff', 'center', 700, 0.6 + 0.4 * t);
  }
}
