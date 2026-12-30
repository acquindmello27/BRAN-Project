// Works out which way up people are in the camera picture.
//
// A phone lying on its side with rotation lock on delivers a sideways picture.
// Rather than ask the player to fix their phone settings, we notice that
// everyone is standing "sideways" and turn the landmarks upright before they
// are sent to the TV.
import { LM } from '../shared/landmarks';

/**
 * How a standing person appears in the raw picture:
 * 0 = upright, 1 = head toward the right edge, 2 = upside down, 3 = head toward the left edge.
 */
export type Turn = 0 | 1 | 2 | 3;

const MIN_VISIBILITY = 0.5;
const SECTOR_HALF_WIDTH_DEG = 35;
const TIME_CONSTANT_MS = 500;
const SWITCH_SCORE = 0.8;

/** Which way one raw pose points, or -1 when it is too ambiguous to say. */
export function bodyTurn(data: ArrayLike<number>, offset: number, aspect: number): Turn | -1 {
  const x = (i: number) => data[offset + i * 3];
  const y = (i: number) => data[offset + i * 3 + 1];
  const seen = (i: number) => data[offset + i * 3 + 2] >= MIN_VISIBILITY;

  if (!seen(LM.LEFT_SHOULDER) || !seen(LM.RIGHT_SHOULDER)) return -1;
  const sx = (x(LM.LEFT_SHOULDER) + x(LM.RIGHT_SHOULDER)) / 2;
  const sy = (y(LM.LEFT_SHOULDER) + y(LM.RIGHT_SHOULDER)) / 2;

  let ux: number;
  let uy: number;
  if (seen(LM.LEFT_HIP) && seen(LM.RIGHT_HIP)) {
    ux = sx - (x(LM.LEFT_HIP) + x(LM.RIGHT_HIP)) / 2;
    uy = sy - (y(LM.LEFT_HIP) + y(LM.RIGHT_HIP)) / 2;
  } else if (seen(LM.NOSE)) {
    ux = x(LM.NOSE) - sx;
    uy = y(LM.NOSE) - sy;
  } else {
    return -1;
  }
  ux *= aspect;
  if (Math.hypot(ux, uy) < 0.02) return -1;

  // 0° = head toward the top of the picture, +90° = toward the right edge.
  const deg = (Math.atan2(ux, -uy) * 180) / Math.PI;
  if (Math.abs(deg) <= SECTOR_HALF_WIDTH_DEG) return 0;
  if (Math.abs(deg - 90) <= SECTOR_HALF_WIDTH_DEG) return 1;
  if (Math.abs(deg) >= 180 - SECTOR_HALF_WIDTH_DEG) return 2;
  if (Math.abs(deg + 90) <= SECTOR_HALF_WIDTH_DEG) return 3;
  return -1;
}

/** Follows the picture's orientation over time, ignoring momentary leans and tumbles. */
export class UprightEstimator {
  turn: Turn = 0;
  private readonly scores = [1, 0, 0, 0];

  update(data: ArrayLike<number>, offset: number, aspect: number, dtMs: number): Turn {
    const vote = bodyTurn(data, offset, aspect);
    if (vote < 0) return this.turn;
    const k = 1 - Math.exp(-Math.max(1, Math.min(dtMs, 250)) / TIME_CONSTANT_MS);
    for (let i = 0; i < 4; i++) this.scores[i] += ((i === vote ? 1 : 0) - this.scores[i]) * k;
    if (vote !== this.turn && this.scores[vote] > SWITCH_SCORE) this.turn = vote as Turn;
    return this.turn;
  }
}

/** Rotates `count` landmarks in place so that people stand upright. */
export function applyTurn(data: Float32Array, offset: number, count: number, turn: Turn): void {
  if (turn === 0) return;
  for (let i = 0; i < count; i++) {
    const at = offset + i * 3;
    const x = data[at];
    const y = data[at + 1];
    if (turn === 1) {
      data[at] = y;
      data[at + 1] = 1 - x;
    } else if (turn === 2) {
      data[at] = 1 - x;
      data[at + 1] = 1 - y;
    } else {
      data[at] = 1 - y;
      data[at + 1] = x;
    }
  }
}

export function turnedAspect(aspect: number, turn: Turn): number {
  return turn === 1 || turn === 3 ? 1 / aspect : aspect;
}
