// Three real browser pages on a real call, with Chromium's fake camera and mic.
// Needs Playwright: node test/call.e2e.cjs [screenshot-dir]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const { createServer } = await import('../server.js');
  const server = createServer({ env: {} }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const errors = [];
  const open = async (path, viewport) => {
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${path}: ${e}`));
    page.on('console', (m) => m.type() === 'error' && !/favicon|404/.test(m.text()) && errors.push(`${path}: ${m.text()}`));
    await page.goto(base + path);
    return page;
  };
  const playing = (page, id, not = '') => page.waitForFunction(([i, old]) => {
    const v = document.getElementById(i);
    return v.srcObject && v.srcObject.id !== old && v.videoWidth > 0 && v.currentTime > 0.5 && !v.paused;
  }, [id, not], { timeout: 20_000 });
  const streamId = (page, id) => page.evaluate((i) => document.getElementById(i).srcObject.id, id);
  const kinds = (page, id) => page.evaluate((i) => document.getElementById(i).srcObject.getTracks().map((t) => t.kind).sort().join(), id);
  const shot = (page, name) => process.argv[2] && page.screenshot({ path: `${process.argv[2]}/${name}.png` });

  try {
    const tv = await open('/tv', { width: 1280, height: 720 });
    await tv.keyboard.press('Enter'); // the remote's OK button
    await tv.waitForSelector('#qr svg');
    await shot(tv, 'tv-waiting');
    const room = new URL(tv.url()).hash;

    const cam = await open('/camera' + room, { width: 844, height: 390 });
    await cam.click('#go');
    await playing(tv, 'self');
    assert.equal(await kinds(tv, 'self'), 'video');

    let guest = await open('/join' + room, { width: 390, height: 844 });
    await guest.click('#go');
    await Promise.all([playing(tv, 'guest'), playing(guest, 'home')]);
    assert.equal(await kinds(tv, 'guest'), 'audio,video');
    assert.equal(await kinds(guest, 'home'), 'audio,video');
    assert.equal(await tv.evaluate(() => document.getElementById('guest').muted), false);
    console.log('ok  all three devices connected');

    // Chromium's fake mic beeps, which should register as the guest talking.
    await cam.waitForFunction(() => document.body.dataset.ducked === 'true', null, { timeout: 10_000 });
    console.log('ok  iPhone mic ducks when the guest makes sound');
    await Promise.all([shot(tv, 'tv-call'), shot(cam, 'camera'), shot(guest, 'guest')]);

    await cam.click('#flip');
    await cam.waitForFunction(() => !document.getElementById('flip').disabled);
    const before = await guest.evaluate(() => document.getElementById('home').currentTime);
    await guest.waitForFunction((t) => document.getElementById('home').currentTime > t + 1, before);
    console.log('ok  video continues after flipping the camera');

    const old = await streamId(tv, 'guest');
    await guest.close();
    guest = await open('/join' + room, { width: 390, height: 844 });
    await guest.click('#go');
    await Promise.all([playing(tv, 'guest', old), playing(guest, 'home')]);
    console.log('ok  guest can drop and rejoin');

    await tv.reload();
    await tv.click('#go');
    await Promise.all([playing(tv, 'guest'), playing(tv, 'self')]);
    console.log('ok  TV can restart mid-call');

    await guest.click('#end');
    await tv.waitForSelector('#wait:not([hidden])');
    console.log('ok  hanging up returns the TV to waiting');
    assert.deepEqual(errors, []);
  } finally {
    if (errors.length) console.error(errors);
    await browser.close();
    server.stop();
  }
})().catch((e) => { console.error(e); process.exit(1); });
