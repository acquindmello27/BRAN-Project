// A pretend player: a stick figure that raises both hands, then swings its arms
// around. Used to test the phone → TV pipeline without a camera or a person
// (open the phone page with ?fake=1).
import { LM, NUM_LANDMARKS } from '../shared/landmarks';

export const SYNTHETIC_ASPECT = 4 / 3;
const CYCLE_SECONDS = 76;

const DEG = Math.PI / 180;

/** Fills `out` with one pose (33 × x, y, visibility) for time `t` seconds. */
export function syntheticPose(t: number, out: Float32Array, offset = 0): void {
  const aspect = SYNTHETIC_ASPECT;
  const w = 0.115; // shoulder width, as a fraction of the picture height
  const cx = 0.5 + 0.012 * Math.sin(t * 0.7);
  const sy = 0.4 + 0.006 * Math.sin(t * 1.9);

  const set = (i: number, dx: number, dy: number) => {
    out[offset + i * 3] = cx + (dx * w) / aspect;
    out[offset + i * 3 + 1] = sy + dy * w;
    out[offset + i * 3 + 2] = 0.98;
  };

  for (let i = 0; i < NUM_LANDMARKS; i++) set(i, 0, 0);

  // Head.
  set(LM.NOSE, 0, -0.62);
  set(LM.LEFT_EYE, 0.1, -0.7);
  set(LM.RIGHT_EYE, -0.1, -0.7);
  set(LM.LEFT_EAR, 0.22, -0.66);
  set(LM.RIGHT_EAR, -0.22, -0.66);
  set(LM.MOUTH_LEFT, 0.07, -0.5);
  set(LM.MOUTH_RIGHT, -0.07, -0.5);

  // Torso and legs. The camera sees an un-mirrored picture, so the figure's
  // left side is on the right of the picture.
  set(LM.LEFT_SHOULDER, 0.5, 0);
  set(LM.RIGHT_SHOULDER, -0.5, 0);
  set(LM.LEFT_HIP, 0.3, 1.45);
  set(LM.RIGHT_HIP, -0.3, 1.45);
  set(LM.LEFT_KNEE, 0.32, 2.75);
  set(LM.RIGHT_KNEE, -0.32, 2.75);
  set(LM.LEFT_ANKLE, 0.33, 4.0);
  set(LM.RIGHT_ANKLE, -0.33, 4.0);
  set(LM.LEFT_HEEL, 0.33, 4.1);
  set(LM.RIGHT_HEEL, -0.33, 4.1);
  set(LM.LEFT_FOOT, 0.45, 4.15);
  set(LM.RIGHT_FOOT, -0.45, 4.15);

  // Arms: an angle of 0° hangs straight down, 180° points straight up.
  const phase = t % CYCLE_SECONDS;
  let left: number;
  let right: number;
  if (phase < 2) {
    left = right = 12;
  } else if (phase < 4.6) {
    left = right = 172;
  } else if (phase < 71) {
    left = 100 + 68 * Math.sin(2 * Math.PI * 0.8 * t);
    right = 100 + 68 * Math.sin(2 * Math.PI * 1.1 * t + 1.3);
  } else {
    left = right = 12;
  }
  arm(set, 1, left, LM.LEFT_ELBOW, LM.LEFT_WRIST, LM.LEFT_PINKY, LM.LEFT_INDEX, LM.LEFT_THUMB);
  arm(set, -1, right, LM.RIGHT_ELBOW, LM.RIGHT_WRIST, LM.RIGHT_PINKY, LM.RIGHT_INDEX, LM.RIGHT_THUMB);
}

function arm(
  set: (i: number, dx: number, dy: number) => void,
  side: 1 | -1,
  angleDeg: number,
  elbow: number,
  wrist: number,
  pinky: number,
  index: number,
  thumb: number,
): void {
  const upper = (angleDeg - 8) * DEG;
  const lower = (angleDeg + 8) * DEG;
  const sx = side * 0.5;
  const ex = sx + side * Math.sin(upper) * 0.9;
  const ey = Math.cos(upper) * 0.9;
  const dirX = side * Math.sin(lower);
  const dirY = Math.cos(lower);
  const wx = ex + dirX * 0.85;
  const wy = ey + dirY * 0.85;
  set(elbow, ex, ey);
  set(wrist, wx, wy);
  set(pinky, wx + dirX * 0.24 - dirY * 0.06, wy + dirY * 0.24 + dirX * 0.06);
  set(index, wx + dirX * 0.28 + dirY * 0.06, wy + dirY * 0.28 - dirX * 0.06);
  set(thumb, wx + dirX * 0.12 + dirY * 0.1, wy + dirY * 0.12 - dirX * 0.1);
}
