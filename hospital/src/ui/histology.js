// Histopathology: the Specimens block of a case or procedure card, the lab and pathologist queue, the printable
// specimen label, the reports in the chart's results, and the chips. The domain enforces every rule.
import { el, runAction, mayRedraw, inputValue, fmtDate, fmtDateTime, hhmm } from './dom.js';
import { button, actionForm } from './procedures.js';
import { can } from '../roles.js';
import { SPECIMEN_SITES, CONTAINERS, FROZEN_RESULTS, RECEIPT_PROBLEMS, FROZEN_TARGET_MIN } from '../data/histology.js';
import { procedureInfo } from '../data/procedures.js';
import {
  logSpecimen, loggingOpen, onTeam, confirmLabelled, setClinicalDetails, receiveSpecimen, resolveSpecimenProblem,
  recordFrozenResult, frozenSurgeons, reportHistology, addHistologyAddendum, reviewHistology, histologyStatus,
  histologyQueue, histologyFor, openProblem,
} from '../domain/histology.js';
import { operationName } from '../domain/theatre.js';
import { findStaff } from '../domain/staff.js';
import { getPatient, currentStay, bedText } from '../domain/patients.js';
import { UNIT_NAMES } from '../domain/summary.js';

const MINUTE = 60_000;
const OVERDUE = 'Frozen section overdue';
// In the order shown.
const CHIP_CLASS = {
  'Histology pending': 'pending', 'Frozen section pending': 'overdue', [OVERDUE]: 'overdue',
  'Histology reported — review': 'review', 'Urgent histology': 'overdue', 'Specimen problem': 'review',
};

// ---- chips ----

// { text, cls } for each histology chip of a patient, over all their requests. "Overdue" is left to the queue
// and the case card.
export function histologyChipList(db, patient, now) {
  if (patient.dischargedAt) return [];
  const found = new Set(histologyFor(db, patient.id).flatMap(r => histologyStatus(db, r, now).chips));
  return Object.keys(CHIP_CLASS).filter(text => text !== OVERDUE && found.has(text)).map(text => ({ text, cls: CHIP_CLASS[text] }));
}

const chip = (text, cls) => el('span', { cls: `chip procedure ${cls}`, text });
export const histologyChips = (db, patient, now) => histologyChipList(db, patient, now).map(({ text, cls }) => chip(text, cls));

// Whether a frozen section from this case is still waiting for its result.
export const frozenPending = (db, c, now) => histologyFor(db, c.patientId)
  .some(r => r.source.kind === 'case' && r.source.id === c.id && histologyStatus(db, r, now).chips.includes('Frozen section pending'));

// ---- shared controls ----

const option = ([value, text]) => el('option', { text, attrs: { value } });
const selectOf = (values, value) => {
  const select = el('select', {}, ...values.map(v => option(Array.isArray(v) ? v : [v, v])));
  if (value !== undefined) select.value = value;
  return select;
};
const blankThen = values => [['', '—'], ...values];
const input = (type, attrs = {}) => el('input', { attrs: { type, ...(type === 'text' ? { autocomplete: 'off' } : {}), ...attrs } });
const textarea = () => el('textarea', { attrs: { rows: '3' } });
const fact = (label, text) => el('p', { cls: 'note-text' }, el('strong', { text: `${label}: ` }), String(text));
const localMinute = date => `${fmtDate(date)}T${hhmm(date)}`;
const whoAt = x => `${x.by.name}, ${fmtDateTime(x.at)}`;
// A button that saves at once, after asking about any form the redraw would lose.
const act = (ctx, box, text, run, label) => button(text, () => { if (mayRedraw()) runAction(ctx, box, run); }, label);
// An always-open form that counts as unsaved once typed into.
const marksDirty = form => form.addEventListener('input', () => { form.dataset.dirty = ''; });

const sentAgo = (s, now) => Math.max(0, Math.floor((now.getTime() - Date.parse(s.sentAt)) / MINUTE));
const overdue = (s, now) => now.getTime() - Date.parse(s.sentAt) > FROZEN_TARGET_MIN * MINUTE;
const specimenText = s => `${s.site} — ${s.description} · ${s.container} · ${s.pots} pot${s.pots === 1 ? '' : 's'}`;
const specimenStatus = (request, s) => (request.report ? 'Reported' : s.received ? 'Received' : s.sentAt ? 'Sent' : 'Not sent');
const labelHref = s => `#/specimen/${encodeURIComponent(s.id)}/label`;

// The frozen section of a specimen, prominent: its result, or how long it has been waiting.
function frozenLine(db, request, s) {
  const r = s.frozenResult;
  if (r) {
    return el('div', { cls: 'frozen-result' },
      el('strong', { text: `Frozen section ${s.label}: ${r.category}` }),
      r.text ? el('p', { cls: 'note-text', text: r.text }) : null,
      el('p', { cls: 'muted', text: `Told ${findStaff(db, r.surgeonTold)?.name ?? '—'} · ${whoAt(r)}` }));
  }
  if (request.report) return null;
  const now = db.now();
  return el('div', { cls: 'frozen-result waiting' },
    el('strong', { text: `Frozen section ${s.label}: waiting · sent ${sentAgo(s, now)} min ago` }),
    overdue(s, now) ? el('span', { cls: 'chip overdue', text: OVERDUE }) : null);
}

// A written report with its addenda and review; the pathologist adds to it, a doctor marks it reviewed.
function reportView(ctx, patient, request) {
  const { db, actor } = ctx;
  const { report, reviewed } = request;
  const box = el('div', { cls: 'histology-report', attrs: { 'data-report': request.id } },
    el('h5', {}, `Histology report ${request.number} `, report.urgent ? el('span', { cls: 'chip overdue', text: 'Urgent / unexpected finding' }) : null),
    fact('Macroscopic', report.macro), fact('Microscopic', report.micro), fact('Diagnosis', report.diagnosis),
    report.comment ? fact('Comment', report.comment) : null,
    fact('Reported', whoAt(report)),
    ...request.addenda.map(a => el('div', { cls: 'addendum' },
      el('p', { cls: 'byline muted', text: `Addendum · ${whoAt(a)}` }), el('p', { cls: 'note-text', text: a.text }))),
    reviewed ? fact('Reviewed', whoAt(reviewed)) : null);
  const slot = el('div', {});
  const actions = el('div', { cls: 'toolbar' });
  if (!reviewed && !patient.dischargedAt && can(actor.role, 'reviewHistology')) {
    actions.append(act(ctx, box, 'Reviewed', () => reviewHistology(db, actor, request.id), `Reviewed: ${request.number}`));
  }
  if (can(actor.role, 'reportHistology')) {
    actions.append(button('Add addendum', () => {
      const text = textarea();
      const { form, row, actions: save } = actionForm(ctx, {
        title: 'Histology addendum', submit: 'Save addendum', close: () => slot.replaceChildren(),
        save: () => addHistologyAddendum(db, actor, request.id, text.value),
      });
      form.append(row('Text', text), save);
      slot.replaceChildren(form);
    }, `Add addendum: ${request.number}`));
  }
  if (actions.childElementCount) box.append(actions, slot);
  return box;
}

// ---- the Specimens block ----

function specimenForm(ctx, source, close) {
  const { db, actor } = ctx;
  const site = selectOf(blankThen(SPECIMEN_SITES));
  const description = input('text');
  const container = selectOf(CONTAINERS);
  const pots = input('number', { min: '1', step: '1', inputmode: 'numeric' });
  pots.value = '1';
  const frozen = input('checkbox');
  const takenAt = input('datetime-local');
  takenAt.value = localMinute(db.now());
  const { form, row, actions } = actionForm(ctx, {
    title: 'Log specimen', submit: 'Save specimen', close,
    save: () => logSpecimen(db, actor, source, {
      site: site.value, description: description.value, container: container.value,
      pots: Number(inputValue(pots)), frozen: frozen.checked, takenAt: inputValue(takenAt),
    }),
  });
  form.append(row('Site', site), row('Description', description), row('Container', container), row('Number of pots', pots),
    // A frozen section is for a patient still asleep in theatre.
    ...(source.kind === 'case' ? [el('label', { cls: 'check' }, frozen, 'Frozen section — patient in theatre')] : []),
    row('Time taken', takenAt), actions);
  return form;
}

function clinicalDetails(ctx, request, editable, slot) {
  const line = fact('Clinical details', request.clinicalDetails);
  if (!editable) return [line];
  return [line, el('div', { cls: 'toolbar' }, button('Edit clinical details', () => {
    const text = textarea();
    text.value = request.clinicalDetails;
    const { form, row, actions } = actionForm(ctx, {
      title: 'Clinical details', submit: 'Save details', close: () => slot.replaceChildren(),
      save: () => setClinicalDetails(ctx.db, ctx.actor, request.id, text.value),
    });
    form.append(row('Clinical details', text), actions);
    slot.replaceChildren(form);
  }))];
}

function specimenRow(ctx, patient, request, s, box, team) {
  const { db, actor } = ctx;
  const cell = (label, ...content) => el('td', { attrs: { 'data-label': label } }, el('div', {}, ...content));
  const actions = [];
  if (s.labelledAt) actions.push(el('span', { cls: 'chip state-done', text: 'Labelled ✓' }));
  else if (team) actions.push(act(ctx, box, 'Confirm labelled', () => confirmLabelled(db, actor, s.id), `Confirm labelled: ${s.label}`));
  actions.push(el('a', { cls: 'btn small', text: 'Print label', attrs: { href: labelHref(s), 'aria-label': `Print label: ${s.label}` } }));
  const status = [el('span', { text: specimenStatus(request, s) })];
  if (s.received && s.received.problem !== RECEIPT_PROBLEMS[0]) {
    const { resolved } = s.received;
    status.push(el('span', { cls: `chip ${resolved ? 'state-done' : 'review'}`, text: `Problem: ${s.received.problem}${resolved ? ' · resolved' : ''}` }));
    if (openProblem(s) && !patient.dischargedAt && can(actor.role, 'reviewHistology')) {
      status.push(act(ctx, box, 'Resolve', () => resolveSpecimenProblem(db, actor, s.id), `Resolve problem: ${s.label}`));
    }
  }
  return el('tr', { attrs: { 'data-specimen': s.id } },
    cell('Label', s.label), cell('Site', specimenText(s)), cell('Frozen', s.frozen ? 'Yes' : 'No'),
    cell('Status', ...status), cell('Actions', ...actions));
}

// The Specimens block of a case or procedure card; null when nothing is logged and this user cannot log now.
export function specimensBlock(ctx, patient, source) {
  const { db, actor } = ctx;
  const request = histologyFor(db, patient.id).find(r => r.source.kind === source.kind && r.source.id === source.id);
  const may = loggingOpen(db, actor, source);
  if (!request && !may) return null;
  const block = el('div', { cls: 'case-block', attrs: { 'data-block': 'specimens' } }, el('h4', { text: 'Specimens' }));
  const slot = el('div', {});
  const logging = may ? el('div', { cls: 'toolbar' },
    button('Log specimen', () => slot.replaceChildren(specimenForm(ctx, source, () => slot.replaceChildren())))) : null;
  if (!request) {
    block.append(el('p', { cls: 'muted', text: 'None logged.' }), logging, slot);
    return block;
  }
  const team = !patient.dischargedAt && onTeam(actor, source.kind);
  block.append(...request.specimens.filter(s => s.frozen).map(s => frozenLine(db, request, s)).filter(Boolean),
    el('table', { cls: 'board specimens' },
      el('thead', {}, el('tr', {}, ...['Label', 'Site', 'Frozen', 'Status', 'Actions'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
      el('tbody', {}, ...request.specimens.map(s => specimenRow(ctx, patient, request, s, block, team)))),
    ...clinicalDetails(ctx, request, team && !request.specimens.some(s => s.sentAt), slot));
  if (logging) block.append(logging);
  block.append(slot);
  if (request.report) block.append(reportView(ctx, patient, request));
  return block;
}

// ---- the chart's results ----

export function histologyResults(ctx, root, patient) {
  const { db } = ctx;
  const requests = histologyFor(db, patient.id);
  if (!requests.length) return;
  root.append(el('h2', { text: 'Histopathology' }));
  for (const request of requests.reverse()) {
    const { label } = histologyStatus(db, request, db.now());
    const tab = request.source.kind === 'case' ? 'surgery' : 'procedures';
    root.append(el('article', { cls: 'card histology-card', attrs: { 'data-request': request.id } },
      el('h3', { text: `${request.number} — ${request.specimens.map(s => s.site).join(', ')}` }),
      el('p', { cls: 'muted' }, `Status: ${label} · `,
        el('a', { text: 'Specimens', attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/${tab}`, 'aria-label': `Specimens of ${request.number}` } })),
      ...request.specimens.filter(s => s.frozen).map(s => frozenLine(db, request, s)).filter(Boolean),
      request.report ? reportView(ctx, patient, request) : el('p', { cls: 'muted', text: 'Awaiting report.' })));
  }
}

// ---- the queue ----

function sourceName(db, { source }) {
  const record = (source.kind === 'case' ? db.state.cases : db.state.procedures).find(x => x.id === source.id);
  return source.kind === 'case' ? operationName(record) : procedureInfo(record.procedureId).name;
}

// A queue card headed by the patient, linking to the tab the specimens were logged on.
function queueCard(ctx, request, attrs, cls = '') {
  const patient = getPatient(ctx.db, request.patientId);
  const stay = currentStay(patient);
  const tab = request.source.kind === 'case' ? 'surgery' : 'procedures';
  const where = patient.dischargedAt ? 'Discharged' : `${UNIT_NAMES[stay.unit]} · ${bedText(stay.bed)}`;
  return el('article', { cls: `card queue-row procedure-card ${cls}`, attrs },
    el('h3', {}, el('a', { text: patient.name, attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/${tab}` } }), ` — ${where}`),
    el('p', { cls: 'muted', text: `${patient.mrn} · ${request.number} · ${sourceName(ctx.db, request)}` }));
}

function frozenCard(ctx, { specimen: s, request }, acts) {
  const { db, actor } = ctx;
  const now = db.now();
  const card = queueCard(ctx, request, { 'data-specimen': s.id }, 'frozen-card');
  card.append(
    el('p', { cls: 'frozen-wait' }, el('strong', { text: `${s.label} · sent ${sentAgo(s, now)} min ago ` }),
      overdue(s, now) ? el('span', { cls: 'chip overdue', text: OVERDUE }) : null),
    el('p', { text: specimenText(s) }), fact('Clinical details', request.clinicalDetails));
  if (!acts) return card;
  const category = selectOf(blankThen(FROZEN_RESULTS));
  const note = input('text');
  const told = selectOf(blankThen(frozenSurgeons(db, request.id).map(x => [x.id, x.name])));
  const { form, row, actions } = actionForm(ctx, {
    title: 'Frozen section result', submit: 'Record result',
    save: () => recordFrozenResult(db, actor, s.id, { category: category.value, text: note.value, surgeonTold: told.value }),
  });
  form.append(row('Result', category), row('Comment (optional)', note), row('Surgeon told', told), actions);
  marksDirty(form);
  card.append(form);
  return card;
}

function receiveCard(ctx, { specimen: s, request }, acts) {
  const { db, actor } = ctx;
  const card = queueCard(ctx, request, { 'data-specimen': s.id });
  card.append(el('p', {}, el('strong', { text: s.label }), ` · sent ${fmtDateTime(s.sentAt)}`), el('p', { text: specimenText(s) }));
  if (!acts) return card;
  const at = input('datetime-local');
  at.value = localMinute(db.now());
  const problem = selectOf(RECEIPT_PROBLEMS);
  const { form, row, actions } = actionForm(ctx, {
    title: 'Receive specimen', submit: 'Receive',
    save: () => receiveSpecimen(db, actor, s.id, { at: inputValue(at), problem: problem.value }),
  });
  form.append(row('Time received', at), row('Problem', problem), actions);
  marksDirty(form);
  card.append(form);
  return card;
}

function reportForm(ctx, request, close) {
  const macro = textarea();
  const micro = textarea();
  const diagnosis = textarea();
  const comment = textarea();
  const urgent = input('checkbox');
  // With a part missing, go on to the save so that its message shows.
  const complete = () => [macro, micro, diagnosis].every(box => box.value.trim());
  const { form, row, actions } = actionForm(ctx, {
    title: 'Histology report', submit: 'Save report', close,
    proceed: () => mayRedraw(form)
      && (!complete() || window.confirm('Save this report? It cannot be changed afterwards, only added to.')),
    save: () => reportHistology(ctx.db, ctx.actor, request.id, {
      macro: macro.value, micro: micro.value, diagnosis: diagnosis.value, comment: comment.value, urgent: urgent.checked,
    }),
  });
  form.append(row('Macroscopic description', macro), row('Microscopic description', micro), row('Diagnosis', diagnosis),
    row('Comment (optional)', comment), el('label', { cls: 'check' }, urgent, 'Urgent / unexpected finding'), actions);
  return form;
}

function reportCard(ctx, request, acts) {
  const card = queueCard(ctx, request, { 'data-request': request.id });
  card.append(fact('Clinical details', request.clinicalDetails),
    el('ul', {}, ...request.specimens.map(s => el('li', { text: [`${s.label} ${specimenText(s)}`,
      s.frozenResult && `frozen section: ${s.frozenResult.category}`,
      openProblem(s) && `problem: ${s.received.problem}`].filter(Boolean).join(' · ') }))));
  if (!acts) return card;
  const slot = el('div', {});
  card.append(el('div', { cls: 'toolbar' }, button('Report',
    () => slot.replaceChildren(reportForm(ctx, request, () => slot.replaceChildren())), `Report ${request.number}`)), slot);
  return card;
}

function problemCard(ctx, { specimen: s, request }) {
  const card = queueCard(ctx, request, { 'data-specimen': s.id });
  card.append(el('p', {}, el('strong', { text: s.label }), ` · ${s.site} `,
    el('span', { cls: 'chip review', text: `Problem: ${s.received.problem}` })),
    el('p', { cls: 'muted', text: `Received ${whoAt(s.received)}` }));
  return card;
}

export function histologyQueueView(ctx, root) {
  const { db, actor } = ctx;
  const q = histologyQueue(db);
  const [receives, reports] = [can(actor.role, 'receiveSpecimen'), can(actor.role, 'reportHistology')];
  root.append(el('h1', { text: 'Histopathology queue' }));
  if (!receives && !reports) root.append(el('p', { cls: 'muted', text: 'Read-only: your role cannot act on this queue.' }));
  const section = (title, items, card) => root.append(el('section', { attrs: { 'aria-label': title } },
    el('h2', { text: title }),
    ...(items.length ? items.map(card) : [el('p', { cls: 'muted', text: 'Nothing waiting' })])));
  section('Frozen sections waiting', q.frozen, x => frozenCard(ctx, x, reports));
  section('To receive', q.toReceive, x => receiveCard(ctx, x, receives));
  section('To report', q.toReport, r => reportCard(ctx, r, reports));
  if (q.problems.length) section('Specimen problems', q.problems, x => problemCard(ctx, x));
}

// ---- the label ----

export function specimenLabelView(ctx, root, { id }) {
  const specimen = ctx.db.state.specimens.find(s => s.id === id);
  if (!specimen) {
    root.append(el('h1', { text: 'Specimen not found' }), el('a', { text: 'Back to start', attrs: { href: '#/' } }));
    return;
  }
  const request = ctx.db.state.histology.find(r => r.id === specimen.requestId);
  const patient = getPatient(ctx.db, request.patientId);
  const tab = request.source.kind === 'case' ? 'surgery' : 'procedures';
  root.append(el('article', { cls: 'specimen-label' },
    el('div', { cls: 'toolbar screen-only' },
      el('button', { cls: 'btn small', text: 'Print', attrs: { type: 'button' }, on: { click: () => window.print() } }),
      el('a', { text: 'Back to chart', attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/${tab}` } })),
    el('div', { cls: 'card', attrs: { 'data-testid': 'specimen-label' } },
      el('h1', { text: specimen.label }),
      fact('Patient', patient.name), fact('MRN', patient.mrn), fact('Date of birth', patient.dob || 'Not recorded'),
      fact('Site', specimen.site), fact('Date', fmtDate(specimen.takenAt)))));
}
