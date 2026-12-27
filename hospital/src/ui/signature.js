// On-screen signatures: the canvas pad, and the drawing shown from saved stroke paths.
// A signature is { w, h, paths: [SVG path data] }; points are [x, y] pairs in that w × h box.
import { el } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 300;
const H = 120;
const SCALE = 2; // canvas pixels per unit, so the line stays sharp
const MIN_DIST = 2;
const MAX_LENGTH = 8192; // the domain's limit on JSON.stringify(sig)
const TOO_LONG = 'Signature too long — clear and sign again';

// Drops each point closer than `minDist` to the last one kept.
export function thinPoints(points, minDist) {
  const kept = [];
  for (const [x, y] of points) {
    const last = kept.at(-1);
    if (!last || Math.hypot(x - last[0], y - last[1]) >= minDist) kept.push([x, y]);
  }
  return kept;
}

// One path per stroke: moveto then lineto, one decimal at most, kept inside the box.
export function toPaths(strokes, { w, h }) {
  const num = (v, max) => Math.round(Math.min(Math.max(v, 0), max) * 10) / 10;
  const paths = strokes.filter(s => s.length)
    .map(s => `M${s.map(([x, y]) => `${num(x, w)} ${num(y, h)}`).join(' L')}`);
  return { w, h, paths };
}

export const signatureTooLong = sig => JSON.stringify(sig).length > MAX_LENGTH;

export function signatureSvg(sig) {
  const node = (tag, attrs) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const svg = node('svg', { class: 'signature', viewBox: `0 0 ${sig.w} ${sig.h}`, role: 'img', 'aria-label': 'Signature' });
  for (const d of sig.paths) {
    svg.append(node('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  }
  return svg;
}

// { el, value(), clear(), tooLong(), setLabel() }. value() is null until a line is drawn, and when too long.
export function signaturePad({ label }) {
  let strokes = [];
  let pointer = null; // the pointer now drawing; others (a resting palm) are ignored
  let locked = false;

  const canvas = el('canvas', { attrs: { width: W * SCALE, height: H * SCALE, role: 'img' } });
  const draw2d = canvas.getContext('2d');
  const title = el('span', { cls: 'sigpad-label' });
  const status = el('p', { cls: 'muted', attrs: { role: 'status' } });
  const clearButton = el('button', { cls: 'btn small', text: 'Clear', attrs: { type: 'button' } });
  const doneButton = el('button', { cls: 'btn small', text: 'Done', attrs: { type: 'button' } });
  const box = el('div', { cls: 'sigpad', attrs: { role: 'group' } },
    title, canvas, el('div', { cls: 'toolbar' }, clearButton, doneButton), status);

  function setLabel(text) {
    title.textContent = text;
    box.setAttribute('aria-label', text);
    canvas.setAttribute('aria-label', text);
    clearButton.setAttribute('aria-label', `Clear: ${text}`);
    doneButton.setAttribute('aria-label', `Done: ${text}`);
  }

  const signature = () => toPaths(strokes.map(s => thinPoints(s, MIN_DIST)), { w: W, h: H });
  const drawn = sig => sig.paths.some(p => p.includes('L'));
  const tooLong = () => signatureTooLong(signature());
  const value = () => {
    const sig = signature();
    return drawn(sig) && !signatureTooLong(sig) ? sig : null;
  };

  function redraw() {
    draw2d.clearRect(0, 0, canvas.width, canvas.height);
    draw2d.lineWidth = 2 * SCALE;
    draw2d.lineCap = draw2d.lineJoin = 'round';
    draw2d.strokeStyle = '#14181f'; // the pad is white in both themes
    for (const stroke of strokes) {
      draw2d.beginPath();
      for (const [i, [x, y]] of stroke.entries()) draw2d[i ? 'lineTo' : 'moveTo'](x * SCALE, y * SCALE);
      draw2d.stroke();
    }
  }

  function lock(on) {
    locked = on;
    box.classList.toggle('locked', on);
    doneButton.disabled = on;
    status.textContent = on ? 'Signature captured' : '';
  }

  function clear() {
    strokes = [];
    pointer = null;
    lock(false);
    redraw();
  }

  const point = e => {
    const rect = canvas.getBoundingClientRect();
    // Inside the dashed border.
    return [(e.clientX - rect.left - canvas.clientLeft) * W / canvas.clientWidth,
      (e.clientY - rect.top - canvas.clientTop) * H / canvas.clientHeight];
  };
  canvas.addEventListener('pointerdown', e => {
    if (locked || pointer !== null || e.button !== 0) return;
    e.preventDefault();
    pointer = e.pointerId;
    canvas.setPointerCapture(pointer);
    strokes.push([point(e)]);
  });
  canvas.addEventListener('pointermove', e => {
    if (e.pointerId !== pointer) return;
    strokes.at(-1).push(point(e));
    redraw();
  });
  const end = e => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    if (tooLong()) status.textContent = TOO_LONG;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  clearButton.addEventListener('click', clear);
  doneButton.addEventListener('click', () => {
    if (tooLong()) status.textContent = TOO_LONG;
    else if (!value()) status.textContent = 'Nothing drawn yet';
    else lock(true);
  });

  setLabel(label);
  return { el: box, value, clear, tooLong, setLabel };
}
