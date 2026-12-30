// Where a game's hands come from. Normally that is the phone camera; a mouse,
// touch screen or a robot player can stand in for it during development.
import { clamp, smoothing } from './filters';
import type { PlayerTracker } from './tracker';

/** The 1920×1080 design space every screen is laid out in. */
export const STAGE_W = 1920;
export const STAGE_H = 1080;

export interface Hand {
  active: boolean;
  /** Position now and at the previous frame, in stage pixels. */
  x: number;
  y: number;
  px: number;
  py: number;
  /** Stage pixels per second. */
  vx: number;
  vy: number;
  speed: number;
}

export function blankHand(): Hand {
  return { active: false, x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, speed: 0 };
}

/** Where the player's body sits on screen and how large one body unit is drawn. */
export interface FieldMap {
  cx: number;
  shoulderY: number;
  unit: number;
}

export interface MotionInput {
  /** [left, right] */
  readonly hands: [Hand, Hand];
  /** Somebody is there to play. */
  present: boolean;
  /** 0..1 progress of the start gesture. */
  startProgress: number;
  update(now: number, dt: number): void;
  /** True once when the player asks to start. */
  takeStart(): boolean;
  /** Ignore start requests until the player has let go. */
  resetStart(): void;
}

/** Hands from the phone camera. */
export class CameraInput implements MotionInput {
  readonly hands: [Hand, Hand] = [blankHand(), blankHand()];
  present = false;
  startProgress = 0;

  constructor(
    readonly tracker: PlayerTracker,
    private readonly field: FieldMap,
  ) {}

  update(now: number, dt: number): void {
    const tracker = this.tracker;
    tracker.update(now, dt);
    this.present = tracker.present;
    this.startProgress = tracker.startProgress;
    for (let i = 0; i < 2; i++) {
      const src = tracker.hands[i];
      const hand = this.hands[i];
      if (!src.tracked) {
        hand.active = false;
        hand.vx = hand.vy = hand.speed = 0;
        continue;
      }
      const x = this.field.cx + src.x * this.field.unit;
      const y = this.field.shoulderY + src.y * this.field.unit;
      hand.px = hand.active ? hand.x : x;
      hand.py = hand.active ? hand.y : y;
      hand.x = x;
      hand.y = y;
      hand.vx = src.vx * this.field.unit;
      hand.vy = src.vy * this.field.unit;
      hand.speed = src.speed * this.field.unit;
      hand.active = true;
    }
  }

  takeStart(): boolean {
    return this.tracker.takeStart();
  }

  resetStart(): void {
    this.tracker.resetStart();
  }
}

/** Hands from a mouse or touch screen: the pointer is the right hand, a second finger the left. */
export class PointerInput implements MotionInput {
  readonly hands: [Hand, Hand] = [blankHand(), blankHand()];
  present = true;
  startProgress = 0;
  private readonly target = [
    { x: 0, y: 0, at: -1e9, id: -1, down: false },
    { x: 0, y: 0, at: -1e9, id: -1, down: false },
  ];
  private wantStart = false;

  constructor(toStage: (clientX: number, clientY: number) => { x: number; y: number }) {
    const slotFor = (e: PointerEvent): number => {
      if (e.pointerType !== 'touch') return 1;
      if (this.target[1].id === e.pointerId) return 1;
      if (this.target[0].id === e.pointerId) return 0;
      return this.target[1].down ? 0 : 1;
    };
    const move = (e: PointerEvent) => {
      const slot = slotFor(e);
      const p = toStage(e.clientX, e.clientY);
      const t = this.target[slot];
      t.x = p.x;
      t.y = p.y;
      t.at = performance.now();
      t.id = e.pointerId;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerdown', (e) => {
      move(e);
      this.target[slotFor(e)].down = true;
      this.wantStart = true;
    });
    const up = (e: PointerEvent) => {
      for (const t of this.target) {
        if (t.id !== e.pointerId) continue;
        t.down = false;
        if (e.pointerType === 'touch') {
          t.id = -1;
          t.at = -1e9;
        }
      }
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  update(now: number, dt: number): void {
    for (let i = 0; i < 2; i++) {
      const t = this.target[i];
      const hand = this.hands[i];
      if (now - t.at > 2500) {
        hand.active = false;
        hand.vx = hand.vy = hand.speed = 0;
        continue;
      }
      hand.px = hand.active ? hand.x : t.x;
      hand.py = hand.active ? hand.y : t.y;
      hand.x = t.x;
      hand.y = t.y;
      if (dt > 0) {
        const k = smoothing(dt, 0.03);
        hand.vx += ((hand.x - hand.px) / dt - hand.vx) * k;
        hand.vy += ((hand.y - hand.py) / dt - hand.vy) * k;
      }
      hand.speed = Math.hypot(hand.vx, hand.vy);
      hand.active = true;
    }
  }

  takeStart(): boolean {
    const want = this.wantStart;
    this.wantStart = false;
    return want;
  }

  resetStart(): void {
    this.wantStart = false;
  }
}

export interface BotTarget {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Something to hit (true) or to stay away from (false). */
  good: boolean;
}

/** A robot player that swipes at whatever the game offers. Used for demos and automated tests. */
export class BotInput implements MotionInput {
  readonly hands: [Hand, Hand] = [blankHand(), blankHand()];
  present = true;
  startProgress = 0;
  private readonly plan = [
    { phase: 0, fromX: 0, fromY: 0, toX: 0, toY: 0, t: 0, dur: 0, rest: 0 },
    { phase: 0, fromX: 0, fromY: 0, toX: 0, toY: 0, t: 0, dur: 0, rest: 0 },
  ];
  private idle = 0;

  constructor(
    private readonly field: FieldMap,
    private readonly targets: () => BotTarget[],
  ) {
    for (let i = 0; i < 2; i++) {
      const hand = this.hands[i];
      hand.x = hand.px = this.restX(i);
      hand.y = hand.py = this.restY();
      hand.active = true;
    }
  }

  private restX(i: number): number {
    return this.field.cx + (i === 0 ? -1 : 1) * 1.1 * this.field.unit;
  }

  private restY(): number {
    return this.field.shoulderY - 0.2 * this.field.unit;
  }

  update(_now: number, dt: number): void {
    this.idle += dt;
    this.startProgress = clamp((this.idle - 1) / 1.2, 0, 1);
    const targets = this.targets();
    for (let i = 0; i < 2; i++) {
      const hand = this.hands[i];
      const plan = this.plan[i];
      hand.px = hand.x;
      hand.py = hand.y;

      if (plan.phase === 0) {
        plan.rest -= dt;
        // Drift back toward the resting spot beside the shoulders.
        const k = smoothing(dt, 0.18);
        hand.x += (this.restX(i) - hand.x) * k;
        hand.y += (this.restY() - hand.y) * k;
        if (plan.rest <= 0) {
          const pick = this.pick(i, hand, targets);
          if (pick) {
            const lead = 0.16;
            const tx = pick.x + pick.vx * lead;
            const ty = pick.y + pick.vy * lead;
            const dx = tx - hand.x;
            const dy = ty - hand.y;
            const dist = Math.hypot(dx, dy) || 1;
            plan.fromX = hand.x;
            plan.fromY = hand.y;
            plan.toX = tx + (dx / dist) * 240;
            plan.toY = ty + (dy / dist) * 240;
            plan.dur = clamp((dist + 240) / 2600, 0.12, 0.42);
            plan.t = 0;
            plan.phase = 1;
          }
        }
      } else {
        plan.t += dt;
        const u = clamp(plan.t / plan.dur, 0, 1);
        const ease = u * u * (3 - 2 * u);
        hand.x = plan.fromX + (plan.toX - plan.fromX) * ease;
        hand.y = plan.fromY + (plan.toY - plan.fromY) * ease;
        if (u >= 1) {
          plan.phase = 0;
          plan.rest = 0.1 + (i === 0 ? 0.05 : 0);
        }
      }

      if (dt > 0) {
        hand.vx = (hand.x - hand.px) / dt;
        hand.vy = (hand.y - hand.py) / dt;
      }
      hand.speed = Math.hypot(hand.vx, hand.vy);
      hand.active = true;
    }
  }

  private pick(i: number, hand: Hand, targets: BotTarget[]): BotTarget | null {
    let best: BotTarget | null = null;
    let bestScore = Infinity;
    const side = i === 0 ? -1 : 1;
    for (const t of targets) {
      if (!t.good) continue;
      if (t.y > this.field.shoulderY + 0.5 * this.field.unit || t.y < 60) continue;
      // Each hand looks after its own half, with a little overlap in the middle.
      if ((t.x - this.field.cx) * side < -140) continue;
      if (Math.abs(t.x - this.field.cx) > 3.1 * this.field.unit) continue;
      // Leave it if the swipe would cross something dangerous.
      let safe = true;
      for (const other of targets) {
        if (other.good) continue;
        if (distanceToSegment(other.x, other.y, hand.x, hand.y, t.x, t.y) < 190) safe = false;
      }
      if (!safe) continue;
      const score = Math.hypot(t.x - hand.x, t.y - hand.y) + Math.abs(t.vy) * 0.25;
      if (score < bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  takeStart(): boolean {
    if (this.startProgress < 1) return false;
    this.idle = 0;
    this.startProgress = 0;
    return true;
  }

  resetStart(): void {
    this.idle = 0;
    this.startProgress = 0;
  }
}

/** Shortest distance from point (px, py) to the segment (ax, ay)–(bx, by). */
export function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lengthSq : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}
