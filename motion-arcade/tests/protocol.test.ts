import { describe, expect, it } from 'vitest';
import { NUM_LANDMARKS } from '../src/shared/landmarks';
import {
  FLAG_FRONT_CAMERA,
  MAX_POSES,
  createPoseFrame,
  decodePoseFrame,
  encodePoseFrame,
  parseMessage,
} from '../src/shared/protocol';
import { figureFrame } from './helpers';

describe('pose frames', () => {
  it('survive the trip from phone to TV', () => {
    const sent = figureFrame(12.345, 40000);
    sent.time = 98765432.125; // a phone that has been awake for a day
    sent.inferMs = 23.4;
    sent.flags = FLAG_FRONT_CAMERA;
    const received = createPoseFrame();
    expect(decodePoseFrame(encodePoseFrame(sent), received)).toBe(true);

    expect(received.seq).toBe(40000);
    expect(received.time).toBe(98765432.125);
    expect(received.aspect).toBeCloseTo(4 / 3, 5);
    expect(received.inferMs).toBeCloseTo(23.4, 5);
    expect(received.flags).toBe(FLAG_FRONT_CAMERA);
    expect(received.numPoses).toBe(1);
    for (let i = 0; i < NUM_LANDMARKS * 3; i++) {
      const tolerance = i % 3 === 2 ? 1 / 255 : 1 / 16000;
      expect(Math.abs(received.data[i] - sent.data[i])).toBeLessThanOrEqual(tolerance);
    }
  });

  it('are small enough to send thirty times a second', () => {
    expect(encodePoseFrame(figureFrame(0, 1)).byteLength).toBeLessThan(200);
    const empty = createPoseFrame();
    expect(encodePoseFrame(empty).byteLength).toBe(20);
  });

  it('keep points that fall outside the picture', () => {
    const sent = figureFrame(0, 1);
    sent.data[0] = -0.4; // a hand reaching out of view
    sent.data[1] = 1.6;
    sent.data[3] = 99; // nonsense is limited rather than wrapped around
    const received = createPoseFrame();
    decodePoseFrame(encodePoseFrame(sent), received);
    expect(received.data[0]).toBeCloseTo(-0.4, 3);
    expect(received.data[1]).toBeCloseTo(1.6, 3);
    expect(received.data[3]).toBeGreaterThan(2);
    expect(received.data[3]).toBeLessThan(3);
  });

  it('carry several people', () => {
    const sent = figureFrame(3, 7);
    sent.data.copyWithin(NUM_LANDMARKS * 3, 0, NUM_LANDMARKS * 3);
    sent.numPoses = 2;
    const received = createPoseFrame();
    expect(decodePoseFrame(encodePoseFrame(sent), received)).toBe(true);
    expect(received.numPoses).toBe(2);
    expect(received.data[NUM_LANDMARKS * 3 + 4]).toBeCloseTo(sent.data[4], 3);
    sent.numPoses = 99;
    expect(encodePoseFrame(sent).byteLength).toBe(20 + MAX_POSES * NUM_LANDMARKS * 5);
  });

  it('are rejected when damaged or from another version', () => {
    const out = createPoseFrame();
    const good = encodePoseFrame(figureFrame(0, 1));
    expect(decodePoseFrame(new ArrayBuffer(3), out)).toBe(false);
    expect(decodePoseFrame(good.slice(0, good.byteLength - 10), out)).toBe(false);
    const otherVersion = good.slice(0);
    new Uint8Array(otherVersion)[1] = 99;
    expect(decodePoseFrame(otherVersion, out)).toBe(false);
    const notOurs = good.slice(0);
    new Uint8Array(notOurs)[0] = 0;
    expect(decodePoseFrame(notOurs, out)).toBe(false);
  });
});

describe('control messages', () => {
  it('parse only well-formed messages', () => {
    expect(parseMessage<{ t: string }>('{"t":"welcome","v":1}')).toEqual({ t: 'welcome', v: 1 });
    expect(parseMessage('not json')).toBeNull();
    expect(parseMessage('{"v":1}')).toBeNull();
    expect(parseMessage('null')).toBeNull();
    expect(parseMessage(new ArrayBuffer(4))).toBeNull();
  });
});
