// Sound effects and music, synthesised on the spot with the Web Audio API:
// no audio files to download, and nothing borrowed from anywhere.
type WindowWithWebkitAudio = Window & { webkitAudioContext?: typeof AudioContext };

/** C major pentatonic, rising. Each slice in a combo plays the next note up. */
const SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760];

/** One bar each: A minor, F, C, G. Bass note, then the notes the melody picks from. */
const BARS = [
  { bass: 110.0, notes: [220.0, 261.63, 329.63, 440.0] },
  { bass: 87.31, notes: [174.61, 220.0, 261.63, 349.23] },
  { bass: 130.81, notes: [261.63, 329.63, 392.0, 523.25] },
  { bass: 98.0, notes: [196.0, 246.94, 293.66, 392.0] },
];
const STEP_SECONDS = 60 / 112 / 4; // sixteenth notes at 112 beats a minute

export class GameAudio {
  muted = false;
  /** 0 = quiet menu music, 1 = playing, 2 = supernova. */
  intensity = 0;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private effects: GainNode | null = null;
  private music: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private step = 0;
  private nextStepAt = 0;

  /** True until the browser lets us make sound (most need a key press or tap first). */
  get locked(): boolean {
    return !this.ctx || this.ctx.state !== 'running';
  }

  /** Call from a key press or tap; also safe to call at any other time. */
  unlock(): void {
    try {
      if (!this.ctx) this.create();
      if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      // No sound on this device; the game plays fine without it.
    }
  }

  private create(): void {
    const Ctor = window.AudioContext || (window as WindowWithWebkitAudio).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(ctx.destination);
    this.effects = ctx.createGain();
    this.effects.gain.value = 0.9;
    this.effects.connect(this.master);
    this.music = ctx.createGain();
    this.music.gain.value = 0.55;
    this.music.connect(this.master);

    const length = Math.floor(ctx.sampleRate * 0.8);
    this.noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;

    this.nextStepAt = 0;
    window.setInterval(() => this.schedule(), 60);
  }

  /** Silences everything while the page is out of sight, and brings it back after. */
  setPaused(paused: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      if (paused && ctx.state === 'running') void ctx.suspend();
      else if (!paused && ctx.state === 'suspended') void ctx.resume();
    } catch {
      // Sound is a nicety; carry on without.
    }
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.9, this.ctx.currentTime, 0.02);
    return this.muted;
  }

  // ---------------------------------------------------------------- building blocks

  private tone(
    out: GainNode | null,
    freq: number,
    seconds: number,
    type: OscillatorType,
    volume: number,
    delay = 0,
    slideTo = 0,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !out || ctx.state !== 'running') return;
    const at = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (slideTo > 0) osc.frequency.exponentialRampToValueAtTime(slideTo, at + seconds);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    osc.connect(gain);
    gain.connect(out);
    osc.start(at);
    osc.stop(at + seconds + 0.03);
  }

  private hiss(
    out: GainNode | null,
    seconds: number,
    volume: number,
    type: BiquadFilterType,
    fromHz: number,
    toHz: number,
    delay = 0,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !out || !this.noise || ctx.state !== 'running') return;
    const at = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = 0.9;
    filter.frequency.setValueAtTime(fromHz, at);
    filter.frequency.exponentialRampToValueAtTime(toHz, at + seconds);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(at, Math.random() * 0.3);
    src.stop(at + seconds + 0.03);
  }

  // ---------------------------------------------------------------- effects

  slice(combo: number): void {
    const note = SCALE[Math.min(SCALE.length - 1, Math.max(0, combo - 1))];
    this.hiss(this.effects, 0.14, 0.22, 'bandpass', 1800, 6500);
    this.tone(this.effects, note, 0.3, 'triangle', 0.22);
    this.tone(this.effects, note * 2, 0.16, 'sine', 0.07);
  }

  combo(count: number): void {
    const top = SCALE[Math.min(SCALE.length - 1, count + 1)];
    this.tone(this.effects, top * 0.75, 0.12, 'triangle', 0.2);
    this.tone(this.effects, top, 0.14, 'triangle', 0.2, 0.09);
    this.tone(this.effects, top * 1.5, 0.3, 'triangle', 0.2, 0.18);
  }

  hazard(): void {
    this.tone(this.effects, 150, 0.5, 'sine', 0.6, 0, 38);
    this.tone(this.effects, 98, 0.3, 'sawtooth', 0.14, 0, 49);
    this.hiss(this.effects, 0.4, 0.4, 'lowpass', 1200, 120);
  }

  nova(): void {
    for (let i = 0; i < 8; i++) this.tone(this.effects, SCALE[i + 1], 0.4, 'sine', 0.17, i * 0.045);
    this.hiss(this.effects, 0.7, 0.14, 'highpass', 2500, 9000);
  }

  launch(): void {
    this.tone(this.effects, 170, 0.16, 'sine', 0.05, 0, 330);
  }

  count(): void {
    this.tone(this.effects, 440, 0.16, 'triangle', 0.3);
  }

  go(): void {
    this.tone(this.effects, 880, 0.45, 'triangle', 0.3);
    this.tone(this.effects, 1318.51, 0.45, 'sine', 0.14);
  }

  tick(): void {
    this.tone(this.effects, 1200, 0.06, 'sine', 0.2);
  }

  timeUp(): void {
    this.tone(this.effects, 659.25, 0.2, 'triangle', 0.26);
    this.tone(this.effects, 523.25, 0.2, 'triangle', 0.26, 0.17);
    this.tone(this.effects, 392.0, 0.55, 'triangle', 0.3, 0.34);
  }

  /** A little fanfare: one rising note per star earned, then a chord. */
  cheer(stars: number): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i <= stars; i++) this.tone(this.effects, notes[i], 0.3, 'triangle', 0.22, i * 0.13);
    const end = (stars + 1) * 0.13;
    this.tone(this.effects, notes[stars], 0.7, 'sine', 0.16, end);
    this.tone(this.effects, notes[Math.max(0, stars - 1)], 0.7, 'sine', 0.1, end);
  }

  ready(): void {
    this.tone(this.effects, 523.25, 0.12, 'triangle', 0.22);
    this.tone(this.effects, 783.99, 0.25, 'triangle', 0.22, 0.1);
  }

  // ---------------------------------------------------------------- music

  /** Queues up the next few notes. Runs often; schedules a quarter second ahead. */
  private schedule(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    if (this.nextStepAt < now) this.nextStepAt = now + 0.05;
    while (this.nextStepAt < now + 0.25) {
      this.playStep(this.step, this.nextStepAt - now);
      this.step = (this.step + 1) % 64;
      this.nextStepAt += STEP_SECONDS;
    }
  }

  private playStep(step: number, delay: number): void {
    const bar = BARS[Math.floor(step / 16)];
    const beat = step % 16;
    const level = this.intensity;

    if (level === 0) {
      // Menu: a slow, sparse melody.
      if (beat % 4 === 0) this.tone(this.music, bar.notes[(beat / 4) % 4] * 2, 0.9, 'sine', 0.05, delay);
      if (beat === 0) this.tone(this.music, bar.bass, 1.6, 'triangle', 0.07, delay);
      return;
    }

    if (beat === 0 || beat === 6 || beat === 8 || beat === 14) {
      this.tone(this.music, bar.bass, 0.24, 'triangle', 0.16, delay);
    }
    if (beat % 4 === 0) this.tone(this.music, 120, 0.13, 'sine', 0.26, delay, 45); // kick
    if (beat % 4 === 2) this.hiss(this.music, 0.04, 0.035, 'highpass', 7000, 9000, delay); // hat
    if (beat % 2 === 0) {
      const order = [0, 2, 1, 3, 2, 1, 3, 2];
      this.tone(this.music, bar.notes[order[beat / 2]] * 2, 0.17, 'triangle', 0.055, delay);
    }
    if (level >= 2) {
      // Supernova: a busy sparkle on top.
      this.tone(this.music, bar.notes[(beat * 3) % 4] * 4, 0.1, 'sine', 0.04, delay);
      if (beat % 4 === 2) this.tone(this.music, 120, 0.1, 'sine', 0.16, delay, 45);
    }
  }
}
