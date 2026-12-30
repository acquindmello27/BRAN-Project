// Nova Slice: star gems arc up through the sky; swipe your hands through them
// to shatter them. Slice the golden nova for a burst of double points, and
// keep clear of the dark voids.
//
// This file is the rules. It knows nothing about cameras or drawing.
import { clamp } from '../../filters';
import { STAGE_H, STAGE_W, distanceToSegment, type BotTarget, type FieldMap, type Hand } from '../../input';
import { Particles, SHARD, SPARK } from './particles';
import {
  COLOR_HAZARD,
  COLOR_NOVA,
  COLOR_WHITE,
  GEM_COLORS,
  GEM_RADIUS,
  HAZARD_RADIUS,
  NOVA_RADIUS,
} from './sprites';

/** The player's shoulders sit here; one body unit (a shoulder width) is drawn this large. */
export const FIELD: FieldMap = { cx: STAGE_W / 2, shoulderY: 640, unit: 250 };

export const ROUND_SECONDS = 60;
export const COUNTDOWN_SECONDS = 3;
/** Scores that earn one, two and three stars. */
export const STAR_SCORES = [300, 700, 1100];

/** A way to play: how busy the sky gets and how many stars a score earns. */
export interface Style {
  id: 'chill' | 'classic' | 'turbo';
  name: string;
  blurb: string;
  /** Seconds between waves are multiplied by this. */
  pace: number;
  /** Added to the number of gems in a wave. */
  extra: number;
  /** How often voids appear, compared with Classic. None at 0. */
  voids: number;
  /** Roughly when the golden stars fly, in seconds into the round. */
  novas: number[];
  stars: number[];
}

export const STYLES: Style[] = [
  { id: 'chill', name: 'Chill', blurb: 'No voids. Great for little ones.', pace: 1.3, extra: -1, voids: 0, novas: [16, 38], stars: [200, 450, 700] },
  { id: 'classic', name: 'Classic', blurb: 'The real thing.', pace: 1, extra: 0, voids: 1, novas: [19, 41], stars: STAR_SCORES },
  { id: 'turbo', name: 'Turbo', blurb: 'Twice the gems, twice the voids.', pace: 0.62, extra: 1, voids: 1.8, novas: [13, 30, 46], stars: [700, 1400, 2100] },
];
export const CLASSIC = STYLES[1];

export const GEM = 0;
export const HAZARD = 1;
export const NOVA = 2;

const RADIUS = [GEM_RADIUS, HAZARD_RADIUS, NOVA_RADIUS];
/** Extra reach given to a swipe. Body tracking is not pixel-perfect; generosity is fun. */
const BLADE_REACH = 30;
/** A hand must move at least this fast (stage pixels per second) to cut. */
export const SLICE_SPEED = 300;
const COMBO_GAP_SECONDS = 0.34;
const COMBO_MIN = 3;
const GEM_POINTS = 10;
const NOVA_POINTS = 50;
const HAZARD_PENALTY = 30;
export const FRENZY_SECONDS = 6;
const FRENZY_INTERVAL = 0.26;
const END_SECONDS = 1.7;

/** Gems peak somewhere in this region... */
const ZONE = { left: FIELD.cx - 600, right: FIELD.cx + 600, top: 200, bottom: 520 };
/**
 * ...and never further from the nearer shoulder than this. A straight arm
 * reaches about 1.8 body units to the palm; a gem's size and the generous
 * blade bridge the rest, so nobody has to strain or jump.
 */
export const REACH = 2.0 * FIELD.unit;
const SHOULDER_OFFSET = 0.5 * FIELD.unit;
/** Nothing peaks right in front of the player's face: hands there hide the face from the camera. */
const FACE_HALF_WIDTH = 0.6 * FIELD.unit;
const FACE_TOP = FIELD.shoulderY - 1.35 * FIELD.unit;

/** Moves the peak of a throw to where a hand can comfortably get to it. */
export function withinReach(x: number, y: number): { x: number; y: number } {
  y = clamp(y, ZONE.top, ZONE.bottom);
  const side = x < FIELD.cx ? -1 : 1;
  const shoulderX = FIELD.cx + side * SHOULDER_OFFSET;
  const up = FIELD.shoulderY - y;
  const across = Math.sqrt(Math.max(0, REACH * REACH - up * up));
  x = clamp(x, Math.max(ZONE.left, shoulderX - across), Math.min(ZONE.right, shoulderX + across));
  if (y > FACE_TOP && Math.abs(x - FIELD.cx) < FACE_HALF_WIDTH) x = FIELD.cx + side * FACE_HALF_WIDTH;
  return { x, y };
}

export type Phase = 'idle' | 'countdown' | 'playing' | 'ending' | 'done';

export type GameEvent =
  | { type: 'count'; n: number }
  | { type: 'go' }
  | { type: 'launch' }
  | { type: 'slice'; combo: number }
  | { type: 'combo'; count: number }
  | { type: 'hazard' }
  | { type: 'nova' }
  | { type: 'frenzyEnd' }
  | { type: 'tick' }
  | { type: 'timeUp' };

export interface Body {
  alive: boolean;
  kind: number;
  /** Which gem artwork to use. */
  look: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  r: number;
  rot: number;
  spin: number;
}

export interface Half {
  life: number;
  kind: number;
  look: number;
  side: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  spin: number;
}

export interface Ring {
  life: number;
  span: number;
  x: number;
  y: number;
  from: number;
  to: number;
  color: number;
}

export interface Popup {
  life: number;
  span: number;
  x: number;
  y: number;
  text: string;
  size: number;
  color: number;
}

interface Launch {
  at: number;
  kind: number;
  fromX: number;
  apexX: number;
  apexY: number;
}

export interface Results {
  score: number;
  stars: number;
  sliced: number;
  launched: number;
  bestCombo: number;
  accuracy: number;
}

/** Repeatable random numbers, so a round can be replayed exactly in tests. */
export function makeRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function starsFor(score: number, steps: readonly number[] = STAR_SCORES): number {
  let stars = 0;
  for (const needed of steps) if (score >= needed) stars++;
  return stars;
}

export class NovaSlice {
  phase: Phase = 'idle';
  style: Style = CLASSIC;
  /** Seconds played this round. */
  clock = 0;
  timeLeft = ROUND_SECONDS;
  countdown = 0;
  score = 0;
  /** Seconds of double points remaining. */
  frenzy = 0;
  combo = 0;
  bestCombo = 0;
  sliced = 0;
  launched = 0;
  hazardsHit = 0;

  /** Effects for the renderer: 0..1 values that fade out. */
  shake = 0;
  flash = 0;
  flashColor = COLOR_WHITE;
  /** Seconds since the round began or ended, for banner animations. */
  bannerAge = 0;

  readonly bodies: Body[] = [];
  readonly halves: Half[] = [];
  readonly rings: Ring[] = [];
  readonly popups: Popup[] = [];
  readonly particles: Particles;
  /** What happened during the latest update, for the sound effects. */
  readonly events: GameEvent[] = [];

  private readonly random: () => number;
  private readonly queue: Launch[] = [];
  private readonly botTargets: BotTarget[] = [];
  private nextWaveAt = 0;
  private novaTimes: number[] = [];
  private frenzyNext = 0;
  private frenzySide = 0;
  private comboTimer = 0;
  private comboX = 0;
  private comboY = 0;
  private slowMo = 0;
  private endTimer = 0;

  constructor(seed: number) {
    this.random = makeRandom(seed);
    this.particles = new Particles(320, makeRandom(seed ^ 0x9e3779b9));
    for (let i = 0; i < 28; i++) {
      this.bodies.push({
        alive: false,
        kind: GEM,
        look: 0,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        gravity: 0,
        r: 0,
        rot: 0,
        spin: 0,
      });
    }
    for (let i = 0; i < 40; i++) {
      this.halves.push({ life: 0, kind: GEM, look: 0, side: 0, x: 0, y: 0, vx: 0, vy: 0, rot: 0, spin: 0 });
    }
    for (let i = 0; i < 12; i++) this.rings.push({ life: 0, span: 1, x: 0, y: 0, from: 0, to: 0, color: 0 });
    for (let i = 0; i < 10; i++) {
      this.popups.push({ life: 0, span: 1, x: 0, y: 0, text: '', size: 0, color: 0 });
    }
  }

  /** Starts a new round with a 3-2-1 countdown. */
  begin(style: Style = this.style): void {
    this.style = style;
    this.phase = 'countdown';
    this.countdown = COUNTDOWN_SECONDS;
    this.clock = 0;
    this.timeLeft = ROUND_SECONDS;
    this.score = 0;
    this.frenzy = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.bestCombo = 0;
    this.sliced = 0;
    this.launched = 0;
    this.hazardsHit = 0;
    this.shake = 0;
    this.flash = 0;
    this.slowMo = 0;
    this.bannerAge = 0;
    this.queue.length = 0;
    this.nextWaveAt = 0.5;
    this.novaTimes = style.novas.map((at) => at + this.random() * 4);
    for (const b of this.bodies) b.alive = false;
    for (const h of this.halves) h.life = 0;
    for (const r of this.rings) r.life = 0;
    for (const p of this.popups) p.life = 0;
    this.particles.clear();
    this.events.length = 0;
    this.events.push({ type: 'count', n: COUNTDOWN_SECONDS });
  }

  /** Abandons the round. */
  stop(): void {
    this.phase = 'idle';
    for (const b of this.bodies) b.alive = false;
    this.queue.length = 0;
  }

  results(): Results {
    return {
      score: this.score,
      stars: starsFor(this.score, this.style.stars),
      sliced: this.sliced,
      launched: this.launched,
      bestCombo: this.bestCombo,
      accuracy: this.launched ? this.sliced / this.launched : 0,
    };
  }

  /** What a robot player should aim at and avoid. */
  targets(): BotTarget[] {
    const list = this.botTargets;
    list.length = 0;
    if (this.phase !== 'playing') return list;
    for (const b of this.bodies) {
      if (b.alive) list.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, good: b.kind !== HAZARD });
    }
    return list;
  }

  update(dtReal: number, hands: readonly Hand[], paused: boolean): void {
    this.events.length = 0;
    if (paused || this.phase === 'idle') return;
    this.bannerAge += dtReal;

    // A beat of slow motion sells the big moments.
    let dt = dtReal;
    if (this.slowMo > 0) {
      this.slowMo -= dtReal;
      dt *= 0.25;
    }

    if (this.phase === 'countdown') {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const after = Math.ceil(this.countdown);
      if (after < before && after > 0) this.events.push({ type: 'count', n: after });
      if (this.countdown <= 0) {
        this.phase = 'playing';
        this.bannerAge = 0;
        this.events.push({ type: 'go' });
      }
    } else if (this.phase === 'playing') {
      const before = Math.ceil(this.timeLeft);
      this.clock += dt;
      this.timeLeft = Math.max(0, ROUND_SECONDS - this.clock);
      const after = Math.ceil(this.timeLeft);
      if (after < before && after <= 5 && after > 0) this.events.push({ type: 'tick' });
      if (this.frenzy > 0) {
        this.frenzy -= dt;
        if (this.frenzy <= 0) {
          this.frenzy = 0;
          this.nextWaveAt = this.clock + 0.9;
          this.events.push({ type: 'frenzyEnd' });
        }
      }
      this.direct(dt);
      if (this.timeLeft <= 0) this.finish();
    } else if (this.phase === 'ending') {
      this.endTimer -= dt;
      if (this.endTimer <= 0) this.phase = 'done';
    }

    this.moveBodies(dt);
    if (this.phase === 'playing') {
      this.cut(hands);
      if (this.combo > 0) {
        this.comboTimer -= dt;
        if (this.comboTimer <= 0) this.closeCombo();
      }
    }
    this.fade(dt);
  }

  // ------------------------------------------------------------------ waves

  private direct(dt: number): void {
    const t = this.clock;
    while (this.queue.length && this.queue[0].at <= t) {
      const l = this.queue.shift() as Launch;
      this.launch(l.kind, l.fromX, l.apexX, l.apexY);
    }
    // Nothing new once there is no time left to reach it.
    if (this.timeLeft < 1.5) return;

    if (this.frenzy > 0) {
      this.frenzyNext -= dt;
      if (this.frenzyNext <= 0) {
        this.frenzyNext = FRENZY_INTERVAL;
        this.frenzySide = 1 - this.frenzySide;
        this.launch(
          GEM,
          this.frenzySide ? 230 : STAGE_W - 230,
          this.between(ZONE.left + 60, ZONE.right - 60),
          this.between(220, 470),
        );
      }
      return;
    }

    if (this.novaTimes.length && t >= this.novaTimes[0] && this.timeLeft > 11) {
      this.novaTimes.shift();
      this.launch(NOVA, FIELD.cx + this.between(-300, 300), FIELD.cx + this.between(-360, 360), 300);
    }
    if (t >= this.nextWaveAt) this.planWave();
  }

  private planWave(): void {
    const t = this.clock;
    const p = clamp(t / ROUND_SECONDS, 0, 1);
    const size = t < 5 ? 1 : clamp(Math.round(0.7 + p * 3.3 + this.random() * 1.6) + this.style.extra, 1, 5);
    const style = this.random();

    if (size >= 3 && style < 0.3) {
      // A row, launched one after another: begging for one long swipe.
      const dir = this.random() < 0.5 ? 1 : -1;
      const span = 150 * (size - 1);
      const startX = clamp(
        FIELD.cx - (dir * span) / 2 + this.between(-180, 180),
        dir > 0 ? ZONE.left : ZONE.left + span,
        dir > 0 ? ZONE.right - span : ZONE.right,
      );
      const apexY = this.between(260, 460);
      for (let i = 0; i < size; i++) {
        const apexX = clamp(startX + dir * i * 150, ZONE.left, ZONE.right);
        this.schedule(t + i * 0.13, GEM, apexX - dir * 130, apexX, apexY + this.between(-30, 30));
      }
    } else if (size >= 2 && style < 0.58) {
      // A fan from a single spot.
      const fromX = FIELD.cx + this.between(-380, 380);
      for (let i = 0; i < size; i++) {
        const apexX = clamp(fromX + (i - (size - 1) / 2) * 270 + this.between(-40, 40), ZONE.left, ZONE.right);
        this.schedule(t + i * 0.05, GEM, fromX, apexX, this.between(220, 460));
      }
    } else {
      // A loose toss.
      for (let i = 0; i < size; i++) {
        const apexX = this.between(ZONE.left, ZONE.right);
        const fromX = clamp(apexX + this.between(-280, 280), 160, STAGE_W - 160);
        this.schedule(t + i * this.between(0.08, 0.22), GEM, fromX, apexX, this.between(ZONE.top, ZONE.bottom));
      }
    }

    if (t > 9 && this.random() < (0.14 + 0.28 * p) * this.style.voids) {
      const apexX = this.between(ZONE.left + 100, ZONE.right - 100);
      this.schedule(t + this.between(0, 0.3), HAZARD, apexX + this.between(-200, 200), apexX, this.between(260, 520));
    }

    this.nextWaveAt = t + (2.25 - 0.8 * p + size * 0.1) * this.style.pace;
  }

  private between(lo: number, hi: number): number {
    return lo + this.random() * (hi - lo);
  }

  private schedule(at: number, kind: number, fromX: number, apexX: number, apexY: number): void {
    this.queue.push({ at, kind, fromX, apexX, apexY });
    this.queue.sort((a, b) => a.at - b.at);
  }

  /** Throws a body up from below the screen so that it peaks at the apex, or as near to it as the player can reach. */
  private launch(kind: number, fromX: number, wantedX: number, wantedY: number): void {
    const b = this.bodies.find((body) => !body.alive);
    if (!b) return;
    const { x: apexX, y: apexY } = withinReach(wantedX, wantedY);
    const p = clamp(this.clock / ROUND_SECONDS, 0, 1);
    const r = RADIUS[kind];
    const fromY = STAGE_H + r + 20;
    const gravity = 880 + 300 * p;
    const rise = Math.sqrt((2 * (fromY - apexY)) / gravity);
    b.alive = true;
    b.kind = kind;
    b.look = kind === GEM ? Math.floor(this.random() * GEM_COLORS) : 0;
    b.r = r;
    b.x = fromX;
    b.y = fromY;
    b.vx = (apexX - fromX) / rise;
    b.vy = -gravity * rise;
    b.gravity = gravity;
    b.rot = this.random() * Math.PI * 2;
    b.spin = (this.random() - 0.5) * (kind === HAZARD ? 3 : 5);
    if (kind !== HAZARD) this.launched++;
    this.events.push({ type: 'launch' });
  }

  private moveBodies(dt: number): void {
    for (const b of this.bodies) {
      if (!b.alive) continue;
      b.vy += b.gravity * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.rot += b.spin * dt;
      if (b.vy > 0 && b.y > STAGE_H + b.r + 60) b.alive = false;
    }
    for (const h of this.halves) {
      if (h.life <= 0) continue;
      h.life -= dt;
      h.vy += 1500 * dt;
      h.x += h.vx * dt;
      h.y += h.vy * dt;
      h.rot += h.spin * dt;
      if (h.y > STAGE_H + 200) h.life = 0;
    }
  }

  // ----------------------------------------------------------------- slicing

  private cut(hands: readonly Hand[]): void {
    for (const hand of hands) {
      if (!hand.active || hand.speed < SLICE_SPEED) continue;
      for (const b of this.bodies) {
        if (!b.alive) continue;
        if (distanceToSegment(b.x, b.y, hand.px, hand.py, hand.x, hand.y) > b.r + BLADE_REACH) continue;
        this.hit(b, hand);
      }
    }
  }

  private hit(b: Body, hand: Hand): void {
    b.alive = false;
    const speed = hand.speed || 1;
    const dirX = hand.vx / speed;
    const dirY = hand.vy / speed;

    if (b.kind === HAZARD) {
      this.hazardsHit++;
      this.score = Math.max(0, this.score - HAZARD_PENALTY);
      this.combo = 0;
      this.comboTimer = 0;
      this.shake = 1;
      this.flash = 1;
      this.flashColor = COLOR_HAZARD;
      this.slowMo = 0.1;
      this.particles.burst(SPARK, COLOR_HAZARD, b.x, b.y, 26, 900, 90, 0.7);
      this.particles.burst(SHARD, COLOR_HAZARD, b.x, b.y, 10, 700, 40, 0.9);
      this.ring(b.x, b.y, b.r, b.r * 4.5, 0.45, COLOR_HAZARD);
      this.popup(b.x, b.y - 30, `-${HAZARD_PENALTY}`, 84, COLOR_HAZARD, 1.0);
      this.events.push({ type: 'hazard' });
      return;
    }

    const color = b.kind === NOVA ? COLOR_NOVA : b.look;
    this.sliced++;
    this.combo++;
    this.comboTimer = COMBO_GAP_SECONDS;
    this.comboX = b.x;
    this.comboY = b.y;
    if (this.combo > this.bestCombo) this.bestCombo = this.combo;

    // Two halves fly apart, either side of the cut.
    const angle = Math.atan2(dirY, dirX);
    for (let side = 0; side < 2; side++) {
      const h = this.halves.find((half) => half.life <= 0);
      if (!h) break;
      const away = side === 0 ? 1 : -1;
      h.life = 1.6;
      h.kind = b.kind;
      h.look = b.look;
      h.side = side;
      h.x = b.x;
      h.y = b.y;
      // "Up" in the artwork, turned to match the cut.
      const nx = Math.sin(angle) * away;
      const ny = -Math.cos(angle) * away;
      h.vx = b.vx * 0.5 + nx * 260 + dirX * 240;
      h.vy = b.vy * 0.5 + ny * 260 + dirY * 240 - 120;
      h.rot = angle;
      h.spin = away * (2 + this.random() * 4);
    }
    this.particles.burst(SPARK, color, b.x, b.y, 12, 620, 70, 0.55, dirX * 260, dirY * 260);
    this.particles.burst(SHARD, color, b.x, b.y, 6, 560, 34, 0.8, dirX * 200, dirY * 200);
    this.ring(b.x, b.y, b.r * 0.6, b.r * 2.4, 0.3, color);

    if (b.kind === NOVA) {
      this.score += NOVA_POINTS;
      this.frenzy = FRENZY_SECONDS;
      this.frenzyNext = 0.35;
      this.queue.length = 0;
      this.flash = 1;
      this.flashColor = COLOR_NOVA;
      this.slowMo = 0.18;
      this.bannerAge = 0;
      this.particles.burst(SPARK, COLOR_NOVA, b.x, b.y, 40, 1300, 110, 0.9);
      this.particles.burst(SPARK, COLOR_WHITE, b.x, b.y, 16, 800, 70, 0.7);
      this.ring(b.x, b.y, b.r, 900, 0.7, COLOR_NOVA);
      this.popup(b.x, b.y - 30, `+${NOVA_POINTS}`, 96, COLOR_NOVA, 1.1);
      this.events.push({ type: 'nova' });
      return;
    }

    const points = GEM_POINTS * (this.frenzy > 0 ? 2 : 1);
    this.score += points;
    this.popup(b.x, b.y - 30, `+${points}`, 60, this.frenzy > 0 ? COLOR_NOVA : COLOR_WHITE, 0.7);
    this.events.push({ type: 'slice', combo: this.combo });
  }

  /** A run of quick slices has ended: pay out the bonus. */
  private closeCombo(): void {
    const count = this.combo;
    this.combo = 0;
    this.comboTimer = 0;
    if (count < COMBO_MIN) return;
    const bonus = count * 5 * (this.frenzy > 0 ? 2 : 1);
    this.score += bonus;
    this.popup(
      clamp(this.comboX, 260, STAGE_W - 260),
      clamp(this.comboY - 110, 150, STAGE_H - 200),
      `COMBO x${count}  +${bonus}`,
      76,
      3,
      1.3,
    );
    this.ring(this.comboX, this.comboY, 60, 330, 0.5, 3);
    this.events.push({ type: 'combo', count });
  }

  private finish(): void {
    this.closeCombo();
    this.phase = 'ending';
    this.endTimer = END_SECONDS;
    this.frenzy = 0;
    this.bannerAge = 0;
    this.queue.length = 0;
    for (const b of this.bodies) {
      if (!b.alive) continue;
      b.alive = false;
      this.particles.burst(SPARK, b.kind === HAZARD ? COLOR_HAZARD : b.kind === NOVA ? COLOR_NOVA : b.look, b.x, b.y, 10, 420, 60, 0.6);
    }
    this.events.push({ type: 'timeUp' });
  }

  // ----------------------------------------------------------------- effects

  private ring(x: number, y: number, from: number, to: number, seconds: number, color: number): void {
    const r = this.rings.find((ring) => ring.life <= 0);
    if (!r) return;
    r.life = r.span = seconds;
    r.x = x;
    r.y = y;
    r.from = from;
    r.to = to;
    r.color = color;
  }

  private popup(x: number, y: number, text: string, size: number, color: number, seconds: number): void {
    let p = this.popups.find((popup) => popup.life <= 0);
    if (!p) {
      // All busy: reuse whichever is closest to finishing.
      p = this.popups[0];
      for (const other of this.popups) if (other.life < p.life) p = other;
    }
    p.life = p.span = seconds;
    p.x = x;
    p.y = y;
    p.text = text;
    p.size = size;
    p.color = color;
  }

  private fade(dt: number): void {
    this.particles.update(dt);
    for (const r of this.rings) if (r.life > 0) r.life -= dt;
    for (const p of this.popups) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.y -= 70 * dt;
    }
    this.shake = Math.max(0, this.shake - dt * 2.6);
    this.flash = Math.max(0, this.flash - dt * 3.2);
  }
}
