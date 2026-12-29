// The connection between the TV and the phone.
//
// The two find each other through a small pairing ("signaling") service, then
// talk directly over WebRTC, which stays on the home network when both are on
// the same Wi-Fi. Pose frames go over a data channel that never waits for a
// lost packet: a late pose is worthless, the next one is already on its way.
import { Peer, type DataConnection, type PeerOptions } from 'peerjs';
import type { AppConfig } from './config';
import { PROTOCOL_VERSION, parseMessage, type CamMessage, type TvMessage } from './protocol';
import { camPeerId, tvPeerId } from './room';

const RETRY_MIN_MS = 1200;
const RETRY_MAX_MS = 6000;
const CONNECT_TIMEOUT_MS = 12000;
/** Skip a pose frame rather than queue it behind this many unsent bytes. */
const MAX_BUFFERED_BYTES = 2048;

function peerOptions(cfg: AppConfig): PeerOptions {
  const options: PeerOptions = { debug: 0 };
  if (cfg.signaling) {
    options.host = cfg.signaling.host;
    options.port = cfg.signaling.port;
    options.path = cfg.signaling.path;
    options.secure = cfg.signaling.secure;
  }
  if (cfg.iceServers) options.config = { iceServers: cfg.iceServers };
  return options;
}

function errorType(err: unknown): string {
  const type = (err as { type?: unknown } | null)?.type;
  return typeof type === 'string' ? type : 'unknown';
}

/** Keeps one Peer registered with the pairing service, re-registering when the link to it drops. */
abstract class LinkBase {
  protected peer: Peer | null = null;
  protected closed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = RETRY_MIN_MS;

  constructor(protected readonly cfg: AppConfig) {}

  protected abstract peerId(): string;
  protected abstract onPeerOpen(): void;
  protected abstract onPeerError(type: string, message: string): void;
  protected abstract onPeerDown(): void;
  protected onPeerCreated(_peer: Peer): void {}

  protected startPeer(): void {
    if (this.closed) return;
    const peer = new Peer(this.peerId(), peerOptions(this.cfg));
    this.peer = peer;
    peer.on('open', () => {
      if (this.peer !== peer) return;
      this.retryDelay = RETRY_MIN_MS;
      this.onPeerOpen();
    });
    peer.on('disconnected', () => {
      if (this.peer !== peer) return;
      this.onPeerDown();
      this.scheduleRepair();
    });
    peer.on('close', () => {
      if (this.peer !== peer) return;
      this.onPeerDown();
      this.scheduleRepair();
    });
    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      this.onPeerError(errorType(err), String((err as Error)?.message || err));
      this.scheduleRepair();
    });
    this.onPeerCreated(peer);
  }

  /** Throws away the current Peer and registers again from scratch. */
  protected restartPeer(): void {
    const old = this.peer;
    this.peer = null;
    if (old && !old.destroyed) {
      try {
        old.destroy();
      } catch {
        // Already gone.
      }
    }
    this.startPeer();
  }

  private scheduleRepair(): void {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      const peer = this.peer;
      if (this.closed || !peer) return;
      if (peer.destroyed) {
        this.restartPeer();
      } else if (peer.disconnected) {
        try {
          peer.reconnect();
        } catch {
          this.restartPeer();
        }
      }
    }, this.retryDelay);
    this.retryDelay = Math.min(RETRY_MAX_MS, this.retryDelay * 1.6);
  }

  destroy(): void {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const peer = this.peer;
    this.peer = null;
    if (peer && !peer.destroyed) {
      try {
        peer.destroy();
      } catch {
        // Already gone.
      }
    }
  }
}

export type HostSignal = 'connecting' | 'ready' | 'lost' | 'unsupported';

export interface HostEvents {
  /** State of the TV's registration with the pairing service. */
  onSignal(state: HostSignal, detail: string): void;
  /** The room code is in use by another screen; the caller should pick a new one. */
  onRoomTaken(): void;
  onCamera(connected: boolean): void;
  onPose(data: ArrayBuffer): void;
  onMessage(msg: CamMessage): void;
}

/** TV side: waits in a room for a phone to connect. */
export class HostLink extends LinkBase {
  private conn: DataConnection | null = null;
  private takenRetries = 0;

  constructor(
    readonly room: string,
    cfg: AppConfig,
    private readonly ev: HostEvents,
  ) {
    super(cfg);
    ev.onSignal('connecting', '');
    this.startPeer();
  }

  get cameraConnected(): boolean {
    return !!this.conn && this.conn.open;
  }

  protected peerId(): string {
    return tvPeerId(this.room);
  }

  protected onPeerCreated(peer: Peer): void {
    peer.on('connection', (conn) => this.accept(conn));
  }

  protected onPeerOpen(): void {
    this.takenRetries = 0;
    this.ev.onSignal('ready', '');
  }

  protected onPeerDown(): void {
    this.ev.onSignal('lost', '');
  }

  protected onPeerError(type: string, message: string): void {
    if (type === 'unavailable-id') {
      // Usually our own previous page still letting go of the code; give it a
      // moment before deciding somebody else really has it.
      this.takenRetries++;
      if (this.takenRetries > 3) {
        this.closed = true;
        this.ev.onRoomTaken();
      }
      return;
    }
    if (type === 'browser-incompatible') {
      this.closed = true;
      this.ev.onSignal('unsupported', message);
      return;
    }
    if (type === 'peer-unavailable') return;
    this.ev.onSignal('lost', type);
  }

  private accept(conn: DataConnection): void {
    conn.on('open', () => {
      const previous = this.conn;
      this.conn = conn;
      if (previous && previous !== conn) {
        // A newer phone takes over as the camera.
        this.sendTo(previous, { t: 'bye', reason: 'replaced' });
        setTimeout(() => previous.close(), 250);
      }
      this.sendTo(conn, { t: 'welcome', v: PROTOCOL_VERSION });
      this.ev.onCamera(true);
    });
    conn.on('data', (data) => {
      if (this.conn !== conn) return;
      if (data instanceof ArrayBuffer) {
        this.ev.onPose(data);
      } else if (ArrayBuffer.isView(data)) {
        const view = data as ArrayBufferView;
        this.ev.onPose(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer);
      } else {
        const msg = parseMessage<CamMessage>(data);
        if (msg) this.ev.onMessage(msg);
      }
    });
    const gone = () => {
      if (this.conn !== conn) return;
      this.conn = null;
      this.ev.onCamera(false);
    };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  send(msg: TvMessage): void {
    if (this.conn) this.sendTo(this.conn, msg);
  }

  private sendTo(conn: DataConnection, msg: TvMessage): void {
    if (!conn.open) return;
    try {
      void conn.send(JSON.stringify(msg));
    } catch {
      // The connection is on its way out; its close handler takes it from here.
    }
  }

  destroy(): void {
    const conn = this.conn;
    this.conn = null;
    if (conn) conn.close();
    super.destroy();
  }
}

export type CamState =
  | 'connecting' // reaching the pairing service
  | 'calling' // looking for the TV
  | 'connected'
  | 'tv-offline' // no TV is showing this room code
  | 'replaced' // another phone took over
  | 'unsupported';

export interface CamEvents {
  onState(state: CamState, detail: string): void;
  onMessage(msg: TvMessage): void;
}

/** Phone side: connects to the TV showing a given room code and streams poses to it. */
export class CamLink extends LinkBase {
  private readonly id = camPeerId();
  private conn: DataConnection | null = null;
  private callTimer: ReturnType<typeof setTimeout> | null = null;
  private attemptTimer: ReturnType<typeof setTimeout> | null = null;
  private state: CamState = 'connecting';
  dropped = 0;

  constructor(
    readonly room: string,
    cfg: AppConfig,
    private readonly ev: CamEvents,
  ) {
    super(cfg);
    ev.onState('connecting', '');
    this.startPeer();
  }

  get connected(): boolean {
    return this.state === 'connected';
  }

  protected peerId(): string {
    return this.id;
  }

  protected onPeerOpen(): void {
    if (this.state === 'replaced') return;
    if (!this.conn) this.call();
  }

  protected onPeerDown(): void {
    // The pairing service dropped us. A live connection to the TV is direct
    // and keeps working; only finding the TV needs the service.
    if (!this.conn && this.state !== 'replaced') this.setState('connecting', '');
  }

  protected onPeerError(type: string, message: string): void {
    if (type === 'peer-unavailable') {
      this.dropConn();
      this.setState('tv-offline', '');
      this.callSoon(1500);
      return;
    }
    if (type === 'browser-incompatible') {
      this.closed = true;
      this.setState('unsupported', message);
      return;
    }
    if (!this.conn && this.state !== 'replaced') this.setState('connecting', type);
  }

  private setState(state: CamState, detail: string): void {
    this.state = state;
    this.ev.onState(state, detail);
  }

  private call(): void {
    const peer = this.peer;
    if (this.closed || !peer || peer.destroyed || peer.disconnected || this.state === 'replaced') return;
    this.dropConn();
    if (this.state !== 'tv-offline') this.setState('calling', '');
    const conn = peer.connect(tvPeerId(this.room), {
      reliable: false,
      serialization: 'raw',
      metadata: { v: PROTOCOL_VERSION },
    });
    this.conn = conn;
    this.attemptTimer = setTimeout(() => {
      if (this.conn === conn && !conn.open) {
        this.dropConn();
        this.callSoon(500);
      }
    }, CONNECT_TIMEOUT_MS);
    conn.on('open', () => {
      if (this.conn !== conn) return;
      this.clearAttemptTimer();
      this.setState('connected', '');
      this.send({ t: 'hello', v: PROTOCOL_VERSION, device: navigator.userAgent });
    });
    conn.on('data', (data) => {
      if (this.conn !== conn) return;
      const msg = parseMessage<TvMessage>(data);
      if (!msg) return;
      if (msg.t === 'bye') {
        this.dropConn();
        this.setState('replaced', '');
        return;
      }
      this.ev.onMessage(msg);
    });
    const gone = () => {
      if (this.conn !== conn) return;
      this.dropConn();
      if (this.state !== 'replaced') {
        this.setState('calling', '');
        this.callSoon(800);
      }
    };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  private callSoon(delayMs: number): void {
    if (this.closed || this.callTimer) return;
    this.callTimer = setTimeout(() => {
      this.callTimer = null;
      const peer = this.peer;
      if (peer && peer.open && !this.conn) this.call();
    }, delayMs);
  }

  private clearAttemptTimer(): void {
    if (this.attemptTimer) clearTimeout(this.attemptTimer);
    this.attemptTimer = null;
  }

  private dropConn(): void {
    this.clearAttemptTimer();
    const conn = this.conn;
    this.conn = null;
    if (conn) {
      try {
        conn.close();
      } catch {
        // Already closed.
      }
    }
  }

  /** Takes over as the camera again after another phone replaced this one. */
  reclaim(): void {
    if (this.state !== 'replaced') return;
    this.setState('calling', '');
    const peer = this.peer;
    if (peer && peer.open) this.call();
  }

  /** Sends one pose frame; returns false if it was skipped. */
  sendPose(buf: ArrayBuffer): boolean {
    const conn = this.conn;
    const channel = conn ? conn.dataChannel : null;
    if (!conn || !conn.open || !channel || channel.readyState !== 'open') return false;
    if (channel.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.dropped++;
      return false;
    }
    try {
      channel.send(buf);
      return true;
    } catch {
      return false;
    }
  }

  send(msg: CamMessage): void {
    const conn = this.conn;
    if (!conn || !conn.open) return;
    try {
      void conn.send(JSON.stringify(msg));
    } catch {
      // The connection is on its way out.
    }
  }

  destroy(): void {
    if (this.callTimer) clearTimeout(this.callTimer);
    this.callTimer = null;
    this.dropConn();
    super.destroy();
  }
}
