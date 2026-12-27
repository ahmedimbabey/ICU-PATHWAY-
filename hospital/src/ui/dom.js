import { dayNumber, ageAt } from '../time.js';

export { dayNumber }; // Day 1 = admission calendar date

// el(tag, { cls, text, attrs, on }, ...children) → HTMLElement
export function el(tag, opts = {}, ...kids) {
  const n = document.createElement(tag);
  if (opts.cls) n.className = opts.cls;
  if (opts.text != null) n.textContent = String(opts.text);
  for (const [k, v] of Object.entries(opts.attrs || {})) n.setAttribute(k, v);
  if (opts.on) for (const [k, v] of Object.entries(opts.on)) n.addEventListener(k, v);
  for (const k of kids) if (k) n.append(k);
  return n;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

// Render (or replace) a role="alert" paragraph at the top of `container` with err.message.
export function showError(container, err) {
  container.querySelector(':scope > p.alert[role="alert"]')?.remove();
  const p = el('p', { cls: 'alert', text: err?.message || String(err), attrs: { role: 'alert' } });
  container.prepend(p);
  return p;
}

export const two = n => String(n).padStart(2, '0');
export const fmtDate = t => { const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
export const fmtDateTime = t => `${fmtDate(t)} ${two(new Date(t).getHours())}:${two(new Date(t).getMinutes())}`;

export const ageYears = (dob, now) => ageAt(dob, now) ?? '?';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// The value of a box. A half-typed date, time or number reads as '', so refuse it rather than
// take it for blank (which would save nothing, or "now").
export function inputValue(input) {
  if (input.validity.badInput) throw new Error(`Invalid value: ${input.labels?.[0]?.textContent ?? 'entry'}`);
  return input.value;
}

// A balance with its sign: `+420`, `−80`, `0`.
export const signed = n => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

export const fmtDayMonth = t => { const d = new Date(t); return `${two(d.getDate())} ${MONTHS[d.getMonth()]}`; };

// `hh:mm` if `t` is on the same local day as `now`, else `dd Mon hh:mm`.
export function fmtShortTime(t, now) {
  const d = new Date(t);
  return fmtDate(d) === fmtDate(now) ? hhmm(d) : `${fmtDayMonth(d)} ${hhmm(d)}`;
}

export const hhmm = t => `${two(new Date(t).getHours())}:${two(new Date(t).getMinutes())}`;

// Run a domain call; on Error show it in `box` (input kept), otherwise re-render the route.
export function runAction(ctx, box, fn) {
  try { fn(); } catch (err) { showError(box, err); return; }
  ctx.rerender();
}

// Forms holding work that redrawing the screen would lose. A form marked `data-dirty` has been typed into.
const UNSAVED = [
  'Operation note', 'Add addendum', 'Discussed with patient after surgery', 'Take consent', 'Emergency consent',
  'Record done', 'Log specimen', 'Clinical details', 'Histology report', 'Histology addendum',
  'Log item', 'Assign equipment', 'Restock',
  'Edit insurance', 'Request pre-approval', 'Record answer', 'Add manual line', 'Record payment',
].map(t => `form[aria-label="${t}"]`).concat('form[data-dirty]').join(', ');
export const hasUnsaved = own => [...document.querySelectorAll(UNSAVED)].some(f => f !== own);
// Ask before redrawing over such a form, other than `own`, the one being saved.
export const mayRedraw = own => !hasUnsaved(own) || window.confirm('Discard the open form?');

// One-line description of an order's details (shared by the orders tab and the queues).
export function orderSummary(o) {
  const d = o.details;
  if (o.type === 'lab') return d.panel;
  if (o.type === 'imaging') return `${d.study} — ${d.indication}`;
  if (o.type === 'consult') return `${d.specialty}: ${d.question}`;
  const frequency = d.continuous ? `continuous, start ${d.startRate} mL/h` : d.frequency;
  return `${d.drug} ${d.dose} ${d.route} ${frequency}${d.indication ? ` (${d.indication})` : ''}`;
}

// Order status for display; cancelled orders say why.
export const orderStatusLabel = o => (o.status === 'cancelled' ? `Cancelled (${String(o.cancelReason ?? 'cancelled').toLowerCase()})` : o.status);
