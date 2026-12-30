#!/usr/bin/env node
// Drives the built app in a real (headless) browser, the way a TV and a phone would.
//
//   npm run build && npm run e2e
//
// Checks:
//   bot      the game plays a round with its built-in robot player
//   pair     a "TV" tab and a "phone" tab find each other through the QR code;
//            a pretend player raises both hands and plays; the link survives
//            the TV reloading, either side losing its line to the pairing
//            service, going quiet without closing, and a second phone taking over
//   camera   the phone page finds a person in real camera pictures (a sample
//            photo played through the browser's fake camera), with the phone
//            upright and on its side, and contacts nobody but its own server.
//            Needs ffmpeg; skipped without it.
//   quick    (only when asked for) the short version of "pair": pair, play, and
//            find each other again after the TV reloads
//
// Everything above uses a pairing service started here, so it needs no
// internet. To try the real thing:
//
//   node scripts/e2e.mjs --cloud      "quick", through the public PeerJS service
//
// Options:  --only bot,pair,camera   --shots <folder>   --headed   --steps (print each step as it passes)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
};
const cloud = argv.includes('--cloud');
const only = option('only', cloud ? 'quick' : 'bot,pair,camera').split(',');
const shotDir = path.resolve(root, option('shots', 'test-results'));
const headed = argv.includes('--headed');
const showSteps = argv.includes('--steps');
const SAMPLE_PHOTO = 'https://storage.googleapis.com/mediapipe-assets/pose.jpg';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = (name) => path.join(shotDir, name);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function loadPlaywright() {
  try {
    const mod = await import('playwright');
    return mod.chromium ? mod : mod.default;
  } catch {
    // Not installed in this project; maybe it is installed globally.
  }
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    console.error('These checks need Playwright:\n  npm install --no-save playwright && npx playwright install chromium');
    process.exit(2);
  }
}

async function loadQrReader() {
  const mod = await import('jsqr');
  return mod.default && mod.default.default ? mod.default.default : mod.default || mod;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function startServer() {
  assert(existsSync(path.join(root, 'dist', 'index.html')), 'Nothing built yet. Run "npm run build" first.');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.mjs')], {
    env: { ...process.env, PORT: String(port), PUBLIC_URL: '', SIGNALING: cloud ? 'cloud' : '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  child.stderr.on('data', (chunk) => (log += chunk));
  for (let i = 0; i < 80; i++) {
    if (await canConnect(port)) return { base: `http://localhost:${port}`, stop: () => child.kill() };
    await sleep(100);
  }
  child.kill();
  throw new Error(`The server did not start:\n${log}`);
}

/** Collects anything a page complains about. */
function watch(page, name, problems) {
  page.on('pageerror', (err) => problems.push(`${name}: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // The body-tracking library writes its progress notes to the error log.
    if (/^(INFO|W\d{4}|I\d{4}): |^INFO: /.test(msg.text())) return;
    problems.push(`${name} console: ${msg.text()}`);
  });
}

/**
 * Puts a tap on a page's line to the pairing service, so a check can cut it
 * the way a blinking Wi-Fi does: the page sees its line close, the service
 * notices nothing and goes on believing the page is there.
 */
async function tapServiceLine(page) {
  const lines = [];
  await page.routeWebSocket(/\/peerjs\b/, (ws) => {
    const server = ws.connectToServer();
    const line = { ws, cut: false };
    // A close on one side is passed on to the other, as usual, until the line is cut.
    ws.onClose((code, reason) => {
      if (!line.cut) server.close({ code, reason });
    });
    server.onClose((code, reason) => {
      if (!line.cut) ws.close({ code, reason });
    });
    lines.push(line);
  });
  return {
    cutUnnoticed() {
      assert(lines.length > 0, 'the page has no line to the pairing service to cut');
      for (const line of lines.splice(0)) {
        line.cut = true;
        line.ws.close();
      }
    },
  };
}

/** A readable summary of either page, for failure messages. */
async function describe(page) {
  try {
    return await page.evaluate(() => {
      const m = window.motionArcade;
      const text = (id) => {
        const node = document.getElementById(id);
        return node ? node.textContent : undefined;
      };
      if (!m) {
        const cam = window.motionArcadeCam;
        return {
          link: text('link-pill'),
          tracking: text('track-pill'),
          perf: text('perf-pill'),
          progress: text('progress'),
          error: text('error'),
          state: cam && cam.state,
          redials: cam && cam.link ? cam.link.redials : undefined,
        };
      }
      const round = (v) => Math.round(v * 100) / 100;
      return {
        screen: m.screen,
        signal: m.signal,
        room: m.room,
        fps: Math.round(m.fps),
        phase: m.game.phase,
        score: m.game.score,
        sliced: m.game.sliced,
        launched: m.game.launched,
        timeLeft: round(m.game.timeLeft),
        present: m.tracker.present,
        poseRate: Math.round(m.tracker.poseRate),
        framing: m.tracker.framing,
        hands: m.tracker.hands.map((h) => ({ tracked: h.tracked, x: round(h.x), y: round(h.y) })),
        phone: m.phone,
        banner: text('banner'),
        status: text('pair-status'),
      };
    });
  } catch (err) {
    return { unavailable: String(err.message || err) };
  }
}

let checkStartedAt = Date.now();

async function until(page, what, predicate, timeoutMs = 15000, arg = undefined) {
  try {
    await page.waitForFunction(predicate, arg, { timeout: timeoutMs, polling: 100 });
  } catch {
    throw new Error(`Waited ${timeoutMs / 1000}s for ${what}.\n      ${JSON.stringify(await describe(page))}`);
  }
  if (showSteps) console.log(`        ${((Date.now() - checkStartedAt) / 1000).toFixed(1).padStart(5)}s  ${what}`);
}

/** Reads a QR code out of a screenshot, the way a phone camera would. */
async function readQr(page, selector, jsQR) {
  const png = await page.locator(selector).screenshot();
  const image = await page.evaluate(async (base64) => {
    const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const g = canvas.getContext('2d');
    g.drawImage(bitmap, 0, 0);
    return { width: canvas.width, height: canvas.height, data: Array.from(g.getImageData(0, 0, canvas.width, canvas.height).data) };
  }, png.toString('base64'));
  const found = jsQR(Uint8ClampedArray.from(image.data), image.width, image.height);
  return found ? found.data : null;
}

const results = [];

/** On GitHub, also puts the outcome where it shows up next to the run. */
function annotate(kind, title, text) {
  if (process.env.GITHUB_ACTIONS !== 'true') return;
  const data = (value) => String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const property = (value) => data(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
  console.log(`::${kind} title=${property(title)}::${data(text)}`);
}

async function check(name, run) {
  const started = Date.now();
  checkStartedAt = started;
  try {
    const note = await run();
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}${note ? `  (${note})` : ''}  [${seconds}s]`);
    annotate('notice', name, `Passed in ${seconds}s. ${note || ''}`);
  } catch (err) {
    results.push({ name, ok: false });
    console.log(`  FAIL  ${name}\n      ${String(err.message || err)}`);
    annotate('error', name, String(err.message || err));
  }
}

function skip(name, why) {
  results.push({ name, ok: true, skipped: true });
  console.log(`  SKIP  ${name}  (${why})`);
}

// ---------------------------------------------------------------- the checks

/** On the home screen, presses OK to choose the game that is lit up. */
async function pickGame(tv) {
  if ((await tv.evaluate(() => window.motionArcade.screen)) !== 'home') return;
  await tv.keyboard.press('Enter');
  await until(tv, 'OK to choose a game', () => window.motionArcade.screen !== 'home', 5000);
}

async function dodgeCheck(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const problems = [];
  watch(page, 'tv', problems);
  try {
    // With a mouse: the home screen offers both games, and Back returns to it.
    await page.goto(`${base}/?input=pointer`);
    await until(page, 'the home screen', () => window.motionArcade && window.motionArcade.screen === 'home', 10000);
    await page.screenshot({ path: shot('dodge-home.png') });
    await page.locator('#home .card').nth(1).click();
    await until(page, 'a click to choose Comet Dodge', () => window.motionArcade.screen === 'ready' && window.motionArcade.gameId === 'dodge', 5000);
    assert((await page.textContent('#logo')) === 'COMET DODGE', 'the first screen does not name the game');
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('dodge-ready.png') });
    await page.keyboard.press('Escape');
    await until(page, 'Back to return to the games', () => window.motionArcade.screen === 'home', 5000);

    // The robot plays a round.
    await page.goto(`${base}/?input=bot&game=dodge&seed=7`);
    await until(page, 'the round to start', () => window.motionArcade && window.motionArcade.screen === 'play', 10000);
    assert((await page.evaluate(() => window.motionArcade.gameId)) === 'dodge', 'the wrong game started');
    await until(page, 'the robot to clear six walls', () => window.motionArcade.game.passed >= 6, 45000);
    await page.screenshot({ path: shot('dodge-play.png') });
    const during = await page.evaluate(() => ({ walls: window.motionArcade.game.walls, passed: window.motionArcade.game.passed, fps: Math.round(window.motionArcade.fps) }));
    assert(during.walls === during.passed, `the robot hit ${during.walls - during.passed} of ${during.walls} walls`);
    await page.evaluate(() => {
      window.motionArcade.game.clock = 58;
    });
    await until(page, 'the results screen', () => window.motionArcade.screen === 'results', 12000);
    await page.waitForTimeout(2200);
    const shown = await page.evaluate(() => ({
      score: document.getElementById('res-score').textContent,
      label: document.getElementById('res-gems-label').textContent,
      real: window.motionArcade.game.results(),
    }));
    await page.screenshot({ path: shot('dodge-results.png') });
    assert(shown.score === String(shown.real.score), `results show ${shown.score}, the game says ${shown.real.score}`);
    assert(shown.label === 'walls cleared', `the results are labelled "${shown.label}"`);
    assert(problems.length === 0, problems.join('\n      '));
    return `${during.passed} of ${during.walls} walls cleared, score ${shown.real.score}, ${during.fps} pictures a second`;
  } finally {
    await context.close();
  }
}

async function botCheck(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const problems = [];
  watch(page, 'tv', problems);
  try {
    await page.goto(`${base}/?input=bot&seed=7`);
    await until(page, 'the round to start', () => window.motionArcade && window.motionArcade.screen === 'play', 10000);
    await until(page, 'the countdown to finish', () => window.motionArcade.game.phase === 'playing', 8000);
    await until(page, 'the robot to score 150 points', () => window.motionArcade.game.score >= 150, 45000);
    await page.screenshot({ path: shot('bot-play.png') });
    const during = await describe(page);

    // The silent video that keeps a TV's screensaver away must really be playing.
    const awake = await page.evaluate(() => {
      const video = document.querySelector('#stage video');
      return video ? { paused: video.paused, time: video.currentTime, ready: video.readyState } : null;
    });
    assert(awake && !awake.paused && awake.time > 0, `the keep-awake video is not playing: ${JSON.stringify(awake)}`);

    // The Android TV app passes remote buttons in through this hook.
    const hook = await page.evaluate(() => typeof window.motionArcadeCommand === 'function' && window.motionArcadeCommand('left'));
    assert(hook === false, 'the remote-button hook is missing or claimed a button it does not use');

    // Skip to the last seconds of the round.
    await page.evaluate(() => {
      window.motionArcade.game.clock = 56.5;
    });
    await until(page, 'the results screen', () => window.motionArcade.screen === 'results', 12000);
    await page.waitForTimeout(2200);
    const shown = await page.evaluate(() => ({
      score: document.getElementById('res-score').textContent,
      stars: document.querySelectorAll('#res-stars .on').length,
      real: window.motionArcade.game.results(),
    }));
    await page.screenshot({ path: shot('bot-results.png') });
    assert(shown.score === String(shown.real.score), `results show ${shown.score}, the game says ${shown.real.score}`);
    assert(shown.stars === shown.real.stars, `results show ${shown.stars} stars, the game says ${shown.real.stars}`);

    await until(page, 'a second round to start', () => window.motionArcade.game.phase === 'countdown', 12000);

    // With nobody playing or pressing anything for long enough, the screensaver is allowed again.
    assert((await page.evaluate(() => window.motionArcadeAwake)) === true, 'the game should be holding the screen awake while it is played');

    // A browser too old for the game is told so (here by asking for the notice directly).
    const notice = await page.evaluate(() => {
      window.motionArcadeBooted = false;
      window.motionArcadeTooOld();
      const box = document.getElementById('cannot-start');
      return box ? box.textContent : '';
    });
    assert(/too old/.test(notice), `the "browser too old" notice did not show: "${notice}"`);
    await page.screenshot({ path: shot('bot-too-old.png') });
    assert(problems.length === 0, problems.join('\n      '));
    return `score ${shown.real.score}, ${shown.real.stars} stars, ${during.fps} pictures a second`;
  } finally {
    await context.close();
  }
}

/** How the phone and the TV ended up reaching each other, such as "host/host" or "relay/relay". */
function routeOf(tv) {
  return tv.evaluate(async () => {
    const stats = await window.motionArcade.link.conn.peerConnection.getStats();
    let pair = null;
    stats.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId);
    });
    if (!pair) return 'unknown';
    const kind = (id) => (stats.get(id) || {}).candidateType || '?';
    return `${kind(pair.localCandidateId)}/${kind(pair.remoteCandidateId)}`;
  });
}

/**
 * The short version of the pairing check. With --cloud the two pages find
 * each other the way a real TV and phone do, through the public service.
 */
async function quickCheck(browser, base, devices, jsQR) {
  const tvContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const phoneContext = await browser.newContext({ ...devices['iPhone 14'] });
  const problems = [];
  try {
    const tv = await tvContext.newPage();
    watch(tv, 'tv', problems);
    const lines = [];
    tv.on('websocket', (ws) => lines.push(ws.url().replace(/\?.*/, '')));
    // No code in the address: the TV makes up its own, as it does at home.
    let started = Date.now();
    await tv.goto(`${base}/`);
    await until(tv, `the TV to reach the ${cloud ? 'public ' : ''}pairing service`, () => window.motionArcade && window.motionArcade.signal === 'ready', 40000);
    const registerMs = Date.now() - started;
    const room = await tv.evaluate(() => window.motionArcade.room);
    if (cloud) assert(lines.some((url) => /^wss:\/\/0\.peerjs\.com\//.test(url)), `the TV used ${lines.join(', ') || 'no line at all'} instead of the public service`);

    const scanned = await readQr(tv, '.qr-card', jsQR);
    assert(scanned === `${base}/cam.html?room=${room}`, `the QR code says ${scanned}`);
    const phone = await phoneContext.newPage();
    watch(phone, 'phone', problems);
    await phone.goto(`${scanned}&fake=1`);
    started = Date.now();
    await phone.click('#start');
    await until(tv, 'the TV to see the phone', () => ['home', 'ready'].includes(window.motionArcade.screen), 40000);
    await pickGame(tv);
    const pairMs = Date.now() - started;
    await until(phone, 'the phone to say it is connected', () => /Connected/.test(document.getElementById('link-pill').textContent));
    const route = await routeOf(tv);

    await until(tv, 'raised hands to start the game', () => window.motionArcade.screen === 'play', 12000);
    await until(tv, 'the pretend player to score', () => window.motionArcade.game.score >= 30, 45000);
    const playing = await describe(tv);
    assert(playing.poseRate >= 20, `only ${playing.poseRate} poses a second reached the TV`);
    await tv.screenshot({ path: shot('quick-tv-play.png') });

    // The TV page reloads and takes its old code again; the phone finds it by itself.
    started = Date.now();
    await tv.reload();
    await until(tv, 'the phone to reconnect after the TV reloaded', () => window.motionArcade && ['home', 'ready'].includes(window.motionArcade.screen), 60000);
    await pickGame(tv);
    const backMs = Date.now() - started;
    assert((await tv.evaluate(() => window.motionArcade.room)) === room, 'the TV did not keep its code over a reload');

    assert(problems.length === 0, problems.join('\n      '));
    const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
    return (
      `${cloud ? 'through 0.peerjs.com: ' : ''}the TV registered in ${seconds(registerMs)}, the phone was connected ${seconds(pairMs)} after its Start tap ` +
      `(route ${route}), ${playing.poseRate} poses a second, and it was back ${seconds(backMs)} after the TV reloaded`
    );
  } finally {
    await tvContext.close();
    await phoneContext.close();
  }
}

async function pairCheck(browser, base, devices, jsQR) {
  const room = 'TEST2';
  const tvContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const phoneContext = await browser.newContext({ ...devices['iPhone 14'] });
  const otherPhoneContext = await browser.newContext({ ...devices['iPhone 14'] });
  const problems = [];
  try {
    const tv = await tvContext.newPage();
    watch(tv, 'tv', problems);
    const tvLine = await tapServiceLine(tv);
    await tv.goto(`${base}/?room=${room}`);
    await until(tv, 'the TV to reach the pairing service', () => window.motionArcade && window.motionArcade.signal === 'ready');
    await tv.screenshot({ path: shot('pair-1-tv-waiting.png') });
    // Someone presses OK while the TV is still waiting for a phone. Nothing should come of it.
    await tv.keyboard.press('Enter');

    // Scan the code off the screen, as a phone would.
    const scanned = await readQr(tv, '.qr-card', jsQR);
    assert(scanned, 'the QR code on the TV could not be read');
    assert(scanned === `${base}/cam.html?room=${room}`, `the QR code says ${scanned}`);

    const phone = await phoneContext.newPage();
    watch(phone, 'phone', problems);
    const phoneLine = await tapServiceLine(phone);
    await phone.goto(scanned);
    await phone.screenshot({ path: shot('pair-2-phone-start.png') });
    assert((await phone.inputValue('#room')) === room, 'the phone page did not pick up the code from the link');
    // The pretend player stands in for the camera.
    await phone.goto(`${scanned}&fake=1`);
    // The card offers the back camera, and says which way to lean the phone for it.
    await phone.click('#lens-back');
    assert((await phone.evaluate(() => window.motionArcadeCam.lens)) === 'back', 'tapping Back did not choose the back camera');
    assert(/its back facing/.test(await phone.textContent('#tip-lean')), 'the tip did not change for the back camera');
    await phone.click('#lens-front');
    await phone.click('#start');

    await until(tv, 'the TV to see the phone', () => window.motionArcade.screen !== 'pair', 20000);
    const firstScreen = await tv.evaluate(() => window.motionArcade.screen);
    assert(firstScreen === 'home', `OK pressed before the phone connected chose a game by itself (screen "${firstScreen}")`);
    await tv.waitForTimeout(400);
    await tv.screenshot({ path: shot('pair-3a-tv-home.png') });
    // Right and left move between the games; OK chooses the first one.
    await tv.keyboard.press('ArrowRight');
    assert(await tv.evaluate(() => document.querySelectorAll('#home .card')[1].classList.contains('on')), 'the right arrow did not move to the second game');
    await tv.keyboard.press('ArrowLeft');
    await pickGame(tv);
    assert((await tv.evaluate(() => window.motionArcade.gameId)) === 'nova', 'OK on the first card did not choose Nova Slice');
    await until(phone, 'the phone to say it is connected', () => /Connected/.test(document.getElementById('link-pill').textContent));
    await tv.waitForTimeout(700);
    await tv.screenshot({ path: shot('pair-3-tv-ready.png') });
    await phone.screenshot({ path: shot('pair-4-phone-running.png') });

    // The phone page offers the front or the back camera.
    assert((await phone.evaluate(() => window.motionArcadeCam.lens)) === 'front', 'the phone did not begin on the front camera');
    // The remote's arrows choose a way to play.
    const styleNow = () => tv.evaluate(() => window.motionArcade.style);
    if ((await tv.evaluate(() => window.motionArcade.screen)) === 'ready') {
      const before = await styleNow();
      await tv.keyboard.press('ArrowRight');
      const after = await styleNow();
      assert(after !== before, `the right arrow did not change the way to play (still "${after}")`);
      await tv.keyboard.press('ArrowLeft');
      assert((await styleNow()) === before, 'the left arrow did not change it back');
    }

    await until(tv, 'raised hands to start the game', () => window.motionArcade.screen === 'play', 12000);
    await until(tv, 'the pretend player to score', () => window.motionArcade.game.score >= 30, 45000);
    await tv.screenshot({ path: shot('pair-5-tv-play.png') });
    const playing = await describe(tv);
    assert(playing.poseRate >= 20, `only ${playing.poseRate} poses a second reached the TV`);
    assert(playing.phone && playing.phone.engine === 'synthetic', 'the phone did not report its status');

    // The TV page reloads (a remote's Back button, a browser crash): the phone finds it again by itself.
    await tv.reload();
    await until(tv, 'the phone to reconnect after the TV reloaded', () => window.motionArcade && ['home', 'ready'].includes(window.motionArcade.screen), 25000);
    await pickGame(tv);
    await tv.keyboard.press('Enter'); // OK on the remote
    await until(tv, 'the remote to start a round', () => window.motionArcade.screen === 'play', 5000);

    // The TV's line to the pairing service drops without the service noticing
    // (the Wi-Fi blinks). The TV has to find its way back by itself.
    tvLine.cutUnnoticed();
    await until(tv, 'the TV to notice its line dropped', () => window.motionArcade.signal !== 'ready', 5000);
    await until(tv, 'the TV to be back with the pairing service', () => window.motionArcade.signal === 'ready', 10000);

    // The link to the phone goes quiet without closing, as it does when a
    // phone has slept. The phone has to notice and call again, which also
    // shows that the TV's re-made line takes calls.
    await tv.evaluate(() => {
      const conn = window.motionArcade.link.conn;
      window.quietConn = conn;
      conn.dataChannel.send = () => {}; // nothing from the TV gets out any more
    });
    await until(
      phone,
      'the phone to notice the quiet link and call again',
      () => window.motionArcadeCam.link.redials === 1 && window.motionArcadeCam.state === 'connected',
      15000,
    );
    await until(
      tv,
      'poses to arrive over the new connection',
      () =>
        window.motionArcade.link.conn !== window.quietConn &&
        window.motionArcade.link.cameraConnected &&
        window.motionArcade.tracker.frameAge(performance.now()) < 500,
      10000,
    );
    assert(!/took over/.test(await phone.textContent('#link-pill')), 'the phone was told another phone took over, but it only called again itself');

    // Now the phone's line drops unnoticed, and afterwards the TV reloads. The
    // phone has to find the TV again through its own re-made line.
    phoneLine.cutUnnoticed();
    await phone.waitForTimeout(5000);
    await tv.reload();
    await until(tv, 'the phone to find the TV again after losing its line', () => window.motionArcade && ['home', 'ready'].includes(window.motionArcade.screen), 25000);
    await pickGame(tv);
    await tv.keyboard.press('Enter');
    await until(tv, 'the remote to start a round again', () => window.motionArcade.screen === 'play', 5000);
    assert((await phone.evaluate(() => window.motionArcadeCam.link.redials)) === 1, 'the phone gave up on a healthy link');

    // A second phone takes over as the camera; the first one is told.
    const other = await otherPhoneContext.newPage();
    watch(other, 'second phone', problems);
    await other.goto(`${scanned}&fake=1&autostart=1`);
    await until(other, 'the second phone to connect', () => /Connected/.test(document.getElementById('link-pill').textContent), 20000);
    await until(phone, 'the first phone to step aside', () => /took over/.test(document.getElementById('link-pill').textContent), 10000);
    // The phone may have dimmed its screen by now to save battery; a first tap wakes it.
    await phone.mouse.click(195, 420);
    await phone.click('#link-pill');
    await until(other, 'the second phone to step aside in turn', () => /took over/.test(document.getElementById('link-pill').textContent), 15000);
    await until(phone, 'the first phone to be the camera again', () => /Connected/.test(document.getElementById('link-pill').textContent), 10000);

    // Both phones go away mid-game: the game pauses and says why.
    await other.close();
    await phone.close();
    await until(tv, 'the game to pause without a camera', () => /Camera paused/.test(document.getElementById('banner').textContent), 15000);
    await tv.screenshot({ path: shot('pair-6-tv-paused.png') });
    await tv.keyboard.press('Escape');
    await until(tv, 'the TV to return to pairing', () => window.motionArcade.screen === 'pair', 3000);

    assert(problems.length === 0, problems.join('\n      '));
    return `${playing.poseRate} poses a second, ${playing.fps} pictures a second`;
  } finally {
    await tvContext.close();
    await phoneContext.close();
    await otherPhoneContext.close();
  }
}

/** Turns the sample photo into short videos the browser's fake camera can play. */
function prepareCameraClips() {
  const folder = path.join(shotDir, 'fixtures');
  mkdirSync(folder, { recursive: true });
  const photo = path.join(folder, 'person.jpg');
  const clips = { upright: path.join(folder, 'upright.y4m'), sideways: path.join(folder, 'sideways.y4m') };
  if (existsSync(clips.upright) && existsSync(clips.sideways)) return clips;

  if (spawnSync('ffmpeg', ['-version']).status !== 0) return 'ffmpeg is not installed';
  if (!existsSync(photo) || statSync(photo).size < 1000) {
    const got = spawnSync('curl', ['-sSfL', '--max-time', '60', '-o', photo, SAMPLE_PHOTO]);
    if (got.status !== 0) return 'the sample photo could not be downloaded';
  }
  const fit = 'scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2';
  const make = (filter, out) =>
    spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', photo, '-t', '2', '-r', '15', '-vf', filter, '-pix_fmt', 'yuv420p', out]);
  if (make(fit, clips.upright).status !== 0) return 'ffmpeg could not make the test video';
  // A phone lying on its side: the person's head points at the right edge of the picture.
  if (make(`${fit},transpose=1`, clips.sideways).status !== 0) return 'ffmpeg could not make the test video';
  return clips;
}

async function cameraCheck(chromium, base, clip, label, expectedTurn) {
  const browser = await chromium.launch({
    headless: !headed,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${clip}`],
  });
  const problems = [];
  try {
    const room = 'CAM' + (expectedTurn === 0 ? '22' : '33');
    const tv = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
    watch(tv, 'tv', problems);
    await tv.goto(`${base}/?room=${room}`);
    await until(tv, 'the TV to reach the pairing service', () => window.motionArcade && window.motionArcade.signal === 'ready');

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
    watch(phone, 'phone', problems);
    // The camera page may talk to its own server and to nobody else.
    const outside = [];
    phone.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith(base) && !/^(data|blob):/.test(url)) outside.push(url);
    });
    // Keep hold of the graphics contexts the page makes, to take one away later.
    await phone.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      window.graphicsContexts = [];
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        const made = real.call(this, type, ...rest);
        if (made && /webgl/.test(type) && !window.graphicsContexts.includes(made)) window.graphicsContexts.push(made);
        return made;
      };
    });
    await phone.goto(`${base}/cam.html?room=${room}`);
    await phone.click('#start');
    await until(phone, 'the phone to find the person', () => /Tracking you/.test(document.getElementById('track-pill').textContent), 120000);
    await until(
      tv,
      'both hands to show up on the TV',
      () => window.motionArcade.tracker.present && window.motionArcade.tracker.hands.every((h) => h.tracked),
      20000,
    );
    await until(tv, 'the phone to report how it is doing', () => !!window.motionArcade.phone && window.motionArcade.phone.fps > 0, 10000);
    await tv.waitForTimeout(1500);
    await tv.screenshot({ path: shot(`camera-${label}-tv.png`) });
    await phone.screenshot({ path: shot(`camera-${label}-phone.png`) });

    const seen = await describe(tv);
    const [left, right] = seen.hands;
    // The person in the photo holds both arms straight out to the sides.
    assert(left.x < -1.5 && right.x > 1.5, `hands should be far out to each side: ${JSON.stringify(seen.hands)}`);
    assert(Math.abs(left.y) < 0.8 && Math.abs(right.y) < 0.8, `hands should be at shoulder height: ${JSON.stringify(seen.hands)}`);
    assert(seen.phone.rotation === expectedTurn, `expected the picture to be turned ${expectedTurn} quarter turns, got ${seen.phone.rotation}`);
    let extra = '';
    if (expectedTurn === 0) {
      // The browser takes the tracking engine's graphics away, as phones do with
      // pages left in the background. Tracking has to come back by itself, the
      // same way as before, and without that being written down as a preference.
      const lost = await phone.evaluate(() => {
        const live = window.graphicsContexts.filter((gl) => !gl.isContextLost());
        const gl = live[live.length - 1];
        const ext = gl && gl.getExtension('WEBGL_lose_context');
        if (!ext) return false;
        window.posesBeforeLoss = window.motionArcadeCam.engineStarts;
        ext.loseContext();
        return true;
      });
      assert(lost, 'could not take the graphics context away');
      await until(phone, 'the tracking engine to be made again', () => window.motionArcadeCam.engineStarts > window.posesBeforeLoss, 60000);
      await until(phone, 'the phone to find the person again', () => /Tracking you/.test(document.getElementById('track-pill').textContent), 60000);
      await until(
        tv,
        'both hands to show up again after the graphics were lost',
        () => window.motionArcade.tracker.present && window.motionArcade.tracker.hands.every((h) => h.tracked),
        20000,
      );
      const afterLoss = await describe(tv);
      assert(afterLoss.phone.engine === seen.phone.engine, `tracking came back as ${afterLoss.phone.engine}, it was ${seen.phone.engine}`);
      const saved = await phone.evaluate(() => window.localStorage.getItem('ma.cam.engine'));
      assert(saved !== 'CPU', 'losing the graphics once was remembered as "always use the processor"');

      // Tapping the speed label swaps the graphics chip for the processor (or back), and the choice sticks.
      const before = seen.phone.engine;
      const wanted = before.endsWith('/GPU') ? 'lite/CPU' : 'lite/GPU';
      await phone.click('#perf-pill');
      await until(tv, `tracking to switch from ${before} to ${wanted}`, (name) => !!window.motionArcade.phone && window.motionArcade.phone.engine === name, 60000, wanted);
      await until(
        tv,
        'both hands to show up again after the switch',
        () => window.motionArcade.tracker.present && window.motionArcade.tracker.hands.every((h) => h.tracked),
        20000,
      );
      const remembered = await phone.evaluate(() => window.localStorage.getItem('ma.cam.engine'));
      assert(remembered === wanted.split('/')[1], `the phone should remember its choice, but stored ${remembered}`);
      // Shutting down the first engine is when the tracking library tries to send its usage report.
      const blocked = await phone.evaluate(() => window.motionArcadeCam.blockedReports);
      assert(blocked >= 1, 'expected the tracking library to try to send a usage report, and the page to stop it');
      await phone.reload();
      await phone.click('#start');
      await until(tv, 'the phone to come back using the remembered choice', (name) => !!window.motionArcade.phone && window.motionArcade.phone.engine === name && window.motionArcade.phone.fps > 0, 60000, wanted);
      const after = await describe(tv);
      extra = `; after a tap ${after.phone.engine} at ${after.phone.inferMs} ms each`;
    }
    assert(outside.length === 0, `the camera page contacted: ${[...new Set(outside)].join(', ')}`);
    assert(problems.length === 0, problems.join('\n      '));
    return `${seen.phone.fps} pictures a second, ${seen.phone.inferMs} ms each, ${seen.phone.engine}, framing "${seen.framing}"${extra}`;
  } finally {
    await browser.close();
  }
}

// ----------------------------------------------------------------------- run

mkdirSync(shotDir, { recursive: true });
const playwright = await loadPlaywright();
const jsQR = await loadQrReader();
const server = await startServer();
console.log(`Motion Arcade end-to-end checks (${server.base}${cloud ? ', public pairing service' : ''})`);

const browser = await playwright.chromium.launch({
  headless: !headed,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
try {
  if (only.includes('quick')) {
    const name = cloud ? 'A phone pairs with the TV through the public pairing service' : 'A phone pairs with the TV (quick check)';
    await check(name, () => quickCheck(browser, server.base, playwright.devices, jsQR));
  }
  if (only.includes('bot')) await check('The game plays a round with the robot player', () => botCheck(browser, server.base));
  if (only.includes('bot')) await check('The home screen offers both games and the robot plays Comet Dodge', () => dodgeCheck(browser, server.base));
  if (only.includes('pair')) {
    await check('A phone pairs with the TV and a pretend player plays', () => pairCheck(browser, server.base, playwright.devices, jsQR));
  }
} finally {
  await browser.close();
}

if (only.includes('camera')) {
  const clips = prepareCameraClips();
  if (typeof clips === 'string') {
    skip('The phone finds a real person through its camera', clips);
  } else {
    await check('The phone finds a real person through its camera', () => cameraCheck(playwright.chromium, server.base, clips.upright, 'upright', 0));
    await check('A phone lying on its side still gives an upright player', () =>
      cameraCheck(playwright.chromium, server.base, clips.sideways, 'sideways', 1),
    );
  }
}

server.stop();
const failed = results.filter((r) => !r.ok).length;
writeFileSync(shot('summary.json'), JSON.stringify(results, null, 2));
console.log(failed ? `\n${failed} check(s) failed. Screenshots are in ${shotDir}` : `\nAll checks passed. Screenshots are in ${shotDir}`);
process.exit(failed ? 1 : 0);
