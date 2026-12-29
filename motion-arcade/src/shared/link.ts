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
const REJOIN_CHECK_MS = 1000;
/** The TV says "still here" to the phone this often. */
const PING_EVERY_MS = 1000;
/** The phone calls the TV again after hearing nothing from it for this long. */
const SILENT_MS = 4500;
/** ...or for this long after the page has been asleep, when a dead link is likely. */
const SILENT_AFTER_SLEEP_MS = 2500;
/** A timer that fires this late means the page was asleep (phone locked, another app in front). */
const SLEEP_GAP_MS = 3000;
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

/** Whether a Peer's own line to the pairing service is open; null if that cannot be told. */
function serviceLineOpen(peer: Peer): boolean | null {
  try {
    const line = (peer as unknown as { socket?: { _socket?: { readyState?: unknown } } }).socket;
    if (!line || !('_socket' in line)) return null;
    return !!line._socket && line._socket.readyState === 1;
  } catch {
    return null;
  }
}

/** Keeps one Peer registered with the pairing service, re-registering when the link to it drops. */
abstract class LinkBase {
  protected peer: Peer | null = null;
  protected closed = false;
  /** Registered with the pairing service, as far as anyone can tell. */
  protected signalUp = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private rejoinTimer: ReturnType<typeof setTimeout> | null = null;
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
    this.signalUp = false;
    peer.on('open', () => {
      if (this.peer === peer) this.markUp();
    });
    const down = () => {
      if (this.peer !== peer) return;
      this.signalUp = false;
      this.onPeerDown();
      this.scheduleRepair();
    };
    peer.on('disconnected', down);
    peer.on('close', down);
    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      this.onPeerError(errorType(err), String((err as Error)?.message || err));
      this.scheduleRepair();
    });
    this.onPeerCreated(peer);
  }

  private markUp(): void {
    this.clearRejoinTimer();
    this.retryDelay = RETRY_MIN_MS;
    this.signalUp = true;
    this.onPeerOpen();
  }

  /** Throws away the current Peer and registers again from scratch. */
  protected restartPeer(): void {
    this.clearRejoinTimer();
    const old = this.peer;
    this.peer = null;
    this.signalUp = false;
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
      if (!peer.destroyed && !peer.disconnected) return; // nothing is broken
      this.retryDelay = Math.min(RETRY_MAX_MS, this.retryDelay * 1.6);
      if (peer.destroyed) {
        this.restartPeer();
        return;
      }
      try {
        peer.reconnect();
      } catch {
        this.restartPeer();
        return;
      }
      this.watchRejoin(peer);
    }, this.retryDelay);
  }

  /**
   * After reconnecting, the library waits for the pairing service to say
   * "open". A service that never noticed the old line drop still remembers us:
   * it takes the new line without a word, and the library would wait for ever.
   * So once the new line has been up for a moment, count it as open.
   */
  private watchRejoin(peer: Peer): void {
    this.clearRejoinTimer();
    let seenUp = 0;
    const check = () => {
      this.rejoinTimer = null;
      if (this.closed || this.peer !== peer || peer.open || peer.disconnected || peer.destroyed) return;
      if (serviceLineOpen(peer) !== false) seenUp++;
      if (seenUp >= 2) this.markUp();
      else this.rejoinTimer = setTimeout(check, REJOIN_CHECK_MS);
    };
    this.rejoinTimer = setTimeout(check, REJOIN_CHECK_MS);
  }

  private clearRejoinTimer(): void {
    if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
    this.rejoinTimer = null;
  }

  destroy(): void {
    this.closed = true;
    this.signalUp = false;
    this.clearRejoinTimer();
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
  private readonly pingTimer: ReturnType<typeof setInterval>;

  constructor(
    readonly room: string,
    cfg: AppConfig,
    private readonly ev: HostEvents,
  ) {
    super(cfg);
    ev.onSignal('connecting', '');
    // A link can die without either end being told (the phone slept, the Wi-Fi
    // blinked). Hearing this regularly is how the phone knows it has not.
    this.pingTimer = setInterval(() => this.send({ t: 'ping' }), PING_EVERY_MS);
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
    // While waiting for our own code to come free, the service is reachable.
    this.ev.onSignal(this.takenRetries > 0 ? 'connecting' : 'lost', '');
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
        // A newer phone takes over as the camera. The same phone calling again,
        // because its old link went quiet, needs no telling.
        if (previous.peer !== conn.peer) this.sendTo(previous, { t: 'bye', reason: 'replaced' });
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
    clearInterval(this.pingTimer);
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
  | 'no-route' // the TV is there, but the two cannot reach each other
  | 'replaced' // another phone took over
  | 'unsupported';

export interface CamEvents {
  onState(state: CamState, detail: string): void;
  onMessage(msg: TvMessage): void;
}

/** Phone side: connects to the TV showing a given room code and streams poses to it. */
export class CamLink extends LinkBase {
  private conn: DataConnection | null = null;
  private callTimer: ReturnType<typeof setTimeout> | null = null;
  private attemptTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly watchTimer: ReturnType<typeof setInterval>;
  private state: CamState = 'connecting';
  /** Calls in a row that got no answer at all. */
  private unanswered = 0;
  /** When the TV was last heard on the current connection. */
  private heardAt = 0;
  /** The TV on the current connection says "still here" regularly. */
  private pinged = false;
  private watchedAt = Date.now();
  dropped = 0;
  /** How often a quiet link was given up and the TV called again. */
  redials = 0;

  constructor(
    readonly room: string,
    cfg: AppConfig,
    private readonly ev: CamEvents,
  ) {
    super(cfg);
    ev.onState('connecting', '');
    this.watchTimer = setInterval(() => this.watch(), 1000);
    this.startPeer();
  }

  get connected(): boolean {
    return this.state === 'connected';
  }

  protected peerId(): string {
    // A new name every time: the service may still be holding on to the last one.
    return camPeerId();
  }

  protected onPeerOpen(): void {
    if (this.state === 'replaced') return;
    // A call still waiting for its answer went out over the old line and may
    // have been lost with it, so make it again.
    if (!this.conn || !this.conn.open) this.call();
  }

  protected onPeerDown(): void {
    // The pairing service dropped us. A live connection to the TV is direct
    // and keeps working; only finding the TV needs the service.
    if (!this.conn && this.state !== 'replaced') this.setState('connecting', '');
  }

  protected onPeerError(type: string, message: string): void {
    if (type === 'peer-unavailable') {
      this.unanswered = 0;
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
    if (this.state !== 'tv-offline' && this.state !== 'no-route') this.setState('calling', '');
    const conn = peer.connect(tvPeerId(this.room), {
      reliable: false,
      serialization: 'raw',
      metadata: { v: PROTOCOL_VERSION },
    });
    this.conn = conn;
    this.attemptTimer = setTimeout(() => {
      if (this.conn !== conn || conn.open) return;
      // Neither an answer nor "no such TV". Either the two cannot reach each
      // other, or our line to the pairing service died without anyone
      // noticing. Starting over with a fresh line rules the second out.
      this.unanswered++;
      this.dropConn();
      this.setState(this.unanswered >= 2 ? 'no-route' : 'connecting', '');
      this.restartPeer();
    }, CONNECT_TIMEOUT_MS);
    conn.on('open', () => {
      if (this.conn !== conn) return;
      this.clearAttemptTimer();
      this.unanswered = 0;
      this.heardAt = Date.now();
      this.pinged = false;
      this.setState('connected', '');
      this.send({ t: 'hello', v: PROTOCOL_VERSION, device: navigator.userAgent });
    });
    conn.on('data', (data) => {
      if (this.conn !== conn) return;
      const msg = parseMessage<TvMessage>(data);
      if (!msg) return;
      this.heardAt = Date.now();
      if (msg.t === 'ping') {
        this.pinged = true;
        return;
      }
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
      if (this.conn || this.state === 'replaced') return;
      if (this.signalUp) this.call();
      else this.setState('connecting', ''); // the call goes out when the pairing service is back
    }, delayMs);
  }

  /** Notices a link that has gone quiet without closing, and calls the TV again. */
  private watch(): void {
    const now = Date.now();
    const slept = now - this.watchedAt > SLEEP_GAP_MS;
    this.watchedAt = now;
    // A TV page from before pings existed never sends one; leave its link alone.
    if (!this.conn || this.state !== 'connected' || !this.pinged) return;
    if (slept) {
      // Whatever arrived meanwhile has not been looked at yet. Give the TV a
      // short while to be heard before deciding.
      this.heardAt = Math.max(this.heardAt, now - (SILENT_MS - SILENT_AFTER_SLEEP_MS));
      return;
    }
    if (now - this.heardAt > SILENT_MS) {
      this.redials++;
      this.redial();
    }
  }

  /** Lets go of the connection to the TV, if there is one, and makes a new one. */
  private redial(): void {
    if (this.closed) return;
    this.dropConn();
    if (this.signalUp) this.call();
    else this.setState('connecting', '');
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
    this.redial();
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
    clearInterval(this.watchTimer);
    if (this.callTimer) clearTimeout(this.callTimer);
    this.callTimer = null;
    this.dropConn();
    super.destroy();
  }
}
