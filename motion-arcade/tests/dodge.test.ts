import { describe, expect, it } from 'vitest';
import { CENTRE, CometDodge, DUCK_DEPTH, LANE_STEP, LEFT, RIGHT, ROUND_SECONDS, STAR_SCORES, laneOf, type Body } from '../src/tv/games/comet-dodge/game';

const DT = 1 / 60;
const STILL: Body = { present: true, x: 0, y: 0 };

function play(seed: number, player: (game: CometDodge) => Body) {
  const game = new CometDodge(seed);
  game.begin();
  const seen: { kind: string; lane: number; at: number }[] = [];
  const known = new Set<object>();
  for (let i = 0; i < 60 * 90 && game.phase !== 'done'; i++) {
    game.update(DT, player(game), false);
    for (const t of game.things) {
      if (t.alive && !known.has(t)) {
        known.add(t);
        seen.push({ kind: t.kind, lane: t.lane, at: game.clock + t.eta });
      } else if (!t.alive) known.delete(t);
    }
  }
  return { game, seen };
}

/** Moves the way a person can: about one lane in a third of a second. */
function human() {
  const me = { present: true, x: 0, y: 0 };
  return (game: CometDodge): Body => {
    const want = game.wanted();
    const step = (LANE_STEP / 0.35) * DT;
    me.x += Math.max(-step, Math.min(step, want.x - me.x));
    me.y += Math.max(-3 * DT, Math.min(3 * DT, want.y - me.y));
    return me;
  };
}

describe('Comet Dodge', () => {
  it('sorts the player into lanes', () => {
    expect(laneOf(0)).toBe(CENTRE);
    expect(laneOf(-LANE_STEP)).toBe(LEFT);
    expect(laneOf(LANE_STEP)).toBe(RIGHT);
  });

  it('a player who moves like a person can clear everything, for three stars', () => {
    for (const seed of [1, 7, 42, 2026]) {
      const { game } = play(seed, human());
      const r = game.results();
      expect(r.walls).toBeGreaterThan(20);
      expect(r.accuracy).toBe(1);
      expect(r.stars).toBe(3);
    }
  });

  it('standing still earns little and no stars', () => {
    for (const seed of [1, 7, 42]) {
      const { game } = play(seed, () => STILL);
      expect(game.results().stars).toBe(0);
      expect(game.results().accuracy).toBeLessThan(0.5);
    }
  });

  it('never asks for a jump, and leaves time to get to each gap', () => {
    for (const seed of [3, 9, 77]) {
      const { seen } = play(seed, () => STILL);
      expect(seen.every((s) => ['gap', 'beam', 'star'].includes(s.kind))).toBe(true);
      expect(seen.some((s) => s.kind === 'beam')).toBe(true);
      let lane = CENTRE;
      let at = -9;
      for (const s of seen) {
        if (s.kind === 'beam') {
          at = s.at;
          continue;
        }
        // At least 0.6 seconds for each lane to cross.
        expect(s.at - at).toBeGreaterThan(0.6 * Math.abs(s.lane - lane));
        lane = s.lane;
        at = s.at;
      }
      expect(seen[seen.length - 1].at).toBeLessThanOrEqual(ROUND_SECONDS);
    }
  });

  it('a beam needs a squat of the published depth, and a hit ends the streak', () => {
    const game = new CometDodge(5);
    game.begin();
    let beamsHit = 0;
    for (let i = 0; i < 60 * 70 && game.phase !== 'done'; i++) {
      const want = game.wanted();
      // Follows the lanes but only half squats.
      const walls = game.walls;
      const passed = game.passed;
      const next = game.things.filter((t) => t.alive && t.eta > 0).sort((a, b) => a.eta - b.eta)[0];
      game.update(DT, { present: true, x: want.x, y: want.y > 0 ? DUCK_DEPTH * 0.5 : 0 }, false);
      if (game.walls > walls && game.passed === passed) {
        beamsHit++;
        expect(next.kind).toBe('beam');
        expect(game.streak).toBe(0);
      }
    }
    expect(beamsHit).toBeGreaterThan(0);
    expect(STAR_SCORES[0]).toBeLessThan(STAR_SCORES[2]);
  });
});
