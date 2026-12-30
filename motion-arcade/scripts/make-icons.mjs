// Draws the icon artwork (public/icons/icon.svg) at the sizes the pages and the
// Android TV app need. The results are kept in the repository, so this only
// needs running again after the artwork changes:
//
//   node scripts/make-icons.mjs
//
// It uses a headless browser to do the drawing, so it needs Playwright, like
// the end-to-end checks.
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    // Installed for the whole machine rather than for this project.
    const require = createRequire(import.meta.url);
    for (const base of [process.env.NODE_PATH, '/opt/node-tools/node_modules'].filter(Boolean)) {
      try {
        return require(join(base, 'playwright'));
      } catch {
        // Try the next place.
      }
    }
    throw new Error('Playwright is needed: npm install --no-save playwright && npx playwright install chromium');
  }
}

const svg = readFileSync(join(root, 'public/icons/icon.svg'), 'utf8');
const font = readFileSync(
  join(root, 'node_modules/@fontsource-variable/fredoka/files/fredoka-latin-wght-normal.woff2'),
).toString('base64');

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();

  const square = async (size, out) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<style>html,body{margin:0;background:#07061a}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    await page.screenshot({ path: join(root, out), clip: { x: 0, y: 0, width: size, height: size } });
    console.log(`${out}  ${size}x${size}`);
  };

  // The banner Android TV shows on its home screen: 320x180.
  const banner = async (out) => {
    await page.setViewportSize({ width: 320, height: 180 });
    await page.setContent(`<style>
      @font-face{font-family:F;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:300 700}
      html,body{margin:0}
      .b{position:relative;width:320px;height:180px;overflow:hidden;font-family:F;
         background:radial-gradient(120% 140% at 50% 115%,#7a45ff 0%,#251256 45%,#07061a 100%)}
      .b svg{position:absolute;left:10px;top:26px;width:128px;height:128px;border-radius:28px}
      .t{position:absolute;left:150px;top:44px;color:#fff;font-weight:700;font-size:35px;line-height:1.02;letter-spacing:.01em}
      .s{position:absolute;left:151px;top:124px;color:#38e8ff;font-weight:600;font-size:11.5px;letter-spacing:.2em}
    </style><div class="b">${svg}<div class="t">Motion<br>Arcade</div><div class="s">NOVA SLICE</div></div>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(root, out), clip: { x: 0, y: 0, width: 320, height: 180 } });
    console.log(`${out}  320x180`);
  };

  await square(180, 'public/icons/cam-180.png');
  await square(192, 'public/icons/tv-192.png');
  await square(512, 'public/icons/icon-512.png');

  const res = 'android-tv/app/src/main/res';
  mkdirSync(join(root, res, 'drawable-xhdpi'), { recursive: true });
  mkdirSync(join(root, res, 'mipmap-xxhdpi'), { recursive: true });
  await banner(`${res}/drawable-xhdpi/banner.png`);
  await square(144, `${res}/mipmap-xxhdpi/ic_launcher.png`);
} finally {
  await browser.close();
}
