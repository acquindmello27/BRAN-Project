// Draws the player as a soft figure of light, so they can see themselves move.
//
// The figure is painted small on an off-screen canvas and stretched onto the
// stage. That is cheap, and the stretching gives it a pleasant soft edge.
import { LM } from '../shared/landmarks';
import { smoothing } from './filters';
import { STAGE_H, STAGE_W, type FieldMap, type Hand } from './input';
import type { PlayerTracker } from './tracker';
import type { View } from './view';

const SHRINK = 4;
const SEEN = 0.4;
const LIMB_POINTS = [
  LM.LEFT_ELBOW,
  LM.RIGHT_ELBOW,
  LM.LEFT_WRIST,
  LM.RIGHT_WRIST,
  LM.LEFT_KNEE,
  LM.RIGHT_KNEE,
  LM.LEFT_ANKLE,
  LM.RIGHT_ANKLE,
];

export class Avatar {
  private readonly buffer: HTMLCanvasElement;
  private readonly bg: CanvasRenderingContext2D | null;
  private shown = 0;

  constructor() {
    this.buffer = document.createElement('canvas');
    this.buffer.width = STAGE_W / SHRINK;
    this.buffer.height = STAGE_H / SHRINK;
    this.bg = this.buffer.getContext('2d');
  }

  render(
    g: CanvasRenderingContext2D,
    view: View,
    tracker: PlayerTracker,
    field: FieldMap,
    hands: readonly Hand[],
    dt: number,
  ): void {
    this.shown += ((tracker.present ? 1 : 0) - this.shown) * smoothing(dt, 0.15);
    const b = this.bg;
    if (!b || this.shown < 0.02) return;

    const unit = field.unit;
    const X = (i: number) => field.cx + tracker.joints[i * 2] * unit;
    const Y = (i: number) => field.shoulderY + tracker.joints[i * 2 + 1] * unit;
    const seen = (i: number) => tracker.jointVisibility[i] >= SEEN;

    b.setTransform(1, 0, 0, 1, 0, 0);
    b.globalCompositeOperation = 'source-over';
    b.clearRect(0, 0, this.buffer.width, this.buffer.height);
    b.setTransform(1 / SHRINK, 0, 0, 1 / SHRINK, 0, 0);
    b.fillStyle = '#ffffff';
    b.strokeStyle = '#ffffff';
    b.lineCap = 'round';
    b.lineJoin = 'round';

    const lsx = X(LM.LEFT_SHOULDER);
    const lsy = Y(LM.LEFT_SHOULDER);
    const rsx = X(LM.RIGHT_SHOULDER);
    const rsy = Y(LM.RIGHT_SHOULDER);
    const midX = (lsx + rsx) / 2;
    const midY = (lsy + rsy) / 2;

    // Torso. If the camera cannot see the hips, assume they are straight below.
    const hips = seen(LM.LEFT_HIP) && seen(LM.RIGHT_HIP);
    const lhx = hips ? X(LM.LEFT_HIP) : midX - unit * 0.32;
    const lhy = hips ? Y(LM.LEFT_HIP) : midY + unit * 1.45;
    const rhx = hips ? X(LM.RIGHT_HIP) : midX + unit * 0.32;
    const rhy = hips ? Y(LM.RIGHT_HIP) : midY + unit * 1.45;
    b.lineWidth = unit * 0.3;
    b.beginPath();
    b.moveTo(lsx, lsy);
    b.lineTo(rsx, rsy);
    b.lineTo(rhx, rhy);
    b.lineTo(lhx, lhy);
    b.closePath();
    b.fill();
    b.stroke();

    // Head.
    const ears = seen(LM.LEFT_EAR) && seen(LM.RIGHT_EAR);
    const headX = ears ? (X(LM.LEFT_EAR) + X(LM.RIGHT_EAR)) / 2 : seen(LM.NOSE) ? X(LM.NOSE) : midX;
    const headY = ears ? (Y(LM.LEFT_EAR) + Y(LM.RIGHT_EAR)) / 2 : seen(LM.NOSE) ? Y(LM.NOSE) : midY - unit * 0.7;
    const earSpan = ears ? Math.hypot(X(LM.LEFT_EAR) - X(LM.RIGHT_EAR), Y(LM.LEFT_EAR) - Y(LM.RIGHT_EAR)) : 0;
    const headR = Math.max(unit * 0.34, earSpan * 0.62);
    b.lineWidth = unit * 0.2;
    b.beginPath();
    b.moveTo(midX, midY);
    b.lineTo(headX, headY);
    b.stroke();
    b.beginPath();
    b.arc(headX, headY - unit * 0.04, headR, 0, Math.PI * 2);
    b.fill();

    // Arms end where the game says the hands are, so figure and cursors agree.
    b.lineWidth = unit * 0.24;
    const arm = (shoulder: number, elbow: number, wrist: number, hand: Hand) => {
      if (!seen(elbow)) return;
      b.beginPath();
      b.moveTo(X(shoulder), Y(shoulder));
      b.lineTo(X(elbow), Y(elbow));
      if (hand.active) b.lineTo(hand.x, hand.y);
      else if (seen(wrist)) b.lineTo(X(wrist), Y(wrist));
      b.stroke();
    };
    arm(LM.LEFT_SHOULDER, LM.LEFT_ELBOW, LM.LEFT_WRIST, hands[0]);
    arm(LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW, LM.RIGHT_WRIST, hands[1]);

    if (hips) {
      b.lineWidth = unit * 0.28;
      const leg = (hx: number, hy: number, knee: number, ankle: number) => {
        if (!seen(knee)) return;
        b.beginPath();
        b.moveTo(hx, hy);
        b.lineTo(X(knee), Y(knee));
        if (seen(ankle)) b.lineTo(X(ankle), Y(ankle));
        b.stroke();
      };
      leg(lhx, lhy, LM.LEFT_KNEE, LM.LEFT_ANKLE);
      leg(rhx, rhy, LM.RIGHT_KNEE, LM.RIGHT_ANKLE);
    }

    // Colour the white figure with a top-to-bottom wash.
    b.setTransform(1, 0, 0, 1, 0, 0);
    b.globalCompositeOperation = 'source-in';
    const wash = b.createLinearGradient(0, 0, 0, this.buffer.height);
    wash.addColorStop(0.1, '#9ff3ff');
    wash.addColorStop(0.6, '#8f8bff');
    wash.addColorStop(1, '#c58bff');
    b.fillStyle = wash;
    b.fillRect(0, 0, this.buffer.width, this.buffer.height);

    // Stamp only the part of the buffer the figure occupies.
    let left = Math.min(lsx, rsx, lhx, rhx, headX - headR);
    let right = Math.max(lsx, rsx, lhx, rhx, headX + headR);
    let top = Math.min(lsy, rsy, headY - headR);
    let bottom = Math.max(lhy, rhy);
    const cover = (x: number, y: number) => {
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    };
    for (const i of LIMB_POINTS) if (seen(i)) cover(X(i), Y(i));
    for (const hand of hands) if (hand.active) cover(hand.x, hand.y);
    const margin = unit * 0.3;
    const bx = Math.max(0, Math.floor((left - margin) / SHRINK));
    const by = Math.max(0, Math.floor((top - margin) / SHRINK));
    const bw = Math.min(this.buffer.width, Math.ceil((right + margin) / SHRINK)) - bx;
    const bh = Math.min(this.buffer.height, Math.ceil((bottom + margin) / SHRINK)) - by;

    view.reset(g);
    if (bw > 0 && bh > 0) {
      g.globalAlpha = 0.34 * this.shown;
      g.drawImage(this.buffer, bx, by, bw, bh, bx * SHRINK, by * SHRINK, bw * SHRINK, bh * SHRINK);
    }

    // A simple face keeps it friendly.
    g.globalAlpha = 0.85 * this.shown;
    g.fillStyle = '#ffffff';
    if (seen(LM.LEFT_EYE) && seen(LM.RIGHT_EYE)) {
      for (const eye of [LM.LEFT_EYE, LM.RIGHT_EYE]) {
        g.beginPath();
        g.arc(X(eye), Y(eye), unit * 0.055, 0, Math.PI * 2);
        g.fill();
      }
    }
    if (seen(LM.MOUTH_LEFT) && seen(LM.MOUTH_RIGHT)) {
      const mx = (X(LM.MOUTH_LEFT) + X(LM.MOUTH_RIGHT)) / 2;
      const my = (Y(LM.MOUTH_LEFT) + Y(LM.MOUTH_RIGHT)) / 2;
      g.strokeStyle = '#ffffff';
      g.lineWidth = 7;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(X(LM.MOUTH_LEFT), Y(LM.MOUTH_LEFT));
      g.quadraticCurveTo(mx, my + unit * 0.09, X(LM.MOUTH_RIGHT), Y(LM.MOUTH_RIGHT));
      g.stroke();
    }
    g.globalAlpha = 1;
  }
}
