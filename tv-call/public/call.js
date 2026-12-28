// Connections between the three devices. Every media flow is one-way and has
// its own RTCPeerConnection, always offered by the sending side:
//   camera -> guest  video + audio
//   guest  -> tv     video + audio
//   camera -> tv     video only (the small self view)
const RETRY_MS = 15_000;

export const randomId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
};

// The room lives in the URL fragment, which browsers never send to the server.
export function roomFromUrl({ create = false } = {}) {
  let room = location.hash.slice(1);
  try { room = room || localStorage.getItem('room') || ''; } catch {}
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(room)) room = create ? randomId() : '';
  if (room) {
    try { localStorage.setItem('room', room); } catch {}
    history.replaceState(null, '', '#' + room);
  }
  return room;
}

export async function keepAwake() {
  const lock = async () => {
    if (document.visibilityState !== 'visible') return;
    try { await navigator.wakeLock?.request('screen'); } catch {}
  };
  document.addEventListener('visibilitychange', lock);
  await lock();
}

/**
 * sendTo: { role: () => MediaStreamTrack[] }
 * Events: 'peers' (Set of roles), 'stream' {role, stream|null}, 'state' {role, state},
 *         'data' {role, data}, 'server' boolean, 'replaced'
 */
export class Call extends EventTarget {
  constructor({ role, room, sendTo = {} }) {
    super();
    Object.assign(this, { role, room, sendTo });
    this.id = randomId();
    this.peers = new Map(); // role -> id, as last announced by the server
    this.out = new Map();
    this.in = new Map();
    this.backoff = 500;
    this.ended = false;
    addEventListener('pagehide', () => this.bye());
    // Coming back from the back/forward cache or a tab switch.
    addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
    this.connect();
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  post(msg) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  sendData(role, data) { this.post({ type: 'to', role, data: { kind: 'app', data } }); }

  connect() {
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws');
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = 500;
      this.post({ type: 'join', role: this.role, room: this.room, id: this.id });
    };
    ws.onmessage = (e) => this.receive(JSON.parse(e.data));
    ws.onclose = (e) => {
      if (this.ended) return;
      this.emit('server', false);
      if (e.code === 4001) {
        this.end();
        this.emit('replaced');
        return;
      }
      setTimeout(() => this.ended || this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 10_000);
    };
  }

  receive(msg) {
    if (msg.type === 'joined') {
      this.iceServers = msg.iceServers;
      this.peers = new Map(msg.peers.map((p) => [p.role, p.id]));
      this.emit('server', true);
      this.emit('peers', new Set(this.peers.keys()));
      for (const role of this.peers.keys()) this.offerTo(role);
    } else if (msg.type === 'peer') {
      this.peers.set(msg.role, msg.id);
      this.emit('peers', new Set(this.peers.keys()));
      this.offerTo(msg.role);
    } else if (msg.type === 'left') {
      this.peers.delete(msg.role);
      this.emit('peers', new Set(this.peers.keys()));
      // Without a bye it may only be a signalling blip, so let media carry on.
      if (msg.bye) { this.drop(this.out, msg.role); this.drop(this.in, msg.role); }
    } else if (msg.type === 'from') {
      const { kind } = msg.data;
      if (kind === 'app') this.emit('data', { role: msg.role, data: msg.data.data });
      else if (kind === 'offer') this.answer(msg.role, msg.id, msg.data).catch(console.error);
      else this.signal(msg.role, msg.data).catch(console.error);
    }
  }

  newLink(map, role, session, peerId) {
    this.drop(map, role);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const link = { pc, session, peerId, pending: [], timer: null };
    map.set(role, link);
    const from = map === this.out ? 'sender' : 'receiver';
    pc.onicecandidate = (e) => {
      if (e.candidate) this.post({ type: 'to', role, data: { kind: 'ice', from, session, candidate: e.candidate } });
    };
    pc.onconnectionstatechange = () => {
      if (map.get(role) !== link) return;
      this.emit('state', { role, state: pc.connectionState });
      if (pc.connectionState === 'connected') clearTimeout(link.timer);
      if (pc.connectionState === 'failed') {
        this.drop(map, role);
        if (map === this.out) this.offerTo(role);
      }
    };
    return link;
  }

  drop(map, role) {
    const link = map.get(role);
    if (!link) return;
    map.delete(role);
    clearTimeout(link.timer);
    link.pc.close();
    if (map === this.in) this.emit('stream', { role, stream: null });
  }

  async offerTo(role) {
    if (!this.sendTo[role] || !this.peers.has(role) || this.ended) return;
    const peerId = this.peers.get(role);
    const existing = this.out.get(role);
    // The same page reconnected to the server and its media is still flowing.
    if (existing?.peerId === peerId && existing.pc.connectionState === 'connected') return;

    const session = randomId();
    const link = this.newLink(this.out, role, session, peerId);
    link.timer = setTimeout(() => {
      if (this.out.get(role) !== link) return;
      this.drop(this.out, role);
      this.offerTo(role);
    }, RETRY_MS);
    const stream = new MediaStream();
    for (const track of this.sendTo[role]()) link.pc.addTrack(track, stream);
    try {
      await link.pc.setLocalDescription(await link.pc.createOffer());
      this.post({ type: 'to', role, data: { kind: 'offer', session, sdp: link.pc.localDescription.sdp } });
    } catch (err) {
      if (this.out.get(role) === link) console.error(err); // otherwise superseded; the retry timer covers it
    }
  }

  async answer(role, peerId, { session, sdp }) {
    const link = this.newLink(this.in, role, session, peerId);
    link.pc.ontrack = (e) => this.emit('stream', { role, stream: e.streams[0] });
    await link.pc.setRemoteDescription({ type: 'offer', sdp });
    await this.flush(link);
    await link.pc.setLocalDescription(await link.pc.createAnswer());
    this.post({ type: 'to', role, data: { kind: 'answer', session, sdp: link.pc.localDescription.sdp } });
  }

  async signal(role, data) {
    const map = data.kind === 'answer' || data.from === 'receiver' ? this.out : this.in;
    const link = map.get(role);
    if (!link || link.session !== data.session) return; // left over from an earlier attempt
    if (data.kind === 'answer') {
      await link.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
      await this.flush(link);
    } else if (link.pc.remoteDescription) {
      await link.pc.addIceCandidate(data.candidate);
    } else {
      link.pending.push(data.candidate);
    }
  }

  async flush(link) {
    for (const c of link.pending.splice(0)) await link.pc.addIceCandidate(c);
  }

  // Swap the live track (e.g. front/back camera) without renegotiating.
  async replaceTrack(track) {
    await Promise.all([...this.out.values()].flatMap(({ pc }) =>
      pc.getSenders().filter((s) => s.track?.kind === track.kind).map((s) => s.replaceTrack(track))));
  }

  bye() { this.post({ type: 'bye' }); }

  end() {
    if (this.ended) return;
    this.ended = true;
    this.bye();
    for (const role of [...this.out.keys()]) this.drop(this.out, role);
    for (const role of [...this.in.keys()]) this.drop(this.in, role);
    this.ws.close();
  }
}
