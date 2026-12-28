import { Call, keepAwake, roomFromUrl } from './call.js';
import { duckableMic } from './voice.js';

const $ = (id) => document.getElementById(id);
const room = roomFromUrl();
if (!room) {
  $('go').hidden = true;
  $('error').textContent = 'Scan the code on the TV to connect this phone.';
}

const videoFor = (facingMode) => ({ facingMode, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } });

$('go').onclick = async () => {
  $('error').textContent = '';
  $('go').disabled = true;
  let facing = 'environment';
  let media;
  try {
    media = await navigator.mediaDevices.getUserMedia({
      video: videoFor(facing),
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    $('go').disabled = false;
    $('error').textContent = 'The camera or microphone is blocked. Allow both for this page, then try again.';
    return;
  }
  let video = media.getVideoTracks()[0];
  const rawMic = media.getAudioTracks()[0];
  const mic = duckableMic(new MediaStream([rawMic]));
  const show = () => { $('preview').srcObject = new MediaStream([video]); };
  $('start').hidden = true;
  $('stage').hidden = false;
  show();
  keepAwake();

  const call = new Call({
    role: 'camera',
    room,
    sendTo: { guest: () => [video, mic.track], tv: () => [video] },
  });

  let peers = new Set();
  let online = true;
  let guestConnected = false;
  let problem = '';
  const render = () => {
    $('status').textContent = problem
      || (!online ? 'Reconnecting…'
        : !peers.has('tv') ? 'TV not connected'
        : guestConnected ? 'On the call'
        : peers.has('guest') ? 'Connecting…' : 'Ready. Send the link to your family.');
  };
  render();
  call.addEventListener('peers', (e) => {
    peers = e.detail;
    if (!peers.has('guest') && !call.out.has('guest')) guestConnected = false;
    render();
  });
  call.addEventListener('state', ({ detail: { role, state } }) => {
    if (role === 'guest') guestConnected = state === 'connected';
    render();
  });
  call.addEventListener('server', (e) => { online = e.detail; render(); });

  let guard = true;
  call.addEventListener('data', ({ detail: { role, data } }) => {
    if (role === 'guest' && guard) mic.duck(!!data?.talking);
    document.body.dataset.ducked = String(guard && !!data?.talking);
  });
  $('guard').onclick = () => {
    guard = !guard;
    if (!guard) mic.duck(false);
    $('guard').textContent = `Echo guard: ${guard ? 'on' : 'off'}`;
    $('guard').setAttribute('aria-pressed', guard);
  };

  $('mute').onclick = () => {
    rawMic.enabled = !rawMic.enabled;
    $('mute').textContent = rawMic.enabled ? 'Mute' : 'Unmute';
    $('mute').setAttribute('aria-pressed', !rawMic.enabled);
  };

  const lost = () => { problem = 'The camera stopped. Reload this page to restart it.'; render(); };
  video.onended = lost;
  rawMic.onended = lost;

  $('flip').onclick = async () => {
    $('flip').disabled = true;
    const next = facing === 'user' ? 'environment' : 'user';
    // iOS allows only one live camera, so the old one has to stop first.
    video.onended = null;
    video.stop();
    try {
      let fresh;
      try {
        fresh = await navigator.mediaDevices.getUserMedia({ video: videoFor(next) });
        facing = next;
      } catch {
        fresh = await navigator.mediaDevices.getUserMedia({ video: videoFor(facing) });
      }
      video = fresh.getVideoTracks()[0];
      video.onended = lost;
      show();
      await call.replaceTrack(video);
    } catch {
      lost();
    }
    $('flip').disabled = false;
  };

  $('share').onclick = async () => {
    const url = `${location.origin}/join#${room}`;
    if (navigator.share) {
      try { await navigator.share({ text: 'Tap to join our video call:', url }); } catch {}
    } else {
      location.href = `https://wa.me/?text=${encodeURIComponent('Tap to join our video call: ' + url)}`;
    }
  };

  const finish = (text) => {
    call.end();
    video.onended = rawMic.onended = null;
    video.stop();
    rawMic.stop();
    $('stage').hidden = true;
    $('start').hidden = false;
    $('go').disabled = false;
    $('go').onclick = () => location.reload();
    $('error').textContent = text;
  };
  $('end').onclick = () => finish('');
  call.addEventListener('replaced', () => finish('Another phone is now the camera.'));
};
