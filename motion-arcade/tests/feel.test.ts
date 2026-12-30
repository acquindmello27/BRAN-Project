// How the game feels depends on how well the hand on screen follows the real
// one. These tests play pretend hand movements through a pretend phone and
// network (camera noise, delay, uneven timing) and hold the tracker to account:
// steady when the hand is still, close behind when it moves fast, and smooth.
import { describe, expect, it } from 'vitest';
import { LM, NUM_LANDMARKS } from '../src/shared/landmarks';
import { PlayerTracker } from '../src/tv/tracker';
import { ARMS_DOWN_AT, figureFrame } from './helpers';

/** Screen pixels per body unit in the game. */
const UNIT = 250;
const FRAME_MS = 1000 / 60;

interface Phone {
  /** Milliseconds between poses. */
  poseMs: number;
  poseJitterMs: number;
  /** Milliseconds from a pose being taken to its arrival at the TV. */
  delayMs: number;
  delayJitterMs: number;
  /** Camera noise on each landmark, as a fraction of the picture height. */
  noise: number;
}

const GOOD_PHONE: Phone = { poseMs: 33.3, poseJitterMs: 3, delayMs: 40, delayJitterMs: 15, noise: 0.004 };
const SLOW_PHONE: Phone = { poseMs: 66.7, poseJitterMs: 6, delayMs: 80, delayJitterMs: 20, noise: 0.004 };

/** Where the player's left hand really is at a given time, in body units from the shoulders' midpoint. */
type Movement = (seconds: number) => [number, number];

const still: Movement = () => [-1.3, 0.4];

/** Gently drawing a circle, at about 320 pixels a second. */
const slowCircle: Movement = (t) => [-1.3 + 0.8 * Math.cos(t * 1.6), 0.2 + 0.8 * Math.sin(t * 1.6)];

/** A straight arm swinging hard from the shoulder, up to about 2,800 pixels a second. */
const fastSwing: Movement = (t) => {
  const angle = (100 + 68 * Math.sin(2 * Math.PI * 0.8 * t)) * (Math.PI / 180);
  return [-0.5 - Math.sin(angle) * 2.0, Math.cos(angle) * 2.0];
};

/** Quick reaches from one spot to the next with a short pause at each, like slicing at gems. */
function reaches(seed: number, moveSeconds: number, holdSeconds: number): Movement {
  const random = seeded(seed);
  const targets: [number, number][] = [];
  let x = -1.2;
  let y = 0.3;
  for (let i = 0; i < 200; i++) {
    for (let tries = 0; tries < 50; tries++) {
      const angle = random() * Math.PI * 2;
      const distance = 1.2 + random() * 1.6;
      const nx = x + Math.cos(angle) * distance;
      const ny = y + Math.sin(angle) * distance;
      if (nx > -2.6 && nx < 1.2 && ny > -2.2 && ny < 1.2) {
        x = nx;
        y = ny;
        break;
      }
    }
    targets.push([x, y]);
  }
  const period = moveSeconds + holdSeconds;
  return (t) => {
    const i = Math.max(0, Math.min(targets.length - 2, Math.floor(t / period)));
    const from = targets[i];
    const to = targets[i + 1];
    const u = Math.max(0, Math.min(1, (t - i * period) / moveSeconds));
    const eased = u * u * u * (10 - 15 * u + 6 * u * u); // how a real arm speeds up and slows down
    return [from[0] + (to[0] - from[0]) * eased, from[1] + (to[1] - from[1]) * eased];
  };
}

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Feel {
  /** Typical distance between the hand on screen and the real hand, in pixels. */
  error: number;
  /** How far the hand on screen moves from one picture to the next, on average, in pixels. */
  step: number;
  /** How much that step changes from one picture to the next: 0 for a perfectly even glide. */
  roughness: number;
}

function play(movement: Movement, phone: Phone, seconds = 30, predictMs?: number): Feel {
  const random = seeded(7);
  const noise = () => {
    let sum = 0;
    for (let i = 0; i < 6; i++) sum += random();
    return ((sum - 3) / Math.sqrt(0.5)) * phone.noise;
  };

  const standing = figureFrame(ARMS_DOWN_AT, 1);
  const aspect = standing.aspect;
  const shoulder = (i: number, axis: number) => standing.data[i * 3 + axis] * (axis === 0 ? aspect : 1);
  const anchorX = (shoulder(LM.LEFT_SHOULDER, 0) + shoulder(LM.RIGHT_SHOULDER, 0)) / 2;
  const anchorY = (shoulder(LM.LEFT_SHOULDER, 1) + shoulder(LM.RIGHT_SHOULDER, 1)) / 2;
  const width = Math.hypot(
    shoulder(LM.LEFT_SHOULDER, 0) - shoulder(LM.RIGHT_SHOULDER, 0),
    shoulder(LM.LEFT_SHOULDER, 1) - shoulder(LM.RIGHT_SHOULDER, 1),
  );

  // When each pose was taken, and when it reaches the TV.
  const poses: { taken: number; arrives: number; seq: number }[] = [];
  for (let t = 0, seq = 1; t < seconds * 1000; t += phone.poseMs, seq++) {
    const taken = t + (random() - 0.5) * 2 * phone.poseJitterMs;
    poses.push({ taken, arrives: taken + phone.delayMs + random() * phone.delayJitterMs, seq });
  }
  poses.sort((a, b) => a.arrives - b.arrives);

  const tracker = new PlayerTracker();
  if (predictMs !== undefined) tracker.predictMs = predictMs;
  const frame = figureFrame(ARMS_DOWN_AT, 1);
  let next = 0;
  let count = 0;
  let errorSquares = 0;
  let stepSum = 0;
  let roughSum = 0;
  let lastX = 0;
  let lastY = 0;
  let lastDx = 0;
  let lastDy = 0;

  for (let now = 0; now < seconds * 1000; now += FRAME_MS) {
    for (; next < poses.length && poses[next].arrives <= now; next++) {
      const pose = poses[next];
      frame.data.set(standing.data);
      const [hx, hy] = movement(pose.taken / 1000);
      // The picture is not mirrored, so the hand's x runs the other way. With
      // the elbow hidden, the tracker takes the wrist itself for the hand.
      frame.data[LM.LEFT_WRIST * 3] = (anchorX - hx * width) / aspect;
      frame.data[LM.LEFT_WRIST * 3 + 1] = anchorY + hy * width;
      frame.data[LM.LEFT_ELBOW * 3 + 2] = 0;
      for (let i = 0; i < NUM_LANDMARKS; i++) {
        frame.data[i * 3] += noise() / aspect;
        frame.data[i * 3 + 1] += noise();
      }
      frame.seq = pose.seq & 0xffff;
      frame.time = pose.taken + 5000; // the phone's clock is not ours
      tracker.push(frame, pose.arrives);
    }
    tracker.calibrating = now < 3000;
    tracker.update(now, FRAME_MS / 1000);
    if (now < 5000) continue; // let it settle first

    const hand = tracker.hands[0];
    expect(hand.tracked).toBe(true);
    const [tx, ty] = movement(now / 1000);
    const x = hand.x * UNIT;
    const y = hand.y * UNIT;
    errorSquares += (x - tx * UNIT) ** 2 + (y - ty * UNIT) ** 2;
    const dx = x - lastX;
    const dy = y - lastY;
    if (count > 1) {
      stepSum += Math.hypot(dx, dy);
      roughSum += Math.hypot(dx - lastDx, dy - lastDy);
    }
    lastX = x;
    lastY = y;
    lastDx = dx;
    lastDy = dy;
    count++;
  }
  return { error: Math.sqrt(errorSquares / count), step: stepSum / count, roughness: roughSum / count };
}

describe('how the hand on screen follows the real one', () => {
  it('holds still when the player holds still', () => {
    // Camera noise alone must not make the hand tremble: under 1.5 pixels a picture.
    expect(play(still, GOOD_PHONE).step).toBeLessThan(1.5);
    expect(play(still, SLOW_PHONE).step).toBeLessThan(1.5);
  });

  it('stays calm with a poor camera picture', () => {
    const grainy = { ...GOOD_PHONE, noise: 0.007 };
    expect(play(still, grainy).step).toBeLessThan(4.5);
  });

  it('follows a slow movement closely and evenly', () => {
    const good = play(slowCircle, GOOD_PHONE);
    expect(good.error).toBeLessThan(40);
    expect(good.roughness).toBeLessThan(8);
    expect(play(slowCircle, SLOW_PHONE).error).toBeLessThan(60);
  });

  it('keeps up with quick reaches', () => {
    const movement = reaches(5, 0.4, 0.2);
    const good = play(movement, GOOD_PHONE);
    expect(good.error).toBeLessThan(70);
    expect(good.roughness).toBeLessThan(16);
    expect(play(movement, SLOW_PHONE).error).toBeLessThan(150);
  });

  it('keeps up with a hard swing', () => {
    const good = play(fastSwing, GOOD_PHONE);
    expect(good.error).toBeLessThan(105);
    expect(good.roughness).toBeLessThan(28);
    expect(play(fastSwing, SLOW_PHONE).error).toBeLessThan(260);
  });

  it('gains from looking ahead', () => {
    // Without prediction the hand on screen trails further behind a fast swing.
    const behind = (predictMs: number) => play(fastSwing, GOOD_PHONE, 20, predictMs).error;
    expect(behind(40)).toBeLessThan(behind(0) * 0.9);
  });
});
