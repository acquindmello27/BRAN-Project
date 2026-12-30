// Turns the stream of raw poses from the phone into what games need: where the
// player's hands are, how fast they move, and a few gestures.
//
// Positions are measured in "body units" (one unit = the player's shoulder
// width) around an anchor point between the shoulders. That makes play feel the
// same for a child and an adult, near the camera or far from it. The view is
// mirrored: the player's left hand is on the left of the screen.
import { LM, NUM_LANDMARKS } from '../shared/landmarks';
import type { PoseFrame } from '../shared/protocol';
import { PointFilter, clamp, smoothing } from './filters';

export type FramingHint = 'none' | 'ok' | 'back' | 'closer' | 'left' | 'right';

export interface TrackedHand {
  tracked: boolean;
  /** Body units from the anchor; x grows toward the right of the screen, y grows downward. */
  x: number;
  y: number;
  /** Body units per second. */
  vx: number;
  vy: number;
  speed: number;
}

interface HandState {
  wrist: number;
  elbow: number;
  filter: PointFilter;
  seen: boolean;
  /** When the latest sample was taken, on our clock. */
  sampleAt: number;
  shown: boolean;
}

const VISIBLE_ON = 0.5;
const VISIBLE_OFF = 0.2;
const POSE_TIMEOUT_MS = 500;
const HAND_TIMEOUT_MS = 350;
/** How far back to look for the shortest delay between the phone's clock and ours. */
const LAG_WINDOW_MS = 1500;
const LAG_WINDOW_MIN_FRAMES = 5;
const MAX_LEAD_MS = 130;
/**
 * The hand on screen glides toward where tracking says it is, over about this
 * long. That spreads each correction over a few pictures, so trails stay
 * smooth; the prediction looks this much further ahead to make up for it.
 */
const FOLLOW_SECONDS = 0.03;
/** Prediction fades in between these hand speeds, in body units per second. */
const PREDICT_FROM = 0.4;
const PREDICT_FULLY = 1.8;
/** How far past the wrist the palm sits, as a fraction of the forearm. */
const PALM_REACH = 0.4;
/** A typical torso (shoulders to hips) is this many shoulder-widths long. */
const TORSO_PER_SHOULDER = 1.45;
/** Hands count as "up" above this height (roughly the top of the head). */
const HANDS_UP_Y = -1.2;
const HANDS_DOWN_Y = -0.5;
export const START_HOLD_SECONDS = 0.8;

export class PlayerTracker {
  /** A body has been seen in the last half second. */
  present = false;
  /** [left, right] as they appear on screen. */
  readonly hands: [TrackedHand, TrackedHand] = [blankHand(), blankHand()];
  /** Smoothed landmark positions in body units (x, y pairs), for drawing the player. */
  readonly joints = new Float32Array(NUM_LANDMARKS * 2);
  readonly jointVisibility = new Float32Array(NUM_LANDMARKS);
  /** The latest raw pose in camera-picture units (x, y in picture heights, visibility), un-mirrored. */
  readonly raw = new Float32Array(NUM_LANDMARKS * 3);
  rawAspect = 4 / 3;
  hasRaw = false;
  framing: FramingHint = 'none';
  /** 0..1 progress of the "raise both hands" gesture. */
  startProgress = 0;

  /** While true the anchor follows the player quickly; games freeze it during play. */
  calibrating = true;
  /** While true the anchor and body size stay exactly where they are, so a game can measure how far the player has moved. */
  frozen = false;
  /** How far ahead of the newest sample to predict, to hide tracking delay. */
  predictMs = 40;

  anchorX = 0;
  anchorY = 0;
  /** Shoulder width in camera-picture heights. */
  scale = 0.1;

  lastFrameAt = -1e9;
  framesReceived = 0;
  inferMs = 0;
  /** Poses per second, measured. */
  poseRate = 0;

  private lastPoseAt = -1e9;
  private lastSampleAt = 0;
  private lastSeq = 0;
  private clockSet = false;
  private clockOffset = 0;
  private lagWindowAt = 0;
  private lagWindowBest = Infinity;
  private lagWindowFrames = 0;
  private hasAnchor = false;
  private rateCount = 0;
  private rateSince = 0;
  private hold = 0;
  private armed = true;
  private readonly state: [HandState, HandState] = [
    newHandState(LM.LEFT_WRIST, LM.LEFT_ELBOW),
    newHandState(LM.RIGHT_WRIST, LM.RIGHT_ELBOW),
  ];

  /** Forgets everything; call when a camera connects. */
  reset(): void {
    this.present = false;
    this.hasAnchor = false;
    this.hasRaw = false;
    this.clockSet = false;
    this.framing = 'none';
    this.lastFrameAt = -1e9;
    this.lastPoseAt = -1e9;
    this.framesReceived = 0;
    this.poseRate = 0;
    this.rateCount = 0;
    this.rateSince = 0;
    this.resetStart();
    for (let i = 0; i < 2; i++) {
      this.state[i].seen = false;
      this.state[i].shown = false;
      this.state[i].filter.reset();
      this.hands[i].tracked = false;
    }
  }

  /** Feeds one frame from the phone. `now` is our clock, in milliseconds. */
  push(frame: PoseFrame, now: number): void {
    const gap = now - this.lastFrameAt;
    if (this.framesReceived > 0 && gap < 1000) {
      const step = (frame.seq - this.lastSeq) & 0xffff;
      if (step === 0 || step > 0x8000) return; // duplicate, or older than what we have
    }
    this.lastSeq = frame.seq;
    this.lastFrameAt = now;
    this.framesReceived++;
    this.inferMs = frame.inferMs;

    this.rateCount++;
    if (this.rateSince === 0) {
      this.rateSince = now;
      this.rateCount = 0;
    } else if (now - this.rateSince >= 1000) {
      this.poseRate = (this.rateCount * 1000) / (now - this.rateSince);
      this.rateSince = now;
      this.rateCount = 0;
    }

    // The phone stamps frames with its own clock. The smallest delay we see
    // tells us how the two clocks line up, which lets us place each sample in
    // time even when the network delivers it late or in a bunch.
    const lag = now - frame.time;
    if (!this.clockSet || lag < this.clockOffset || lag > this.clockOffset + 2000) {
      this.clockOffset = lag;
      this.clockSet = true;
      this.lagWindowAt = now;
      this.lagWindowBest = Infinity;
      this.lagWindowFrames = 0;
    }
    // The clocks do not stay lined up: they drift, and a phone's clock stands
    // still while the phone naps. So "smallest" means smallest lately. If no
    // frame for a while has come close to the old best, the clocks have moved.
    if (lag < this.lagWindowBest) this.lagWindowBest = lag;
    this.lagWindowFrames++;
    if (now - this.lagWindowAt >= LAG_WINDOW_MS) {
      if (this.lagWindowFrames >= LAG_WINDOW_MIN_FRAMES && this.lagWindowBest > this.clockOffset) {
        this.clockOffset = this.lagWindowBest;
      }
      this.lagWindowAt = now;
      this.lagWindowBest = Infinity;
      this.lagWindowFrames = 0;
    }
    const sampleAt = frame.time + this.clockOffset;

    if (frame.numPoses < 1) {
      this.framing = 'none';
      return;
    }
    const d = frame.data;
    const aspect = frame.aspect > 0.1 ? frame.aspect : 4 / 3;
    if (d[LM.LEFT_SHOULDER * 3 + 2] < 0.4 || d[LM.RIGHT_SHOULDER * 3 + 2] < 0.4) {
      this.framing = 'none';
      return;
    }

    for (let i = 0; i < NUM_LANDMARKS; i++) {
      this.raw[i * 3] = d[i * 3] * aspect;
      this.raw[i * 3 + 1] = d[i * 3 + 1];
      this.raw[i * 3 + 2] = d[i * 3 + 2];
    }
    this.rawAspect = aspect;
    this.hasRaw = true;
    const raw = this.raw;

    const lsx = raw[LM.LEFT_SHOULDER * 3];
    const lsy = raw[LM.LEFT_SHOULDER * 3 + 1];
    const rsx = raw[LM.RIGHT_SHOULDER * 3];
    const rsy = raw[LM.RIGHT_SHOULDER * 3 + 1];
    const sx = (lsx + rsx) / 2;
    const sy = (lsy + rsy) / 2;

    // Body size. Shoulders look narrower when the player turns sideways and
    // the torso looks shorter when they lean toward the camera, so take
    // whichever suggests the larger body.
    let measured = Math.hypot(lsx - rsx, lsy - rsy);
    if (raw[LM.LEFT_HIP * 3 + 2] >= 0.5 && raw[LM.RIGHT_HIP * 3 + 2] >= 0.5) {
      const hx = (raw[LM.LEFT_HIP * 3] + raw[LM.RIGHT_HIP * 3]) / 2;
      const hy = (raw[LM.LEFT_HIP * 3 + 1] + raw[LM.RIGHT_HIP * 3 + 1]) / 2;
      measured = Math.max(measured, Math.hypot(sx - hx, sy - hy) / TORSO_PER_SHOULDER);
    }
    if (measured < 0.01) return;

    const fresh = !this.hasAnchor || now - this.lastPoseAt > 1500;
    const dt = fresh ? 0 : clamp((sampleAt - this.lastSampleAt) / 1000, 0.001, 0.25);
    if (fresh) {
      this.hasAnchor = true;
      this.anchorX = sx;
      this.anchorY = sy;
      this.scale = measured;
    } else if (!this.frozen) {
      // Readings are noisy, so follow them gently: quickly enough to settle while
      // the player finds their spot, slowly during play. Shrinking is slower
      // still, because a player who turns sideways has not become smaller.
      const growing = measured > this.scale;
      const seconds = this.calibrating ? (growing ? 0.3 : 0.8) : growing ? 1.5 : 6;
      this.scale += (measured - this.scale) * smoothing(dt, seconds);
      const k = smoothing(dt, this.calibrating ? 0.35 : 8);
      this.anchorX += (sx - this.anchorX) * k;
      this.anchorY += (sy - this.anchorY) * k;
    }
    this.lastPoseAt = now;
    this.lastSampleAt = sampleAt;

    const jointK = fresh ? 1 : smoothing(dt, 0.04);
    for (let i = 0; i < NUM_LANDMARKS; i++) {
      const bx = -(raw[i * 3] - this.anchorX) / this.scale;
      const by = (raw[i * 3 + 1] - this.anchorY) / this.scale;
      this.joints[i * 2] += (bx - this.joints[i * 2]) * jointK;
      this.joints[i * 2 + 1] += (by - this.joints[i * 2 + 1]) * jointK;
      this.jointVisibility[i] = raw[i * 3 + 2];
    }

    for (let i = 0; i < 2; i++) {
      const h = this.state[i];
      const visibility = raw[h.wrist * 3 + 2];
      const wasSeen = h.seen && sampleAt - h.sampleAt < 250;
      const seen = wasSeen ? visibility > VISIBLE_OFF : visibility > VISIBLE_ON;
      if (!seen) {
        h.seen = false;
        continue;
      }
      const wx = raw[h.wrist * 3];
      const wy = raw[h.wrist * 3 + 1];
      let px = wx;
      let py = wy;
      if (raw[h.elbow * 3 + 2] > 0.3) {
        px += (wx - raw[h.elbow * 3]) * PALM_REACH;
        py += (wy - raw[h.elbow * 3 + 1]) * PALM_REACH;
      }
      const bx = -(px - this.anchorX) / this.scale;
      const by = (py - this.anchorY) / this.scale;
      if (!wasSeen) {
        h.filter.reset();
        h.filter.push(bx, by, 0.033);
        h.shown = false;
      } else {
        h.filter.push(bx, by, clamp((sampleAt - h.sampleAt) / 1000, 1 / 120, 0.25));
      }
      h.seen = true;
      h.sampleAt = sampleAt;
    }

    this.framing = this.judgeFraming(sx, sy, measured, aspect);
  }

  /** Advances to the current moment; call once per rendered frame. */
  update(now: number, dtSeconds: number): void {
    this.present = now - this.lastPoseAt < POSE_TIMEOUT_MS;
    const follow = smoothing(dtSeconds, FOLLOW_SECONDS);
    for (let i = 0; i < 2; i++) {
      const h = this.state[i];
      const out = this.hands[i];
      if (!this.present || !h.seen || now - h.sampleAt > HAND_TIMEOUT_MS) {
        out.tracked = false;
        h.shown = false;
        out.vx = out.vy = out.speed = 0;
        continue;
      }
      // Predict a little ahead of the newest sample to hide camera and network
      // delay. A hand that is nearly still is not predicted at all: there is
      // nothing to gain, and guessing would turn camera jitter into trembling.
      const speed = Math.hypot(h.filter.vx, h.filter.vy);
      const trust = clamp((speed - PREDICT_FROM) / (PREDICT_FULLY - PREDICT_FROM), 0, 1);
      const lead = (trust * clamp(now - h.sampleAt + this.predictMs + FOLLOW_SECONDS * 1000, 0, MAX_LEAD_MS)) / 1000;
      const tx = h.filter.x + h.filter.vx * lead;
      const ty = h.filter.y + h.filter.vy * lead;
      if (!h.shown) {
        out.x = tx;
        out.y = ty;
        h.shown = true;
      } else {
        out.x += (tx - out.x) * follow;
        out.y += (ty - out.y) * follow;
      }
      out.tracked = true;
      out.vx = h.filter.vx;
      out.vy = h.filter.vy;
      out.speed = Math.hypot(out.vx, out.vy);
    }

    const [left, right] = this.hands;
    const bothUp = left.tracked && right.tracked && left.y < HANDS_UP_Y && right.y < HANDS_UP_Y;
    if (!this.armed) {
      const lowered = (h: TrackedHand) => !h.tracked || h.y > HANDS_DOWN_Y;
      if (lowered(left) && lowered(right)) this.armed = true;
    }
    if (bothUp && this.armed) this.hold += dtSeconds;
    else this.hold = Math.max(0, this.hold - dtSeconds * 3);
    this.startProgress = clamp(this.hold / START_HOLD_SECONDS, 0, 1);
  }

  /** True once each time the player completes the "raise both hands" gesture. */
  takeStart(): boolean {
    if (this.hold < START_HOLD_SECONDS) return false;
    this.resetStart();
    return true;
  }

  /** Cancels the gesture in progress; hands must come down before it can begin again. */
  resetStart(): void {
    this.hold = 0;
    this.startProgress = 0;
    this.armed = false;
  }

  frameAge(now: number): number {
    return now - this.lastFrameAt;
  }

  /** Can the camera see everything the player can reach? */
  private judgeFraming(sx: number, sy: number, width: number, aspect: number): FramingHint {
    if (width < 0.045) return 'closer';
    const slack = width * 0.3;
    const overTop = 2.1 * width - sy;
    const overPictureLeft = 2.3 * width - sx;
    const overPictureRight = sx + 2.3 * width - aspect;
    if (overTop > slack || (overPictureLeft > slack && overPictureRight > slack)) return 'back';
    // The picture is un-mirrored: its left edge is on the player's right.
    if (overPictureLeft > slack) return 'left';
    if (overPictureRight > slack) return 'right';
    return 'ok';
  }
}

function blankHand(): TrackedHand {
  return { tracked: false, x: 0, y: 0, vx: 0, vy: 0, speed: 0 };
}

function newHandState(wrist: number, elbow: number): HandState {
  return { wrist, elbow, filter: new PointFilter(), seen: false, sampleAt: 0, shown: false };
}
