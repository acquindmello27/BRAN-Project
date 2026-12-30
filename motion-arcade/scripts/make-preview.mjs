#!/usr/bin/env node
// Makes a small copy of the built game that is played with a mouse or a finger
// instead of a camera, for showing the game where a camera, a second device or
// options in the address are not available (an embedded preview, for example).
//
//   npm run build && node scripts/make-preview.mjs [folder]
//
// The copy holds the TV page only. A line in its index.html fixes the way to
// play, which the TV page otherwise takes from "?input=pointer".
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const out = path.resolve(root, process.argv[2] || 'preview');

if (!existsSync(path.join(dist, 'index.html'))) {
  console.error('Nothing built yet. Run "npm run build" first.');
  process.exit(1);
}

const TITLE = 'Nova Slice';
const ABOUT =
  'Nova Slice is an arcade slicing game from Motion Arcade, here in a version played with a mouse or a finger instead of a camera. ' +
  'Star gems fly up through a night sky: swipe through them to score, slice the golden star for double points and keep away from the dark voids. ' +
  'Rounds last one minute and end with a score and a star rating. A swipe-to-slice motion game with glowing trails and combos.';

let page = readFileSync(path.join(dist, 'index.html'), 'utf8');
const title = /<title>[^<]*<\/title>/;
if (!title.test(page)) throw new Error('index.html has no <title> to replace');
page = page.replace(
  title,
  `<title>${TITLE}</title>\n    <meta name="claude:search" content="${ABOUT}" />\n    <meta name="motion-arcade:input" content="pointer" />`,
);

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, 'assets'), { recursive: true });
writeFileSync(path.join(out, 'index.html'), page);

// Everything the TV page can ask for; nothing of the phone page or its body-tracking files.
const wanted = (name) => !/^(cam|vision_bundle)-/.test(name);
for (const name of readdirSync(path.join(dist, 'assets'))) {
  if (wanted(name)) cpSync(path.join(dist, 'assets', name), path.join(out, 'assets', name));
}
for (const name of ['awake.webm', 'config.json', 'icons/tv-192.png']) {
  mkdirSync(path.dirname(path.join(out, name)), { recursive: true });
  cpSync(path.join(dist, name), path.join(out, name));
}

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else files.push({ name: path.relative(out, full).split(path.sep).join('/'), bytes: statSync(full).size });
  }
};
walk(out);
const total = files.reduce((sum, file) => sum + file.bytes, 0);
console.log(`Preview written to ${out}: ${files.length} files, ${(total / 1024).toFixed(0)} KB`);
for (const file of files) console.log(`  ${file.name}  (${file.bytes} bytes)`);
