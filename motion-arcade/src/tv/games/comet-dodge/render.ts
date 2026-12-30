// Draws Comet Dodge: a three-lane track running into the distance, with walls,
// beams and stars flying toward the player.
import { clamp } from '../../filters';
import { STAGE_H, STAGE_W } from '../../input';
import type { View } from '../../view';
import { label } from '../nova-slice/render';
import type { Sprites } from '../nova-slice/sprites';
import { CometDodge, LANE_STEP, ROUND_SECONDS, type Thing } from './game';

/** Everything shrinks toward this point as it gets further away. */
const FAR_X = STAGE_W / 2;
const FAR_Y = 470;
/** On arrival a lane is this wide, and the wall reaches from TOP to FLOOR. */
export const LANE_W = LANE_STEP * 250;
const TOP = 150;
const FLOOR = 1010;
const BEAM_BOTTOM = 455;
const LEFT_EDGE = FAR_X - LANE_W * 1.5;

/** 1 on arrival, small far away, larger than 1 once it has gone past. */
function sizeOf(t: Thing): number {
  if (t.eta <= 0) return 1 - t.eta * 3.2;
  return 1 / (1 + 5 * (t.eta / t.flight));
}

function box(g: CanvasRenderingContext2D, s: number, x0: number, y0: number, x1: number, y1: number, fill: string, edge: string): void {
  const x = FAR_X + (x0 - FAR_X) * s;
  const y = FAR_Y + (y0 - FAR_Y) * s;
  const w = (x1 - x0) * s;
  const h = (y1 - y0) * s;
  g.fillStyle = fill;
  g.fillRect(x, y, w, h);
  g.strokeStyle = edge;
  g.lineWidth = Math.max(2, 8 * s);
  g.strokeRect(x, y, w, h);
}

export function renderDodgeWorld(g: CanvasRenderingContext2D, game: CometDodge, sprites: Sprites, view: View): void {
  view.reset(g);
  g.globalCompositeOperation = 'source-over';

  // The track: lane lines running to the far point, and the lane underfoot lit up.
  g.globalAlpha = 1;
  g.lineWidth = 4;
  g.strokeStyle = 'rgba(140,160,255,0.28)';
  g.beginPath();
  for (let i = 0; i <= 3; i++) {
    const x = LEFT_EDGE + i * LANE_W;
    g.moveTo(FAR_X + (x - FAR_X) * 0.17, FAR_Y + (FLOOR - FAR_Y) * 0.17);
    g.lineTo(FAR_X + (x - FAR_X) * 1.25, FAR_Y + (FLOOR - FAR_Y) * 1.25);
  }
  g.stroke();
  if (game.phase !== 'idle') {
    const x0 = LEFT_EDGE + game.lane * LANE_W;
    g.fillStyle = game.ducking ? 'rgba(255,190,70,0.30)' : 'rgba(56,232,255,0.22)';
    g.beginPath();
    for (const [x, s] of [
      [x0, 0.55],
      [x0 + LANE_W, 0.55],
      [x0 + LANE_W, 1.25],
      [x0, 1.25],
    ]) {
      g.lineTo(FAR_X + (x - FAR_X) * s, FAR_Y + (FLOOR - FAR_Y) * s);
    }
    g.fill();
  }

  // Furthest first, so nearer things cover them.
  const order = game.things.filter((t) => t.alive).sort((a, b) => b.eta - a.eta);
  for (const t of order) {
    const s = sizeOf(t);
    const near = t.eta > 0 ? clamp(1.15 - t.eta / t.flight, 0.25, 1) : clamp(1 + t.eta / 0.45, 0, 1);
    g.globalAlpha = near * (t.eta > 0 ? 1 : 0.8);
    const good = t.outcome > 0;
    const bad = t.outcome < 0;
    if (t.kind === 'star') {
      if (good) continue; // collected: gone
      const size = 190 * s;
      const x = FAR_X + (LEFT_EDGE + (t.lane + 0.5) * LANE_W - FAR_X) * s;
      const y = FAR_Y + (610 - FAR_Y) * s;
      g.drawImage(sprites.nova.whole, x - size / 2, y - size / 2, size, size);
    } else if (t.kind === 'beam') {
      box(
        g,
        s,
        LEFT_EDGE,
        TOP,
        LEFT_EDGE + LANE_W * 3,
        BEAM_BOTTOM,
        bad ? 'rgba(255,70,100,0.75)' : good ? 'rgba(120,255,150,0.45)' : 'rgba(255,170,50,0.62)',
        bad ? '#ff5f7a' : good ? '#7dff9b' : '#ffd27a',
      );
      if (t.eta > 0 && s > 0.3) {
        view.steady(g);
        label(g, view, 'SQUAT!', FAR_X + view.shakeX, FAR_Y + ((TOP + BEAM_BOTTOM) / 2 - FAR_Y) * s, 120, '#ffffff', 'center', 700, s);
        view.reset(g);
      }
    } else {
      for (let lane = 0; lane < 3; lane++) {
        const x0 = LEFT_EDGE + lane * LANE_W;
        if (lane === t.lane) {
          // The way through.
          box(g, s, x0 + 14, TOP + 14, x0 + LANE_W - 14, FLOOR - 14, 'rgba(120,255,150,0.10)', good ? '#ffffff' : '#7dff9b');
        } else {
          box(
            g,
            s,
            x0,
            TOP,
            x0 + LANE_W,
            FLOOR,
            bad ? 'rgba(255,70,100,0.75)' : 'rgba(150,95,255,0.62)',
            bad ? '#ff5f7a' : '#c9b0ff',
          );
        }
      }
    }
  }
  g.globalAlpha = 1;
}

/** A stand-in for the player's picture when there is no camera: played with a mouse, or by the robot. */
export function renderDodgeMarker(g: CanvasRenderingContext2D, view: View, x: number, y: number): void {
  view.reset(g);
  const cx = FAR_X + x * 250;
  const top = 640 + y * 250;
  g.globalAlpha = 0.85;
  g.fillStyle = '#8f86ff';
  g.beginPath();
  g.arc(cx, top - 150, 80, 0, Math.PI * 2);
  g.fill();
  g.fillRect(cx - 125, top - 40, 250, STAGE_H - top + 40);
  g.globalAlpha = 1;
}

export function renderDodgeHud(g: CanvasRenderingContext2D, game: CometDodge, view: View, best: number, seconds: number): void {
  view.steady(g);
  if (game.flash > 0) {
    g.globalAlpha = game.flash * (game.flashGood ? 0.16 : 0.4);
    g.fillStyle = game.flashGood ? '#7dff9b' : '#ff4d6d';
    g.fillRect(0, 0, STAGE_W, STAGE_H);
    g.globalAlpha = 1;
  }

  if (game.popAge < 0.8) {
    const t = game.popAge / 0.8;
    g.globalAlpha = t > 0.6 ? (1 - t) / 0.4 : 1;
    label(g, view, game.popText, FAR_X + (game.popLane - 1) * LANE_W, 330 - t * 70, 96, '#a6ff4d', 'center', 700);
    g.globalAlpha = 1;
  }

  const cx = STAGE_W / 2;
  if (game.phase === 'countdown') {
    const n = Math.ceil(game.countdown);
    const t = 1 - (game.countdown - (n - 1));
    g.globalAlpha = t < 0.75 ? 1 : (1 - t) / 0.25;
    label(g, view, String(n), cx, 400, 375, '#ffffff', 'center', 700, 1 - 0.2 * Math.min(1, t * 4));
    g.globalAlpha = 1;
    label(g, view, 'Stand in the middle. Get ready!', cx, 640, 64, '#38e8ff', 'center', 600);
    return;
  }
  if (game.phase === 'idle') return;

  label(g, view, 'SCORE', 96, 70, 30, '#c9c8dc', 'left', 600);
  label(g, view, String(game.score), 92, 138, 100, '#ffffff', 'left');
  label(g, view, 'BEST', STAGE_W - 96, 70, 30, '#c9c8dc', 'right', 600);
  label(g, view, String(Math.max(best, game.score)), STAGE_W - 92, 132, 72, '#ffe066', 'right');
  if (game.multiplier > 1) {
    label(g, view, `x${game.multiplier}`, 96, 236, 80, '#a6ff4d', 'left', 700);
    label(g, view, `${game.streak} in a row`, 230, 236, 36, '#c9c8dc', 'left', 600);
  }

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
    g.strokeStyle = urgent ? '#ff5f7a' : '#38e8ff';
    g.beginPath();
    g.arc(cx, cy, 66 * beat, -Math.PI / 2, -Math.PI / 2 + (left / ROUND_SECONDS) * Math.PI * 2);
    g.stroke();
  }
  label(g, view, String(Math.ceil(left)), cx, cy + 3, 70, urgent ? '#ff8fa3' : '#ffffff', 'center', 700, (64 * beat) / 70);

  if (game.phase === 'playing' && game.bannerAge < 0.9 && game.clock < 1.5) {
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
