// Prepares the files the phone page needs for on-device pose tracking:
//   public/mediapipe/  <- MediaPipe's WebAssembly runtime (copied from node_modules)
//   public/models/     <- pose models (downloaded from Google's model storage)
//
// Run automatically after `npm install`; run by hand with `npm run setup`.
// With --soft, a failed download is a warning: the phone page then loads the
// model straight from Google's servers at run time instead.
import { copyFile, mkdir, stat, writeFile, rename } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const soft = process.argv.includes('--soft');

const WASM_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
const MODEL_BASE = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker';
const MODELS = [
  { file: 'pose_landmarker_lite.task', url: `${MODEL_BASE}/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task`, minBytes: 2_000_000 },
  { file: 'pose_landmarker_full.task', url: `${MODEL_BASE}/pose_landmarker_full/float16/latest/pose_landmarker_full.task`, minBytes: 4_000_000 },
];

async function size(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return -1;
  }
}

async function download(url, dest) {
  const tmp = `${dest}.part`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await writeFile(tmp, Buffer.from(await res.arrayBuffer()));
  } catch (err) {
    // Node's fetch ignores HTTPS_PROXY unless told otherwise; curl honours it.
    const curl = spawnSync('curl', ['-fsSL', '--retry', '2', '-o', tmp, url], { stdio: 'ignore' });
    if (curl.status !== 0) throw new Error(`could not download ${url} (${err.message})`);
  }
  await rename(tmp, dest);
}

let failed = false;

const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const wasmDest = join(root, 'public', 'mediapipe');
await mkdir(wasmDest, { recursive: true });
for (const file of WASM_FILES) {
  try {
    await copyFile(join(wasmSrc, file), join(wasmDest, file));
  } catch (err) {
    failed = true;
    console.warn(`[setup] could not copy ${file}: ${err.message}`);
  }
}

const modelDest = join(root, 'public', 'models');
await mkdir(modelDest, { recursive: true });
for (const model of MODELS) {
  const dest = join(modelDest, model.file);
  if ((await size(dest)) >= model.minBytes) continue;
  try {
    process.stdout.write(`[setup] downloading ${model.file} ... `);
    await download(model.url, dest);
    const bytes = await size(dest);
    if (bytes < model.minBytes) throw new Error(`file is only ${bytes} bytes`);
    console.log(`${(bytes / 1e6).toFixed(1)} MB`);
  } catch (err) {
    failed = true;
    console.log('failed');
    console.warn(`[setup] ${err.message}`);
  }
}

if (failed) {
  console.warn('[setup] Some pose-tracking files are missing. Run `npm run setup` to retry.');
  process.exit(soft ? 0 : 1);
}
console.log('[setup] pose-tracking files ready');
