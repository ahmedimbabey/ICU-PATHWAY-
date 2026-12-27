import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thinPoints, toPaths, signatureTooLong, signatureSvg } from '../src/ui/signature.js';
import { cleanSignature } from '../src/domain/consent.js';

const SIZE = { w: 300, h: 120 };

test('thinPoints drops points closer than minDist to the last one kept', () => {
  const points = [[0, 0], [1, 0], [1.9, 0], [2, 0], [2.5, 0], [5, 0], [5, 1]];
  assert.deepEqual(thinPoints(points, 2), [[0, 0], [2, 0], [5, 0]]);
  assert.deepEqual(thinPoints([], 2), []);
  assert.deepEqual(thinPoints([[3, 3]], 2), [[3, 3]]);
});

test('toPaths output passes cleanSignature, rounded to one decimal and kept inside the pad', () => {
  const sig = toPaths([[[10.04, 20.06], [33.333, 44.449], [-0.02, 500]], [[50, 50]], []], SIZE);
  assert.deepEqual(sig, { w: 300, h: 120, paths: ['M10 20.1 L33.3 44.4 L0 120', 'M50 50'] });
  assert.deepEqual(cleanSignature(sig), sig);
  assert.equal(signatureTooLong(sig), false);
});

test('a long scribble is reported as too long', () => {
  const stroke = Array.from({ length: 1500 }, (_, i) => [(i * 7.3) % 300, (i * 3.7) % 120]);
  const sig = toPaths([stroke], SIZE);
  assert.ok(JSON.stringify(sig).length > 8192);
  assert.equal(signatureTooLong(sig), true);
  assert.throws(() => cleanSignature(sig), { message: 'Invalid signature' });
});

test('signatureSvg builds elements and only ever sets attributes', () => {
  const node = (ns, tag) => ({
    ns, tag, attrs: {}, kids: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    append(kid) { this.kids.push(kid); },
    set innerHTML(v) { throw new Error('innerHTML used'); },
  });
  globalThis.document = { createElementNS: node };
  try {
    const paths = ['M1 1 L2 2', '"><script>alert(1)</script>'];
    const svg = signatureSvg({ ...SIZE, paths });
    assert.equal(svg.tag, 'svg');
    assert.equal(svg.ns, 'http://www.w3.org/2000/svg');
    assert.equal(svg.attrs.viewBox, '0 0 300 120');
    assert.deepEqual(svg.kids.map(k => [k.tag, k.attrs.d]), paths.map(d => ['path', d]));
  } finally {
    delete globalThis.document;
  }
});
