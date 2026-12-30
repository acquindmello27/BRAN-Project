import { describe, expect, it } from 'vitest';
import {
  COUNTDOWN_SECONDS,
  FIELD,
  GEM,
  HAZARD,
  NOVA,
  NovaSlice,
  REACH,
  ROUND_SECONDS,
  STAR_SCORES,
  STYLES,
  makeRandom,
  starsFor,
} from '../src/tv/games/nova-slice/game';
import { BotInput, STAGE_H, STAGE_W, blankHand, distanceToSegment, type Hand } from '../src/tv/input';

const DT = 1 / 60;
const NO_HANDS: Hand[] = [blankHand(), blankHand()];

function playWithBot(seed: number) {
  const game = new NovaSlice(seed);
  const bot = new BotInput(FIELD, () => game.targets());
  game.begin();
  let steps = 0;
  while (game.phase !== 'done' && steps < 60 * 120) {
    bot.update(0, DT);
    game.update(DT, bot.hands, false);
    steps++;
  }
  return { game, seconds: steps * DT };
}

/** A hand that sweeps straight through a point this frame. */
function swipeThrough(x: number, y: number): Hand {
  return { active: true, x: x + 60, y, px: x - 60, py: y, vx: 7200, vy: 0, speed: 7200 };
}

/** Runs the game with no player until something of the wanted kind is in the air. */
function waitFor(game: NovaSlice, kind: number, maxSeconds = ROUND_SECONDS) {
  for (let i = 0; i < maxSeconds * 60; i++) {
    game.update(DT, NO_HANDS, false);
    const body = game.bodies.find((b) => b.alive && b.kind === kind && b.y < STAGE_H - 200);
    if (body) return body;
  }
  return null;
}

describe('geometry', () => {
  it('measures the distance from a point to a swipe', () => {
    expect(distanceToSegment(5, 5, 0, 0, 10, 0)).toBeCloseTo(5);
    expect(distanceToSegment(-3, 4, 0, 0, 10, 0)).toBeCloseTo(5);
    expect(distanceToSegment(13, 4, 0, 0, 10, 0)).toBeCloseTo(5);
    expect(distanceToSegment(3, 4, 0, 0, 0, 0)).toBeCloseTo(5);
  });
});

describe('scoring', () => {
  it('awards stars at the published scores', () => {
    expect(starsFor(0)).toBe(0);
    expect(starsFor(STAR_SCORES[0] - 1)).toBe(0);
    expect(starsFor(STAR_SCORES[0])).toBe(1);
    expect(starsFor(STAR_SCORES[1])).toBe(2);
    expect(starsFor(STAR_SCORES[2] + 5000)).toBe(3);
  });

  it('gives points for slicing a gem', () => {
    const game = new NovaSlice(3);
    game.begin();
    const gem = waitFor(game, GEM);
    expect(gem).not.toBeNull();
    game.update(DT, [swipeThrough(gem!.x, gem!.y), blankHand()], false);
    expect(game.score).toBe(10);
    expect(game.sliced).toBe(1);
    expect(gem!.alive).toBe(false);
    expect(game.events.some((e) => e.type === 'slice')).toBe(true);
  });

  it('does not cut with a hand that is barely moving', () => {
    const game = new NovaSlice(3);
    game.begin();
    const gem = waitFor(game, GEM);
    const resting: Hand = { active: true, x: gem!.x, y: gem!.y, px: gem!.x, py: gem!.y, vx: 40, vy: 0, speed: 40 };
    game.update(DT, [resting, blankHand()], false);
    expect(game.score).toBe(0);
    expect(gem!.alive).toBe(true);
  });

  it('ignores a swipe that misses', () => {
    const game = new NovaSlice(3);
    game.begin();
    const gem = waitFor(game, GEM);
    game.update(DT, [swipeThrough(gem!.x, gem!.y - 260), blankHand()], false);
    expect(game.score).toBe(0);
  });

  it('takes points away for touching a void, but never below zero', () => {
    const game = new NovaSlice(5);
    game.begin();
    const hazard = waitFor(game, HAZARD);
    expect(hazard).not.toBeNull();
    game.score = 100;
    game.update(DT, [swipeThrough(hazard!.x, hazard!.y), blankHand()], false);
    expect(game.score).toBe(70);
    expect(game.hazardsHit).toBe(1);
    expect(game.events.some((e) => e.type === 'hazard')).toBe(true);

    const second = waitFor(game, HAZARD);
    expect(second).not.toBeNull();
    game.score = 10;
    game.update(DT, [swipeThrough(second!.x, second!.y), blankHand()], false);
    expect(game.score).toBe(0);
  });

  it('pays a bonus for several gems in one swipe', () => {
    const game = new NovaSlice(11);
    game.begin();
    // Wait for a moment with at least three gems in the air.
    let found = false;
    for (let i = 0; i < ROUND_SECONDS * 60 && !found; i++) {
      game.update(DT, NO_HANDS, false);
      found = game.bodies.filter((b) => b.alive && b.kind === GEM).length >= 3 && game.frenzy === 0;
    }
    expect(found).toBe(true);
    const gems = game.bodies.filter((b) => b.alive && b.kind === GEM).slice(0, 3);
    for (const gem of gems) game.update(DT, [swipeThrough(gem.x, gem.y), blankHand()], false);
    expect(game.score).toBe(30);
    for (let i = 0; i < 40; i++) game.update(DT, NO_HANDS, false);
    expect(game.score).toBe(30 + 15);
    expect(game.bestCombo).toBe(3);
  });

  it('turns the golden nova into a burst of double points', () => {
    const game = new NovaSlice(8);
    game.begin();
    const nova = waitFor(game, NOVA);
    expect(nova).not.toBeNull();
    const before = game.score;
    game.update(DT, [swipeThrough(nova!.x, nova!.y), blankHand()], false);
    expect(game.score).toBe(before + 50);
    expect(game.frenzy).toBeGreaterThan(5);
    const gem = waitFor(game, GEM, 3);
    expect(gem).not.toBeNull();
    const mid = game.score;
    const slicedBefore = game.sliced;
    game.update(DT, [swipeThrough(gem!.x, gem!.y), blankHand()], false);
    // Gems come thick and fast now, so one swipe may catch more than one.
    const caught = game.sliced - slicedBefore;
    expect(caught).toBeGreaterThanOrEqual(1);
    expect(game.score).toBe(mid + 20 * caught);
    // The burst ends by itself.
    for (let i = 0; i < 8 * 60; i++) game.update(DT, NO_HANDS, false);
    expect(game.frenzy).toBe(0);
  });
});

describe('a round', () => {
  it('counts down, lasts a minute, then finishes', () => {
    const game = new NovaSlice(1);
    game.begin();
    expect(game.phase).toBe('countdown');
    let seconds = 0;
    let counts = 1; // begin() announces "3"
    let ticks = 0;
    while (game.phase !== 'done' && seconds < 100) {
      game.update(DT, NO_HANDS, false);
      seconds += DT;
      for (const e of game.events) {
        if (e.type === 'count') counts++;
        if (e.type === 'tick') ticks++;
      }
      if (game.phase === 'countdown') expect(game.launched).toBe(0);
    }
    expect(counts).toBe(3);
    expect(ticks).toBe(5);
    expect(seconds).toBeGreaterThan(COUNTDOWN_SECONDS + ROUND_SECONDS);
    expect(seconds).toBeLessThan(COUNTDOWN_SECONDS + ROUND_SECONDS + 3);
    expect(game.score).toBe(0);
    expect(game.results().accuracy).toBe(0);
    expect(game.launched).toBeGreaterThan(60);
    expect(game.bodies.every((b) => !b.alive)).toBe(true);
  });

  it('stands still while paused', () => {
    const game = new NovaSlice(1);
    game.begin();
    for (let i = 0; i < 6 * 60; i++) game.update(DT, NO_HANDS, false);
    const timeLeft = game.timeLeft;
    const snapshot = game.bodies.map((b) => b.y);
    for (let i = 0; i < 5 * 60; i++) game.update(DT, NO_HANDS, true);
    expect(game.timeLeft).toBe(timeLeft);
    expect(game.bodies.map((b) => b.y)).toEqual(snapshot);
  });

  it('is the same every time for the same seed, and different for another', () => {
    const a = playWithBot(42).game.results();
    const b = playWithBot(42).game.results();
    const c = playWithBot(43).game.results();
    expect(a).toEqual(b);
    expect(a.launched === c.launched && a.score === c.score).toBe(false);
  });

  it('throws everything where the player can reach it', () => {
    let checked = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const game = new NovaSlice(seed);
      game.begin();
      const peak = new Map<object, { x: number; y: number }>();
      while (game.phase !== 'done') {
        game.update(DT, NO_HANDS, false);
        for (const b of game.bodies) {
          if (!b.alive) {
            peak.delete(b);
            continue;
          }
          const best = peak.get(b);
          if (!best || b.y < best.y) peak.set(b, { x: b.x, y: b.y });
          if (b.vy > 0 && best && b.y > best.y + 40) {
            // Past its peak: check where that was.
            expect(best.y).toBeGreaterThan(150);
            expect(best.y).toBeLessThan(560);
            expect(best.x).toBeGreaterThan(0);
            expect(best.x).toBeLessThan(STAGE_W);
            // Within a comfortable arm's length of the nearer shoulder...
            const shoulderX = FIELD.cx + (best.x < FIELD.cx ? -0.5 : 0.5) * FIELD.unit;
            expect(Math.hypot(best.x - shoulderX, best.y - FIELD.shoulderY)).toBeLessThan(REACH + 15);
            // ...and not in front of the player's face.
            if (best.y > FIELD.shoulderY - 1.3 * FIELD.unit) {
              expect(Math.abs(best.x - FIELD.cx)).toBeGreaterThan(0.55 * FIELD.unit);
            }
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it('can be beaten: a good player earns three stars', () => {
    for (const seed of [7, 21, 99]) {
      const { game } = playWithBot(seed);
      const r = game.results();
      expect(r.score).toBeGreaterThanOrEqual(STAR_SCORES[2]);
      expect(r.stars).toBe(3);
      expect(r.accuracy).toBeGreaterThan(0.6);
      expect(r.accuracy).toBeLessThanOrEqual(1);
      expect(r.bestCombo).toBeGreaterThanOrEqual(3);
    }
  });

  it('can be played again', () => {
    const game = new NovaSlice(9);
    const bot = new BotInput(FIELD, () => game.targets());
    for (let round = 0; round < 2; round++) {
      game.begin();
      expect(game.score).toBe(0);
      expect(game.timeLeft).toBe(ROUND_SECONDS);
      while (game.phase !== 'done') {
        bot.update(0, DT);
        game.update(DT, bot.hands, false);
      }
      expect(game.score).toBeGreaterThan(300);
    }
  });
});

describe('random numbers', () => {
  it('repeat for the same seed and stay between 0 and 1', () => {
    const a = makeRandom(123);
    const b = makeRandom(123);
    for (let i = 0; i < 1000; i++) {
      const v = a();
      expect(v).toBe(b());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('ways to play', () => {
  function watchRound(styleId: string, seed: number) {
    const style = STYLES.find((s) => s.id === styleId)!;
    const game = new NovaSlice(seed);
    game.begin(style);
    let voids = 0;
    const seen = new Set<object>();
    for (let i = 0; i < 60 * 80 && game.phase !== 'done'; i++) {
      game.update(DT, NO_HANDS, false);
      for (const b of game.bodies) {
        if (b.alive && b.kind === HAZARD && !seen.has(b) && b.y > STAGE_H) {
          seen.add(b);
          voids++;
        } else if (!b.alive) seen.delete(b);
      }
    }
    return { launched: game.launched, voids, game };
  }

  it('Chill never throws a void, and Turbo throws far more gems than Classic', () => {
    for (const seed of [3, 11, 42]) {
      const chill = watchRound('chill', seed);
      const classic = watchRound('classic', seed);
      const turbo = watchRound('turbo', seed);
      expect(chill.voids).toBe(0);
      expect(classic.voids).toBeGreaterThan(0);
      expect(chill.launched).toBeGreaterThan(30);
      expect(chill.launched).toBeLessThan(classic.launched);
      expect(turbo.launched).toBeGreaterThan(classic.launched * 1.4);
    }
  });

  it('each one can be beaten for three stars, and asks more as it gets harder', () => {
    for (const style of STYLES) {
      const game = new NovaSlice(5);
      const bot = new BotInput(FIELD, () => game.targets());
      game.begin(style);
      for (let i = 0; i < 60 * 120 && game.phase !== 'done'; i++) {
        bot.update(0, DT);
        game.update(DT, bot.hands, false);
      }
      expect(game.results().stars).toBe(3);
    }
    expect(STYLES[0].stars[2]).toBeLessThan(STYLES[1].stars[2]);
    expect(STYLES[1].stars[2]).toBeLessThan(STYLES[2].stars[2]);
  });
});
