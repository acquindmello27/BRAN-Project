// What travels from the phone to the TV.
//
// Pose frames are sent many times a second, so they are packed into a small
// binary message and decoded into a reusable buffer (no garbage for the TV's
// modest CPU to collect). Everything else is an occasional JSON message.
import { NUM_LANDMARKS } from './landmarks';

export const PROTOCOL_VERSION = 1;

const MAGIC = 0x4d; // 'M'
const HEADER_BYTES = 20;
const LANDMARK_BYTES = 5; // int16 x, int16 y, uint8 visibility
const COORD_SCALE = 16000; // 0..1 across the frame, with room for points outside it
export const MAX_POSES = 4;

export const FLAG_FRONT_CAMERA = 1;
export const FLAG_SYNTHETIC = 2;

export interface PoseFrame {
  /** Increases by one per frame and wraps at 65536. */
  seq: number;
  /** Capture time on the sender's clock, in milliseconds. */
  time: number;
  /** Width / height of the upright camera picture. */
  aspect: number;
  /** How long pose detection took for this frame, in milliseconds. */
  inferMs: number;
  flags: number;
  numPoses: number;
  /**
   * For each pose, 33 landmarks of (x, y, visibility). x and y run 0..1 across
   * the upright, un-mirrored camera picture; visibility runs 0..1.
   */
  data: Float32Array;
}

export function createPoseFrame(): PoseFrame {
  return {
    seq: 0,
    time: 0,
    aspect: 4 / 3,
    inferMs: 0,
    flags: 0,
    numPoses: 0,
    data: new Float32Array(MAX_POSES * NUM_LANDMARKS * 3),
  };
}

export function encodePoseFrame(frame: PoseFrame): ArrayBuffer {
  const poses = Math.max(0, Math.min(MAX_POSES, frame.numPoses));
  const buf = new ArrayBuffer(HEADER_BYTES + poses * NUM_LANDMARKS * LANDMARK_BYTES);
  const view = new DataView(buf);
  view.setUint8(0, MAGIC);
  view.setUint8(1, PROTOCOL_VERSION);
  view.setUint16(2, frame.seq & 0xffff, true);
  view.setFloat64(4, frame.time, true);
  view.setFloat32(12, frame.aspect, true);
  view.setUint16(16, Math.max(0, Math.min(65535, Math.round(frame.inferMs * 10))), true);
  view.setUint8(18, frame.flags & 0xff);
  view.setUint8(19, poses);
  let at = HEADER_BYTES;
  const count = poses * NUM_LANDMARKS;
  for (let i = 0; i < count; i++) {
    view.setInt16(at, quantize(frame.data[i * 3]), true);
    view.setInt16(at + 2, quantize(frame.data[i * 3 + 1]), true);
    const vis = frame.data[i * 3 + 2];
    view.setUint8(at + 4, vis >= 1 ? 255 : vis > 0 ? Math.round(vis * 255) : 0);
    at += LANDMARK_BYTES;
  }
  return buf;
}

/** Decodes into `out`; returns false if the message is not a pose frame we understand. */
export function decodePoseFrame(buf: ArrayBuffer, out: PoseFrame): boolean {
  if (buf.byteLength < HEADER_BYTES) return false;
  const view = new DataView(buf);
  if (view.getUint8(0) !== MAGIC || view.getUint8(1) !== PROTOCOL_VERSION) return false;
  const poses = view.getUint8(19);
  if (poses > MAX_POSES || buf.byteLength < HEADER_BYTES + poses * NUM_LANDMARKS * LANDMARK_BYTES) return false;
  out.seq = view.getUint16(2, true);
  out.time = view.getFloat64(4, true);
  out.aspect = view.getFloat32(12, true);
  out.inferMs = view.getUint16(16, true) / 10;
  out.flags = view.getUint8(18);
  out.numPoses = poses;
  let at = HEADER_BYTES;
  const count = poses * NUM_LANDMARKS;
  for (let i = 0; i < count; i++) {
    out.data[i * 3] = view.getInt16(at, true) / COORD_SCALE + 0.5;
    out.data[i * 3 + 1] = view.getInt16(at + 2, true) / COORD_SCALE + 0.5;
    out.data[i * 3 + 2] = view.getUint8(at + 4) / 255;
    at += LANDMARK_BYTES;
  }
  return true;
}

function quantize(v: number): number {
  const q = Math.round((v - 0.5) * COORD_SCALE);
  return q > 32767 ? 32767 : q < -32767 ? -32767 : q;
}

/** Phone → TV. */
export type CamMessage =
  | { t: 'hello'; v: number; device: string }
  | {
      t: 'status';
      fps: number;
      inferMs: number;
      engine: string;
      camera: string;
      width: number;
      height: number;
      rotation: number;
      tracking: boolean;
    }
  | { t: 'paused'; paused: boolean };

/** TV → phone. */
export type TvMessage =
  | { t: 'welcome'; v: number }
  | { t: 'screen'; screen: string }
  /** "Still here", sent every second so the phone can tell a dead link from a quiet one. */
  | { t: 'ping' }
  | { t: 'bye'; reason: 'replaced' };

export function parseMessage<T>(raw: unknown): T | null {
  if (typeof raw !== 'string') return null;
  try {
    const msg = JSON.parse(raw);
    return msg && typeof msg.t === 'string' ? (msg as T) : null;
  } catch {
    return null;
  }
}
