/** How far to move toward a target this step, for exponential smoothing with the given time constant. */
export function smoothing(dtSeconds: number, timeConstant: number): number {
  return 1 - Math.exp(-dtSeconds / timeConstant);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** How much of each new speed reading to believe when the point moves fast; the rest carries over from before. */
const VELOCITY_BLEND = 0.9;
/** The same for a point that is barely moving, and the speed above which the full share applies. */
const VELOCITY_BLEND_SLOW = 0.35;
const VELOCITY_BLEND_SPEED = 2.5;

function alpha(cutoffHz: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dt);
}

/**
 * A "One Euro" filter for a moving point: it smooths heavily while the point is
 * nearly still (hiding tracker jitter) and hardly at all while it moves fast
 * (so a swipe is not delayed).
 *
 * The defaults were tuned for hands measured in body units against simulated
 * camera noise; tests/feel.test.ts holds them to account.
 */
export class PointFilter {
  x = 0;
  y = 0;
  /** Velocity of the filtered point, in units per second. */
  vx = 0;
  vy = 0;
  private rawX = 0;
  private rawY = 0;
  private dx = 0;
  private dy = 0;
  private started = false;
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly derivativeCutoff: number;
  private readonly deadZone: number;

  /**
   * @param minCutoff Smoothing while still, in hertz: lower is steadier but slower to follow.
   * @param beta How quickly smoothing lets go as the point speeds up.
   * @param derivativeCutoff Smoothing of the speed estimate, in hertz.
   * @param deadZone Speeds below this are taken for jitter and do not loosen the smoothing.
   */
  constructor(minCutoff = 1.0, beta = 3.5, derivativeCutoff = 3.0, deadZone = 0.8) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.derivativeCutoff = derivativeCutoff;
    this.deadZone = deadZone;
  }

  reset(): void {
    this.started = false;
    this.vx = this.vy = 0;
  }

  push(x: number, y: number, dt: number): void {
    if (!this.started) {
      this.started = true;
      this.x = this.rawX = x;
      this.y = this.rawY = y;
      this.dx = this.dy = this.vx = this.vy = 0;
      return;
    }
    const ad = alpha(this.derivativeCutoff, dt);
    this.dx += ((x - this.rawX) / dt - this.dx) * ad;
    this.dy += ((y - this.rawY) / dt - this.dy) * ad;
    this.rawX = x;
    this.rawY = y;

    const speed = Math.max(0, Math.hypot(this.dx, this.dy) - this.deadZone);
    const a = alpha(this.minCutoff + this.beta * speed, dt);
    const px = this.x;
    const py = this.y;
    this.x += (x - this.x) * a;
    this.y += (y - this.y) * a;

    // Speed readings are believed more the faster the point moves; while it
    // crawls they are mostly jitter.
    const blend = VELOCITY_BLEND_SLOW + (VELOCITY_BLEND - VELOCITY_BLEND_SLOW) * Math.min(1, speed / VELOCITY_BLEND_SPEED);
    this.vx += ((this.x - px) / dt - this.vx) * blend;
    this.vy += ((this.y - py) / dt - this.vy) * blend;
  }
}
