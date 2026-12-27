// Browser check. Run from the repo root: node lung-ultrasound/tests/e2e/smoke.mjs
// Uses installed Google Chrome when there is one: Playwright's own Chromium may lack the H.264 decoder the clips need.
// SHOTS=<folder> also saves screenshots there.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { REAL, CLIP_FILES } from '../../src/clips.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PORT = 8766;
const HOME = `http://127.0.0.1:${PORT}/`;
const SIM = `${HOME}lung-ultrasound/`;
const PHONE = { width: 375, height: 740 };

function check(cond, msg) { if (!cond) throw new Error(msg); }
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) });

async function playing(page, src) {
  await page.waitForFunction((s) => {
    const v = document.getElementById('vid');
    return v.src.endsWith(s) && v.videoWidth > 0 && v.currentTime > 0;
  }, src, { timeout: 8000 }).catch(() => { throw new Error(`${src} does not play`); });
}

async function fitsWidth(page, where) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(over <= 0, `${where}: page is ${over}px wider than the screen`);
}

async function playAllClips(page) {
  for (const [id, clips] of Object.entries(REAL)) {
    await page.click(`#nav-${id}`);
    await page.click('#src-real');
    for (let i = 0; i < clips.length; i++) {
      if (clips.length > 1) await page.click(`#clipPick button[data-k="${i}"]`);
      await playing(page, clips[i].src);
      const credit = await page.locator('#credit').innerText();
      for (const v of [clips[i].cap, clips[i].author, clips[i].source, clips[i].lic]) {
        check(credit.includes(v), `${clips[i].src}: credit lacks "${v}"`);
      }
    }
  }
}

const STEPS = [
  ['the app links to the simulator', async ({ page }) => {
    await page.goto(HOME);
    await page.click('a[href="lung-ultrasound/"]');
    await page.waitForSelector('#nav .item');
    check(page.url() === SIM, `unexpected address ${page.url()}`);
    check(await page.locator('#nav .item').count() === 13, 'expected 13 findings');
  }],
  ['every finding opens and draws an image', async ({ page }) => {
    for (const b of await page.locator('#nav .item').all()) {
      await b.click();
      const name = await b.locator('span').first().innerText();
      check(await page.locator('#info h2').innerText() === name, `${name}: notes do not match`);
      const lit = await page.evaluate(() => {
        const c = document.getElementById('cvB');
        const d = c.getContext('2d').getImageData(140, 60, 280, 360).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 40) n++;
        return n / (d.length / 4);
      });
      check(lit > 0.03, `${name}: image is almost black`);
    }
    await shot(page, 'library');
  }],
  ['every real clip plays and shows its credit', async ({ page }) => {
    await playAllClips(page);
    await shot(page, 'real-clip');
  }],
  ['quiz scores an answer and moves on', async ({ page }) => {
    await page.click('#tab-quiz');
    check(await page.locator('.opts button').count() === 4, 'expected 4 options');
    await page.click('#opt-0');
    await page.waitForSelector('.fb');
    check(/\/ 1$/.test(await page.locator('.score').innerText()), 'answer was not counted');
    check(await page.locator('.opts button.ok').count() === 1, 'right answer is not marked');
    await shot(page, 'quiz');
    await page.click('#btnNext');
    check(await page.locator('.opts button:enabled').count() === 4, 'next question did not open');
  }],
  ['BLUE protocol: scan every point, diagnose, next patient', async ({ page }) => {
    await page.click('#tab-blue');
    for (const k of ['rU', 'lU', 'rL', 'lL', 'rP', 'lP', 'veins']) {
      await page.click(`#pt-${k} circle`);
      check(/cur/.test(await page.locator(`#pt-${k}`).getAttribute('class')), `${k} was not scanned`);
    }
    await page.click('#dx-pe');
    await page.waitForSelector('.fb');
    check(await page.locator('.tree .on').count() >= 2, 'decision path is not highlighted');
    await shot(page, 'blue');
    await page.click('#btnNextBlue');
    check(await page.locator('.opts button:enabled').count() === 5, 'next patient did not open');
  }],
  ['fits a phone screen in all three tabs', async ({ page }) => {
    await page.setViewportSize(PHONE);
    for (const t of ['lib', 'quiz', 'blue']) {
      await page.click(`#tab-${t}`);
      await fitsWidth(page, t);
      await shot(page, `phone-${t}`);
    }
    await page.goto(HOME);
    await page.waitForSelector('a[href="lung-ultrasound/"]');
    await fitsWidth(page, 'home');
    await shot(page, 'phone-home');
  }],
  ['works offline: page, every clip and the pathways', async ({ page, context }) => {
    await page.goto(SIM);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.waitForFunction(async (n) => (await (await caches.open('icu-pathways-clips')).keys()).length === n, CLIP_FILES.length);
    await context.setOffline(true);
    await page.goto(SIM);
    check(await page.title() === 'Lung Ultrasound ICU Simulator', 'offline page is not the simulator');
    await playAllClips(page);
    const part = await page.evaluate(async (f) => {
      const r = await fetch(f, { headers: { Range: 'bytes=10-19' } });
      return [r.status, (await r.arrayBuffer()).byteLength, r.headers.get('content-range').startsWith('bytes 10-19/')].join();
    }, CLIP_FILES[0]);
    check(part === '206,10,true', `byte range answer was ${part}`);
    await page.click('a.home');
    await page.waitForSelector('a[href^="#/p/"]');
    await context.setOffline(false);
  }],
];

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
let browser, failed = false;
try {
  for (let i = 0; ; i++) {
    if (server.exitCode !== null) throw new Error(`port ${PORT} is in use`);
    if (await fetch(SIM).then((r) => r.ok, () => false)) break;
    if (i === 50) throw new Error('http server did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  for (const [name, fn] of STEPS) {
    await fn({ page, context }).catch((e) => { throw new Error(`${name}: ${e.message}`); });
    check(!errors.length, `${name}: page error: ${errors.join('; ')}`);
    console.log(`ok   ${name}`);
  }
} catch (e) {
  failed = true;
  console.error(`FAIL ${e.message}`);
} finally {
  await browser?.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
