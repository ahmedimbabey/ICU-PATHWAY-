// Admin views: admit form, transfer/discharge panels (used by the chart header), compliance, audit.
import { el, clear, showError, runAction, fmtDate, fmtDateTime } from './dom.js';
import { can } from '../roles.js';
import { UNIT_LABELS } from './board.js';
import { BEDS, freeBeds } from './beds.js';
import { consentForm } from './consent.js';
import { admitPatient, transferPatient, dischargePatient, currentStay } from '../domain/patients.js';
import { dischargePlanStatus } from '../domain/discharge-plan.js';
import { buildDischargeSummary } from '../domain/summary.js';
import { compliance } from '../domain/compliance.js';
import { listStaff } from '../domain/staff.js';

const UNITS = Object.keys(BEDS);
const CODE_STATUSES = ['Full code', 'DNACPR', 'Limited'];
const field = (label, id, control) => [el('label', { attrs: { for: id }, text: label }), control];
const select = (id, values) => el('select', { attrs: { id } }, ...values.map(v => el('option', { text: v, attrs: { value: v } })));
const unitSelect = id => el('select', { attrs: { id } }, ...UNITS.map(u => el('option', { text: UNIT_LABELS[u], attrs: { value: u } })));
const splitList = s => s.split(',').map(x => x.trim()).filter(Boolean);

// A unit select + bed select that lists only free beds of the chosen unit.
// `submit` (set later via picker.submit) is disabled while the chosen unit has no free bed.
function bedPicker(db, unitId, bedId, defaultUnit = null) {
  const unit = unitSelect(unitId);
  if (defaultUnit) unit.value = UNITS.find(u => u !== defaultUnit);
  const bed = el('select', { attrs: { id: bedId } });
  const picker = { unit, bed, submit: null };
  const fill = () => {
    const free = freeBeds(db, unit.value);
    bed.replaceChildren(...(free.length ? free : ['']).map(b => el('option', { text: b || 'No free beds', attrs: { value: b } })));
    if (picker.submit) picker.submit.disabled = !free.length;
  };
  unit.addEventListener('change', fill);
  picker.refresh = fill;
  fill();
  return picker;
}

export function admitView(ctx, root) {
  const { db, actor } = ctx;
  root.append(el('h1', { text: 'Admit patient' }));
  if (!can(actor.role, 'admit')) { root.append(el('p', { text: 'Not permitted' })); return; }
  const f = {
    name: el('input', { attrs: { id: 'a-name', type: 'text', required: '' } }),
    sex: select('a-sex', ['Female', 'Male', 'Other']),
    dob: el('input', { attrs: { id: 'a-dob', type: 'date', required: '', max: fmtDate(new Date()) } }),
    allergies: el('input', { attrs: { id: 'a-allergies', type: 'text', placeholder: 'comma-separated' } }),
    problems: el('input', { attrs: { id: 'a-problems', type: 'text', placeholder: 'comma-separated' } }),
    code: select('a-code', CODE_STATUSES),
    diagnosis: el('input', { attrs: { id: 'a-diagnosis', type: 'text', required: '' } }),
    attending: select('a-attending', listStaff(db).filter(s => s.role === 'doctor').map(s => s.name)),
  };
  const picker = bedPicker(db, 'a-unit', 'a-bed');
  const { unit, bed } = picker;
  const form = el('form', { cls: 'card form', attrs: { 'aria-label': 'Admit patient' } },
    ...field('Name', 'a-name', f.name), ...field('Sex', 'a-sex', f.sex), ...field('Date of birth', 'a-dob', f.dob),
    ...field('Allergies', 'a-allergies', f.allergies), ...field('Problems', 'a-problems', f.problems),
    ...field('Code status', 'a-code', f.code), ...field('Admitting diagnosis', 'a-diagnosis', f.diagnosis),
    ...field('Attending', 'a-attending', f.attending), ...field('Unit', 'a-unit', unit), ...field('Bed', 'a-bed', bed),
    el('button', { cls: 'btn', text: 'Admit', attrs: { type: 'submit' } }));
  picker.submit = form.querySelector('button[type=submit]');
  picker.refresh();
  form.addEventListener('submit', e => {
    e.preventDefault();
    let patient;
    try {
      patient = admitPatient(db, actor, {
        name: f.name.value.trim(), sex: f.sex.value, dob: f.dob.value, allergies: splitList(f.allergies.value),
        problems: splitList(f.problems.value), codeStatus: f.code.value, diagnosis: f.diagnosis.value.trim(),
        attending: f.attending.value, unit: unit.value, bed: bed.value,
      });
    } catch (err) { showError(form, err); return; }
    location.hash = `#/patient/${encodeURIComponent(patient.id)}/overview`;
  });
  root.append(form);
}

// Transfer / Discharge buttons for the chart header; panels open inline in a slot under the buttons.
// For a user who may discharge, the returned node's openDischarge() opens that panel from elsewhere.
export function headerActions(ctx, patient) {
  const { db, actor } = ctx;
  const wrap = el('div', { cls: 'header-actions' });
  if (patient.dischargedAt) return wrap;
  const slot = el('div', { cls: 'panel-slot' });
  const open = node => slot.replaceChildren(node);
  const close = () => clear(slot);
  const buttons = el('div', { cls: 'toolbar' });
  if (can(actor.role, 'transfer')) buttons.append(el('button', { cls: 'btn small', text: 'Transfer', attrs: { type: 'button' }, on: { click: () => open(transferPanel(ctx, patient, close)) } }));
  // Temporary entry point: the Procedures tab will take this over.
  if (can(actor.role, 'consent')) {
    const onSaved = consent => { location.hash = `#/consent/${encodeURIComponent(consent.id)}`; };
    buttons.append(el('button', { cls: 'btn small', text: 'Consent', attrs: { type: 'button' },
      on: { click: () => open(consentForm(ctx, patient, { onSaved, onCancel: close })) } }));
  }
  if (can(actor.role, 'discharge')) {
    const openDischarge = () => {
      const panel = dischargePanel(ctx, patient, close);
      open(panel);
      panel.querySelector('textarea').focus();
    };
    wrap.openDischarge = openDischarge;
    buttons.append(el('button', { cls: 'btn small', text: 'Discharge', attrs: { type: 'button' }, on: { click: openDischarge } }));
  }
  if (buttons.children.length) wrap.append(buttons, slot);
  return wrap;
}

function transferPanel(ctx, patient, close) {
  const picker = bedPicker(ctx.db, 't-unit', 't-bed', currentStay(patient).unit);
  const { unit, bed } = picker;
  const form = el('form', { cls: 'card form', attrs: { 'aria-label': 'Transfer patient' } },
    ...field('Unit', 't-unit', unit), ...field('Bed', 't-bed', bed),
    el('div', { cls: 'toolbar' },
      el('button', { cls: 'btn', text: 'Confirm transfer', attrs: { type: 'submit' } }),
      el('button', { cls: 'btn', text: 'Cancel', attrs: { type: 'button' }, on: { click: close } })));
  picker.submit = form.querySelector('button[type=submit]');
  picker.refresh();
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, () => transferPatient(ctx.db, ctx.actor, patient.id, { unit: unit.value, bed: bed.value }));
  });
  return form;
}

function dischargePanel(ctx, patient, close) {
  const text = el('textarea', { attrs: { id: 'd-summary', rows: '12', required: '' } });
  text.value = buildDischargeSummary(ctx.db, patient.id);
  // A warning only: an incomplete checklist does not stop the discharge.
  const missing = dischargePlanStatus(patient, ctx.db.now())?.missing ?? [];
  const warning = missing.length ? el('p', {
    cls: 'warn', text: `${missing.length} checklist item${missing.length === 1 ? '' : 's'} not done: ${missing.join(', ')}`,
  }) : null;
  const form = el('form', { cls: 'card form', attrs: { 'aria-label': 'Discharge patient' } },
    warning,
    ...field('Discharge summary', 'd-summary', text),
    el('div', { cls: 'toolbar' },
      el('button', { cls: 'btn', text: 'Sign and discharge', attrs: { type: 'submit' } }),
      el('button', { cls: 'btn', text: 'Cancel', attrs: { type: 'button' }, on: { click: close } })));
  form.addEventListener('submit', e => {
    e.preventDefault();
    try { dischargePatient(ctx.db, ctx.actor, patient.id, text.value); } catch (err) { showError(form, err); return; }
    if (location.hash === '#/unit/discharged') ctx.rerender(); else location.hash = '#/unit/discharged';
  });
  return form;
}

export function complianceView(ctx, root) {
  const { byUnit, rows } = compliance(ctx.db, ctx.db.now(), 7);
  root.append(el('h1', { text: 'Bundle compliance' }),
    el('p', { cls: 'muted', text: 'Last 7 days. Bundles are drafts; figures use sample data.' }));
  const summary = el('div', { cls: 'compliance-summary' });
  for (const u of byUnit) {
    const label = u.pct === null ? 'No data' : `${u.pct}%`;
    summary.append(el('div', { cls: 'card unit-row' },
      el('strong', { text: UNIT_LABELS[u.unit] }), el('span', { text: ` ${label}` }),
      el('div', { cls: 'bar', attrs: { 'aria-hidden': 'true' } }, el('div', { cls: 'bar-fill', attrs: { style: `width:${u.pct ?? 0}%` } }))));
  }
  root.append(summary);
  if (!rows.length) { root.append(el('p', { cls: 'muted', text: 'No bundle windows in the last 7 days.' })); return; }
  const cell = (label, t) => el('td', { attrs: { 'data-label': label }, text: t });
  const tbody = el('tbody', {}, ...rows.map(r => el('tr', {},
    cell('Unit', UNIT_LABELS[r.unit]), cell('Bundle', r.bundleName), cell('Done', String(r.done)), cell('Total', String(r.total)),
    cell('%', r.pct === null ? 'No data' : `${r.pct}%`))));
  root.append(el('table', { cls: 'board compliance' },
    el('thead', {}, el('tr', {}, ...['Unit', 'Bundle', 'Done', 'Total', '%'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))), tbody));
}

export function auditView(ctx, root) {
  const { db, actor } = ctx;
  root.append(el('h1', { text: 'Audit log' }));
  if (!can(actor.role, 'viewAudit')) { root.append(el('p', { text: 'Not permitted' })); return; }
  const names = new Map(db.state.patients.map(p => [p.id, p.name]));
  const entries = db.state.audit.map((a, i) => ({ a, i }))
    .sort((x, y) => Date.parse(y.a.at) - Date.parse(x.a.at) || y.i - x.i).map(x => x.a);
  const nameIn = el('input', { attrs: { id: 'f-patient', type: 'search' } });
  const actionSel = el('select', { attrs: { id: 'f-action' } }, el('option', { text: 'All actions', attrs: { value: '' } }),
    ...[...new Set(entries.map(a => a.action))].sort().map(a => el('option', { text: a, attrs: { value: a } })));
  const filters = el('form', { cls: 'card form', attrs: { 'aria-label': 'Audit filters' } },
    ...field('Patient name', 'f-patient', nameIn), ...field('Action', 'f-action', actionSel));
  filters.addEventListener('submit', e => e.preventDefault());
  const tbody = el('tbody');
  const count = el('p', { cls: 'muted' });
  const cell = (label, content) => el('td', { attrs: { 'data-label': label } }, typeof content === 'string' ? document.createTextNode(content) : content);
  const draw = () => {
    const q = nameIn.value.trim().toLowerCase();
    const shown = entries.filter(a => (!actionSel.value || a.action === actionSel.value)
      && (!q || (a.patientId && (names.get(a.patientId) ?? '').toLowerCase().includes(q))));
    clear(tbody);
    for (const a of shown) {
      const who = a.patientId
        ? el('a', { text: names.get(a.patientId) ?? a.patientId, attrs: { href: `#/patient/${encodeURIComponent(a.patientId)}/overview` } })
        : '—';
      tbody.append(el('tr', {}, cell('Time', fmtDateTime(a.at)), cell('Staff', a.actor.name), cell('Role', a.actor.role),
        cell('Action', a.action), cell('Patient', who), cell('Summary', a.summary)));
    }
    count.textContent = `${shown.length} of ${entries.length} entries`;
  };
  nameIn.addEventListener('input', draw);
  actionSel.addEventListener('change', draw);
  draw();
  root.append(filters, count, el('table', { cls: 'board audit' },
    el('thead', {}, el('tr', {}, ...['Time', 'Staff', 'Role', 'Action', 'Patient', 'Summary'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))), tbody));
}
