// Serves the pages and relays call setup messages. Audio and video never pass
// through here: they go device to device (or via TURN, if configured).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';

const ROLES = new Set(['tv', 'camera', 'guest']);
const ROOM = /^[A-Za-z0-9_-]{16,64}$/;
export const REPLACED = 4001;

const FILES = {
  '/': ['index.html', 'text/html'],
  '/tv': ['tv.html', 'text/html'],
  '/camera': ['camera.html', 'text/html'],
  '/join': ['join.html', 'text/html'],
};
for (const f of ['call.js', 'voice.js', 'tv.js', 'camera.js', 'join.js']) FILES['/' + f] = [f, 'text/javascript'];
FILES['/style.css'] = ['style.css', 'text/css'];

export function iceServers(env = process.env) {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (env.TURN_URLS) {
    servers.push({
      urls: env.TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean),
      username: env.TURN_USERNAME,
      credential: env.TURN_CREDENTIAL,
    });
  }
  return servers;
}

async function handle(req, res) {
  const path = req.url.split('?')[0];
  if (path === '/healthz') return res.end('ok');
  if (path === '/qr' && req.method === 'POST') {
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 500) return res.writeHead(413).end();
    }
    if (!text) return res.writeHead(400).end();
    const svg = await QRCode.toString(text, { type: 'svg', margin: 2 });
    return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(svg);
  }
  const file = FILES[path];
  if (!file) return res.writeHead(404).end('Not found');
  const body = await readFile(new URL('./public/' + file[0], import.meta.url));
  res.writeHead(200, {
    'content-type': file[1] + '; charset=utf-8',
    'cache-control': 'no-cache',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
}

export function createServer({ env = process.env } = {}) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
  const rooms = new Map(); // room -> Map(role -> socket)

  const send = (ws, msg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));

  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});

    const others = () => [...(rooms.get(ws.room) ?? [])].filter(([, s]) => s !== ws);
    const leave = (bye) => {
      const room = rooms.get(ws.room);
      // A replaced socket must not announce its successor as gone.
      if (!room || room.get(ws.role) !== ws) return;
      room.delete(ws.role);
      for (const s of room.values()) send(s, { type: 'left', role: ws.role, id: ws.id, bye });
      if (!room.size) rooms.delete(ws.room);
    };

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'join' && !ws.role) {
        if (!ROLES.has(msg.role) || !ROOM.test(msg.room) || typeof msg.id !== 'string' || msg.id.length > 64) {
          return ws.close(1008, 'bad join');
        }
        Object.assign(ws, { room: msg.room, role: msg.role, id: msg.id });
        if (!rooms.has(ws.room)) rooms.set(ws.room, new Map());
        const room = rooms.get(ws.room);
        const previous = room.get(ws.role);
        room.set(ws.role, ws);
        previous?.close(REPLACED, 'replaced');
        send(ws, {
          type: 'joined',
          iceServers: iceServers(env),
          peers: others().map(([role, s]) => ({ role, id: s.id })),
        });
        for (const [, s] of others()) send(s, { type: 'peer', role: ws.role, id: ws.id });
      } else if (msg.type === 'to' && ws.role) {
        const target = rooms.get(ws.room)?.get(msg.role);
        if (target && target !== ws) send(target, { type: 'from', role: ws.role, id: ws.id, data: msg.data });
      } else if (msg.type === 'bye') {
        leave(true);
      }
    });
    ws.on('close', () => leave(false));
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 25_000);
  server.on('close', () => clearInterval(heartbeat));
  server.stop = () => {
    for (const ws of wss.clients) ws.terminate();
    server.close();
    server.closeAllConnections();
  };
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => {
    console.log(`tv-call on http://localhost:${port}`);
    if (!process.env.TURN_URLS) console.log('No TURN server set: some mobile networks will not connect. See README.');
  });
}
