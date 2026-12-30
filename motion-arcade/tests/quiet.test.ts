import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isUsageReport } from '../src/cam/quiet';

describe('keeping the camera page from reporting home', () => {
  it('recognises the tracking library’s usage reports and nothing else', () => {
    expect(isUsageReport('https://odml.pa.googleapis.com/v1/log')).toBe(true);
    expect(isUsageReport('https://odml.pa.googleapis.com/v1/log?alt=proto')).toBe(true);
    expect(isUsageReport('https://storage.googleapis.com/mediapipe-models/pose_landmarker/x.task')).toBe(false);
    expect(isUsageReport('https://0.peerjs.com/peerjs/id')).toBe(false);
    expect(isUsageReport('./models/pose_landmarker_lite.task')).toBe(false);
  });

  it('knows every address the installed tracking library can report to', () => {
    // If an update of the library starts talking to a new address, this fails
    // and src/cam/quiet.ts needs a look before the update ships.
    const library = readFileSync(
      new URL('../node_modules/@mediapipe/tasks-vision/vision_bundle.mjs', import.meta.url),
      'utf8',
    );
    const addresses = [...new Set(library.match(/https?:\/\/[A-Za-z0-9.-]+\.[a-z]{2,}[^\s"'`\\)]*/g) || [])];
    // Where the library would fetch its own files from if we did not serve them ourselves (we do).
    const harmless = (url: string) => url.startsWith('https://www.gstatic.com/mediapipe/');
    const unexpected = addresses.filter((url) => !isUsageReport(url) && !harmless(url));
    expect(unexpected).toEqual([]);
    expect(addresses.some(isUsageReport)).toBe(true);
  });
});
