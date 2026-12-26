import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { REAL, CC, CLIP_FILES } from '../src/clips.js';

const here = (p) => new URL(`../${p}`, import.meta.url);
const all = Object.values(REAL).flat();

test('every clip has a caption, a credit and a license that allows publishing', () => {
  for (const r of all) {
    for (const k of ['cap', 'author', 'source']) assert.ok(r[k], `${r.src}: ${k} missing`);
    assert.match(r.page, /^https:\/\//);
    assert.match(r.lic, /^CC BY(-SA)? \d\.0$/, `${r.src}: ${r.lic}`);
    assert.equal(r.licUrl, CC[r.lic]);
  }
});

test('listed clips and clip files match one to one', () => {
  const files = readdirSync(here('clips')).filter((f) => f.endsWith('.mp4')).map((f) => `clips/${f}`);
  assert.deepEqual([...CLIP_FILES].sort(), files.sort());
});

test('clips/README.md credits every clip', () => {
  const readme = readFileSync(here('clips/README.md'), 'utf8');
  for (const r of all) {
    const row = readme.split('\n').find((l) => l.startsWith(`| ${r.src.slice('clips/'.length)} |`));
    assert.ok(row, `${r.src} missing`);
    for (const v of [r.cap, r.author, r.page, r.licUrl]) assert.ok(row.includes(v), `${r.src}: ${v}`);
  }
});

test('every file in the service worker list exists', () => {
  const sw = readFileSync(here('../sw.js'), 'utf8');
  const list = /const APP_FILES = \[([\s\S]*?)\];/.exec(sw)[1];
  const files = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(files.includes('lung-ultrasound/index.html'));
  for (const f of files) assert.ok(existsSync(here(`../${f}`)), `${f} missing`);
});
