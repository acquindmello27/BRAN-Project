import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The installed version of the body-tracking library; see src/cam/pose.ts for why the pages need it. */
const trackingVersion = String(
  JSON.parse(readFileSync(here('./node_modules/@mediapipe/tasks-vision/package.json'), 'utf8')).version,
);

const DEV_SIGNAL_PORT = 9000;

/**
 * While developing, run a pairing ("signaling") server next to Vite, so a TV
 * tab and a phone tab on this computer can find each other without the
 * internet. The built site uses public/config.json or the bundled server.
 */
function devSignaling(): Plugin {
  return {
    name: 'motion-arcade-dev-signaling',
    apply: 'serve',
    async configureServer(server) {
      const { PeerServer } = await import('peer');
      PeerServer({ port: DEV_SIGNAL_PORT, path: '/peerjs' });
      server.middlewares.use((req, res, next) => {
        if (!req.url || req.url.split('?')[0] !== '/config.json') return next();
        res.setHeader('content-type', 'application/json');
        res.setHeader('cache-control', 'no-store');
        res.end(JSON.stringify({ signaling: { port: DEV_SIGNAL_PORT, path: '/peerjs' } }));
      });
    },
  };
}

export default defineConfig({
  // Relative paths, so the built site works from any folder (such as GitHub Pages).
  base: './',
  // (Not while running the unit tests, which need no servers.)
  plugins: process.env.VITEST ? [] : [devSignaling()],
  define: { __TRACKING_VERSION__: JSON.stringify(trackingVersion) },
  build: {
    // Old enough for the browser engines found in TVs.
    target: 'es2018',
    rolldownOptions: {
      input: {
        index: here('./index.html'),
        cam: here('./cam.html'),
      },
    },
  },
});
