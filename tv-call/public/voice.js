// Echo guard. The guest's voice comes out of the TV, so the iPhone's own echo
// canceller has no idea what it is and would send it straight back. Instead the
// guest's page reports when they are talking and the iPhone turns its mic down.

const MIN_LEVEL = 0.012;
const OVER_NOISE = 3;
// Covers network delay, TV audio delay and room reverb after the last word.
const HOLD_MS = 900;
export const REFRESH_MS = 1000;
export const STALE_MS = 3000;

/** Feed it RMS levels; it says whether someone is talking over the background noise. */
export class VoiceDetector {
  constructor() { this.floor = null; this.lastLoud = -Infinity; }

  update(rms, now) {
    if (this.floor === null) this.floor = Math.min(rms, MIN_LEVEL);
    // Drop to quiet quickly, rise slowly: a fan becomes background, speech does not.
    this.floor += (rms - this.floor) * (rms < this.floor ? 0.2 : 0.002);
    if (rms > Math.max(MIN_LEVEL, this.floor * OVER_NOISE)) this.lastLoud = now;
    return now - this.lastLoud < HOLD_MS;
  }
}

/** Calls onChange(talking) on change, and repeats `true` so a lost message can't leave the mic down. */
export function watchVoice(stream, onChange) {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const detector = new VoiceDetector();
  let was = false;
  let sent = 0;
  setInterval(() => {
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    analyser.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
    const now = performance.now();
    const talking = detector.update(rms, now);
    if (talking !== was || (talking && now - sent > REFRESH_MS)) {
      was = talking;
      sent = now;
      onChange(talking);
    }
  }, 50);
}

/** Wraps a mic stream so it can be turned down while the TV is speaking. */
export function duckableMic(stream) {
  const ctx = new AudioContext();
  const gain = ctx.createGain();
  const out = ctx.createMediaStreamDestination();
  ctx.createMediaStreamSource(stream).connect(gain).connect(out);
  const resume = () => { if (ctx.state !== 'running') ctx.resume().catch(() => {}); };
  resume();
  ctx.onstatechange = resume;
  document.addEventListener('visibilitychange', resume);
  let timer;
  const set = (value, seconds) => gain.gain.setTargetAtTime(value, ctx.currentTime, seconds);
  return {
    track: out.stream.getAudioTracks()[0],
    level: () => gain.gain.value,
    duck(on) {
      clearTimeout(timer);
      set(on ? 0.03 : 1, on ? 0.015 : 0.08);
      if (on) timer = setTimeout(() => set(1, 0.08), STALE_MS);
    },
  };
}
