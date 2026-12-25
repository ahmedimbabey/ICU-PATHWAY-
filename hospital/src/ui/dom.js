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

const two = n => String(n).padStart(2, '0');
export const fmtDate = t => { const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
export const fmtDateTime = t => `${fmtDate(t)} ${two(new Date(t).getHours())}:${two(new Date(t).getMinutes())}`;

export function ageYears(dob, now) {
  const [y, m, d] = String(dob).slice(0, 10).split('-').map(Number);
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1;
  return age;
}

// Day 1 = admission calendar date (local time).
export function dayNumber(admittedAt, now) {
  const a = new Date(admittedAt);
  const start = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today - start) / 86_400_000) + 1;
}

export const fmtTime = t => fmtDateTime(t).slice(11);
