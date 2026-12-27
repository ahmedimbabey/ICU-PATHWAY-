// Patient chart: header, tab bar, overview, timeline. Tab bodies live in a small table (TABS).
import { el, fmtDate, fmtDateTime, fmtShortTime, ageYears, dayNumber } from './dom.js';
import { UNIT_LABELS, news2Chip, deviceChips } from './board.js';
import { devicesFor } from '../domain/devices.js';
import { latestNews2, NEWS2_BANDS } from '../domain/news2.js';
import { currentStay, bedText } from '../domain/patients.js';
import { vitalsFor, VITAL_RANGES, flagVitals } from '../domain/vitals.js';
import { marFor } from '../domain/pharmacy.js';
import { ordersFor } from '../domain/orders.js';
import { bundleStatus } from '../domain/bundles.js';
import { headerActions } from './admin.js';
import { erHeader, erPanel } from './er.js';
import { wardPanel, riskCard } from './ward.js';
import { renderOrders, renderMeds } from './chart-meds.js';
import { renderIcuChart } from './chart-icu.js';
import { renderBundles } from './chart-bundles.js';
import { renderProcedures, procedureChips } from './procedures.js';
import { renderSurgery, surgeryChips } from './surgery.js';
import { histologyChips } from './histology.js';
import { renderSupplies } from './supplies.js';
import { renderCharges } from './charges.js';
import { can } from '../roles.js';
import { FINANCE_ACTIONS } from '../data/finance.js';
import { renderDoctorNotes, renderNursingNotes } from './chart-notes.js';
import { renderVitals, renderLabs, renderRadiology, renderConsults, VITAL_LABELS } from './chart-clinical.js';

export const TABS = {
  overview: { label: 'Overview', render: renderOverview },
  'doctor-notes': { label: 'Doctor notes', render: renderDoctorNotes },
  'nursing-notes': { label: 'Nursing notes', render: renderNursingNotes },
  vitals: { label: 'Vitals', render: renderVitals },
  icu: { label: 'ICU chart', render: renderIcuChart, shown: hasIcuChart },
  labs: { label: 'Labs', render: renderLabs },
  radiology: { label: 'Radiology', render: renderRadiology },
  consults: { label: 'Consultations', render: renderConsults },
  meds: { label: 'Medications', render: renderMeds },
  orders: { label: 'Orders', render: renderOrders },
  procedures: { label: 'Procedures', render: renderProcedures },
  surgery: { label: 'Surgery', render: renderSurgery },
  supplies: { label: 'Supplies & equipment', render: renderSupplies },
  charges: { label: 'Charges', render: renderCharges, shown: (db, p, actor) => can(actor.role, 'viewCharges') },
  bundles: { label: 'Bundles', render: renderBundles },
  timeline: { label: 'Timeline', render: renderTimeline },
};

// ICU patients, and anyone with ICU chart data. The rate written when an infusion is verified does not
// count: infusions run on any unit.
function hasIcuChart(db, p) {
  return currentStay(p)?.unit === 'icu'
    || ['fluids', 'ventSettings', 'infusionRates'].some(list => db.state[list].some(x => x.patientId === p.id && !x.initial));
}

export function chartView(ctx, root, { id, tab, day }) {
  const { db } = ctx;
  const patient = db.state.patients.find(p => p.id === id);
  if (!patient) {
    root.append(el('h1', { text: 'Patient not found' }), el('a', { text: 'Back to start', attrs: { href: '#/' } }));
    return;
  }
  const key = Object.hasOwn(TABS, tab) ? tab : 'overview';
  const actions = headerActions(ctx, patient);
  root.append(header(ctx, patient), actions);
  const nav = el('nav', { cls: 'tabs', attrs: { 'aria-label': 'Patient chart sections' } });
  for (const [k, t] of Object.entries(TABS)) {
    if (t.shown && !t.shown(db, patient, ctx.actor)) continue;
    nav.append(el('a', { cls: 'tab', text: t.label, attrs: { href: `#/patient/${encodeURIComponent(id)}/${k}`, ...(k === key ? { 'aria-current': 'page' } : {}) } }));
  }
  const body = el('section', { cls: 'tab-body', attrs: { 'aria-label': TABS[key].label } });
  root.append(nav, body);
  if (patient.dischargedAt && key !== 'timeline') {
    // Finance works on discharged records too.
    const text = key === 'charges' && can(ctx.actor.role, 'invoice')
      ? `Discharged ${fmtDate(patient.dischargedAt)} — finance can still invoice and take payments.`
      : `Discharged ${fmtDate(patient.dischargedAt)} — chart is read-only.`;
    body.append(el('p', { cls: 'notice', text }));
  }
  TABS[key].render({ ...ctx, openDischarge: actions.openDischarge }, body, patient, day);
}

function header(ctx, p) {
  const { db } = ctx;
  const now = db.now();
  const stay = currentStay(p);
  const devices = devicesFor(db, p.id, now);
  const where = p.dischargedAt ? `Discharged ${fmtDate(p.dischargedAt)}` : `${UNIT_LABELS[stay.unit]} · ${bedText(stay.bed)}`;
  const allergy = p.allergies.length
    ? el('span', { cls: 'allergy-text', text: `Allergies: ${p.allergies.join(', ')}` })
    : el('span', { cls: 'muted', text: 'No known allergies' });
  const procedures = procedureChips(db, p, now);
  const surgery = surgeryChips(db, p, now);
  const histology = histologyChips(db, p, now);
  return el('header', { cls: 'chart-header', attrs: { 'data-testid': 'chart-header' } },
    el('h1', { text: p.name }),
    el('div', { cls: 'facts' },
      el('span', { text: `${ageYears(p.dob, now)} y, ${p.sex}` }),
      el('span', { text: p.mrn }),
      el('span', { text: where }),
      el('span', { text: `Day ${dayNumber(p.admittedAt, p.dischargedAt ? new Date(p.dischargedAt) : now)}` }),
      allergy,
      el('span', { text: `Code status: ${p.codeStatus}` })),
    erHeader(ctx, p),
    devices.length ? deviceChips(devices) : null,
    procedures.length ? el('div', { cls: 'chips', attrs: { 'data-testid': 'procedure-chips' } }, ...procedures) : null,
    surgery.length ? el('div', { cls: 'chips', attrs: { 'data-testid': 'surgery-chips' } }, ...surgery) : null,
    histology.length ? el('div', { cls: 'chips', attrs: { 'data-testid': 'histology-chips' } }, ...histology) : null,
    p.dischargedAt ? null : news2Summary(latestNews2(db, p.id), now));
}

export const TRENDS = { up: ['↑', 'Score up'], down: ['↓', 'Score down'], same: ['→', 'Score unchanged'] };

function news2Summary(latest, now) {
  if (!latest) return null;
  const { label, response } = NEWS2_BANDS[latest.score.band];
  const [arrow, meaning] = TRENDS[latest.trend] ?? [];
  return el('div', { cls: 'news2-summary', attrs: { 'data-testid': 'news2' } },
    news2Chip(latest.score, { prefix: 'NEWS2 ', withBand: false }),
    el('strong', { text: label }),
    arrow ? el('span', { text: arrow, attrs: { role: 'img', title: meaning, 'aria-label': meaning } }) : null,
    el('span', { cls: 'muted', text: `Scored ${fmtShortTime(latest.at, now)}` }),
    latest.newerIncompleteAt ? el('span', { cls: 'muted', text: `Newer incomplete set ${fmtShortTime(latest.newerIncompleteAt, now)}` }) : null,
    el('span', { text: response }));
}

function section(title, ...kids) {
  return el('section', { cls: 'card' }, el('h2', { text: title }), ...kids);
}

function renderOverview(ctx, root, p) {
  const { db } = ctx;
  const now = db.now();
  for (const panel of [wardPanel(ctx, p), erPanel(ctx, p, ctx.openDischarge), riskCard(ctx, p)]) {
    if (panel) root.append(panel);
  }
  const problems = p.problems.length
    ? el('ul', {}, ...p.problems.map(x => el('li', { text: x })))
    : el('p', { cls: 'muted', text: 'None recorded' });
  root.append(el('p', {}, el('strong', { text: 'Diagnosis: ' }), p.diagnosis, ` · Attending: ${p.attending ?? '—'}`), section('Problems', problems));

  const last = vitalsFor(db, p.id).at(-1);
  const vit = el('div', {});
  if (!last) vit.append(el('p', { cls: 'muted', text: 'No vitals recorded' }));
  else {
    const flags = flagVitals(last);
    const list = el('ul', { cls: 'vital-list' });
    for (const f of Object.keys(VITAL_RANGES)) {
      if (last[f] === undefined) continue;
      list.append(el('li', { cls: flags[f] ? `flag-${flags[f]}` : '', text: `${VITAL_LABELS[f]} ${last[f]}${flags[f] ? ` ${flags[f]}` : ''}` }));
    }
    vit.append(el('p', { cls: 'muted', text: fmtDateTime(last.at) }), list);
  }
  root.append(section('Latest vitals', vit));

  const meds = marFor(db, p.id).filter(m => m.order.status === 'verified');
  root.append(section('Active medications', meds.length
    ? el('ul', {}, ...meds.map(({ order: o }) => el('li', { text: `${o.details.drug} ${o.details.dose} ${o.details.route} ${o.details.frequency}` })))
    : el('p', { cls: 'muted', text: 'None' })));

  const open = ordersFor(db, p.id).filter(o => ['ordered', 'requested', 'pending'].includes(o.status));
  const counts = {};
  for (const o of open) counts[o.type] = (counts[o.type] || 0) + 1;
  root.append(section('Pending orders', open.length
    ? el('ul', {}, ...Object.entries(counts).map(([t, n]) => el('li', { text: `${t}: ${n}` })))
    : el('p', { cls: 'muted', text: 'None' })));

  const tally = { done: 0, due: 0, overdue: 0 };
  if (!p.dischargedAt) for (const b of bundleStatus(db, p.id, now)) for (const i of b.items) tally[i.state] += 1;
  root.append(section('Bundles', el('p', { text: `${tally.done} done · ${tally.due} due · ${tally.overdue} overdue` })));
}

function renderTimeline(ctx, root, p) {
  // Drafts are not part of the record: their audit entries stay on the admin Audit page only. Billing entries are
  // shown only to the roles that see charges.
  const hidden = can(ctx.actor.role, 'viewCharges') ? [] : FINANCE_ACTIONS;
  const entries = ctx.db.state.audit
    .filter(a => a.patientId === p.id && !a.action.startsWith('draft') && !hidden.includes(a.action))
    .map((a, i) => ({ a, i })).sort((x, y) => Date.parse(y.a.at) - Date.parse(x.a.at) || y.i - x.i).map(x => x.a);
  if (!entries.length) { root.append(el('p', { cls: 'muted', text: 'No activity recorded.' })); return; }
  const tbody = el('tbody');
  for (const a of entries) {
    const cell = (label, text) => el('td', { attrs: { 'data-label': label }, text });
    tbody.append(el('tr', {}, cell('Time', fmtDateTime(a.at)), cell('Staff', `${a.actor.name} (${a.actor.role})`), cell('Action', a.action), cell('Summary', a.summary)));
  }
  root.append(el('table', { cls: 'board timeline' },
    el('thead', {}, el('tr', {}, ...['Time', 'Staff', 'Action', 'Summary'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))), tbody));
}
