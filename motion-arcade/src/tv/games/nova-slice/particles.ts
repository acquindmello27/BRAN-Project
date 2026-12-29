// Sparks and crystal splinters. Stored in flat arrays so that thousands of
// short-lived particles never create garbage for the TV to clean up.
import type { Sprites } from './sprites';
import type { View } from '../../view';

export const SPARK = 0;
export const SHARD = 1;

export class Particles {
  count = 0;
  /** Scales how many particles each effect makes; lowered on slow screens. */
  budget = 1;
  private readonly x: Float32Array;
  private readonly y: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly life: Float32Array;
  private readonly span: Float32Array;
  private readonly size: Float32Array;
  private readonly rot: Float32Array;
  private readonly spin: Float32Array;
  private readonly kind: Uint8Array;
  private readonly color: Uint8Array;

  constructor(
    private readonly capacity: number,
    private readonly random: () => number,
  ) {
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.span = new Float32Array(capacity);
    this.size = new Float32Array(capacity);
    this.rot = new Float32Array(capacity);
    this.spin = new Float32Array(capacity);
    this.kind = new Uint8Array(capacity);
    this.color = new Uint8Array(capacity);
  }

  clear(): void {
    this.count = 0;
  }

  /** Throws `amount` particles outward from a point, biased along (dirX, dirY) if given. */
  burst(
    kind: number,
    color: number,
    x: number,
    y: number,
    amount: number,
    speed: number,
    size: number,
    seconds: number,
    dirX = 0,
    dirY = 0,
  ): void {
    const n = Math.max(1, Math.round(amount * this.budget));
    for (let i = 0; i < n && this.count < this.capacity; i++) {
      const at = this.count++;
      const angle = this.random() * Math.PI * 2;
      const v = speed * (0.35 + this.random() * 0.65);
      this.x[at] = x;
      this.y[at] = y;
      this.vx[at] = Math.cos(angle) * v + dirX;
      this.vy[at] = Math.sin(angle) * v + dirY;
      this.span[at] = this.life[at] = seconds * (0.6 + this.random() * 0.4);
      this.size[at] = size * (0.6 + this.random() * 0.6);
      this.rot[at] = angle;
      this.spin[at] = (this.random() - 0.5) * 14;
      this.kind[at] = kind;
      this.color[at] = color;
    }
  }

  update(dt: number): void {
    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const last = --this.count;
        this.x[i] = this.x[last];
        this.y[i] = this.y[last];
        this.vx[i] = this.vx[last];
        this.vy[i] = this.vy[last];
        this.life[i] = this.life[last];
        this.span[i] = this.span[last];
        this.size[i] = this.size[last];
        this.rot[i] = this.rot[last];
        this.spin[i] = this.spin[last];
        this.kind[i] = this.kind[last];
        this.color[i] = this.color[last];
        continue;
      }
      const shard = this.kind[i] === SHARD;
      this.vy[i] += (shard ? 1500 : 500) * dt;
      const drag = shard ? 0.6 : 2.2;
      this.vx[i] -= this.vx[i] * drag * dt;
      this.vy[i] -= this.vy[i] * drag * dt;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
      this.rot[i] += this.spin[i] * dt;
      i++;
    }
  }

  render(g: CanvasRenderingContext2D, sprites: Sprites, view: View): void {
    if (!this.count) return;
    // Splinters first, as solid pieces...
    for (let i = 0; i < this.count; i++) {
      if (this.kind[i] !== SHARD) continue;
      const fade = this.life[i] / this.span[i];
      const s = this.size[i];
      g.globalAlpha = fade < 0.4 ? fade / 0.4 : 1;
      view.place(g, this.x[i], this.y[i], this.rot[i]);
      g.drawImage(sprites.shards[this.color[i]], -s / 2, -s / 2, s, s);
    }
    view.reset(g);
    // ...then sparks, as added light.
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.count; i++) {
      if (this.kind[i] !== SPARK) continue;
      const fade = this.life[i] / this.span[i];
      const s = this.size[i] * (0.4 + 0.6 * fade);
      g.globalAlpha = fade;
      g.drawImage(sprites.glows[this.color[i]], this.x[i] - s / 2, this.y[i] - s / 2, s, s);
    }
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }
}
