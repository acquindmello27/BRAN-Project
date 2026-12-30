// Comet Dodge: walls of rock fly at you through space. Step or lean into the
// gap, squat under the low beams, and stand where the stars are. No jumping.
//
// This file is the rules. It knows nothing about cameras or drawing.
import { clamp } from '../../filters';

export const ROUND_SECONDS = 60;
export const COUNTDOWN_SECONDS = 3;
const END_SECONDS = 1.7;

/** Lanes, left to right as seen on screen. */
export const LEFT = 0;
export const CENTRE = 1;
export const RIGHT = 2;

/** How far to the side a lane's middle is, in body units (shoulder widths). */
export const LANE_STEP = 1.3;
/** Past this far to the side, the player counts as in the side lane. */
export const LANE_EDGE = 0.6;
/** The shoulders must drop this far, in body units, to pass under a beam. */
export const DUCK_DEPTH = 0.5;

export type Kind = 'gap' | 'beam' | 'star';

export interface Thing {
  alive: boolean;
  kind: Kind;
  /** The open lane of a wall, or the lane a star sits in. */
  lane: number;
  /** Seconds until it reaches the player; negative once it has gone by. */
  eta: number;
  /** How long its whole flight takes. */
  flight: number;
  /** 0 not there yet, 1 passed or collected, -1 hit or missed. */
  outcome: number;
}

/** Where the player is, measured from where they stood when the round began. */
export interface Body {
  present: boolean;
  /** Body units to the right on screen. */
  x: number;
  /** Body units downward. */
  y: number;
}

export type Phase = 'idle' | 'countdown' | 'playing' | 'ending' | 'done';

export type DodgeEvent =
  | { type: 'count'; n: number }
  | { type: 'go' }
  | { type: 'pass'; streak: number }
  | { type: 'hit' }
  | { type: 'star' }
  | { type: 'tick' }
  | { type: 'timeUp' };

export interface DodgeResults {
  score: number;
  stars: number;
  passed: number;
  walls: number;
  bestStreak: number;
  accuracy: number;
}

export const STAR_SCORES = [250, 550, 900];
const WALL_POINTS = 10;
const STAR_POINTS = 25;
const MAX_MULTIPLIER = 4;
const STREAK_PER_STEP = 4;

export function laneOf(x: number): number {
  return x < -LANE_EDGE ? LEFT : x > LANE_EDGE ? RIGHT : CENTRE;
}

export function starsFor(score: number): number {
  let stars = 0;
  for (const needed of STAR_SCORES) if (score >= needed) stars++;
  return stars;
}

function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class CometDodge {
  phase: Phase = 'idle';
  clock = 0;
  timeLeft = ROUND_SECONDS;
  countdown = 0;
  score = 0;
  streak = 0;
  bestStreak = 0;
  passed = 0;
  walls = 0;
  /** Which lane the player is in, and whether they are ducking. */
  lane = CENTRE;
  ducking = false;
  /** 1 fading to 0 after a hit (red) or a pass (green). */
  flash = 0;
  flashGood = true;
  shake = 0;
  bannerAge = 0;
  /** The latest points won, for a pop-up. */
  popText = '';
  popAge = 9;
  popLane = CENTRE;

  readonly things: Thing[] = [];
  readonly events: DodgeEvent[] = [];

  private readonly random: () => number;
  private nextAt = 0;
  private lastLane = CENTRE;
  private endTimer = 0;

  constructor(seed: number) {
    this.random = makeRandom(seed);
    for (let i = 0; i < 8; i++) this.things.push({ alive: false, kind: 'gap', lane: CENTRE, eta: 0, flight: 1, outcome: 0 });
  }

  get multiplier(): number {
    return Math.min(MAX_MULTIPLIER, 1 + Math.floor(this.streak / STREAK_PER_STEP));
  }

  begin(): void {
    this.phase = 'countdown';
    this.countdown = COUNTDOWN_SECONDS;
    this.clock = 0;
    this.timeLeft = ROUND_SECONDS;
    this.score = 0;
    this.streak = 0;
    this.bestStreak = 0;
    this.passed = 0;
    this.walls = 0;
    this.lane = CENTRE;
    this.ducking = false;
    this.flash = 0;
    this.shake = 0;
    this.bannerAge = 0;
    this.popAge = 9;
    this.nextAt = 0.4;
    this.lastLane = CENTRE;
    for (const t of this.things) t.alive = false;
    this.events.length = 0;
    this.events.push({ type: 'count', n: COUNTDOWN_SECONDS });
  }

  stop(): void {
    this.phase = 'idle';
    for (const t of this.things) t.alive = false;
  }

  results(): DodgeResults {
    return {
      score: this.score,
      stars: starsFor(this.score),
      passed: this.passed,
      walls: this.walls,
      bestStreak: this.bestStreak,
      accuracy: this.walls ? this.passed / this.walls : 0,
    };
  }

  /** Where a robot player should be for whatever arrives next. */
  wanted(): Body {
    let next: Thing | null = null;
    for (const t of this.things) {
      if (t.alive && t.eta > 0 && (!next || t.eta < next.eta)) next = t;
    }
    if (!next) return { present: true, x: 0, y: 0 };
    if (next.kind === 'beam') return { present: true, x: (this.lane - 1) * LANE_STEP, y: next.eta < 0.7 ? 0.9 : 0 };
    return { present: true, x: (next.lane - 1) * LANE_STEP, y: 0 };
  }

  update(dt: number, body: Body, paused: boolean): void {
    this.events.length = 0;
    if (paused || this.phase === 'idle') return;
    this.bannerAge += dt;
    this.flash = Math.max(0, this.flash - dt * 2.5);
    this.shake = Math.max(0, this.shake - dt * 3);
    this.popAge += dt;

    if (body.present) {
      // A little stickiness, so someone standing on a lane's edge does not flicker between two.
      const edge = LANE_EDGE + (this.lane === CENTRE ? 0.08 : -0.08);
      this.lane = body.x < -edge ? LEFT : body.x > edge ? RIGHT : CENTRE;
      this.ducking = body.y > DUCK_DEPTH - (this.ducking ? 0.1 : 0);
    }

    if (this.phase === 'countdown') {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const after = Math.ceil(this.countdown);
      if (this.countdown <= 0) {
        this.phase = 'playing';
        this.bannerAge = 0;
        this.events.push({ type: 'go' });
      } else if (after < before) {
        this.events.push({ type: 'count', n: after });
      }
      return;
    }

    if (this.phase === 'ending') {
      this.endTimer -= dt;
      this.advance(dt);
      if (this.endTimer <= 0) this.phase = 'done';
      return;
    }
    if (this.phase !== 'playing') return;

    const before = Math.ceil(this.timeLeft);
    this.clock += dt;
    this.timeLeft = Math.max(0, ROUND_SECONDS - this.clock);
    const after = Math.ceil(this.timeLeft);
    if (after < before && after <= 5 && after > 0) this.events.push({ type: 'tick' });

    if (this.clock >= this.nextAt) this.send();
    this.advance(dt);

    if (this.timeLeft <= 0) {
      this.phase = 'ending';
      this.endTimer = END_SECONDS;
      this.bannerAge = 0;
      // Whatever is still on its way no longer counts.
      for (const t of this.things) if (t.alive && t.eta > 0) t.alive = false;
      this.events.push({ type: 'timeUp' });
    }
  }

  /** Sends the next wall, beam or star on its way. */
  private send(): void {
    const p = clamp(this.clock / ROUND_SECONDS, 0, 1);
    const flight = 3.0 - 1.1 * p;
    const gap = 2.5 - 1.2 * p;
    // Do not send what could not arrive before the round ends.
    if (this.clock + flight > ROUND_SECONDS - 0.2) {
      this.nextAt = Infinity;
      return;
    }
    const roll = this.random();
    let kind: Kind = 'gap';
    if (this.clock > 6 && roll < 0.24) kind = 'beam';
    else if (roll > 0.8) kind = 'star';

    let lane = this.lastLane;
    if (kind !== 'beam') {
      // Never the same lane twice running, and never a two-lane dash when things come quickly.
      const choices = [LEFT, CENTRE, RIGHT].filter((l) => l !== this.lastLane && (gap > 1.9 || Math.abs(l - this.lastLane) === 1));
      lane = choices[Math.floor(this.random() * choices.length)];
      this.lastLane = lane;
    }
    const t = this.things.find((x) => !x.alive);
    if (t) {
      t.alive = true;
      t.kind = kind;
      t.lane = lane;
      t.eta = flight;
      t.flight = flight;
      t.outcome = 0;
    }
    this.nextAt = this.clock + gap * (kind === 'star' ? 0.8 : 1);
  }

  private advance(dt: number): void {
    for (const t of this.things) {
      if (!t.alive) continue;
      const before = t.eta;
      t.eta -= dt;
      if (before > 0 && t.eta <= 0) this.arrive(t);
      if (t.eta < -0.45) t.alive = false;
    }
  }

  private arrive(t: Thing): void {
    const ok = t.kind === 'beam' ? this.ducking : this.lane === t.lane;
    if (t.kind === 'star') {
      t.outcome = ok ? 1 : -1;
      if (!ok) return; // a missed star costs nothing
      const won = STAR_POINTS * this.multiplier;
      this.score += won;
      this.pop(`+${won}`, t.lane);
      this.flash = 0.7;
      this.flashGood = true;
      this.events.push({ type: 'star' });
      return;
    }
    this.walls++;
    if (ok) {
      t.outcome = 1;
      this.passed++;
      this.streak++;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      const won = WALL_POINTS * this.multiplier;
      this.score += won;
      this.pop(`+${won}`, this.lane);
      this.flash = 0.5;
      this.flashGood = true;
      this.events.push({ type: 'pass', streak: this.streak });
    } else {
      t.outcome = -1;
      this.streak = 0;
      this.flash = 1;
      this.flashGood = false;
      this.shake = 1;
      this.events.push({ type: 'hit' });
    }
  }

  private pop(text: string, lane: number): void {
    this.popText = text;
    this.popAge = 0;
    this.popLane = lane;
  }
}
