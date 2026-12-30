// The phone page: turns an iPhone into the console's camera.
//
// It opens the camera, finds the player's body in each picture on the phone
// itself, and streams the resulting stick-figure points to the TV.
import '@fontsource-variable/fredoka/wght.css';
import './cam.css';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { loadConfig } from '../shared/config';
import { installErrorOverlay } from '../shared/errors';
import { BONES, LM, NUM_LANDMARKS } from '../shared/landmarks';
import { CamLink, type CamState } from '../shared/link';
import { FLAG_FRONT_CAMERA, FLAG_SYNTHETIC, MAX_POSES, createPoseFrame, encodePoseFrame } from '../shared/protocol';
import { ROOM_CODE_LENGTH, normalizeRoomCode } from '../shared/room';
import { storage } from '../shared/storage';
import { createPoseEngine, type Delegate, type ModelName, type PoseEngine } from './pose';
import { blockUsageReports, blockedReports } from './quiet';
import { SYNTHETIC_ASPECT, syntheticPose } from './synthetic';
import { UprightEstimator, applyTurn, turnedAspect } from './upright';

installErrorOverlay();
blockUsageReports();

const STORE_ROOM = 'ma.cam.room';
const STORE_CAMERA = 'ma.cam.lens';
const STORE_ENGINE = 'ma.cam.engine';
/** Tracking slower than this per picture (in ms) is worth trying the other way. */
const SLOW_TRACKING_MS = 40;
const WARM_UP_PICTURES = 20;
const JUDGE_AFTER_PICTURES = 60;
const DIM_AFTER_MS = 30000;
/** No new camera picture for this long, with the page in view, means the camera has stopped. */
const CAMERA_SILENT_MS = 3000;
const CAMERA_REOPEN_EVERY_MS = 6000;
/** "Connecting…" for longer than this deserves a word about why. */
const SLOW_CONNECT_MS = 8000;
const POSE_VALUES = NUM_LANDMARKS * 3;

const params = new URLSearchParams(window.location.search);
const fake = params.get('fake') === '1';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const els = {
  view: el<HTMLDivElement>('view'),
  video: el<HTMLVideoElement>('video'),
  overlay: el<HTMLCanvasElement>('overlay'),
  linkPill: el<HTMLButtonElement>('link-pill'),
  perfPill: el<HTMLButtonElement>('perf-pill'),
  trackPill: el<HTMLDivElement>('track-pill'),
  flip: el<HTMLButtonElement>('flip'),
  lensFront: el<HTMLButtonElement>('lens-front'),
  lensBack: el<HTMLButtonElement>('lens-back'),
  tipLean: el<HTMLLIElement>('tip-lean'),
  dimBtn: el<HTMLButtonElement>('dim-btn'),
  room: el<HTMLInputElement>('room'),
  start: el<HTMLButtonElement>('start'),
  progress: el<HTMLParagraphElement>('progress'),
  error: el<HTMLParagraphElement>('error'),
  dimText: el<HTMLSpanElement>('dim-text'),
};
const codeRow = els.room.parentElement as HTMLElement;
const overlayCtx = els.overlay.getContext('2d');

const configPromise = loadConfig();
const frame = createPoseFrame();
const rawPose = new Float32Array(POSE_VALUES);
const upright = new UprightEstimator();

let room = '';
let link: CamLink | null = null;
let linkState: CamState = 'connecting';
let linkStateSince = performance.now();
let engine: PoseEngine | null = null;
let stream: MediaStream | null = null;
let cameras: MediaDeviceInfo[] = [];
let cameraLabel = '';
let frontCamera = true;

let starting = false;
let running = false;
let switching = false;
let lens: 'front' | 'back' | 'wide' = ((): 'front' | 'back' | 'wide' => {
  const asked = params.get('camera') || storage.get(STORE_CAMERA);
  return asked === 'back' || asked === 'wide' ? asked : 'front';
})();
let dimmed = false;
let hasPose = false;
let lastTouchAt = performance.now();

let loopToken = 0;
let useVideoFrameCallback = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
let lastCallbackAt = 0;
let lastPictureAt = 0;
let lastReopenAt = -1e9;
let stalls = 0;
let lastVideoTime = -1;
let lastPublishAt = 0;
let detectFailures = 0;

let frames = 0;
let inferSum = 0;
let fps = 0;
let avgInferMs = 0;

// Body tracking can run on the phone's graphics chip or on its processor.
// Which is faster differs from phone to phone, so both get a fair try.
type EngineChoice = Delegate | 'auto';
const askedEngine = params.get('delegate');
let engineChoice: EngineChoice =
  askedEngine === 'cpu' ? 'CPU' : askedEngine === 'gpu' ? 'GPU' : savedEngine();
const engineSpeed: { GPU?: number; CPU?: number } = {};
let enginePictures = 0;
let engineMs = 0;
let changingEngine = false;
/** Ways of tracking that failed during this visit. They are not tried again unasked. */
let unusable: { GPU?: boolean; CPU?: boolean } = {};
let lastEngineFailureAt = -1e9;
let engineLost = false;

function savedEngine(): EngineChoice {
  const saved = storage.get(STORE_ENGINE);
  return saved === 'GPU' || saved === 'CPU' ? saved : 'auto';
}

let engineStarts = 0;

async function makeEngine(model: ModelName, delegate: EngineChoice, onProgress: (text: string) => void = () => {}): Promise<PoseEngine> {
  const made = await createPoseEngine({ model, delegate, numPoses: 1, onProgress, onLost: engineWasLost });
  engineStarts++;
  return made;
}

function resetEngineTiming(): void {
  enginePictures = 0;
  engineMs = 0;
  detectFailures = 0;
  lastPictureAt = performance.now();
}

// ---------------------------------------------------------------- start panel

function setProgress(text: string): void {
  els.progress.textContent = text;
}

function setError(text: string): void {
  els.error.textContent = text;
}

function describeError(err: unknown): string {
  const name = (err as { name?: string } | null)?.name || '';
  const message = (err as { message?: string } | null)?.message || String(err);
  if (name === 'InsecureContext') {
    return 'This page needs a secure (https) address before the camera can be used.';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return (
      'Camera access is blocked. Allow the camera for this site ' +
      '(Safari: tap the page-settings icon in the address bar, then Website Settings, then Camera), ' +
      'then tap Start camera again.'
    );
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No camera was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return 'The camera is busy. Close other apps that are using it and try again.';
  }
  return message;
}

function rememberRoomInUrl(code: string): void {
  // Keeps the code in the address, so a bookmark or Home Screen icon pairs straight away next time.
  try {
    const next = new URLSearchParams(window.location.search);
    next.delete('r');
    next.set('room', code);
    window.history.replaceState(null, '', `${window.location.pathname}?${next.toString()}`);
  } catch {
    // Not essential.
  }
}

async function start(): Promise<void> {
  if (starting || running) return;
  const code = normalizeRoomCode(els.room.value);
  if (!code) {
    codeRow.classList.add('missing');
    els.room.focus();
    return;
  }
  starting = true;
  els.start.disabled = true;
  setError('');
  setProgress('Starting…');
  room = code;
  storage.set(STORE_ROOM, room);
  rememberRoomInUrl(room);

  try {
    void keepAwake();
    // Ask for the camera first, so the permission prompt directly follows the tap.
    if (!fake) await openCamera(lens);
    const cfg = await configPromise;
    if (!link || link.room !== room) {
      if (link) link.destroy();
      link = new CamLink(room, cfg, {
        onState: (state) => {
          if (state !== linkState) linkStateSince = performance.now();
          linkState = state;
          renderLink();
        },
        onMessage: () => {},
      });
    }
    if (!fake && !engine) {
      const model: ModelName = params.get('model') === 'full' ? 'full' : 'lite';
      unusable = {};
      try {
        engine = await makeEngine(model, engineChoice, setProgress);
      } catch (err) {
        // A remembered choice that no longer works must not lock the player out.
        if (engineChoice === 'auto' || askedEngine) throw err;
        engineChoice = 'auto';
        storage.set(STORE_ENGINE, 'auto');
        engine = await makeEngine(model, 'auto', setProgress);
      }
    }
    resetEngineTiming();
    setProgress('');
    running = true;
    document.body.classList.add('running');
    lastTouchAt = performance.now();
    renderLink();
    if (fake) startSyntheticLoop();
    else startVideoLoop();
  } catch (err) {
    setProgress('');
    setError(describeError(err));
    stopCamera();
  } finally {
    starting = false;
    els.start.disabled = false;
  }
}

// --------------------------------------------------------------------- camera

function stopCamera(): void {
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
  }
  stream = null;
}

/** Which of the phone's cameras looks at the player. */
type Lens = 'front' | 'back' | 'wide';
const LENS_NAMES: Record<Lens, string> = { front: 'Front', back: 'Back', wide: 'Back, wide' };

function wideCamera(): MediaDeviceInfo | undefined {
  return cameras.find((c) => /ultra.?wide/i.test(c.label) && !/front/i.test(c.label));
}

function showLens(): void {
  els.lensFront.classList.toggle('on', lens === 'front');
  els.lensBack.classList.toggle('on', lens !== 'front');
  els.flip.textContent = `Camera: ${LENS_NAMES[lens]}`;
  els.tipLean.textContent =
    lens === 'front'
      ? 'Lean the phone against your TV stand, screen facing the room.'
      : 'Lean the phone against your TV stand, its back facing the room.';
}

async function openCamera(want: Lens): Promise<void> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const err = new Error('insecure context');
    err.name = 'InsecureContext';
    throw err;
  }
  stopCamera(); // iOS allows one open camera at a time
  const height = Number(params.get('res')) || 480;
  const size: MediaTrackConstraints = {
    // 4:3 uses the whole sensor: more of the room than a 16:9 crop.
    width: { ideal: Math.round((height * 4) / 3) },
    height: { ideal: height },
    frameRate: { ideal: Number(params.get('fps')) || 30 },
  };
  const wide = want === 'wide' ? wideCamera() : undefined;
  const pick: MediaTrackConstraints = wide
    ? { deviceId: { exact: wide.deviceId } }
    : { facingMode: want === 'front' ? 'user' : { exact: 'environment' } };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { ...size, ...pick }, audio: false });
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw err;
    // No such camera on this device: any camera is better than none.
    stream = await navigator.mediaDevices.getUserMedia({ video: size, audio: false });
  }
  const track = stream.getVideoTracks()[0];
  const settings = track.getSettings ? track.getSettings() : {};
  cameraLabel = track.label || 'Camera';
  frontCamera = settings.facingMode
    ? settings.facingMode === 'user'
    : !/back|rear|environment/i.test(cameraLabel);
  // Say which camera is really open, whatever was asked for.
  if (settings.facingMode || /front|back|rear/i.test(cameraLabel)) {
    lens = frontCamera ? 'front' : wide ? 'wide' : 'back';
  } else {
    lens = want;
  }
  els.view.classList.toggle('mirror', frontCamera);
  els.video.srcObject = stream;
  await els.video.play();

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    cameras = devices.filter((d) => d.kind === 'videoinput' && !!d.deviceId);
  } catch {
    cameras = [];
  }
  els.flip.hidden = cameras.length < 2;
  showLens();
}

async function switchCamera(want: Lens, remember: boolean): Promise<void> {
  if (switching) return;
  switching = true;
  try {
    await openCamera(want);
    if (remember) storage.set(STORE_CAMERA, want);
  } catch {
    try {
      await openCamera('front');
    } catch (err) {
      setError(describeError(err));
    }
  } finally {
    switching = false;
    lastVideoTime = -1;
    lastCallbackAt = lastPictureAt = performance.now();
  }
}

/** Front, back, and the wide back camera where the phone has one. */
function nextCamera(): void {
  if (switching) return;
  const next: Lens = lens === 'front' ? 'back' : lens === 'back' && wideCamera() ? 'wide' : 'front';
  void switchCamera(next, true);
}

/** The choice on the first card, before or after the camera is on. */
function chooseLens(want: Lens): void {
  if (running && !fake) {
    void switchCamera(want, true);
    return;
  }
  lens = want;
  storage.set(STORE_CAMERA, want);
  showLens();
}

interface WakeLockHandle {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}
let wakeLock: WakeLockHandle | null = null;
let wakeAsking = false;

/** Keeps the phone from locking itself while it is the camera. Safe to call again and again. */
async function keepAwake(): Promise<void> {
  const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockHandle> } };
  if (!nav.wakeLock || wakeLock || wakeAsking || document.visibilityState !== 'visible') return;
  wakeAsking = true;
  try {
    const lock = await nav.wakeLock.request('screen');
    wakeLock = lock;
    // Phones take it back by themselves now and then; `tick` asks again.
    lock.addEventListener('release', () => {
      if (wakeLock === lock) wakeLock = null;
    });
  } catch {
    wakeLock = null;
  } finally {
    wakeAsking = false;
  }
}

// ----------------------------------------------------------------- pose loop

function startVideoLoop(): void {
  const token = ++loopToken;
  const video = els.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
  const next = () => {
    if (useVideoFrameCallback && video.requestVideoFrameCallback) video.requestVideoFrameCallback(step);
    else window.requestAnimationFrame(step);
  };
  const step = () => {
    if (token !== loopToken || !running) return;
    lastCallbackAt = performance.now();
    stalls = 0;
    processVideoFrame();
    next();
  };
  lastCallbackAt = performance.now();
  next();
}

function processVideoFrame(): void {
  const video = els.video;
  if (switching || video.readyState < 2 || !video.videoWidth) return;
  if (!useVideoFrameCallback) {
    if (video.currentTime === lastVideoTime) return; // no new picture yet
    lastVideoTime = video.currentTime;
  }
  const t0 = performance.now();
  lastPictureAt = t0;
  if (!engine || changingEngine) return;
  let poses: NormalizedLandmark[][];
  try {
    poses = engine.detect(video, t0);
    detectFailures = 0;
  } catch (err) {
    detectFailures++;
    if (detectFailures === 5) void recoverEngine(err);
    return;
  }
  const inferMs = performance.now() - t0;

  let count = 0;
  for (let p = 0; p < poses.length && count < MAX_POSES; p++) {
    const landmarks = poses[p];
    if (!landmarks || landmarks.length < NUM_LANDMARKS) continue;
    const base = count * POSE_VALUES;
    for (let i = 0; i < NUM_LANDMARKS; i++) {
      const lm = landmarks[i];
      frame.data[base + i * 3] = lm.x;
      frame.data[base + i * 3 + 1] = lm.y;
      frame.data[base + i * 3 + 2] = typeof lm.visibility === 'number' ? lm.visibility : 1;
    }
    count++;
  }
  publish(count, video.videoWidth / video.videoHeight, t0, inferMs, frontCamera ? FLAG_FRONT_CAMERA : 0);
  drawOverlay(video.videoWidth, video.videoHeight);

  // Slow tracking is not a stopped camera: count from when this picture was done.
  lastPictureAt = performance.now();

  // Time it with someone in view, which is the work that matters during play.
  if (count > 0) {
    enginePictures++;
    if (enginePictures > WARM_UP_PICTURES) engineMs += inferMs;
    if (enginePictures >= WARM_UP_PICTURES + JUDGE_AFTER_PICTURES) judgeEngine();
  }
}

/** After a fair sample, decides whether the other way of tracking deserves a try. */
function judgeEngine(): void {
  if (!engine) return;
  const mine = engineMs / (enginePictures - WARM_UP_PICTURES);
  enginePictures = 0;
  engineMs = 0;
  engineSpeed[engine.delegate] = mine;
  if (engineChoice !== 'auto') return; // already settled, by the player or by an earlier comparison

  const other: Delegate = engine.delegate === 'GPU' ? 'CPU' : 'GPU';
  const theirs = engineSpeed[other];
  if (theirs === undefined) {
    if (mine > SLOW_TRACKING_MS && !unusable[other]) void changeEngine(other, false);
    return;
  }
  // Both have been timed: keep the faster one from now on.
  if (theirs < mine * 0.85) void changeEngine(other, true);
  else settleEngine(engine.delegate);
}

function settleEngine(delegate: Delegate): void {
  engineChoice = delegate;
  storage.set(STORE_ENGINE, delegate);
}

/** Swaps the tracking engine while the camera keeps running. */
async function changeEngine(to: Delegate, settle: boolean): Promise<void> {
  const old = engine;
  if (fake || !old || changingEngine || !running) return;
  changingEngine = true;
  engine = null;
  renderTracking();
  try {
    old.close();
  } catch {
    // Nothing to clean up.
  }
  try {
    try {
      engine = await makeEngine(old.model, to);
      if (settle) settleEngine(to);
    } catch {
      // It does not start on this phone today; go back and leave it be.
      unusable[to] = true;
      engine = await makeEngine(old.model, old.delegate);
    }
  } catch (err) {
    stopRunning(describeError(err));
  } finally {
    engineSwapDone();
  }
}

function engineSwapDone(): void {
  changingEngine = false;
  resetEngineTiming();
  if (!running && engine) {
    // The player left while this was loading.
    try {
      engine.close();
    } catch {
      // Nothing to clean up.
    }
    engine = null;
  }
  renderTracking();
}

/** The player tapped the speed label: use the other way from now on. */
function toggleEngine(): void {
  if (!engine || fake) return;
  void changeEngine(engine.delegate === 'GPU' ? 'CPU' : 'GPU', true);
}

/** The browser took the tracking engine's graphics away, as phones do with pages left in the background. */
function engineWasLost(): void {
  engineLost = true;
  // Making a new one only works with the page in view; otherwise wait for that.
  if (document.visibilityState === 'visible') void recoverEngine(null);
}

/**
 * Tracking stopped working after it had started. A fresh start usually cures
 * it; if the same way of tracking fails again soon, the other way takes over
 * for the rest of this visit. None of this is remembered for next time.
 */
async function recoverEngine(err: unknown): Promise<void> {
  const broken = engine;
  if (!broken || changingEngine || !running) return;
  const lost = engineLost;
  engineLost = false;
  if (!lost) {
    const now = performance.now();
    if (now - lastEngineFailureAt < 60000) unusable[broken.delegate] = true;
    lastEngineFailureAt = now;
  }
  const other: Delegate = broken.delegate === 'GPU' ? 'CPU' : 'GPU';
  const order = [broken.delegate, other].filter((delegate) => !unusable[delegate]);

  changingEngine = true;
  engine = null;
  renderTracking();
  try {
    broken.close();
  } catch {
    // Nothing to clean up.
  }
  try {
    for (const delegate of order) {
      try {
        engine = await makeEngine(broken.model, delegate);
        break;
      } catch {
        unusable[delegate] = true;
      }
    }
    if (!engine) {
      const detail = err ? ` (${describeError(err)})` : '';
      stopRunning(`Body tracking stopped working on this phone. Tap Start camera to try again.${detail}`);
    }
  } finally {
    engineSwapDone();
  }
}

function stopRunning(message: string): void {
  running = false;
  loopToken++;
  document.body.classList.remove('running');
  setDim(false);
  stopCamera();
  setError(message);
}

function startSyntheticLoop(): void {
  const token = ++loopToken;
  const began = performance.now();
  els.view.classList.add('mirror');
  cameraLabel = 'Synthetic player';
  const timer = window.setInterval(() => {
    if (token !== loopToken || !running) {
      window.clearInterval(timer);
      return;
    }
    const now = performance.now();
    lastCallbackAt = now;
    syntheticPose((now - began) / 1000, frame.data, 0);
    publish(1, SYNTHETIC_ASPECT, now, 4, FLAG_SYNTHETIC);
    drawOverlay(640, 480);
  }, 33);
}

/** Sends the poses currently in `frame.data` to the TV. */
function publish(count: number, aspect: number, time: number, inferMs: number, flags: number): void {
  const dt = lastPublishAt ? time - lastPublishAt : 33;
  lastPublishAt = time;
  hasPose = count > 0;
  if (hasPose) rawPose.set(frame.data.subarray(0, POSE_VALUES));

  const turn = hasPose ? upright.update(frame.data, 0, aspect, dt) : upright.turn;
  applyTurn(frame.data, 0, count * NUM_LANDMARKS, turn);

  frame.seq = (frame.seq + 1) & 0xffff;
  frame.time = time;
  frame.aspect = turnedAspect(aspect, turn);
  frame.inferMs = inferMs;
  frame.flags = flags;
  frame.numPoses = count;
  if (link) link.sendPose(encodePoseFrame(frame));

  frames++;
  inferSum += inferMs;
}

function drawOverlay(width: number, height: number): void {
  const canvas = els.overlay;
  const g = overlayCtx;
  if (!g) return;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  g.clearRect(0, 0, width, height);
  if (dimmed) return;
  if (fake) {
    g.fillStyle = '#0b0a24';
    g.fillRect(0, 0, width, height);
  }
  if (!hasPose) return;

  const x = (i: number) => rawPose[i * 3] * width;
  const y = (i: number) => rawPose[i * 3 + 1] * height;
  const seen = (i: number) => rawPose[i * 3 + 2] >= 0.4;
  const unit = Math.max(width, height);

  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = Math.max(3, unit / 130);
  g.strokeStyle = 'rgba(56, 232, 255, 0.95)';
  g.beginPath();
  for (const [a, b] of BONES) {
    if (!seen(a) || !seen(b)) continue;
    g.moveTo(x(a), y(a));
    g.lineTo(x(b), y(b));
  }
  g.stroke();

  g.fillStyle = '#ffffff';
  for (const i of [LM.LEFT_WRIST, LM.RIGHT_WRIST, LM.NOSE]) {
    if (!seen(i)) continue;
    g.beginPath();
    g.arc(x(i), y(i), unit / (i === LM.NOSE ? 45 : 60), 0, Math.PI * 2);
    g.fill();
  }
}

// --------------------------------------------------------------------- status

const LINK_TEXT: Record<CamState, (code: string) => string> = {
  connecting: () => 'Connecting…',
  calling: (code) => `Looking for TV ${code}…`,
  connected: () => 'Connected to your TV',
  'tv-offline': (code) => `No TV is showing code ${code}. Open the game on your TV.`,
  'no-route': (code) => `TV ${code} is not answering. Is it on, and on the same Wi-Fi as this phone?`,
  replaced: () => 'Another phone took over. Tap here to use this one.',
  unsupported: () => 'This browser cannot connect to the TV.',
};

function renderLink(): void {
  const good = linkState === 'connected';
  const stuck = linkState === 'connecting' && performance.now() - linkStateSince > SLOW_CONNECT_MS;
  const bad =
    stuck || linkState === 'tv-offline' || linkState === 'no-route' || linkState === 'replaced' || linkState === 'unsupported';
  const text = stuck
    ? "Cannot reach the pairing service. Check this phone's internet connection."
    : LINK_TEXT[linkState](room);
  const className = `pill${good ? ' good' : bad ? ' bad' : ''}`;
  if (els.linkPill.className !== className) els.linkPill.className = className;
  if (els.linkPill.textContent !== text) els.linkPill.textContent = text;
}

/** The camera has stopped handing over pictures although the page is in view. */
function cameraQuiet(now: number): boolean {
  return !fake && running && document.visibilityState === 'visible' && now - lastPictureAt > CAMERA_SILENT_MS;
}

function renderTracking(): void {
  const quiet = cameraQuiet(performance.now());
  if (quiet) hasPose = false;
  els.trackPill.className = `pill${hasPose ? ' good' : quiet ? ' bad' : ''}`;
  els.trackPill.textContent = quiet ? 'Restarting the camera…' : hasPose ? 'Tracking you' : 'Step into view';
  if (changingEngine) {
    els.perfPill.textContent = 'Switching…';
    return;
  }
  // Plain words for the two ways of tracking; tapping the label swaps them.
  const engineName = fake ? 'test player' : engine ? (engine.delegate === 'GPU' ? 'graphics chip' : 'processor') : '';
  els.perfPill.textContent = fps ? `${fps} fps${engineName ? ` · ${engineName}` : ''}` : '';
}

function setDim(on: boolean): void {
  dimmed = on;
  document.body.classList.toggle('dimmed', on);
}

function tick(): void {
  const now = performance.now();
  fps = frames;
  avgInferMs = frames ? inferSum / frames : 0;
  frames = 0;
  inferSum = 0;
  if (!running) return;

  renderTracking();
  renderLink();
  if (link) {
    link.send({
      t: 'status',
      fps,
      inferMs: Math.round(avgInferMs * 10) / 10,
      engine: fake ? 'synthetic' : engine ? `${engine.model}/${engine.delegate}` : 'starting',
      camera: cameraLabel,
      width: fake ? 640 : els.video.videoWidth,
      height: fake ? 480 : els.video.videoHeight,
      rotation: upright.turn,
      tracking: hasPose,
    });
  }

  const visible = document.visibilityState === 'visible';
  if (visible && !wakeLock) void keepAwake();
  // Lost while something else was going on; now is as good a time as any.
  if (visible && engineLost && !changingEngine) void recoverEngine(null);

  if (!fake && visible && !switching) {
    if (now - lastCallbackAt > 1500) {
      // Picture callbacks stopped arriving (some browsers stall them). Start
      // them again; if that does not help either, poll for pictures instead.
      if (++stalls >= 2) useVideoFrameCallback = false;
      if (els.video.paused) void els.video.play().catch(() => {});
      startVideoLoop();
    }
    if (!changingEngine && now - lastPictureAt > CAMERA_SILENT_MS && now - lastReopenAt > CAMERA_REOPEN_EVERY_MS) {
      // The camera itself went quiet. Phones pause it for a call or another
      // app, and do not always hand it back; opening it again does.
      lastReopenAt = now;
      void switchCamera(lens, false);
    }
  }

  if (dimmed) {
    const minute = Math.floor(now / 60000);
    els.dimText.textContent = `${linkState === 'connected' ? 'Connected' : 'Not connected'} · ${
      hasPose ? 'tracking' : 'no one in view'
    } · tap to wake`;
    els.dimText.style.transform = `translate(${((minute % 5) - 2) * 14}px, ${((minute % 3) - 1) * 14}px)`;
  } else if (linkState === 'connected' && now - lastTouchAt > DIM_AFTER_MS) {
    setDim(true); // saves battery and keeps the phone cool
  }
}

// --------------------------------------------------------------------- wiring

els.room.addEventListener('input', () => {
  const typed = els.room.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
  if (typed !== els.room.value) els.room.value = typed;
  if (normalizeRoomCode(typed)) codeRow.classList.remove('missing');
});
els.room.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    els.room.blur();
    void start();
  }
});
els.start.addEventListener('click', () => void start());
els.flip.addEventListener('click', nextCamera);
els.lensFront.addEventListener('click', () => chooseLens('front'));
els.lensBack.addEventListener('click', () => chooseLens('back'));
showLens();
els.perfPill.addEventListener('click', toggleEngine);
els.dimBtn.addEventListener('click', () => setDim(true));
els.linkPill.addEventListener('click', () => {
  if (link && linkState === 'replaced') link.reclaim();
});

window.addEventListener(
  'pointerdown',
  () => {
    lastTouchAt = performance.now();
    if (dimmed) setDim(false);
  },
  true,
);

document.addEventListener('visibilitychange', () => {
  const visible = document.visibilityState === 'visible';
  if (link) link.send({ t: 'paused', paused: !visible });
  if (!visible) return;
  void keepAwake();
  lastTouchAt = performance.now();
  if (!running || fake) return;
  // Pictures pause while the page is hidden; give them a moment to return.
  lastCallbackAt = lastPictureAt = performance.now();
  if (engineLost) void recoverEngine(null);
  const track = stream ? stream.getVideoTracks()[0] : null;
  if (!track || track.readyState === 'ended') {
    lastReopenAt = performance.now();
    void switchCamera(lens, false);
  } else if (els.video.paused) {
    void els.video.play().catch(() => {});
  }
});

window.addEventListener('pagehide', () => {
  if (link) link.send({ t: 'paused', paused: true });
  if (wakeLock) void wakeLock.release().catch(() => {});
});

const initialRoom =
  normalizeRoomCode(params.get('room')) ||
  normalizeRoomCode(params.get('r')) ||
  normalizeRoomCode(window.location.hash) ||
  normalizeRoomCode(storage.get(STORE_ROOM));
els.room.value = initialRoom;
els.flip.hidden = true;
window.setInterval(tick, 1000);

// A handle for the automated checks (scripts/e2e.mjs) and for poking around in a console.
(window as unknown as { motionArcadeCam?: unknown }).motionArcadeCam = {
  get link() {
    return link;
  },
  get state() {
    return linkState;
  },
  get engine() {
    return engine ? engine.delegate : null;
  },
  get lens() {
    return lens;
  },
  /** How many times a tracking engine has been started. */
  get engineStarts() {
    return engineStarts;
  },
  get blockedReports() {
    return blockedReports();
  },
};

if (params.get('autostart') === '1') void start();
