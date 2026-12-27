// Vitals (+ trend charts), labs, radiology, consultations tabs.
import { el, showError, fmtDateTime, orderStatusLabel } from './dom.js';
import { can } from '../roles.js';
import { vitalsFor, recordVitals, flagVitals, VITAL_RANGES } from '../domain/vitals.js';
import { ordersFor } from '../domain/orders.js';
import { currentStay } from '../domain/patients.js';
import { LAB_PANELS } from '../domain/catalog.js';
import { lineChart } from './svgchart.js';
import { news2 } from '../domain/news2.js';
import { news2Chip } from './board.js';
import { histologyResults } from './histology.js';

export const VITAL_LABELS = { hr: 'HR', sbp: 'SBP', dbp: 'DBP', rr: 'RR', spo2: 'SpO₂', temp: 'Temp', gcs: 'GCS', pain: 'Pain', uo: 'UO (mL/h)' };
const CHARTED = ['hr', 'sbp', 'rr', 'spo2'];
export const RASS_VALUES = [4, 3, 2, 1, 0, -1, -2, -3, -4, -5];
export const rassText = n => (n > 0 ? `+${n}` : String(n));

export function renderVitals(ctx, root, patient) {
  const { db, actor } = ctx;
  if (!patient.dischargedAt && can(actor.role, 'vitals')) {
    const form = el('form', { cls: 'card form vitals-form', attrs: { 'aria-label': 'Record vitals' } });
    const grid = el('div', { cls: 'field-grid' });
    const inputs = {};
    const inIcu = currentStay(patient).unit === 'icu';
    for (const f of Object.keys(VITAL_RANGES)) {
      if (f === 'uo' && inIcu) continue; // ICU urine output is charted as a fluid output
      inputs[f] = el('input', { attrs: { id: `v-${f}`, type: 'number', step: 'any', inputmode: 'decimal' } });
      grid.append(el('div', {}, el('label', { attrs: { for: `v-${f}` }, text: VITAL_LABELS[f] }), inputs[f]));
    }
    inputs.rass = el('select', { attrs: { id: 'v-rass' } },
      ...['', ...RASS_VALUES].map(n => el('option', { text: n === '' ? '—' : rassText(n), attrs: { value: n } })));
    grid.append(el('div', {}, el('label', { attrs: { for: 'v-rass' }, text: 'RASS' }), inputs.rass));
    const o2 = el('input', { attrs: { id: 'v-o2', type: 'checkbox' } });
    o2.checked = !!vitalsFor(db, patient.id).at(-1)?.o2; // oxygen usually continues between sets
    form.append(grid, el('label', { cls: 'check', attrs: { for: 'v-o2' } }, o2, 'On oxygen'), el('button', { cls: 'btn', text: 'Record vitals', attrs: { type: 'submit' } }));
    form.addEventListener('submit', e => {
      e.preventDefault();
      const v = {};
      for (const [f, i] of Object.entries(inputs)) if (i.value.trim() !== '') v[f] = Number(i.value);
      try { recordVitals(db, actor, patient.id, { ...v, o2: o2.checked }); } catch (err) { showError(form, err); return; }
      ctx.rerender();
    });
    root.append(form);
  }

  const sets = vitalsFor(db, patient.id);
  if (!sets.length) { root.append(el('p', { cls: 'muted', text: 'No vitals recorded.' })); return; }

  const charts = el('div', { cls: 'charts' });
  for (const f of CHARTED) {
    const [low, high] = VITAL_RANGES[f];
    const pts = sets.filter(s => typeof s[f] === 'number').map(s => ({ t: new Date(s.at), v: s[f] }));
    charts.append(lineChart(pts, { label: VITAL_LABELS[f], low, high }));
  }
  root.append(charts);

  const fields = Object.keys(VITAL_RANGES);
  const tbody = el('tbody');
  for (const s of [...sets].reverse()) {
    const flags = flagVitals(s);
    const tr = el('tr', {}, el('td', { attrs: { 'data-label': 'Time' }, text: fmtDateTime(s.at) }));
    for (const f of fields) {
      const has = typeof s[f] === 'number';
      tr.append(el('td', { cls: flags[f] ? `flag-${flags[f]}` : '', attrs: { 'data-label': VITAL_LABELS[f] }, text: has ? `${s[f]}${flags[f] ? ` ${flags[f]}` : ''}` : '—' }));
    }
    tr.append(el('td', { attrs: { 'data-label': 'RASS' }, text: typeof s.rass === 'number' ? rassText(s.rass) : '—' }),
      el('td', { attrs: { 'data-label': 'O₂' }, text: s.o2 ? 'Yes' : '—' }),
      el('td', { attrs: { 'data-label': 'NEWS2' } }, news2Chip(news2(s))),
      el('td', { attrs: { 'data-label': 'By' }, text: s.by.name }));
    tbody.append(tr);
  }
  root.append(el('table', { cls: 'board vitals' },
    el('thead', {}, el('tr', {}, ...['Time', ...fields.map(f => VITAL_LABELS[f]), 'RASS', 'O₂', 'NEWS2', 'By'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))), tbody));
}

// The results tab: laboratory results, then any histopathology.
export function renderLabs(ctx, root, patient) {
  labResults(ctx, root, patient);
  histologyResults(ctx, root, patient);
}

function labResults(ctx, root, patient) {
  const labs = ordersFor(ctx.db, patient.id, 'lab');
  const resulted = labs.filter(o => o.status === 'resulted');
  const pending = labs.filter(o => o.status === 'ordered');
  const cancelled = labs.filter(o => o.status === 'cancelled');
  root.append(el('p', { cls: 'muted', text: 'Sample reference ranges (prototype only).' }));
  if (pending.length) root.append(el('p', { text: `Awaiting result: ${pending.map(o => o.details.panel).join(', ')}` }));
  if (cancelled.length) root.append(el('p', { cls: 'muted', text: `${cancelled.map(o => o.details.panel).join(', ')}: ${orderStatusLabel(cancelled[0])}` }));
  if (!resulted.length) { root.append(el('p', { cls: 'muted', text: 'No lab results yet.' })); return; }
  for (const panel of Object.keys(LAB_PANELS)) {
    const orders = resulted.filter(o => o.details.panel === panel); // newest first
    if (!orders.length) continue;
    const latest = orders[0];
    const trend = el('div', { cls: 'trend' });
    const tbody = el('tbody');
    for (const r of latest.result.values) {
      const link = el('button', { cls: 'linklike', text: r.name, attrs: { type: 'button' } });
      link.addEventListener('click', () => {
        const pts = [...orders].reverse().flatMap(o => {
          const m = o.result.values.find(x => x.code === r.code);
          return m ? [{ t: new Date(o.resultedAt), v: m.value }] : [];
        });
        trend.replaceChildren(lineChart(pts, { label: `${r.name}${r.unit ? ` (${r.unit})` : ''}`, low: r.low, high: r.high }));
      });
      const cell = (label, content, cls) => el('td', { cls, attrs: { 'data-label': label } }, content);
      tbody.append(el('tr', {},
        cell('Test', link), cell('Value', document.createTextNode(String(r.value)), r.flag ? `flag-${r.flag}` : ''),
        cell('Unit', document.createTextNode(r.unit || '—')), cell('Range', document.createTextNode(`${r.low}–${r.high}`)),
        cell('Flag', document.createTextNode(r.flag ?? ''), r.flag ? `flag-${r.flag}` : '')));
    }
    root.append(el('section', { cls: 'card' },
      el('h2', { text: `${panel} — resulted ${fmtDateTime(latest.resultedAt)}` }),
      el('table', { cls: 'board labs' },
        el('thead', {}, el('tr', {}, ...['Test', 'Value', 'Unit', 'Range', 'Flag'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))), tbody),
      trend));
  }
}

function orderList(root, orders, empty, titleOf, askOf, answerOf, whoLabel) {
  if (!orders.length) { root.append(el('p', { cls: 'muted', text: empty })); return; }
  for (const o of orders) {
    const card = el('article', { cls: 'card order' },
      el('h3', { text: titleOf(o) }), el('p', { cls: 'muted', text: `Status: ${orderStatusLabel(o)} · ordered ${fmtDateTime(o.orderedAt)} by ${o.orderedBy.name}` }),
      el('p', {}, el('strong', { text: askOf[0] }), ` ${askOf[1](o)}`));
    if (o.result) {
      card.append(el('div', { cls: 'note-text', text: answerOf(o) }),
        el('p', { cls: 'byline muted', text: `${whoLabel} ${o.resultedBy.name} (${o.resultedBy.role}) · ${fmtDateTime(o.resultedAt)}` }));
    } else card.append(el('p', { cls: 'muted', text: o.status === 'cancelled' ? orderStatusLabel(o) : 'Awaiting response.' }));
    root.append(card);
  }
}

export function renderRadiology(ctx, root, p) {
  orderList(root, ordersFor(ctx.db, p.id, 'imaging'), 'No imaging ordered.', o => o.details.study,
    ['Indication:', o => o.details.indication], o => o.result.report, 'Reported by');
}

export function renderConsults(ctx, root, p) {
  orderList(root, ordersFor(ctx.db, p.id, 'consult'), 'No consultations requested.', o => o.details.specialty,
    ['Question:', o => o.details.question], o => o.result.reply, 'Replied by');
}
