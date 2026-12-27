// Bundles tab: active bundles with item states, events panel, manual start.
import { el, fmtDateTime, hhmm, runAction, inputValue } from './dom.js';
import { devicesFor, deviceText } from '../domain/devices.js';
import { can } from '../roles.js';
import { bundleStatus, tickItem, endBundle, startEvent, endEvent, startBundle } from '../domain/bundles.js';
import { currentStay } from '../domain/patients.js';
import { BUNDLES, EVENT_TYPES, DEVICES } from '../data/bundles.js';
import { shiftWindow } from '../time.js';


export function windowLabel(bundle, window) {
  if (bundle.frequency === 'once') return `Due by ${hhmm(window.end)}`;
  const range = `${hhmm(window.start)}–${hhmm(window.end)}`;
  return bundle.frequency === 'shift' ? `${shiftWindow(window.start).label} shift ${range}` : `Day ${range}`;
}


export function renderBundles(ctx, root, patient) {
  const { db, actor } = ctx;
  const live = !patient.dischargedAt;
  const statuses = live ? bundleStatus(db, patient.id, db.now()) : [];
  if (!statuses.length) root.append(el('p', { cls: 'muted', text: live ? 'No active bundles.' : 'No active bundles (patient discharged).' }));
  for (const s of statuses) root.append(bundleCard(ctx, s));
  if (live && can(actor.role, 'bundleEvent')) root.append(eventsPanel(ctx, patient, statuses));
}

function bundleCard(ctx, { instance, bundle, window, items }) {
  const { actor } = ctx;
  const card = el('article', { cls: 'card bundle-card' },
    el('h3', {}, bundle.name, ' ', el('span', { cls: 'badge draft', text: 'Draft' })),
    el('p', { cls: 'muted', text: windowLabel(bundle, window) }));
  const list = el('ul', { cls: 'bundle-items' });
  for (const { item, done, state } of items) {
    const li = el('li', { cls: 'bundle-item' }, el('span', { text: `${item.text} ` }),
      el('span', { cls: `chip state-${state}`, text: state === 'done' ? `done — ${done.by.name}, ${fmtDateTime(done.at)}` : state }));
    if (state !== 'done' && can(actor.role, 'tickBundle')) {
      const btn = el('button', { cls: 'btn small', text: 'Mark done', attrs: { type: 'button', 'aria-label': `Mark done: ${item.text}` } });
      btn.addEventListener('click', () => runAction(ctx, card, () => tickItem(ctx.db, actor, instance.id, item.id)));
      li.append(' ', btn);
    }
    list.append(li);
  }
  card.append(list);
  const links = el('div', { cls: 'chips' });
  if (bundle.pathway) links.append(el('a', { cls: 'btn small', text: 'Open pathway', attrs: { href: `../#/p/${encodeURIComponent(bundle.pathway)}` } }));
  if (can(actor.role, 'bundleEvent')) {
    const end = el('button', { cls: 'btn small', text: 'End bundle', attrs: { type: 'button' } });
    end.addEventListener('click', () => runAction(ctx, card, () => endBundle(ctx.db, actor, instance.id)));
    links.append(end);
  }
  card.append(links);
  return card;
}

function eventsPanel(ctx, patient, statuses) {
  const { db, actor } = ctx;
  const panel = el('section', { cls: 'card', attrs: { 'aria-label': 'Events' } }, el('h2', { text: 'Events' }));
  const active = db.state.events.filter(e => e.patientId === patient.id && e.endedAt === null);
  if (!active.length) panel.append(el('p', { cls: 'muted', text: 'No active events.' }));
  const devices = devicesFor(db, patient.id, db.now());
  for (const e of active) {
    const end = el('button', { cls: 'btn small', text: 'End', attrs: { type: 'button', 'aria-label': `End event: ${label(e.type)}` } });
    end.addEventListener('click', () => runAction(ctx, panel, () => endEvent(db, actor, e.id)));
    // A line or tube is described by its device: insertion, not charting, time.
    const device = devices.find(d => d.id === e.id);
    const text = device
      ? `${label(e.type)}: ${deviceText(device)} · inserted ${fmtDateTime(device.insertedAt)} `
      : `${label(e.type)} since ${fmtDateTime(e.at)} `;
    panel.append(el('p', {}, text, end));
  }

  const free = EVENT_TYPES.filter(t => !active.some(e => e.type === t.id));
  if (free.length) panel.append(startEventRow(ctx, patient, free, panel));

  const unit = currentStay(patient).unit;
  const running = new Set(statuses.map(s => s.bundle.id));
  const manual = BUNDLES.filter(b => b.units.includes(unit) && !running.has(b.id));
  if (manual.length) panel.append(pickRow('Start bundle manually', 'bundle-select', manual.map(b => [b.id, b.name]), 'Start bundle', v => startBundle(db, actor, patient.id, v), ctx, panel));
  return panel;
}

const label = type => EVENT_TYPES.find(t => t.id === type)?.label ?? type;

// Start event, with site and insertion time when the chosen event is a line or tube.
function startEventRow(ctx, patient, free, box) {
  const site = el('select', { attrs: { id: 'event-site' } });
  const inserted = el('input', { attrs: { id: 'event-inserted', type: 'datetime-local' } });
  const device = [
    el('label', { attrs: { for: 'event-site' }, text: 'Site' }), site,
    el('label', { attrs: { for: 'event-inserted' }, text: 'Inserted at (blank = now)' }), inserted,
  ];
  const row = pickRow('Start event', 'event-select', free.map(t => [t.id, t.label]), 'Start', type => {
    let opts = {};
    if (DEVICES[type]) {
      const at = inputValue(inserted);
      opts = { site: site.value || null, insertedAt: at ? new Date(at) : undefined };
    }
    startEvent(ctx.db, ctx.actor, patient.id, type, opts);
  }, ctx, box);
  const type = row.querySelector('select');
  const rowLabel = row.querySelector('label[for="event-select"]');
  const sync = () => {
    // A line or tube the team inserts goes through the Procedures tab; this records one already there.
    rowLabel.textContent = DEVICES[type.value] ? 'Record device already in place' : 'Start event';
    for (const n of device) n.hidden = !DEVICES[type.value];
    site.replaceChildren(...['', ...(DEVICES[type.value]?.sites ?? [])].map(s => el('option', { text: s || '—', attrs: { value: s } })));
    inserted.value = '';
  };
  type.addEventListener('change', sync);
  sync();
  type.after(...device);
  return row;
}

function pickRow(title, id, options, buttonText, run, ctx, box) {
  const sel = el('select', { attrs: { id } }, ...options.map(([v, t]) => el('option', { text: t, attrs: { value: v } })));
  const btn = el('button', { cls: 'btn small', text: buttonText, attrs: { type: 'button' } });
  btn.addEventListener('click', () => runAction(ctx, box, () => run(sel.value)));
  return el('div', { cls: 'form' }, el('label', { attrs: { for: id }, text: title }), sel, btn);
}
