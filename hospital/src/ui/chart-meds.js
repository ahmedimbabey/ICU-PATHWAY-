// Orders tab (doctor order forms + all orders) and Medications tab (MAR).
import { el, fmtDateTime, fmtShortTime, orderSummary, orderStatusLabel, runAction, inputValue } from './dom.js';
import { can } from '../roles.js';
import { createOrder, ordersFor } from '../domain/orders.js';
import { allergyMatch, marFor, discontinueMed, recordDose } from '../domain/pharmacy.js';
import { infusionsFor, rateHistory, recordRate, voidRate } from '../domain/infusions.js';
import { entryWindowStart } from '../time.js';
import { LAB_PANELS, IMAGING_STUDIES, SPECIALTIES } from '../domain/catalog.js';

const TYPE_LABELS = { lab: 'Lab', imaging: 'Imaging', consult: 'Consult', med: 'Medication' };
const URGENCIES = ['routine', 'urgent', 'stat'];

const field = (label, id, control) => [el('label', { attrs: { for: id }, text: label }), control];
const select = (id, values) => el('select', { attrs: { id } }, ...values.map(v => el('option', { text: v, attrs: { value: v } })));
const input = (id, extra = {}) => el('input', { attrs: { id, type: 'text', required: '', ...extra } });

const rateInput = attrs => el('input', { attrs: { type: 'number', min: '0', max: '999', step: 'any', required: '', ...attrs } });
// An empty box is not zero: zero pauses an infusion.
const readRate = box => (inputValue(box).trim() === '' ? NaN : Number(box.value));

export const allergyWarning = (drug, patient) => {
  const hit = allergyMatch(drug, patient.allergies);
  return hit ? `Allergy warning: patient is allergic to ${hit}` : '';
};

function detailFields(type, patient) {
  if (type === 'lab') {
    const panel = select('order-panel', Object.keys(LAB_PANELS));
    return { nodes: field('Panel', 'order-panel', panel), read: () => ({ panel: panel.value }) };
  }
  if (type === 'imaging') {
    const study = select('order-study', IMAGING_STUDIES);
    const indication = input('order-indication');
    return { nodes: [...field('Study', 'order-study', study), ...field('Indication', 'order-indication', indication)], read: () => ({ study: study.value, indication: indication.value }) };
  }
  if (type === 'consult') {
    const specialty = select('order-specialty', SPECIALTIES);
    const question = el('textarea', { attrs: { id: 'order-question', rows: '3', required: '' } });
    return { nodes: [...field('Specialty', 'order-specialty', specialty), ...field('Question', 'order-question', question)], read: () => ({ specialty: specialty.value, question: question.value }) };
  }
  const [drug, dose, route, frequency] = ['drug', 'dose', 'route', 'frequency'].map(f => input(`order-${f}`));
  const indication = input('order-med-indication');
  indication.removeAttribute('required');
  const warn = el('p', { cls: 'warn', attrs: { 'data-testid': 'allergy-warning' } });
  warn.hidden = true;
  drug.addEventListener('input', () => {
    const text = allergyWarning(drug.value, patient);
    warn.textContent = text;
    warn.hidden = !text;
  });
  const continuous = el('input', { attrs: { id: 'order-continuous', type: 'checkbox' } });
  const check = el('label', { cls: 'check' }, continuous, 'Continuous infusion');
  const startRate = rateInput({ id: 'order-start-rate' });
  const frequencyNodes = field('Frequency', 'order-frequency', frequency);
  const startRateNodes = field('Start rate (mL/h)', 'order-start-rate', startRate);
  const toggle = () => {
    const on = continuous.checked;
    for (const n of frequencyNodes) n.hidden = on;
    for (const n of startRateNodes) n.hidden = !on;
    frequency.disabled = on;
    startRate.disabled = !on;
  };
  continuous.addEventListener('change', toggle);
  toggle();
  return {
    nodes: [...field('Drug', 'order-drug', drug), warn, ...field('Dose', 'order-dose', dose), ...field('Route', 'order-route', route),
      check, ...frequencyNodes, ...startRateNodes, ...field('Indication (optional)', 'order-med-indication', indication)],
    read: () => ({ drug: drug.value, dose: dose.value, route: route.value, frequency: frequency.value, indication: indication.value,
      ...(continuous.checked ? { continuous: true, startRate: readRate(startRate) } : {}) }),
  };
}

function orderForm(ctx, patient) {
  const form = el('form', { cls: 'card form', attrs: { 'aria-label': 'New order' } });
  const type = select('order-type', Object.keys(TYPE_LABELS));
  for (const o of type.options) o.textContent = TYPE_LABELS[o.value];
  const urgency = select('order-urgency', URGENCIES);
  const slot = el('div', { cls: 'form' });
  let current;
  const swap = () => { current = detailFields(type.value, patient); slot.replaceChildren(...[current.nodes].flat()); };
  type.addEventListener('change', swap);
  swap();
  form.append(...field('Order type', 'order-type', type), slot, ...field('Urgency', 'order-urgency', urgency),
    el('button', { cls: 'btn', text: 'Place order', attrs: { type: 'submit' } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, () => createOrder(ctx.db, ctx.actor, patient.id, { type: type.value, urgency: urgency.value, details: current.read() }));
  });
  return form;
}

export function renderOrders(ctx, root, patient) {
  const { db, actor } = ctx;
  const canOrder = !patient.dischargedAt && can(actor.role, 'order');
  if (canOrder) root.append(orderForm(ctx, patient));
  else if (!patient.dischargedAt) root.append(el('p', { cls: 'muted', text: 'Your role cannot place orders.' }));

  const orders = ordersFor(db, patient.id);
  if (!orders.length) { root.append(el('p', { cls: 'muted', text: 'No orders yet.' })); return; }
  for (const o of orders) {
    const card = el('article', { cls: 'card order order-row' },
      el('h3', { text: `${TYPE_LABELS[o.type]}: ${orderSummary(o)}` }),
      el('p', { cls: 'muted', text: `Urgency: ${o.urgency} · Status: ${orderStatusLabel(o)} · ordered ${fmtDateTime(o.orderedAt)} by ${o.orderedBy.name}` }));
    if (o.status === 'rejected') card.append(el('p', { cls: 'alert', text: `Rejected: ${o.rejectReason}` }));
    if (o.type === 'med' && o.status === 'verified' && canOrder) card.append(discontinueButton(ctx, o));
    root.append(card);
  }
}

function discontinueButton(ctx, o) {
  const wrap = el('div', {});
  const btn = el('button', { cls: 'btn small', text: 'Discontinue', attrs: { type: 'button' } });
  btn.addEventListener('click', () => {
    runAction(ctx, wrap, () => discontinueMed(ctx.db, ctx.actor, o.id));
  });
  wrap.append(btn);
  return wrap;
}

export function renderMeds(ctx, root, patient) {
  const mar = marFor(ctx.db, patient.id);
  if (!mar.length) { root.append(el('p', { cls: 'muted', text: 'No verified medications.' })); return; }
  const infusions = mar.filter(m => m.order.details.continuous);
  if (infusions.length) {
    root.append(el('h2', { text: 'Infusions' }), ...infusions.map(m => infusionCard(ctx, patient, m.order)));
  }
  for (const { order: o, doses } of mar.filter(m => !m.order.details.continuous)) renderDoseCard(ctx, root, patient, o, doses);
}

function renderDoseCard(ctx, root, patient, o, doses) {
  const { actor } = ctx;
  const card = el('article', { cls: 'card med-card' },
    el('h3', { text: `${o.details.drug} ${o.details.dose} ${o.details.route} ${o.details.frequency}` }),
    el('p', { cls: 'muted', text: `Status: ${orderStatusLabel(o)}${o.details.indication ? ` · ${o.details.indication}` : ''}` }));
  if (!patient.dischargedAt && o.status === 'verified') {
    if (can(actor.role, 'giveDose')) card.append(doseForm(ctx, o));
    if (can(actor.role, 'order')) card.append(discontinueButton(ctx, o));
  }
  if (!doses.length) card.append(el('p', { cls: 'muted', text: 'No doses recorded.' }));
  for (const d of [...doses].reverse()) {
    card.append(el('p', { cls: 'dose-row', text: `${fmtDateTime(d.at)} · ${d.outcome} · ${d.by.name} (${d.by.role})${d.note ? ` · ${d.note}` : ''}` }));
  }
  root.append(card);
}

function infusionCard(ctx, patient, o) {
  const { db, actor } = ctx;
  const now = db.now();
  const live = !patient.dischargedAt && o.status === 'verified';
  const current = infusionsFor(db, patient.id, now).find(i => i.order.id === o.id);
  const card = el('article', { cls: 'card infusion-card' },
    el('h3', { text: `${o.details.drug} ${o.details.dose} ${o.details.route}` }),
    el('p', { cls: 'muted', text: `Status: ${orderStatusLabel(o)}${o.details.indication ? ` · ${o.details.indication}` : ''}` }),
    el('p', { attrs: { 'data-testid': 'infusion-rate' }, text: current
      ? `${current.paused ? 'Paused (0 mL/h)' : `${current.rate} mL/h`} · last change ${fmtShortTime(current.since, now)}`
      : `Stopped ${fmtShortTime(o.discontinuedAt, now)}` }));
  if (live && can(actor.role, 'titrate')) card.append(rateForm(ctx, o));
  if (live && can(actor.role, 'order')) card.append(discontinueButton(ctx, o));
  for (const r of rateHistory(db, o.id).reverse()) card.append(rateRow(ctx, patient, r));
  return card;
}

function rateRow(ctx, patient, r) {
  const text = `${fmtDateTime(r.at)} · ${r.rate} mL/h · ${r.by.name} (${r.by.role})${r.initial ? ' · starting rate' : ''}`;
  if (r.voidedAt) {
    return el('p', { cls: 'rate-row' }, el('s', { text }),
      el('span', { cls: 'muted', text: ` Entered in error: ${r.voidedBy.name}, ${fmtDateTime(r.voidedAt)}` }));
  }
  const row = el('div', { cls: 'rate-row' }, el('span', { text }));
  const readOnly = patient.dischargedAt || Date.parse(r.at) < entryWindowStart(ctx.db.now()).getTime();
  if (!readOnly && !r.initial && can(ctx.actor.role, 'titrate')) {
    const btn = el('button', { cls: 'btn small', text: 'Entered in error', attrs: { type: 'button' } });
    btn.addEventListener('click', () => {
      if (window.confirm(`Mark this entry entered in error?\n${text}`)) runAction(ctx, row, () => voidRate(ctx.db, ctx.actor, r.id));
    });
    row.append(' ', btn);
  }
  return row;
}

function rateForm(ctx, o) {
  const form = el('form', { cls: 'form', attrs: { 'aria-label': `Change rate of ${o.details.drug}` } });
  const rate = rateInput({ id: `rate-${o.id}` });
  const time = el('input', { attrs: { id: `rate-time-${o.id}`, type: 'datetime-local' } });
  form.append(...field('New rate (mL/h, 0 pauses)', `rate-${o.id}`, rate), ...field('Time (blank = now)', `rate-time-${o.id}`, time),
    el('button', { cls: 'btn small', text: 'Change rate', attrs: { type: 'submit' } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, () => {
      const at = inputValue(time);
      recordRate(ctx.db, ctx.actor, o.id, readRate(rate), at ? new Date(at) : undefined);
    });
  });
  return form;
}

function doseForm(ctx, o) {
  const form = el('form', { cls: 'form', attrs: { 'aria-label': `Record dose of ${o.details.drug}` } });
  const note = el('input', { attrs: { type: 'text', 'aria-label': 'Note (required for held or refused)', placeholder: 'Note (required for held / refused)' } });
  const row = el('div', { cls: 'chips' });
  for (const outcome of ['given', 'held', 'refused']) {
    const btn = el('button', { cls: 'btn small', text: outcome[0].toUpperCase() + outcome.slice(1), attrs: { type: 'button' } });
    btn.addEventListener('click', () => {
      runAction(ctx, form, () => recordDose(ctx.db, ctx.actor, o.id, { outcome, note: note.value }));
    });
    row.append(btn);
  }
  form.addEventListener('submit', e => e.preventDefault()); // Enter in the note box must not reload; the outcome is chosen by button
  form.append(note, row);
  return form;
}
