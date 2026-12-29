// Serves the built app together with its own pairing ("signaling") service,
// for running Motion Arcade yourself instead of on a static host.
//
//   npm run build && npm start
//
// PORT        port to listen on (default 8080)
// PUBLIC_URL  public https address of this server, if it sits behind a tunnel
//             or reverse proxy. The QR code on the TV then points phones there
//             (iPhones only allow camera access on https pages).
// SIGNALING   "cloud" to serve the pages only and let them use the public
//             PeerJS pairing service, as a plain static host would.
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { ExpressPeerServer } from 'peer';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (!existsSync(path.join(root, 'index.html'))) {
  console.error('Nothing to serve yet. Run "npm run build" first.');
  process.exit(1);
}

const port = Number(process.env.PORT) || 8080;
const publicUrl = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const signaling = (process.env.SIGNALING || '').trim() === 'cloud' ? 'cloud' : 'self';

const app = express();
const server = createServer(app);
app.disable('x-powered-by');

app.get('/config.json', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ signaling, ...(publicUrl ? { camUrl: `${publicUrl}/cam.html` } : {}) });
});

app.get('/healthz', (_req, res) => {
  res.type('text/plain').send('ok');
});

// Only pose coordinates ever pass between the phone and the TV, and they go
// directly between the two. This service just introduces them to each other.
if (signaling === 'self') app.use('/peerjs', ExpressPeerServer(server, { path: '/', proxied: !!publicUrl }));

app.use(
  express.static(root, {
    setHeaders(res, file) {
      // Hashed files never change; everything else is checked on every load.
      const hashed = file.includes(`${path.sep}assets${path.sep}`);
      res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  }),
);

server.listen(port, () => {
  console.log(`Motion Arcade is running on port ${port}${signaling === 'cloud' ? ', using the public pairing service' : ''}.`);
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) console.log(`  On your network: http://${net.address}:${port}/`);
    }
  }
  if (publicUrl) console.log(`  Phones are sent to: ${publicUrl}/cam.html`);
  else console.log('  Set PUBLIC_URL to an https address for this server so iPhones can use their camera.');
});
