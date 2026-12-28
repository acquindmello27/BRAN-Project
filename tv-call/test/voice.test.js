import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceDetector } from '../public/voice.js';

const run = (d, rms, from, ms) => {
  let last;
  for (let t = from; t < from + ms; t += 50) last = d.update(rms, t);
  return last;
};

test('speech is detected, held briefly, then released', () => {
  const d = new VoiceDetector();
  assert.equal(run(d, 0.002, 0, 1000), false);
  assert.equal(d.update(0.1, 1000), true);
  assert.equal(d.update(0.002, 1500), true);
  assert.equal(d.update(0.002, 2000), false);
});

test('a steady fan becomes background, and speech over it still counts', () => {
  const d = new VoiceDetector();
  assert.equal(run(d, 0.03, 0, 40_000), false);
  assert.equal(d.update(0.15, 40_000), true);
});

test('normal speech with pauses stays detected for a long story', () => {
  const d = new VoiceDetector();
  for (let t = 0; t < 120_000; t += 50) {
    const talking = d.update(t % 1000 < 700 ? 0.1 : 0.003, t);
    assert.equal(talking, true, `lost at ${t}ms`);
  }
});
