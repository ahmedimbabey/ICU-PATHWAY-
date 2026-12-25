// Department queues: pharmacy, lab, radiology, consult.
import { el, showError, fmtDateTime } from './dom.js';
import { can } from '../roles.js';
import { queue, resultLab, reportImaging, replyConsult } from '../domain/orders.js';
import { verifyMed, rejectMed } from '../domain/pharmacy.js';
import { currentStay } from '../domain/patients.js';
import { LAB_PANELS } from '../domain/catalog.js';
import { UNIT_LABELS } from './board.js';
import { allergyWarning } from './chart-meds.js';

const TITLES = { pharmacy: 'Pharmacy queue', lab: 'Lab queue', radiology: 'Radiology queue', consult: 'Consult queue' };
const ACTIONS = { pharmacy: 'verifyMed', lab: 'resultLab', radiology: 'reportImaging', consult: 'replyConsult' };

export function queueView(ctx, root, { dept }) {
  if (!Object.hasOwn(TITLES, dept)) {
    root.append(el('h1', { text: 'Unknown queue' }), el('p', { cls: 'muted', text: `There is no "${dept}" queue.` }));
    return;
  }
  const { db, actor } = ctx;
  root.append(el('h1', { text: TITLES[dept] }));
  const orders = queue(db, dept, actor);
  const acts = can(actor.role, ACTIONS[dept]);
  if (!acts) root.append(el('p', { cls: 'muted', text: 'Read-only: your role cannot act on this queue.' }));
  if (!orders.length) { root.append(el('p', { cls: 'muted', text: 'Nothing waiting' })); return; }
  for (const o of orders) root.append(row(ctx, dept, o, acts));
}

function summary(o) {
  const d = o.details;
  if (o.type === 'lab') return `Lab: ${d.panel}`;
  if (o.type === 'imaging') return `Imaging: ${d.study} — ${d.indication}`;
  if (o.type === 'consult') return `Consult: ${d.specialty} — ${d.question}`;
  return `${d.drug} ${d.dose} ${d.route} ${d.frequency}${d.indication ? ` (${d.indication})` : ''}`;
}

function row(ctx, dept, o, acts) {
  const patient = ctx.db.state.patients.find(p => p.id === o.patientId);
  const stay = currentStay(patient);
  const card = el('article', { cls: 'card queue-row' },
    el('h3', {}, el('a', { text: patient.name, attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/overview` } }), ` — ${UNIT_LABELS[stay.unit]} · bed ${stay.bed}`),
    el('p', { text: summary(o) }),
    el('p', { cls: 'muted', text: `Urgency: ${o.urgency} · ordered ${fmtDateTime(o.orderedAt)} by ${o.orderedBy.name}` }));
  if (dept === 'pharmacy') {
    const text = allergyWarning(o.details.drug, patient);
    if (text) card.append(el('p', { cls: 'warn', text }));
  }
  if (acts) card.append(form(ctx, dept, o, card));
  return card;
}

const done = (ctx, box, fn) => { try { fn(); } catch (err) { showError(box, err); return; } ctx.rerender(); };

function form(ctx, dept, o, card) {
  const { db, actor } = ctx;
  const f = el('form', { cls: 'form', attrs: { 'aria-label': 'Act on order' } });
  if (dept === 'pharmacy') {
    const reason = el('input', { attrs: { type: 'text', 'aria-label': 'Reject reason', placeholder: 'Reason (required to reject)' } });
    const verify = el('button', { cls: 'btn small', text: 'Verify', attrs: { type: 'button' } });
    const reject = el('button', { cls: 'btn small', text: 'Reject', attrs: { type: 'button' } });
    verify.addEventListener('click', () => done(ctx, f, () => verifyMed(db, actor, o.id)));
    reject.addEventListener('click', () => done(ctx, f, () => rejectMed(db, actor, o.id, reason.value)));
    f.append(verify, reason, reject);
    return f;
  }
  if (dept === 'lab') {
    const inputs = {};
    const grid = el('div', { cls: 'field-grid' });
    for (const t of LAB_PANELS[o.details.panel]) {
      const id = `lab-${o.id}-${t.code}`;
      inputs[t.code] = el('input', { attrs: { id, name: t.code, type: 'number', step: 'any', required: '' } });
      grid.append(el('div', {}, el('label', { attrs: { for: id }, text: `${t.name}${t.unit ? ` (${t.unit})` : ''}` }), inputs[t.code]));
    }
    f.append(grid, el('button', { cls: 'btn small', text: 'Submit', attrs: { type: 'submit' } }));
    f.addEventListener('submit', e => {
      e.preventDefault();
      const values = Object.fromEntries(Object.entries(inputs).map(([c, i]) => [c, i.value === '' ? NaN : Number(i.value)]));
      done(ctx, f, () => resultLab(db, actor, o.id, values));
    });
    return f;
  }
  const text = el('textarea', { attrs: { rows: '3', required: '', 'aria-label': dept === 'radiology' ? 'Report' : 'Reply' } });
  f.append(text, el('button', { cls: 'btn small', text: dept === 'radiology' ? 'Submit report' : 'Send reply', attrs: { type: 'submit' } }));
  f.addEventListener('submit', e => {
    e.preventDefault();
    done(ctx, f, () => (dept === 'radiology' ? reportImaging : replyConsult)(db, actor, o.id, text.value));
  });
  return f;
}
