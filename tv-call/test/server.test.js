import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createServer, iceServers, REPLACED } from '../server.js';

const ROOM = 'test-room-0123456789';

async function start(t) {
  const server = createServer({ env: {} }).listen(0);
  await once(server, 'listening');
  t.after(() => server.stop());
  const { port } = server.address();
  const join = async (role, id = role, room = ROOM) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    const queue = [];
    const waiting = [];
    ws.on('message', (m) => {
      const msg = JSON.parse(m);
      waiting.length ? waiting.shift()(msg) : queue.push(msg);
    });
    ws.next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiting.push(r)));
    ws.queue = queue;
    ws.post = (msg) => ws.send(JSON.stringify(msg));
    await once(ws, 'open');
    ws.post({ type: 'join', role, room, id });
    return ws;
  };
  return { port, join };
}

test('peers are announced and messages are relayed within the room only', async (t) => {
  const { join } = await start(t);
  const tv = await join('tv');
  assert.deepEqual((await tv.next()).peers, []);
  const stranger = await join('guest', 'x', 'another-room-0123456789');
  assert.deepEqual((await stranger.next()).peers, []);
  const cam = await join('camera');
  assert.deepEqual((await cam.next()).peers, [{ role: 'tv', id: 'tv' }]);
  assert.deepEqual(await tv.next(), { type: 'peer', role: 'camera', id: 'camera' });
  cam.post({ type: 'to', role: 'tv', data: 1 });
  assert.deepEqual(await tv.next(), { type: 'from', role: 'camera', id: 'camera', data: 1 });
  cam.post({ type: 'bye' });
  assert.deepEqual(await tv.next(), { type: 'left', role: 'camera', id: 'camera', bye: true });
  assert.equal(stranger.queue.length, 0);
});

test('a second device in the same role replaces the first without a false "left"', async (t) => {
  const { join } = await start(t);
  const tv = await join('tv');
  await tv.next();
  const first = await join('guest', 'g1');
  await tv.next();
  const closed = once(first, 'close');
  await join('guest', 'g2');
  assert.equal((await closed)[0], REPLACED);
  assert.deepEqual(await tv.next(), { type: 'peer', role: 'guest', id: 'g2' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(tv.queue.length, 0);
});

test('bad joins are refused and files outside the list are not served', async (t) => {
  const { join, port } = await start(t);
  const ws = await join('admin');
  assert.equal((await once(ws, 'close'))[0], 1008);
  assert.equal((await fetch(`http://localhost:${port}/server.js`)).status, 404);
  assert.equal((await fetch(`http://localhost:${port}/camera`)).status, 200);
  const qr = await fetch(`http://localhost:${port}/qr`, { method: 'POST', body: 'https://x.test' });
  assert.match(await qr.text(), /<svg/);
});

test('TURN settings come from the environment', () => {
  assert.equal(iceServers({}).length, 1);
  assert.deepEqual(iceServers({ TURN_URLS: 'turn:a, turns:b', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'c' })[1],
    { urls: ['turn:a', 'turns:b'], username: 'u', credential: 'c' });
});
