import { describe, expect, it } from 'vitest';
import { LM } from '../src/shared/landmarks';
import { createPoseFrame } from '../src/shared/protocol';
import { CameraInput, STAGE_W } from '../src/tv/input';
import { PlayerTracker, START_HOLD_SECONDS } from '../src/tv/tracker';
import { ARMS_DOWN_AT, HANDS_UP_FROM, figureFrame, type FigureOptions } from './helpers';

const FIELD = { cx: STAGE_W / 2, shoulderY: 640, unit: 250 };

/**
 * Plays the pretend player to a tracker the way the real system does: the
 * phone sends 30 poses a second, the TV draws 60 pictures a second, and the
 * network adds a delay.
 */
class Session {
  readonly tracker = new PlayerTracker();
  readonly frame = createPoseFrame();
  now = 5000; // the TV's clock, milliseconds
  seq = 0;
  starts = 0;
  /** How far the phone's clock has fallen behind: it stands still while the phone naps. */
  phoneClockBehindMs = 0;
  private sinceCamera = 0;

  constructor(
    public figureTime: number,
    public options: FigureOptions = {},
    private readonly delayMs = 60,
    private readonly animate = true,
  ) {}

  run(seconds: number, camera = true): void {
    const steps = Math.round(seconds * 60);
    for (let i = 0; i < steps; i++) {
      this.now += 1000 / 60;
      if (this.animate) this.figureTime += 1 / 60;
      this.sinceCamera += 1;
      if (camera && this.sinceCamera >= 2) {
        this.sinceCamera = 0;
        const sent = figureFrame(this.figureTime, ++this.seq, this.options, this.frame);
        // The phone's clock has nothing to do with ours.
        sent.time = this.now - this.delayMs + 777000 - this.phoneClockBehindMs;
        this.tracker.push(sent, this.now);
      }
      this.tracker.update(this.now, 1 / 60);
      if (this.tracker.takeStart()) this.starts++;
    }
  }
}

describe('finding the player', () => {
  it('sees a player and both hands shortly after the camera connects', () => {
    const s = new Session(ARMS_DOWN_AT, {}, 60, false);
    expect(s.tracker.present).toBe(false);
    s.run(0.3);
    expect(s.tracker.present).toBe(true);
    expect(s.tracker.hands[0].tracked).toBe(true);
    expect(s.tracker.hands[1].tracked).toBe(true);
    expect(s.tracker.framing).toBe('ok');
  });

  it('shows the player like a mirror', () => {
    const s = new Session(ARMS_DOWN_AT, {}, 60, false);
    s.run(1);
    const [left, right] = s.tracker.hands;
    // Arms hanging: left hand on the left of the screen, right on the right, both below the shoulders.
    expect(left.x).toBeLessThan(-0.4);
    expect(right.x).toBeGreaterThan(0.4);
    expect(left.y).toBeGreaterThan(1);
    expect(right.y).toBeGreaterThan(1);
    // The left hand on screen is the player's own left hand (the camera sees it on the picture's right).
    expect(s.frame.data[LM.LEFT_WRIST * 3]).toBeGreaterThan(s.frame.data[LM.RIGHT_WRIST * 3]);
  });

  it('measures hands in body sizes, so distance from the camera does not matter', () => {
    const near = new Session(ARMS_DOWN_AT, { scale: 1.5 }, 60, false);
    const far = new Session(ARMS_DOWN_AT, { scale: 0.6 }, 60, false);
    near.run(1);
    far.run(1);
    for (let i = 0; i < 2; i++) {
      expect(near.tracker.hands[i].x).toBeCloseTo(far.tracker.hands[i].x, 1);
      expect(near.tracker.hands[i].y).toBeCloseTo(far.tracker.hands[i].y, 1);
    }
  });

  it('keeps a still hand still and reports the speed of a moving one', () => {
    const still = new Session(ARMS_DOWN_AT, {}, 60, false);
    still.run(1.5);
    expect(still.tracker.hands[0].speed).toBeLessThan(0.05);

    const swinging = new Session(20);
    let fastest = 0;
    for (let i = 0; i < 120; i++) {
      swinging.run(1 / 60);
      fastest = Math.max(fastest, swinging.tracker.hands[0].speed, swinging.tracker.hands[1].speed);
    }
    expect(fastest).toBeGreaterThan(4); // body widths per second: a proper swing
    expect(fastest).toBeLessThan(30);
  });

  it('notices within a second when the player walks away or the phone stops sending', () => {
    const s = new Session(ARMS_DOWN_AT, {}, 60, false);
    s.run(1);
    s.run(0.7, false);
    expect(s.tracker.present).toBe(false);
    expect(s.tracker.hands[0].tracked).toBe(false);
    expect(s.tracker.frameAge(s.now)).toBeGreaterThan(600);
    s.run(0.3);
    expect(s.tracker.present).toBe(true);
  });

  it('drops a hand the camera cannot see', () => {
    const s = new Session(ARMS_DOWN_AT, {}, 60, false);
    s.run(0.5);
    const hide = () => {
      const sent = figureFrame(ARMS_DOWN_AT, ++s.seq, {}, s.frame);
      sent.data[LM.RIGHT_WRIST * 3 + 2] = 0.05;
      sent.time = s.now - 60 + 777000;
      s.tracker.push(sent, s.now);
    };
    for (let i = 0; i < 30; i++) {
      s.now += 1000 / 30;
      hide();
      s.tracker.update(s.now, 1 / 30);
    }
    expect(s.tracker.hands[0].tracked).toBe(true);
    expect(s.tracker.hands[1].tracked).toBe(false);
  });

  it('finds the hands again after the phone naps and its clock falls behind', () => {
    for (const napMs of [300, 900, 1900, 5000]) {
      const s = new Session(ARMS_DOWN_AT, {}, 60, false);
      s.run(2);
      expect(s.tracker.hands[0].tracked).toBe(true);
      // The phone's page is frozen for a moment: nothing arrives, and its clock stops.
      s.run(napMs / 1000, false);
      s.phoneClockBehindMs += napMs;
      s.run(2.5);
      expect(s.tracker.present, `after a ${napMs} ms nap`).toBe(true);
      expect(s.tracker.hands[0].tracked, `after a ${napMs} ms nap`).toBe(true);
      expect(s.tracker.hands[1].tracked, `after a ${napMs} ms nap`).toBe(true);
    }
  });

  it('ignores frames that arrive twice or out of order', () => {
    const s = new Session(ARMS_DOWN_AT, {}, 60, false);
    s.run(0.5);
    const received = s.tracker.framesReceived;
    const old = figureFrame(HANDS_UP_FROM + 1, s.seq - 3);
    old.time = s.now - 200 + 777000;
    s.tracker.push(old, s.now);
    const repeat = figureFrame(ARMS_DOWN_AT, s.seq);
    s.tracker.push(repeat, s.now);
    expect(s.tracker.framesReceived).toBe(received);
  });

  it('survives the frame counter wrapping around', () => {
    const s = new Session(ARMS_DOWN_AT, {}, 60, false);
    s.seq = 65530;
    s.run(1);
    expect(s.seq).toBeGreaterThan(65536);
    expect(s.tracker.present).toBe(true);
    expect(s.tracker.framesReceived).toBe(30);
  });
});

describe('the raise-both-hands gesture', () => {
  it('starts a game once, after the hands have been held up', () => {
    const s = new Session(0);
    s.run(HANDS_UP_FROM - 0.1);
    expect(s.starts).toBe(0);
    expect(s.tracker.startProgress).toBe(0);
    s.run(0.1 + START_HOLD_SECONDS / 2);
    expect(s.starts).toBe(0);
    expect(s.tracker.startProgress).toBeGreaterThan(0.2);
    expect(s.tracker.startProgress).toBeLessThan(1);
    s.run(START_HOLD_SECONDS);
    expect(s.starts).toBe(1);
    // Hands stay up a while longer: that must not start a second game.
    s.run(0.8);
    expect(s.starts).toBe(1);
  });

  it('needs the hands to come down before it works again', () => {
    const s = new Session(HANDS_UP_FROM + 0.1, {}, 60, false);
    s.run(1.5);
    expect(s.starts).toBe(1);
    s.run(3);
    expect(s.starts).toBe(1);
    s.figureTime = ARMS_DOWN_AT;
    s.run(0.5);
    s.figureTime = HANDS_UP_FROM + 0.1;
    s.run(1.5);
    expect(s.starts).toBe(2);
  });

  it('is not set off by a quick wave', () => {
    const s = new Session(ARMS_DOWN_AT, {}, 60, false);
    s.run(0.5);
    s.figureTime = HANDS_UP_FROM + 0.1;
    s.run(START_HOLD_SECONDS * 0.5);
    s.figureTime = ARMS_DOWN_AT;
    s.run(1);
    expect(s.starts).toBe(0);
    expect(s.tracker.startProgress).toBe(0);
  });

  it('is not set off by ordinary play', () => {
    const s = new Session(6); // arms swinging, each to its own rhythm
    s.run(40);
    expect(s.starts).toBe(0);
  });
});

describe('framing advice', () => {
  const settle = (options: FigureOptions) => {
    const s = new Session(ARMS_DOWN_AT, options, 60, false);
    s.run(0.5);
    return s.tracker.framing;
  };

  it('asks a player who fills the picture to step back', () => {
    expect(settle({ scale: 2.4 })).toBe('back');
  });

  it('asks a distant player to come closer', () => {
    expect(settle({ scale: 0.3 })).toBe('closer');
  });

  it('asks a player near one edge to move toward the middle', () => {
    // Toward the picture's left edge is the player's own right, so they should step left.
    expect(settle({ shiftX: -0.38 })).toBe('left');
    expect(settle({ shiftX: 0.38 })).toBe('right');
    // A little off-centre is fine.
    expect(settle({ shiftX: -0.15 })).toBe('ok');
  });

  it('asks for more room when raised hands would leave the top of the picture', () => {
    expect(settle({ shiftY: -0.25 })).toBe('back');
  });
});

describe('hands on screen', () => {
  it('lands where the game expects', () => {
    const tracker = new PlayerTracker();
    const input = new CameraInput(tracker, FIELD);
    const frame = createPoseFrame();
    let now = 1000;
    for (let i = 0; i < 60; i++) {
      now += 1000 / 60;
      if (i % 2 === 0) {
        figureFrame(HANDS_UP_FROM + 0.5, i + 1, {}, frame);
        frame.time = now;
        tracker.push(frame, now);
      }
      input.update(now, 1 / 60);
    }
    const [left, right] = input.hands;
    expect(input.present).toBe(true);
    expect(left.active && right.active).toBe(true);
    // Raised hands sit near the top of the screen, either side of the middle.
    expect(left.x).toBeLessThan(FIELD.cx - 100);
    expect(right.x).toBeGreaterThan(FIELD.cx + 100);
    expect(left.y).toBeGreaterThan(40);
    expect(left.y).toBeLessThan(260);
    expect(right.y).toBeLessThan(260);
  });
});
