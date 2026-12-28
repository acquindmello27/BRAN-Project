import { Call, keepAwake, roomFromUrl } from './call.js';
import { watchVoice } from './voice.js';

const $ = (id) => document.getElementById(id);
const room = roomFromUrl();
if (!room) {
  $('go').hidden = true;
  $('error').textContent = 'This link is incomplete. Ask your family to send it again.';
}

$('go').onclick = async () => {
  $('error').textContent = '';
  $('go').disabled = true;
  let media;
  try {
    media = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    $('go').disabled = false;
    $('error').textContent = 'The camera or microphone is blocked. Allow both for this page, then tap Join again.';
    return;
  }
  $('start').hidden = true;
  $('stage').hidden = false;
  $('self').srcObject = media;
  keepAwake();

  const call = new Call({ role: 'guest', room, sendTo: { tv: () => media.getTracks() } });
  watchVoice(media, (talking) => call.sendData('camera', { talking }));

  let peers = new Set();
  let online = true;
  let connected = false;
  const render = () => {
    const status = !online ? 'Reconnecting…'
      : connected ? (peers.has('tv') ? '' : 'The TV is not connected, so they can’t see or hear you yet')
      : peers.has('camera') ? 'Connecting…' : 'Waiting for the family to start…';
    $('status').textContent = status;
    $('status').hidden = !status;
  };
  render();
  call.addEventListener('stream', ({ detail: { stream } }) => {
    if ($('home').srcObject !== stream) $('home').srcObject = stream;
    if (stream) $('home').play().catch(() => {});
    if (!stream) connected = false;
    render();
  });
  call.addEventListener('state', ({ detail: { role, state } }) => {
    if (role === 'camera') connected = state === 'connected';
    render();
  });
  call.addEventListener('peers', (e) => { peers = e.detail; render(); });
  call.addEventListener('server', (e) => { online = e.detail; render(); });

  const finish = (text) => {
    call.end();
    media.getTracks().forEach((t) => t.stop());
    $('stage').hidden = true;
    $('start').hidden = false;
    $('go').disabled = false;
    $('go').textContent = 'Join again';
    $('go').onclick = () => location.reload();
    $('error').textContent = text;
  };
  $('end').onclick = () => finish('');
  call.addEventListener('replaced', () => finish('The call was opened on another phone.'));
};
