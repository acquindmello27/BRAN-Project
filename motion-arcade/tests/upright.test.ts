import { describe, expect, it } from 'vitest';
import { UprightEstimator, applyTurn, bodyTurn, turnedAspect, type Turn } from '../src/cam/upright';
import { NUM_LANDMARKS } from '../src/shared/landmarks';
import { figureFrame } from './helpers';

const ASPECT = 4 / 3;

/** What the camera delivers when a standing person appears turned by `turn` quarter-turns. */
function sidewaysPicture(turn: Turn, t = 1): Float32Array {
  const upright = figureFrame(t, 1).data.slice(0, NUM_LANDMARKS * 3);
  // Undo what applyTurn does: turning three more times brings a picture back around.
  const raw = upright.slice();
  applyTurn(raw, 0, NUM_LANDMARKS, ((4 - turn) % 4) as Turn);
  return raw;
}

describe('working out which way is up', () => {
  it('recognises all four orientations', () => {
    expect(bodyTurn(sidewaysPicture(0), 0, ASPECT)).toBe(0);
    // A sideways picture is taller than wide, as seen by the upright person.
    expect(bodyTurn(sidewaysPicture(1), 0, 1 / ASPECT)).toBe(1);
    expect(bodyTurn(sidewaysPicture(2), 0, ASPECT)).toBe(2);
    expect(bodyTurn(sidewaysPicture(3), 0, 1 / ASPECT)).toBe(3);
  });

  it('turns sideways people upright again', () => {
    const upright = figureFrame(1, 1).data.slice(0, NUM_LANDMARKS * 3);
    for (const turn of [1, 2, 3] as Turn[]) {
      const raw = sidewaysPicture(turn);
      applyTurn(raw, 0, NUM_LANDMARKS, turn);
      for (let i = 0; i < raw.length; i++) expect(raw[i]).toBeCloseTo(upright[i], 5);
    }
  });

  it('keeps left and right the right way round', () => {
    // A rotation, never a mirror image: the left shoulder stays on the picture's right.
    for (const turn of [1, 2, 3] as Turn[]) {
      const raw = sidewaysPicture(turn);
      applyTurn(raw, 0, NUM_LANDMARKS, turn);
      expect(raw[11 * 3]).toBeGreaterThan(raw[12 * 3]);
    }
  });

  it('swaps the picture shape for quarter turns', () => {
    expect(turnedAspect(ASPECT, 0)).toBe(ASPECT);
    expect(turnedAspect(ASPECT, 2)).toBe(ASPECT);
    expect(turnedAspect(ASPECT, 1)).toBeCloseTo(3 / 4);
    expect(turnedAspect(ASPECT, 3)).toBeCloseTo(3 / 4);
  });

  it('settles on a sideways phone within a couple of seconds, and not before', () => {
    const estimator = new UprightEstimator();
    const raw = sidewaysPicture(3);
    let frames = 0;
    while (estimator.update(raw, 0, 1 / ASPECT, 33) !== 3 && frames < 300) frames++;
    expect(frames).toBeGreaterThan(10); // a brief tumble must not flip the picture
    expect(frames).toBeLessThan(60);
  });

  it('ignores a player who leans or bends for a moment', () => {
    const estimator = new UprightEstimator();
    const upright = sidewaysPicture(0);
    const sideways = sidewaysPicture(1);
    for (let i = 0; i < 60; i++) estimator.update(upright, 0, ASPECT, 33);
    for (let i = 0; i < 8; i++) estimator.update(sideways, 0, ASPECT, 33);
    expect(estimator.turn).toBe(0);
  });

  it('says nothing when it cannot see the body', () => {
    const hidden = sidewaysPicture(0);
    for (let i = 0; i < NUM_LANDMARKS; i++) hidden[i * 3 + 2] = 0.1;
    expect(bodyTurn(hidden, 0, ASPECT)).toBe(-1);
    const estimator = new UprightEstimator();
    expect(estimator.update(hidden, 0, ASPECT, 33)).toBe(0);
  });
});
