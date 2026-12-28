import { Call, keepAwake, roomFromUrl } from './call.js';

const $ = (id) => document.getElementById(id);
const room = roomFromUrl({ create: true });

$('go').focus();
$('go').onclick = async () => {
  // This press is what allows the TV to play sound later.
  $('start').hidden = true;
  $('wait').hidden = false;
  document.documentElement.requestFullscreen?.().catch(() => {});
  keepAwake();

  const res = await fetch('/qr', { method: 'POST', body: `${location.origin}/camera#${room}` });
  $('qr').innerHTML = await res.text();

  const call = new Call({ role: 'tv', room });
  let peers = new Set();
  let online = true;

  const render = () => {
    const onCall = !!$('guest').srcObject;
    const hasCamera = peers.has('camera') || !!$('self').srcObject;
    $('stage').hidden = !onCall;
    $('wait').hidden = onCall;
    $('self').hidden = !$('self').srcObject;
    $('qr').hidden = hasCamera;
    $('title').textContent = hasCamera ? 'Waiting for family to join' : 'Scan with the iPhone';
    $('hint').textContent = hasCamera
      ? 'On the iPhone, tap “Send link to family”.'
      : 'Open the Camera app and point it at this code. The iPhone becomes the camera.';
    const status = !online ? 'Reconnecting…' : onCall && !hasCamera ? 'iPhone camera is off' : '';
    $('status').textContent = status;
    $('status').hidden = !status;
  };

  call.addEventListener('stream', ({ detail: { role, stream } }) => {
    const video = role === 'guest' ? $('guest') : $('self');
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream) video.play().catch(() => {});
    render();
  });
  call.addEventListener('peers', (e) => { peers = e.detail; render(); });
  call.addEventListener('server', (e) => { online = e.detail; render(); });
  call.addEventListener('replaced', () => {
    render();
    $('title').textContent = 'The call is open on another screen';
    $('hint').textContent = 'Reload this page to use this one.';
    $('qr').hidden = true;
  });
};
