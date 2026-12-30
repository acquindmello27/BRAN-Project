// The player's hands on screen: a glowing dot each, and a ribbon of light that
// follows a fast swipe.
import { clamp, smoothing } from './filters';
import type { Hand } from './input';
import type { View } from './view';

const POINTS = 16;
const TRAIL_SECONDS = 0.2;
export const HAND_COLORS = ['#38e8ff', '#ff5fd2'];

class Trail {
  readonly x = new Float32Array(POINTS);
  readonly y = new Float32Array(POINTS);
  readonly age = new Float32Array(POINTS);
  count = 0;
  /** 0..1: how hard the hand is swiping. */
  power = 0;
  /** 0..1: fades the hand in and out as tracking comes and goes. */
  shown = 0;
  lastX = 0;
  lastY = 0;
}

export class HandFx {
  private readonly trails = [new Trail(), new Trail()];
  private readonly edgeA = new Float32Array(POINTS * 2);
  private readonly edgeB = new Float32Array(POINTS * 2);
  private readonly pathX = new Float32Array(POINTS);
  private readonly pathY = new Float32Array(POINTS);

  update(hands: readonly Hand[], dt: number): void {
    for (let i = 0; i < 2; i++) {
      const hand = hands[i];
      const trail = this.trails[i];
      let kept = 0;
      for (let k = 0; k < trail.count; k++) {
        const age = trail.age[k] + dt;
        if (age >= TRAIL_SECONDS) break;
        trail.age[k] = age;
        kept++;
      }
      trail.count = kept;
      trail.shown += ((hand.active ? 1 : 0) - trail.shown) * smoothing(dt, 0.08);

      if (!hand.active) {
        trail.power += (0 - trail.power) * smoothing(dt, 0.1);
        continue;
      }
      const n = Math.min(trail.count, POINTS - 1);
      for (let k = n; k > 0; k--) {
        trail.x[k] = trail.x[k - 1];
        trail.y[k] = trail.y[k - 1];
        trail.age[k] = trail.age[k - 1];
      }
      trail.x[0] = hand.x;
      trail.y[0] = hand.y;
      trail.age[0] = 0;
      trail.count = n + 1;
      trail.lastX = hand.x;
      trail.lastY = hand.y;

      const want = clamp((hand.speed - 220) / 800, 0, 1);
      trail.power += (want - trail.power) * smoothing(dt, want > trail.power ? 0.04 : 0.16);
    }
  }

  render(g: CanvasRenderingContext2D, view: View, glows: HTMLCanvasElement[]): void {
    view.reset(g);
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 2; i++) {
      const trail = this.trails[i];
      if (trail.count >= 3 && trail.power > 0.03) {
        this.smooth(trail);
        g.globalAlpha = 0.6 * trail.power * trail.shown;
        g.fillStyle = HAND_COLORS[i];
        this.ribbon(g, trail, 34 * (0.45 + 0.55 * trail.power));
        g.globalAlpha = 0.9 * trail.power * trail.shown;
        g.fillStyle = '#ffffff';
        this.ribbon(g, trail, 12 * (0.45 + 0.55 * trail.power));
      }
    }
    for (let i = 0; i < 2; i++) {
      const trail = this.trails[i];
      if (trail.shown < 0.02) continue;
      const size = 170 + 110 * trail.power;
      g.globalAlpha = 0.85 * trail.shown;
      g.drawImage(glows[i], trail.lastX - size / 2, trail.lastY - size / 2, size, size);
    }
    g.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 2; i++) {
      const trail = this.trails[i];
      if (trail.shown < 0.02) continue;
      g.globalAlpha = trail.shown;
      g.fillStyle = '#ffffff';
      g.strokeStyle = HAND_COLORS[i];
      g.lineWidth = 6;
      g.beginPath();
      g.arc(trail.lastX, trail.lastY, 17, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  /**
   * Evens out the trail's path for drawing. Tracking corrects itself in small
   * steps many times a second, which would show as a wobble along the ribbon.
   * The end at the hand stays where the hand is.
   */
  private smooth(trail: Trail): void {
    const n = trail.count;
    const x = this.pathX;
    const y = this.pathY;
    for (let k = 0; k < n; k++) {
      x[k] = trail.x[k];
      y[k] = trail.y[k];
    }
    for (let pass = 0; pass < 2; pass++) {
      let beforeX = x[0];
      let beforeY = y[0];
      for (let k = 1; k < n - 1; k++) {
        const hereX = x[k];
        const hereY = y[k];
        x[k] = (beforeX + hereX * 2 + x[k + 1]) / 4;
        y[k] = (beforeY + hereY * 2 + y[k + 1]) / 4;
        beforeX = hereX;
        beforeY = hereY;
      }
    }
  }

  /** Fills a tapering band along the smoothed trail. */
  private ribbon(g: CanvasRenderingContext2D, trail: Trail, halfWidth: number): void {
    const n = trail.count;
    const a = this.edgeA;
    const b = this.edgeB;
    const x = this.pathX;
    const y = this.pathY;
    for (let k = 0; k < n; k++) {
      const prev = k > 0 ? k - 1 : k;
      const next = k < n - 1 ? k + 1 : k;
      let dx = x[prev] - x[next];
      let dy = y[prev] - y[next];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const w = halfWidth * Math.pow(1 - trail.age[k] / TRAIL_SECONDS, 0.8);
      a[k * 2] = x[k] - dy * w;
      a[k * 2 + 1] = y[k] + dx * w;
      b[k * 2] = x[k] + dy * w;
      b[k * 2 + 1] = y[k] - dx * w;
    }
    g.beginPath();
    g.moveTo(a[0], a[1]);
    for (let k = 1; k < n; k++) g.lineTo(a[k * 2], a[k * 2 + 1]);
    for (let k = n - 1; k >= 0; k--) g.lineTo(b[k * 2], b[k * 2 + 1]);
    g.closePath();
    g.fill();
  }
}
