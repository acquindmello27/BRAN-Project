// On-device pose tracking for the phone, using MediaPipe's pose landmarker.
// The camera picture is analysed right here; nothing but landmark coordinates
// ever leaves the device.
import type { NormalizedLandmark, PoseLandmarker } from '@mediapipe/tasks-vision';

export type ModelName = 'lite' | 'full';
export type Delegate = 'GPU' | 'CPU';

export interface PoseEngine {
  readonly delegate: Delegate;
  readonly model: ModelName;
  /** One landmark list per person found in the current video frame. */
  detect(source: HTMLVideoElement, timeMs: number): NormalizedLandmark[][];
  close(): void;
}

export interface PoseEngineOptions {
  model: ModelName;
  delegate: Delegate | 'auto';
  numPoses: number;
  onProgress(text: string): void;
  /**
   * Called if the browser takes the engine's graphics away while it is in use
   * (phones do that to pages left in the background). The engine is then dead
   * and has to be made again.
   */
  onLost?(): void;
}

/** Filled in when the site is built (vite.config.ts). */
declare const __TRACKING_VERSION__: string;

const REMOTE_MODELS = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker';
const MIN_MODEL_BYTES = 1_000_000;

async function fetchModel(model: ModelName, onProgress: (text: string) => void): Promise<Uint8Array> {
  const file = `pose_landmarker_${model}`;
  const sources = [
    new URL(`./models/${file}.task`, document.baseURI).href,
    `${REMOTE_MODELS}/${file}/float16/latest/${file}.task`,
  ];
  for (const url of sources) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const total = Number(res.headers.get('content-length')) || 0;
      let bytes: Uint8Array;
      if (res.body && total > 0) {
        const reader = res.body.getReader();
        bytes = new Uint8Array(total);
        let received = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (received + value.length > bytes.length) {
            // The server's size was for a compressed copy; grow as we go.
            const grown = new Uint8Array(Math.max(bytes.length * 2, received + value.length));
            grown.set(bytes.subarray(0, received));
            bytes = grown;
          }
          bytes.set(value, received);
          received += value.length;
          onProgress(`Loading body tracking… ${Math.min(99, Math.round((received / total) * 100))}%`);
        }
        bytes = bytes.subarray(0, received);
      } else {
        bytes = new Uint8Array(await res.arrayBuffer());
      }
      // A missing file on some hosts comes back as a small "not found" page.
      if (bytes.length >= MIN_MODEL_BYTES) return bytes;
    } catch {
      // Try the next source.
    }
  }
  throw new Error('Could not download the body-tracking model. Check the internet connection and try again.');
}

export async function createPoseEngine(options: PoseEngineOptions): Promise<PoseEngine> {
  options.onProgress('Loading body tracking…');
  const [vision, modelBytes] = await Promise.all([
    import('@mediapipe/tasks-vision'),
    fetchModel(options.model, options.onProgress),
  ]);
  options.onProgress('Starting body tracking…');
  // The library's own files keep their names from one version to the next.
  // Putting the version in their address makes sure a phone never mixes a copy
  // it has kept from last time with newer code.
  const files = new URL('./mediapipe/', document.baseURI).href;
  const stamp = `?v=${encodeURIComponent(__TRACKING_VERSION__)}`;
  const fileset = {
    wasmLoaderPath: `${files}vision_wasm_internal.js${stamp}`,
    wasmBinaryPath: `${files}vision_wasm_internal.wasm${stamp}`,
  };

  const order: Delegate[] = options.delegate === 'auto' ? ['GPU', 'CPU'] : [options.delegate];
  let lastError: unknown = null;
  for (const delegate of order) {
    let landmarker: PoseLandmarker | null = null;
    // Both ways of tracking read the camera picture through this canvas.
    const canvas = document.createElement('canvas');
    const use = { live: true };
    canvas.addEventListener('webglcontextlost', () => {
      if (use.live && options.onLost) options.onLost();
    });
    try {
      landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: modelBytes.slice(), delegate },
        // An explicit on-page canvas is the dependable choice on iOS Safari.
        canvas,
        runningMode: 'VIDEO',
        numPoses: options.numPoses,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputSegmentationMasks: false,
      });
      return wrap(landmarker, delegate, options.model, use);
    } catch (err) {
      lastError = err;
      use.live = false;
      if (landmarker) {
        try {
          landmarker.close();
        } catch {
          // Nothing to clean up.
        }
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function wrap(landmarker: PoseLandmarker, delegate: Delegate, model: ModelName, use: { live: boolean }): PoseEngine {
  let lastTime = 0;
  const run = (source: TexImageSource, timeMs: number) => {
    // Timestamps handed to the tracker must always increase.
    lastTime = Math.max(timeMs, lastTime + 1);
    return landmarker.detectForVideo(source, lastTime).landmarks;
  };

  // Run once on a blank picture: this compiles shaders up front and makes a
  // broken GPU path fail here, where the caller can still fall back to CPU.
  const blank = document.createElement('canvas');
  blank.width = 64;
  blank.height = 64;
  const g = blank.getContext('2d');
  if (g) {
    g.fillStyle = '#000';
    g.fillRect(0, 0, 64, 64);
  }
  run(blank, performance.now());

  return {
    delegate,
    model,
    detect: (source, timeMs) => run(source, timeMs),
    close: () => {
      use.live = false;
      landmarker.close();
    },
  };
}
