import { syntheticPose, SYNTHETIC_ASPECT } from '../src/cam/synthetic';
import { NUM_LANDMARKS } from '../src/shared/landmarks';
import { createPoseFrame, type PoseFrame } from '../src/shared/protocol';

export interface FigureOptions {
  /** Size of the figure relative to the standard one (which is framed well). */
  scale?: number;
  /** Shift across the picture, as a fraction of its width (positive = toward the picture's right edge). */
  shiftX?: number;
  shiftY?: number;
}

/** A pose frame holding the pretend player at time `t` seconds. */
export function figureFrame(t: number, seq: number, options: FigureOptions = {}, out: PoseFrame = createPoseFrame()): PoseFrame {
  const { scale = 1, shiftX = 0, shiftY = 0 } = options;
  syntheticPose(t, out.data, 0);
  for (let i = 0; i < NUM_LANDMARKS; i++) {
    out.data[i * 3] = 0.5 + (out.data[i * 3] - 0.5) * scale + shiftX;
    out.data[i * 3 + 1] = 0.5 + (out.data[i * 3 + 1] - 0.5) * scale + shiftY;
  }
  out.seq = seq & 0xffff;
  out.time = t * 1000;
  out.aspect = SYNTHETIC_ASPECT;
  out.inferMs = 12;
  out.flags = 0;
  out.numPoses = 1;
  return out;
}

/** Times within the pretend player's routine. */
export const ARMS_DOWN_AT = 1; // seconds: standing with arms down
export const HANDS_UP_FROM = 2;
export const HANDS_UP_UNTIL = 4.6;
