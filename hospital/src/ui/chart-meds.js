// Orders tab (doctor order forms + all orders) and Medications tab (MAR).
import { el, showError, fmtDateTime } from './dom.js';
import { can } from '../roles.js';
import { createOrder, ordersFor } from '../domain/orders.js';
import { allergyMatch, marFor, discontinueMed, recordDose } from '../domain/pharmacy.js';
import { LAB_PANELS, IMAGING_STUDIES, SPECIALTIES } from '../domain/catalog.js';

const TYPE_LABELS = { lab: 'Lab', imaging: 'Imaging', consult: 'Consult', med: 'Medication' };
const URGENCIES = ['routine', 'urgent', 'stat'];

const field = (label, id, control) => [el('label', { attrs: { for: id }, text: label }), control];
const select = (id, values) => el('select', { attrs: { id } }, ...values.map(v => el('option', { text: v, attrs: { value: v } })));
const input = (id, extra = {}) => el('input', { attrs: { id, type: 'text', required: '', ...extra } });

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
  return {
    nodes: [...field('Drug', 'order-drug', drug), warn, ...field('Dose', 'order-dose', dose), ...field('Route', 'order-route', route),
      ...field('Frequency', 'order-frequency', frequency), ...field('Indication (optional)', 'order-med-indication', indication)],
    read: () => ({ drug: drug.value, dose: dose.value, route: route.value, frequency: frequency.value, indication: indication.value }),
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
    try { createOrder(ctx.db, ctx.actor, patient.id, { type: type.value, urgency: urgency.value, details: current.read() }); } catch (err) { showError(form, err); return; }
    ctx.rerender();
  });
  return form;
}

const orderSummary = o => {
  const d = o.details;
  if (o.type === 'lab') return d.panel;
  if (o.type === 'imaging') return `${d.study} — ${d.indication}`;
  if (o.type === 'consult') return `${d.specialty}: ${d.question}`;
  return `${d.drug} ${d.dose} ${d.route} ${d.frequency}${d.indication ? ` (${d.indication})` : ''}`;
};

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
      el('p', { cls: 'muted', text: `Urgency: ${o.urgency} · Status: ${o.status} · ordered ${fmtDateTime(o.orderedAt)} by ${o.orderedBy.name}` }));
    if (o.status === 'rejected') card.append(el('p', { cls: 'alert', text: `Rejected: ${o.rejectReason}` }));
    if (o.type === 'med' && o.status === 'verified' && canOrder) card.append(discontinueButton(ctx, o));
    root.append(card);
  }
}

function discontinueButton(ctx, o) {
  const wrap = el('div', {});
  const btn = el('button', { cls: 'btn small', text: 'Discontinue', attrs: { type: 'button' } });
  btn.addEventListener('click', () => {
    try { discontinueMed(ctx.db, ctx.actor, o.id); } catch (err) { showError(wrap, err); return; }
    ctx.rerender();
  });
  wrap.append(btn);
  return wrap;
}

export function renderMeds(ctx, root, patient) {
  const { db, actor } = ctx;
  const mar = marFor(db, patient.id);
  if (!mar.length) { root.append(el('p', { cls: 'muted', text: 'No verified medications.' })); return; }
  const live = !patient.dischargedAt;
  for (const { order: o, doses } of mar) {
    const card = el('article', { cls: 'card med-card' },
      el('h3', { text: `${o.details.drug} ${o.details.dose} ${o.details.route} ${o.details.frequency}` }),
      el('p', { cls: 'muted', text: `Status: ${o.status}${o.details.indication ? ` · ${o.details.indication}` : ''}` }));
    if (live && o.status === 'verified') {
      if (can(actor.role, 'giveDose')) card.append(doseForm(ctx, o));
      if (can(actor.role, 'order')) card.append(discontinueButton(ctx, o));
    }
    if (!doses.length) card.append(el('p', { cls: 'muted', text: 'No doses recorded.' }));
    for (const d of [...doses].reverse()) {
      card.append(el('p', { cls: 'dose-row', text: `${fmtDateTime(d.at)} · ${d.outcome} · ${d.by.name} (${d.by.role})${d.note ? ` · ${d.note}` : ''}` }));
    }
    root.append(card);
  }
}

function doseForm(ctx, o) {
  const form = el('form', { cls: 'form', attrs: { 'aria-label': `Record dose of ${o.details.drug}` } });
  const note = el('input', { attrs: { type: 'text', 'aria-label': 'Note (required for held or refused)', placeholder: 'Note (required for held / refused)' } });
  const row = el('div', { cls: 'chips' });
  for (const outcome of ['given', 'held', 'refused']) {
    const btn = el('button', { cls: 'btn small', text: outcome[0].toUpperCase() + outcome.slice(1), attrs: { type: 'button' } });
    btn.addEventListener('click', () => {
      try { recordDose(ctx.db, ctx.actor, o.id, { outcome, note: note.value }); } catch (err) { showError(form, err); return; }
      ctx.rerender();
    });
    row.append(btn);
  }
  form.append(note, row);
  return form;
}
