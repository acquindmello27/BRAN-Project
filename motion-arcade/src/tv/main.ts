// The TV screen: pairs with a phone, then runs the game with the player's
// movements as the controller.
import '@fontsource-variable/fredoka/wght.css';
import './tv.css';
import qrcode from 'qrcode-generator';
import { loadConfig, type AppConfig } from '../shared/config';
import { installErrorOverlay } from '../shared/errors';
import { BONES, LM } from '../shared/landmarks';
import { HostLink, type HostSignal } from '../shared/link';
import { createPoseFrame, decodePoseFrame, type CamMessage } from '../shared/protocol';
import { makeRoomCode, normalizeRoomCode } from '../shared/room';
import { storage } from '../shared/storage';
import { GameAudio } from './audio';
import { Avatar } from './avatar';
import { keepScreenAwake } from './awake';
import { clamp } from './filters';
import { CLASSIC, FIELD, NovaSlice, STYLES, type Style } from './games/nova-slice/game';
import { CometDodge, type Body } from './games/comet-dodge/game';
import { renderDodgeHud, renderDodgeMarker, renderDodgeWorld } from './games/comet-dodge/render';
import { clearTextCache, renderHud, renderWorld } from './games/nova-slice/render';
import { buildSprites } from './games/nova-slice/sprites';
import { HandFx } from './handfx';
import { BotInput, CameraInput, PointerInput, STAGE_H, STAGE_W, type MotionInput } from './input';
import { PlayerTracker, type FramingHint } from './tracker';
import { View } from './view';

installErrorOverlay();

type Screen = 'pair' | 'home' | 'ready' | 'play' | 'results';
type GameId = 'nova' | 'dodge';
const GAMES: { id: GameId; name: string; blurb: string }[] = [
  { id: 'nova', name: 'Nova Slice', blurb: 'Swipe your hands through flying star gems.' },
  { id: 'dodge', name: 'Comet Dodge', blurb: 'Step, lean and squat through the gaps.' },
];
const STORE_GAME = 'ma.game';
type Mode = 'camera' | 'pointer' | 'bot';

const STORE_ROOM = 'ma.tv.room';
const STORE_BEST = 'ma.nova.best';
const STORE_STYLE = 'ma.nova.style';
/** The tiles for choosing a way to play: where they sit on the stage, and how long a hand rests on one to pick it. */
// They sit around the player's head: one beside each shoulder, one overhead.
const TILE = { width: 210, height: 124, tops: [400, 262, 400], centers: [690, 960, 1230], reach: 24, holdSeconds: 0.7 };
/** With nobody starting another round, the results give way to the first screen again. */
const RESULTS_STAY_MS = 30000;
const RESULTS_LOCK_MS = 2500;
/** With nobody playing or pressing anything for this long, the TV may start its screensaver. */
const AWAKE_FOR_MS = 10 * 60 * 1000;

const params = new URLSearchParams(window.location.search);
// The way to play can also be fixed by the page itself, for copies hosted where addresses cannot carry options.
const pageDefault = document.querySelector('meta[name="motion-arcade:input"]');
const asked = params.get('input') || (pageDefault && pageDefault.getAttribute('content'));
let mode: Mode = asked === 'pointer' ? 'pointer' : asked === 'bot' ? 'bot' : 'camera';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const els = {
  stage: el<HTMLDivElement>('stage'),
  game: el<HTMLCanvasElement>('game'),
  pair: el<HTMLElement>('pair'),
  ready: el<HTMLElement>('ready'),
  results: el<HTMLElement>('results'),
  qr: el<HTMLCanvasElement>('qr'),
  pairUrl: el<HTMLElement>('pair-url'),
  pairCode: el<HTMLElement>('pair-code'),
  pairStatus: el<HTMLElement>('pair-status'),
  camview: el<HTMLCanvasElement>('camview'),
  hint: el<HTMLElement>('hint'),
  go: el<HTMLElement>('go'),
  meterFill: el<HTMLElement>('meter-fill'),
  goText: el<HTMLElement>('go-text'),
  goSub: el<HTMLElement>('go-sub'),
  banner: el<HTMLElement>('banner'),
  corner: el<HTMLElement>('corner'),
  resScore: el<HTMLElement>('res-score'),
  resStars: el<HTMLElement>('res-stars'),
  resBest: el<HTMLElement>('res-best'),
  resGems: el<HTMLElement>('res-gems'),
  resCombo: el<HTMLElement>('res-combo'),
  resGemsLabel: el<HTMLElement>('res-gems-label'),
  resComboLabel: el<HTMLElement>('res-combo-label'),
  home: el<HTMLElement>('home'),
  logo: el<HTMLElement>('logo'),
  howNova: el<HTMLElement>('how-nova'),
  howDodge: el<HTMLElement>('how-dodge'),
  resAcc: el<HTMLElement>('res-acc'),
};

const maybeCtx = els.game.getContext('2d', { alpha: false });
if (!maybeCtx) throw new Error('This screen cannot draw 2D graphics.');
const ctx: CanvasRenderingContext2D = maybeCtx;
const camCtx = els.camview.getContext('2d');

const view = new View();
const sprites = buildSprites();
const audio = new GameAudio();
const tracker = new PlayerTracker();
const avatar = new Avatar();
const handFx = new HandFx();
const game = new NovaSlice(Number(params.get('seed')) || (Date.now() & 0x7fffffff));
const dodge = new CometDodge((Number(params.get('seed')) || (Date.now() & 0x7fffffff)) + 1);
/** Where the player's body is, for games played with the whole body. */
const body: Body = { present: false, x: 0, y: 0 };
let current: GameId = (params.get('game') || storage.get(STORE_GAME)) === 'dodge' ? 'dodge' : 'nova';
let finalScore = 0;
const poseFrame = createPoseFrame();

const predict = Number(params.get('predict'));
if (params.has('predict') && predict >= 0 && predict <= 120) tracker.predictMs = predict;

const toStage = (clientX: number, clientY: number) => ({ x: (clientX - offsetX) / fit, y: (clientY - offsetY) / fit });
const cameraInput = new CameraInput(tracker, FIELD);
let input: MotionInput =
  mode === 'pointer'
    ? new PointerInput(toStage)
    : mode === 'bot'
      ? new BotInput(FIELD, () => game.targets())
      : cameraInput;

let screen: Screen = 'pair';
let link: HostLink | null = null;
let config: AppConfig | null = null;
let room = '';
let signal: HostSignal = 'connecting';
let phone: Extract<CamMessage, { t: 'status' }> | null = null;
let phonePaused = false;
let style: Style = STYLES.find((s) => s.id === storage.get(STORE_STYLE)) || CLASSIC;
const bestKey = (): string => (current === 'dodge' ? 'ma.dodge.best' : style === CLASSIC ? STORE_BEST : `${STORE_BEST}.${style.id}`);
let best = Number(storage.get(bestKey())) || 0;
let keyStart = false;
let debug = params.get('debug') === '1';

let fit = 1;
let offsetX = 0;
let offsetY = 0;
const fixedScale = Number(params.get('rs')) || 0;
// A guess, used only for a gentler starting picture size and for going full screen on OK.
const agent = navigator.userAgent;
const looksLikeTv =
  /MotionArcadeTV|\bTV\b|SmartTV|GoogleTV|AndroidTV|BRAVIA|AFT[A-Z]|CrKey|Tizen|Web0S/i.test(agent) ||
  (/Android/i.test(agent) && !/Mobile/i.test(agent));
let wantScale = fixedScale || (looksLikeTv ? 2 / 3 : 1);

let lastFrameAt = performance.now();
let lastLiveAt = -1e9;
let lastLinkedAt = -1e9;
let lastPresentAt = 0;
let resultsAt = 0;
let resultsScore = 0;
let frameCount = 0;
let fps = 60;

// ------------------------------------------------------------------ layout

function applyRenderScale(): void {
  // Never draw more pixels than the display can show.
  const most = Math.max(0.3, fit * (window.devicePixelRatio || 1));
  view.scale = clamp(Math.min(wantScale, most), 0.3, 2);
  const w = Math.round(STAGE_W * view.scale);
  const h = Math.round(STAGE_H * view.scale);
  if (els.game.width !== w || els.game.height !== h) {
    els.game.width = w;
    els.game.height = h;
  }
}

function fitStage(): void {
  const w = window.innerWidth || STAGE_W;
  const h = window.innerHeight || STAGE_H;
  fit = Math.min(w / STAGE_W, h / STAGE_H) || 1;
  offsetX = (w - STAGE_W * fit) / 2;
  offsetY = (h - STAGE_H * fit) / 2;
  els.stage.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${fit})`;
  applyRenderScale();
}

/**
 * Lowers the drawing resolution if this screen cannot keep up. One step at a
 * time: if fewer pixels made no real difference, pixels were not the problem
 * and the step is undone.
 */
const pace = { frames: 0, total: 0, stage: 0, baseline: 0, previous: 1 };
const PACE_WINDOW_MS = 2500;
const MIN_SCALE = 0.5;

function watchPace(dtMs: number): void {
  pace.frames++;
  pace.total += dtMs;
  if (pace.total < PACE_WINDOW_MS) return;
  const average = pace.total / pace.frames;
  pace.frames = 0;
  pace.total = 0;
  if (fixedScale || pace.stage === 2) return;
  const slow = average > 24; // under about 40 pictures a second
  if (pace.stage === 1) {
    if (average > pace.baseline * 0.9) {
      wantScale = pace.previous;
      pace.stage = 2;
      applyRenderScale();
      return;
    }
    pace.stage = 0;
  }
  if (!slow) return;
  game.particles.budget = 0.6;
  if (wantScale <= MIN_SCALE) {
    pace.stage = 2;
    return;
  }
  pace.baseline = average;
  pace.previous = wantScale;
  pace.stage = 1;
  wantScale = Math.max(MIN_SCALE, wantScale * 0.8);
  applyRenderScale();
}

// ----------------------------------------------------------------- pairing

function camPageUrl(): string {
  const base = config && config.camUrl ? config.camUrl : new URL('./cam.html', document.baseURI).href;
  return base.split('?')[0].split('#')[0];
}

function drawPairing(): void {
  const page = camPageUrl();
  const url = `${page}?room=${room}`;
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const g = els.qr.getContext('2d');
  if (g) {
    const size = els.qr.width;
    const cell = Math.floor(size / count);
    const start = Math.floor((size - cell * count) / 2);
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, size, size);
    g.fillStyle = '#0a0822';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) g.fillRect(start + c * cell, start + r * cell, cell, cell);
      }
    }
  }
  els.pairUrl.textContent = page.replace(/^https?:\/\//, '');
  els.pairCode.textContent = room;
  els.pair.setAttribute('data-url', url);
}

function startLink(): void {
  if (!config) return;
  if (link) link.destroy();
  storage.set(STORE_ROOM, room);
  drawPairing();
  link = new HostLink(room, config, {
    onSignal: (state) => {
      signal = state;
    },
    onRoomTaken: () => {
      room = makeRoomCode();
      startLink();
    },
    onCamera: (connected) => {
      phonePaused = false;
      if (connected) {
        tracker.reset();
        phone = null;
      }
    },
    onPose: (data) => {
      if (!decodePoseFrame(data, poseFrame)) return;
      phonePaused = false;
      tracker.push(poseFrame, performance.now());
    },
    onMessage: (msg) => {
      if (msg.t === 'status') phone = msg;
      // The phone says when its page is hidden, so the game can pause at once.
      else if (msg.t === 'paused') phonePaused = msg.paused;
    },
  });
}

const PAIR_STATUS: Record<HostSignal, string> = {
  connecting: 'Connecting to the pairing service…',
  ready: 'Ready. Waiting for your phone…',
  lost: "Can't reach the pairing service. Check this TV's internet connection. Retrying…",
  unsupported: 'This browser cannot connect to a phone. Try another browser on this TV.',
};

// ----------------------------------------------------------------- screens

let shownBanner = '';
let shownMeter = -1;
let shownHint: FramingHint | '' = '';
let shownStatus = '';
let shownCorner = '';

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

// In a TV browser the remote's Back button never reaches the page as a key: it
// takes the browser one step back in its history. So a round gets a history
// step of its own, and Back simply leaves the round.
let roundStep = false;
let ownStepBack = false;

function enterRoundStep(): void {
  if (roundStep || mode !== 'camera') return;
  try {
    window.history.pushState({ motionArcadeRound: true }, '');
    roundStep = true;
  } catch {
    // Not allowed here; Back then does whatever the browser makes of it.
  }
}

function leaveRoundStep(): void {
  if (!roundStep) return;
  roundStep = false;
  try {
    ownStepBack = true;
    window.history.back();
  } catch {
    ownStepBack = false;
  }
}

window.addEventListener('popstate', () => {
  if (ownStepBack) {
    ownStepBack = false;
    return;
  }
  if (!roundStep) return;
  roundStep = false; // the browser has already taken the step back
  command('back');
});

function show(next: Screen): void {
  screen = next;
  // A button pressed on the screen before must not act on this one.
  keyStart = false;
  if (next === 'play') enterRoundStep();
  else leaveRoundStep();
  els.pair.classList.toggle('on', next === 'pair');
  els.home.classList.toggle('on', next === 'home');
  els.ready.classList.toggle('on', next === 'ready');
  if (next === 'ready') {
    setText(els.logo, current === 'dodge' ? 'COMET DODGE' : 'NOVA SLICE');
    els.howNova.style.display = current === 'nova' ? '' : 'none';
    els.howDodge.style.display = current === 'dodge' ? '' : 'none';
    for (const t of tiles) t.el.style.display = current === 'nova' ? '' : 'none';
    gamesTile.el.style.display = mode === 'bot' ? 'none' : '';
  }
  clearHover(readyHovers);
  clearHover(cards);
  tracker.frozen = next === 'play' && current === 'dodge';
  els.results.classList.toggle('on', next === 'results');
  els.go.classList.toggle('on', next === 'home' || next === 'ready' || next === 'results');
  els.go.classList.toggle('no-meter', next === 'home');
  tracker.calibrating = next !== 'play';
  audio.intensity = next === 'play' ? 1 : 0;
  const again = next === 'results';
  if (next === 'home') {
    setText(els.goText, mode === 'camera' ? 'Hold a hand over a game to choose it' : 'Click or tap a game');
    setText(els.goSub, mode === 'camera' ? 'or use the arrows and OK on the remote' : '');
  } else {
    setText(
      els.goText,
      mode === 'camera'
        ? `Raise both hands to ${again ? 'play again' : 'start'}`
        : mode === 'pointer'
          ? `Click or tap to ${again ? 'play again' : 'start'}`
          : 'Demo starting…',
    );
    setText(
      els.goSub,
      mode === 'camera'
        ? again
          ? 'or press OK on the remote'
          : current === 'nova'
            ? 'Hold one hand over a tile to change the game'
            : 'Stand in the middle, with room to step to each side'
        : mode === 'pointer'
          ? current === 'dodge'
            ? 'Move the pointer across to change lanes, to the bottom to squat'
            : 'Move the pointer to swipe'
          : '',
    );
  }
  if (link) link.send({ t: 'screen', screen: next });
}

function setBanner(text: string): void {
  if (text === shownBanner) return;
  shownBanner = text;
  els.banner.textContent = text;
  els.banner.classList.toggle('on', !!text);
}

function takeStart(): boolean {
  const gesture = input.takeStart();
  const key = keyStart;
  keyStart = false;
  return gesture || key;
}

/** Something on screen that a hand resting on it picks, the way a finger would press it. */
interface Hover {
  el: HTMLElement;
  fill: HTMLElement;
  x: number;
  y: number;
  w: number;
  h: number;
  held: number;
  seconds: number;
  enabled: () => boolean;
  pick: () => void;
}

function makeHover(
  parent: HTMLElement,
  cls: string,
  box: { x: number; y: number; w: number; h: number },
  title: string,
  blurb: string,
  seconds: number,
  enabled: () => boolean,
  pick: () => void,
): Hover {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = `style ${cls}`;
  tile.style.left = `${box.x}px`;
  tile.style.top = `${box.y}px`;
  tile.style.width = `${box.w}px`;
  tile.style.height = `${box.h}px`;
  const fill = document.createElement('i');
  const name = document.createElement('b');
  name.textContent = title;
  tile.append(fill, name);
  if (blurb) {
    const text = document.createElement('span');
    text.textContent = blurb;
    tile.append(text);
  }
  // A click or tap picks it, and must not also count as "start".
  tile.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    touched();
    pick();
  });
  parent.appendChild(tile);
  return { el: tile, fill, ...box, held: 0, seconds, enabled, pick };
}

function watchHover(list: Hover[], dt: number, allowed: boolean): void {
  for (const t of list) {
    let over = false;
    if (allowed && mode === 'camera' && t.enabled()) {
      for (const hand of input.hands) {
        if (!hand.active) continue;
        if (hand.x < t.x - TILE.reach || hand.x > t.x + t.w + TILE.reach) continue;
        if (hand.y < t.y - TILE.reach || hand.y > t.y + t.h + TILE.reach) continue;
        over = true;
      }
    }
    const held = over ? t.held + dt : 0;
    if (held !== t.held) {
      t.held = held;
      t.fill.style.width = `${Math.min(100, Math.round((held / t.seconds) * 100))}%`;
    }
    if (held >= t.seconds) {
      t.held = 0;
      t.fill.style.width = '0%';
      t.pick();
    }
  }
}

function clearHover(list: Hover[]): void {
  for (const t of list) {
    t.held = 0;
    t.fill.style.width = '0%';
  }
}

/** The tiles on a game's first screen: one for each way to play Nova Slice, and one that leads back to the games. */
const tiles: Hover[] = STYLES.map((s, i) =>
  makeHover(
    els.ready,
    '',
    { x: TILE.centers[i] - TILE.width / 2, y: TILE.tops[i], w: TILE.width, h: TILE.height },
    s.name,
    s.blurb,
    TILE.holdSeconds,
    () => current === 'nova' && s !== style,
    () => chooseStyle(s),
  ),
);
const gamesTile = makeHover(els.ready, 'back', { x: 585, y: 580, w: 210, h: 84 }, '‹ Games', '', 0.9, () => true, () => goHome());
const readyHovers = [...tiles, gamesTile];

/** The two big cards on the home screen, one beside each shoulder. */
let homeIndex = Math.max(0, GAMES.findIndex((g) => g.id === current));
const cards: Hover[] = GAMES.map((g, i) =>
  makeHover(els.home, 'card', { x: i === 0 ? 400 : 1140, y: 340, w: 380, h: 270 }, g.name, g.blurb, 0.9, () => true, () => chooseGame(g.id)),
);

function showHomeChoice(): void {
  cards.forEach((c, i) => c.el.classList.toggle('on', i === homeIndex));
}

function goHome(): void {
  if (mode === 'bot') return;
  homeIndex = Math.max(0, GAMES.findIndex((g) => g.id === current));
  showHomeChoice();
  audio.tick();
  show('home');
  input.resetStart();
}

function chooseGame(id: GameId): void {
  current = id;
  storage.set(STORE_GAME, id);
  best = Number(storage.get(bestKey())) || 0;
  audio.tick();
  show('ready');
  input.resetStart();
}

function showStyle(): void {
  tiles.forEach((t, i) => t.el.classList.toggle('on', STYLES[i] === style));
}

function chooseStyle(next: Style): void {
  if (next === style) return;
  style = next;
  storage.set(STORE_STYLE, style.id);
  best = Number(storage.get(bestKey())) || 0;
  showStyle();
  audio.tick();
}

/** Where the body is, measured from where it stood when the round began. */
function readBody(dt: number): void {
  if (mode === 'camera') {
    const j = tracker.joints;
    body.present = tracker.present;
    body.x = (j[LM.LEFT_SHOULDER * 2] + j[LM.RIGHT_SHOULDER * 2]) / 2;
    body.y = (j[LM.LEFT_SHOULDER * 2 + 1] + j[LM.RIGHT_SHOULDER * 2 + 1]) / 2;
  } else if (mode === 'pointer') {
    // The pointer is the player: across for the lanes, near the bottom to squat.
    const hand = input.hands[1];
    body.present = true;
    if (hand.active) {
      body.x = (hand.x - FIELD.cx) / FIELD.unit;
      body.y = hand.y > 820 ? 1 : 0;
    }
  } else {
    const want = dodge.wanted();
    const step = 3.6 * dt;
    body.present = true;
    body.x += clamp(want.x - body.x, -step, step);
    body.y += clamp(want.y - body.y, -step, step);
  }
}

function beginRound(now: number): void {
  body.x = body.y = 0;
  if (current === 'dodge') dodge.begin();
  else game.begin(style);
  show('play');
  input.resetStart();
  keyStart = false;
  lastPresentAt = now;
  audio.ready();
  playEvents();
}

function abortRound(to: Screen): void {
  game.stop();
  dodge.stop();
  show(to);
  input.resetStart();
}

function showResults(now: number): void {
  const d = dodge.results();
  const n = game.results();
  const r =
    current === 'dodge'
      ? { score: d.score, stars: d.stars, sliced: d.passed, bestCombo: d.bestStreak, accuracy: d.accuracy }
      : n;
  setText(els.resGemsLabel, current === 'dodge' ? 'walls cleared' : 'gems sliced');
  setText(els.resComboLabel, current === 'dodge' ? 'best streak' : 'best combo');
  finalScore = r.score;
  const record = r.score > best;
  if (record) {
    best = r.score;
    storage.set(bestKey(), String(best));
  }
  resultsAt = now;
  resultsScore = 0;
  setText(els.resScore, '0');
  setText(els.resGems, String(r.sliced));
  setText(els.resCombo, String(r.bestCombo));
  setText(els.resAcc, `${Math.round(r.accuracy * 100)}%`);
  setText(els.resBest, record && r.score > 0 ? 'New best score!' : `Best: ${best}`);
  const stars = els.resStars.children;
  for (let i = 0; i < stars.length; i++) {
    const star = stars[i];
    star.classList.remove('on');
    if (i < r.stars) window.setTimeout(() => star.classList.add('on'), 700 + i * 380);
  }
  window.setTimeout(() => audio.cheer(r.stars), 700);
  show('results');
  input.resetStart();
  keyStart = false;
}

function playDodgeEvents(): void {
  for (const e of dodge.events) {
    switch (e.type) {
      case 'count':
        audio.count();
        break;
      case 'go':
        audio.go();
        break;
      case 'pass':
        audio.slice(e.streak);
        break;
      case 'hit':
        audio.hazard();
        break;
      case 'star':
        audio.nova();
        break;
      case 'tick':
        audio.tick();
        break;
      case 'timeUp':
        audio.timeUp();
        break;
      default:
        break;
    }
  }
}

function playEvents(): void {
  if (current === 'dodge') {
    playDodgeEvents();
    return;
  }
  for (const e of game.events) {
    switch (e.type) {
      case 'count':
        audio.count();
        break;
      case 'go':
        audio.go();
        break;
      case 'launch':
        audio.launch();
        break;
      case 'slice':
        audio.slice(e.combo);
        break;
      case 'combo':
        audio.combo(e.count);
        break;
      case 'hazard':
        audio.hazard();
        break;
      case 'nova':
        audio.nova();
        break;
      case 'tick':
        audio.tick();
        break;
      case 'timeUp':
        audio.timeUp();
        break;
      default:
        break;
    }
  }
}

const CAMERA_PAUSED = 'Camera paused. Wake your phone and keep its page open.';

/** The phone is connected and its poses are arriving. */
function cameraLive(now: number): boolean {
  return !!link && link.cameraConnected && !phonePaused && tracker.frameAge(now) < 2000;
}

function step(now: number, dt: number): void {
  const camera = mode === 'camera';
  const linked = !camera || (!!link && link.cameraConnected);
  const live = !camera || cameraLive(now);
  if (linked) lastLinkedAt = now;
  if (live) lastLiveAt = now;
  if (input.present) lastPresentAt = now;
  let banner = '';

  switch (screen) {
    case 'pair':
      if (live) show(mode === 'bot' ? 'ready' : 'home');
      break;

    case 'home':
      if (now - lastLinkedAt > 1500 || now - lastLiveAt > 8000) {
        show('pair');
        break;
      }
      if (!live) banner = CAMERA_PAUSED;
      watchHover(cards, dt, true);
      break;

    case 'ready':
      if (now - lastLinkedAt > 1500 || now - lastLiveAt > 8000) {
        show('pair');
        break;
      }
      if (!live) banner = CAMERA_PAUSED;
      // Two raised hands mean "start", not "choose".
      watchHover(readyHovers, dt, input.startProgress === 0);
      if (takeStart()) beginRound(now);
      break;

    case 'play': {
      let paused = false;
      if (!live) {
        paused = true;
        banner = CAMERA_PAUSED;
        if (now - lastLiveAt > 30000) {
          abortRound('pair');
          break;
        }
      } else if (now - lastPresentAt > 1000) {
        paused = true;
        banner = 'Step back into view to keep playing';
      }
      if (current === 'dodge') {
        readBody(dt);
        dodge.update(dt, body, paused);
        playEvents();
        audio.intensity = dodge.multiplier > 2 ? 2 : 1;
        if (dodge.phase === 'done') showResults(now);
        break;
      }
      game.update(dt, input.hands, paused);
      playEvents();
      audio.intensity = game.frenzy > 0 ? 2 : 1;
      if (game.phase === 'done') showResults(now);
      break;
    }

    case 'results':
      if (now - lastLinkedAt > 4000) {
        show('pair');
        break;
      }
      if (now - resultsAt < RESULTS_LOCK_MS) {
        // Give the score a moment on screen before another round can start.
        input.resetStart();
        keyStart = false;
      } else if (takeStart()) {
        beginRound(now);
      } else if (now - resultsAt > RESULTS_STAY_MS) {
        show('ready');
        input.resetStart();
      }
      break;
  }
  setBanner(banner);
}

// ----------------------------------------------------------------- drawing

const HINTS: Record<FramingHint, string> = {
  none: 'Step in front of the camera',
  ok: "Perfect. You're in view!",
  back: 'Step back a little',
  closer: 'Come a bit closer',
  left: 'Step to your left',
  right: 'Step to your right',
};

/** A little diagram of the camera picture, so players can frame themselves without video. */
function drawCameraView(): void {
  const g = camCtx;
  if (!g) return;
  const W = els.camview.width;
  const H = els.camview.height;
  g.fillStyle = '#06051a';
  g.fillRect(0, 0, W, H);
  if (mode !== 'camera') return;

  const aspect = tracker.rawAspect;
  let fw = W - 24;
  let fh = fw / aspect;
  if (fh > H - 24) {
    fh = H - 24;
    fw = fh * aspect;
  }
  const fx = (W - fw) / 2;
  const fy = (H - fh) / 2;
  g.lineWidth = 2;
  g.strokeStyle = 'rgba(255,255,255,0.35)';
  g.strokeRect(fx, fy, fw, fh);
  if (!tracker.present || !tracker.hasRaw) return;

  const raw = tracker.raw;
  // Mirrored, like the rest of the screen.
  const x = (i: number) => fx + fw - (raw[i * 3] / aspect) * fw;
  const y = (i: number) => fy + raw[i * 3 + 1] * fh;
  const seen = (i: number) => raw[i * 3 + 2] >= 0.4;
  const good = tracker.framing === 'ok';
  const tint = good ? '#7dff9b' : '#ffc233';

  g.save();
  g.beginPath();
  g.rect(fx, fy, fw, fh);
  g.clip();

  // The space the player's hands can reach.
  const sx = (x(LM.LEFT_SHOULDER) + x(LM.RIGHT_SHOULDER)) / 2;
  const sy = (y(LM.LEFT_SHOULDER) + y(LM.RIGHT_SHOULDER)) / 2;
  const unit = tracker.scale * fh;
  g.strokeStyle = tint;
  g.globalAlpha = 0.6;
  g.setLineDash([8, 8]);
  g.strokeRect(sx - 2.3 * unit, sy - 2.1 * unit, 4.6 * unit, 3.6 * unit);
  g.setLineDash([]);
  g.globalAlpha = 1;

  g.lineCap = 'round';
  g.lineWidth = 5;
  g.strokeStyle = tint;
  g.beginPath();
  for (const [a, b] of BONES) {
    if (!seen(a) || !seen(b)) continue;
    g.moveTo(x(a), y(a));
    g.lineTo(x(b), y(b));
  }
  g.stroke();
  g.fillStyle = tint;
  if (seen(LM.NOSE)) {
    g.beginPath();
    g.arc(x(LM.NOSE), y(LM.NOSE) - unit * 0.1, Math.max(6, unit * 0.36), 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = '#ffffff';
  for (const i of [LM.LEFT_WRIST, LM.RIGHT_WRIST]) {
    if (!seen(i)) continue;
    g.beginPath();
    g.arc(x(i), y(i), 7, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

function updatePanels(now: number): void {
  if (screen === 'pair') {
    const linked = !!link && link.cameraConnected;
    const text = linked ? 'Phone connected. Waiting for its camera…' : PAIR_STATUS[signal];
    if (text !== shownStatus) {
      shownStatus = text;
      els.pairStatus.textContent = text;
    }
  }

  if (screen === 'ready' || screen === 'results') {
    const meter = Math.round(input.startProgress * 50);
    if (meter !== shownMeter) {
      shownMeter = meter;
      els.meterFill.style.width = `${meter * 2}%`;
    }
  }

  if (screen === 'ready' && frameCount % 3 === 0) {
    drawCameraView();
    const hint: FramingHint = mode === 'camera' ? (tracker.present ? tracker.framing : 'none') : 'ok';
    if (hint !== shownHint) {
      shownHint = hint;
      els.hint.textContent = mode === 'camera' ? HINTS[hint] : '';
      els.hint.classList.toggle('good', hint === 'ok');
    }
  }

  if (screen === 'results' && resultsScore !== finalScore) {
    const t = clamp((now - resultsAt) / 900, 0, 1);
    resultsScore = Math.round(finalScore * (1 - (1 - t) * (1 - t)));
    els.resScore.textContent = String(resultsScore);
  }

  if (frameCount % 30 === 0) {
    const corner =
      screen === 'play' ? '' : audio.muted ? 'Sound off' : audio.locked && mode === 'camera' ? 'Press OK on the remote for sound' : '';
    if (corner !== shownCorner) {
      shownCorner = corner;
      els.corner.textContent = corner;
    }
  }
}

function drawDebug(now: number): void {
  const lines = [
    `${fps.toFixed(0)} fps  draw ${els.game.width}x${els.game.height}  mode ${mode}  screen ${screen}`,
    `room ${room}  signal ${signal}  camera ${link && link.cameraConnected ? 'linked' : 'none'}  frame age ${Math.min(
      9999,
      Math.round(tracker.frameAge(now)),
    )} ms`,
    `pose ${tracker.poseRate.toFixed(0)}/s  tracking ${tracker.inferMs.toFixed(0)} ms  predict ${tracker.predictMs} ms  framing ${
      tracker.framing
    }  size ${tracker.scale.toFixed(3)}`,
    phone
      ? `phone ${phone.fps} fps  ${phone.engine}  ${phone.width}x${phone.height}  turn ${phone.rotation}  ${phone.camera}`
      : 'phone: no status yet',
  ];
  view.steady(ctx);
  ctx.globalAlpha = 1;
  ctx.font = '26px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(40, STAGE_H - 60 - lines.length * 32, 1500, lines.length * 32 + 20);
  ctx.fillStyle = '#9dffb0';
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], 56, STAGE_H - 60 - (lines.length - 1 - i) * 32);
}

function draw(now: number, dt: number): void {
  const seconds = now / 1000;
  const playing = screen === 'play';
  const shake = playing ? (current === 'dodge' ? dodge.shake : game.shake) : 0;
  view.shakeX = shake ? (Math.random() - 0.5) * 34 * shake : 0;
  view.shakeY = shake ? (Math.random() - 0.5) * 34 * shake : 0;

  view.steady(ctx);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(sprites.background, 0, 0);

  if (screen !== 'pair') {
    const dodging = playing && current === 'dodge';
    if (dodging) renderDodgeWorld(ctx, dodge, sprites, view);
    if (mode === 'camera') avatar.render(ctx, view, tracker, FIELD, input.hands, dt);
    else if (dodging) renderDodgeMarker(ctx, view, body.x, body.y);
    if (playing && !dodging) renderWorld(ctx, game, sprites, view, seconds);
    handFx.render(ctx, view, sprites.glows);
    if (dodging) renderDodgeHud(ctx, dodge, view, best, seconds);
    else if (playing) renderHud(ctx, game, sprites, view, best, seconds);
  }
  if (debug) drawDebug(now);
}

function frame(): void {
  window.requestAnimationFrame(frame);
  const now = performance.now();
  const dtMs = now - lastFrameAt;
  lastFrameAt = now;
  const dt = clamp(dtMs / 1000, 0, 0.05);
  frameCount++;
  fps += (1000 / Math.max(1, dtMs) - fps) * 0.05;
  if (screen === 'play' && dtMs < 250) watchPace(dtMs);

  input.update(now, dt);
  handFx.update(input.hands, dt);
  step(now, dt);
  updatePanels(now);
  draw(now, dt);

  if (frameCount % 60 === 0) {
    // Someone in view, or a round going on, counts as the TV being in use.
    if (input.present || screen === 'play') lastActiveAt = now;
    wantAwake(now - lastActiveAt < AWAKE_FOR_MS);
  }
}

// ------------------------------------------------------------------- wiring

function paintIcon(id: string, sprite: HTMLCanvasElement): void {
  const canvas = el<HTMLCanvasElement>(id);
  const g = canvas.getContext('2d');
  if (!g) return;
  // Trim the glow margin so the object itself fills the icon.
  const crop = sprite.width * 0.72;
  const from = (sprite.width - crop) / 2;
  g.drawImage(sprite, from, from, crop, crop, 0, 0, canvas.width, canvas.height);
}

function toggleFullscreen(): void {
  const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
  const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  if (doc.fullscreenElement || doc.webkitFullscreenElement) {
    if (doc.exitFullscreen) void doc.exitFullscreen();
    else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen();
  } else if (root.requestFullscreen) {
    void root.requestFullscreen().catch(() => {});
  } else if (root.webkitRequestFullscreen) {
    root.webkitRequestFullscreen();
  }
}

function usePointer(): void {
  mode = 'pointer';
  input = new PointerInput(toStage);
  document.body.classList.add('no-camera');
  document.body.classList.add('pointer');
  document.body.style.cursor = 'crosshair';
  if (link) link.destroy();
  link = null;
  show('ready');
}

type Command = 'ok' | 'up' | 'down' | 'left' | 'right' | 'back';

const awake = keepScreenAwake(els.stage);
let awakeWanted = true;
let lastActiveAt = performance.now();

function wantAwake(on: boolean): void {
  if (on === awakeWanted) return;
  awakeWanted = on;
  awake.want(on);
  // The Android TV app reads this to decide whether to hold the screen on.
  (window as unknown as { motionArcadeAwake: boolean }).motionArcadeAwake = on;
}

/** Someone pressed or touched something. */
function touched(): void {
  lastActiveAt = performance.now();
  wantAwake(true);
  awake.poke();
  audio.unlock();
}

/** One press of a remote button. Returns true if the game used it. */
function command(name: Command): boolean {
  touched();
  switch (name) {
    case 'ok':
      // Starts a round where one can start; elsewhere it only wakes the sound.
      if (screen === 'home') chooseGame(GAMES[homeIndex].id);
      else if (screen === 'ready' || screen === 'results') keyStart = true;
      return true;
    case 'down':
      audio.toggleMute();
      return true;
    case 'up':
      debug = !debug;
      return true;
    case 'left':
    case 'right': {
      if (screen === 'home') {
        homeIndex = (homeIndex + (name === 'left' ? GAMES.length - 1 : 1)) % GAMES.length;
        showHomeChoice();
        audio.tick();
        return true;
      }
      if (screen !== 'ready' || current !== 'nova') return false;
      const at = STYLES.indexOf(style) + (name === 'left' ? -1 : 1);
      chooseStyle(STYLES[(at + STYLES.length) % STYLES.length]);
      return true;
    }
    case 'back':
      if (screen === 'results') {
        show('ready');
        input.resetStart();
        return true;
      }
      if (screen === 'ready' && mode !== 'bot') {
        goHome();
        return true;
      }
      if (screen !== 'play') return false;
      abortRound(mode === 'camera' && !cameraLive(performance.now()) ? 'pair' : 'ready');
      return true;
    default:
      return false;
  }
}

/** Remotes and TV browsers disagree about what their buttons are called. */
function commandForKey(e: KeyboardEvent): Command | null {
  const key = e.key;
  const code = e.keyCode;
  if (key === 'Enter' || key === ' ' || key === 'Spacebar' || key === 'Select' || code === 13 || code === 23 || code === 66) {
    return 'ok';
  }
  if (key === 'ArrowDown' || key === 'Down' || code === 40) return 'down';
  if (key === 'ArrowUp' || key === 'Up' || code === 38) return 'up';
  if (key === 'ArrowLeft' || key === 'Left' || code === 37) return 'left';
  if (key === 'ArrowRight' || key === 'Right' || code === 39) return 'right';
  if (key === 'Escape' || key === 'Backspace' || key === 'GoBack' || key === 'BrowserBack') return 'back';
  if (code === 4 || code === 27 || code === 166 || code === 461 || code === 10009) return 'back';
  return null;
}

let wentFullscreen = false;

/** TV browsers show an address bar until the page asks for the whole screen. */
function fillTheTv(): void {
  if (wentFullscreen || !looksLikeTv) return;
  wentFullscreen = true;
  toggleFullscreen();
}

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const name = commandForKey(e);
  if (name) {
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    const used = command(name);
    if (used) e.preventDefault();
    if (name === 'ok') fillTheTv();
    return;
  }
  const key = e.key;
  touched();
  if (key === 'm' || key === 'M') {
    audio.toggleMute();
  } else if (key === 'd' || key === 'D') {
    debug = !debug;
  } else if (key === 'f' || key === 'F') {
    toggleFullscreen();
  } else if ((key === 'p' || key === 'P') && mode === 'camera') {
    // Try the game with a mouse or touch screen instead of a phone.
    usePointer();
  }
});
window.addEventListener('pointerdown', () => {
  touched();
  // TV browsers turn the remote's OK button into a click.
  if (mode === 'camera') {
    if (screen === 'home') chooseGame(GAMES[homeIndex].id);
    else if (screen === 'ready' || screen === 'results') keyStart = true;
    fillTheTv();
  }
});
window.addEventListener('resize', fitStage);
// No music from a TV that is showing something else.
document.addEventListener('visibilitychange', () => audio.setPaused(document.visibilityState !== 'visible'));

fitStage();
paintIcon('icon-gem', sprites.gems[0].whole);
paintIcon('icon-nova', sprites.nova.whole);
paintIcon('icon-hazard', sprites.hazard);
paintIcon('icon-star', sprites.nova.whole);
if (mode !== 'camera') {
  document.body.classList.add('no-camera');
  if (mode === 'pointer') document.body.classList.add('pointer');
  document.body.style.cursor = 'crosshair';
}
// Touch screens only count a finger as "the user did something" when it lifts.
for (const type of ['pointerup', 'touchend', 'click']) window.addEventListener(type, () => audio.unlock());
showStyle();
showHomeChoice();
show(mode === 'camera' ? 'pair' : mode === 'bot' ? 'ready' : 'home');
audio.unlock();

// Start the font download now; the canvas picks it up once it arrives.
const fonts = (document as Document & { fonts?: { load(font: string, text?: string): Promise<unknown> } }).fonts;
if (fonts) {
  // Text drawn before the font arrived was drawn in a stand-in; draw it again.
  void fonts.load('700 48px "Fredoka Variable"', 'SCORE 0123456789').then(clearTextCache, () => {});
  void fonts.load('600 48px "Fredoka Variable"', 'BEST Get ready').then(clearTextCache, () => {});
}

window.requestAnimationFrame(frame);

void loadConfig().then((loaded) => {
  config = loaded;
  if (mode !== 'camera') return;
  room = normalizeRoomCode(params.get('room')) || normalizeRoomCode(storage.get(STORE_ROOM)) || makeRoomCode();
  startLink();
});

// The Android TV app hands remote buttons to the game through this.
(window as unknown as { motionArcadeCommand: (name: Command) => boolean }).motionArcadeCommand = command;
(window as unknown as { motionArcadeAwake: boolean }).motionArcadeAwake = true;

// A handle for automated tests and for poking around from a console.
(window as unknown as { motionArcade: unknown }).motionArcade = {
  get game() {
    return current === 'dodge' ? dodge : game;
  },
  get gameId() {
    return current;
  },
  tracker,
  get screen() {
    return screen;
  },
  get room() {
    return room;
  },
  get signal() {
    return signal;
  },
  get fps() {
    return fps;
  },
  get phone() {
    return phone;
  },
  get link() {
    return link;
  },
  get style() {
    return style.id;
  },
  get awake() {
    return awakeWanted;
  },
};
