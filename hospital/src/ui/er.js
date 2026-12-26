// Emergency department: the CTAS chip and status wording, the triage form, and the chart's ER line and panel.
import { el, showError, runAction, inputValue, fmtShortTime, two } from './dom.js';
import { can } from '../roles.js';
import { freeBeds } from './beds.js';
import { ARRIVAL_MODES, COMPLAINTS, CTAS, ctasInfo } from '../data/er.js';
import {
  triagePatient, triageExisting, retriage, setSuspectedInfection, markSeen, setDecision, assignErBed,
  leaveWithoutBeingSeen, updateIdentity, erStatus, sepsisScreen,
} from '../domain/er.js';
import { startEvent } from '../domain/bundles.js';
import { currentStay } from '../domain/patients.js';
import { VITAL_LABELS } from './chart-clinical.js';

const SEXES = ['Female', 'Male', 'Other'];
const TRIAGE_VITALS = ['hr', 'sbp', 'dbp', 'rr', 'spo2', 'temp', 'gcs'];
const DECISION_BUTTONS = [['home', 'Discharge home'], ['ward', 'Admit to Ward'], ['icu', 'Admit to ICU']];

export function ctasChip(level) {
  const { name, colour } = ctasInfo(level);
  return el('span', { cls: `chip ctas ctas-${colour}`, text: `CTAS ${level} · ${name}` });
}

// `52 min`, or `1 h 05` from an hour.
export const duration = min => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${two(min % 60)}`);

// Text highlighted when an ER flag is amber or red.
export const flagged = (flag, text) => el('span', { cls: flag === 'amber' || flag === 'red' ? `er-${flag}` : '', text });

// `Awaiting ICU bed 1 h 10`; `separator` goes before the time.
export const boardingText = (status, separator = ' ') =>
  `Awaiting ${status.boarding === 'icu' ? 'ICU' : 'Ward'} bed${separator}${duration(status.boardingMin)}`;

// The ward or ICU bed the patient is waiting for, else a decision to go home; null with no decision.
export function dispositionText(status, separator) {
  if (status.boarding) return boardingText(status, separator);
  return status.decision ? 'Discharge home' : null;
}

const ageNote = screen => (screen.ageUnknown ? ' (age unknown)' : '');

export function sepsisText(screen) {
  const scores = [['qSOFA', screen.qsofa], ['NEWS2', screen.news2]].filter(([, v]) => v !== null).map(([k, v]) => `${k} ${v}`);
  return `Sepsis screen positive (${scores.join(', ')})${ageNote(screen)}`;
}

const inEr = p => !p.dischargedAt && currentStay(p)?.unit === 'er';

// The newest ER visit record, current or archived.
const latestVisit = p => p.er ?? p.erVisits?.at(-1);

// The small form helpers are shared with the Ward panel.
export const field = (label, id, control) => [el('label', { attrs: { for: id }, text: label }), control];
export const input = (id, type, attrs = {}) => el('input', { attrs: { id, type, ...attrs } });
export const option = (value, text = value) => el('option', { text, attrs: { value } });
export const select = (id, ...options) => el('select', { attrs: { id } }, ...options);
// Fills a sex select, keeping `chosen` if it is still an option, else starting on an empty `Choose…`.
function fillSex(control, options, chosen) {
  const keep = options.includes(chosen);
  control.replaceChildren(...(keep ? [] : [option('', 'Choose…')]), ...options.map(s => option(s)));
  control.value = keep ? chosen : '';
}
// A tick box or radio button with its label beside it.
const check = (control, content) => el('label', { cls: 'check', attrs: { for: control.id } }, control, content);
export const button = (text, onClick, attrs = {}) => el('button', { cls: 'btn small', text, attrs: { type: 'button', ...attrs }, on: { click: onClick } });
const submit = text => el('button', { cls: 'btn', text, attrs: { type: 'submit' } });
// Save and Cancel for a form opened from the chart.
export const formActions = (text, close) => el('div', { cls: 'toolbar' }, submit(text),
  el('button', { cls: 'btn', text: 'Cancel', attrs: { type: 'button' }, on: { click: close } }));

export const localDateTime = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;

// The arrival details and CTAS level, shared by the two triage forms. `read` returns the domain input.
function arrivalFields() {
  const arrived = input('tr-arrived', 'datetime-local');
  const mode = select('tr-mode', ...ARRIVAL_MODES.map(m => option(m)));
  const complaint = select('tr-complaint', option('', 'Choose a complaint'), ...COMPLAINTS.map(c => option(c)));
  const other = input('tr-complaint-other', 'text');
  const otherRow = el('div', { cls: 'form-row', attrs: { hidden: '' } }, ...field('Describe the complaint', other.id, other));
  complaint.addEventListener('change', () => { otherRow.hidden = complaint.value !== 'Other'; });
  const radios = CTAS.map(c => input(`tr-ctas-${c.level}`, 'radio', { name: 'tr-ctas', value: c.level }));
  const levels = el('fieldset', { cls: 'ctas-levels' }, el('legend', { text: 'CTAS level' }),
    ...radios.map((r, i) => check(r, ctasChip(CTAS[i].level))));
  return {
    arrived,
    nodes: [...field('Arrival time', arrived.id, arrived), ...field('Arrival mode', mode.id, mode),
      ...field('Chief complaint', complaint.id, complaint), otherRow, levels],
    read: () => ({
      arrivedAt: inputValue(arrived), arrivalMode: mode.value, complaint: complaint.value,
      complaintOther: other.value, level: Number(radios.find(r => r.checked)?.value),
    }),
  };
}

export function triageView(ctx, root) {
  const { db, actor } = ctx;
  root.append(el('h1', { text: 'Triage' }));
  if (!can(actor.role, 'triage')) { root.append(el('p', { text: 'Not permitted' })); return; }

  const unidentified = input('tr-unidentified', 'checkbox');
  const name = input('tr-name', 'text');
  const nameRow = el('div', { cls: 'form-row' }, ...field('Name', name.id, name));
  const sex = select('tr-sex');
  sex.required = true;
  fillSex(sex, SEXES, '');
  const dob = input('tr-dob', 'date');
  unidentified.addEventListener('change', () => {
    nameRow.hidden = unidentified.checked;
    fillSex(sex, unidentified.checked ? [...SEXES, 'Unknown'] : SEXES, sex.value);
  });
  const arrival = arrivalFields();
  arrival.arrived.value = localDateTime(db.now());
  const bed = select('tr-bed', option('', 'Waiting'), ...freeBeds(db, 'er').map(b => option(b)));
  const allergies = input('tr-allergies', 'text', { placeholder: 'comma-separated' });
  const infection = input('tr-infection', 'checkbox');
  const vitals = Object.fromEntries(TRIAGE_VITALS.map(f => [f, input(`tr-v-${f}`, 'number', { step: 'any', inputmode: 'decimal' })]));
  const o2 = input('tr-v-o2', 'checkbox');

  const form = el('form', { cls: 'card form', attrs: { 'aria-label': 'Triage', novalidate: '' } },
    check(unidentified, 'Unidentified patient'), nameRow,
    ...field('Sex', sex.id, sex), ...field('Date of birth', dob.id, dob),
    ...arrival.nodes,
    ...field('Bed', bed.id, bed), ...field('Allergies', allergies.id, allergies),
    check(infection, 'Suspected infection'),
    el('h2', { text: 'First vitals (optional)' }),
    el('div', { cls: 'field-grid' }, ...TRIAGE_VITALS.map(f => el('div', {}, ...field(VITAL_LABELS[f], vitals[f].id, vitals[f])))),
    check(o2, 'On oxygen'),
    submit('Save triage'));
  form.addEventListener('submit', e => {
    e.preventDefault();
    let patient;
    try {
      const v = { o2: o2.checked };
      for (const [f, box] of Object.entries(vitals)) {
        const value = inputValue(box).trim();
        if (value !== '') v[f] = Number(value);
      }
      patient = triagePatient(db, actor, {
        unidentified: unidentified.checked, name: name.value, sex: sex.value, dob: inputValue(dob),
        ...arrival.read(), bed: bed.value, suspectedInfection: infection.checked, vitals: v,
        allergies: allergies.value.split(',').map(x => x.trim()).filter(Boolean),
      });
    } catch (err) { showError(form, err).scrollIntoView({ block: 'center' }); return; }
    window.scrollTo(0, 0);
    location.hash = `#/patient/${encodeURIComponent(patient.id)}/overview`;
  });
  root.append(form);
}

// The header's ER line, with the sepsis screen under it; null unless the patient is in the ER.
export function erHeader(ctx, p) {
  if (!inEr(p)) return null;
  const { db, actor } = ctx;
  const now = db.now();
  const status = erStatus(p, now);
  const parts = [];
  if (!status) parts.push(flagged(null, 'Not triaged'));
  else {
    parts.push(ctasChip(status.level), flagged(null, `Arrived ${fmtShortTime(status.arrivedAt, now)}`));
    parts.push(status.seen
      ? flagged(null, `Seen ${fmtShortTime(status.seenAt, now)} by ${status.seenBy.name}`)
      : flagged(status.waitFlag, `Not seen ${status.waitedMin}/${status.info.targetMin} min`));
    parts.push(flagged(status.losFlag, `In ER ${duration(status.losMin)}`));
    const disposition = dispositionText(status);
    if (disposition) parts.push(flagged(null, disposition));
  }
  const line = el('div', { cls: 'er-line' });
  parts.forEach((x, i) => line.append(...(i ? [' · ', x] : [x])));
  return el('div', {}, line, sepsisNotice(ctx, p, sepsisScreen(db, p, now), can(actor.role, 'bundleEvent')));
}

function sepsisNotice(ctx, p, screen, mayStart) {
  const muted = text => el('p', { cls: 'muted', text });
  if (screen?.result === 'incomplete') return muted(`Sepsis screen incomplete — record RR, SBP, GCS${ageNote(screen)}`);
  if (screen?.result === 'not valid for age') return p.er?.suspectedInfection ? muted('Screen not valid for age') : null;
  if (screen?.result !== 'positive') return null;
  const banner = el('div', { cls: 'alert sepsis-banner' }, el('span', { text: sepsisText(screen) }));
  const active = ctx.db.state.events.some(e => e.patientId === p.id && e.type === 'sepsis' && e.endedAt === null);
  if (mayStart && !active) {
    banner.append(button('Start sepsis pathway', () => runAction(ctx, banner, () => startEvent(ctx.db, ctx.actor, p.id, 'sepsis'))));
  }
  return banner;
}

// An unidentified patient can be identified on any unit until discharge.
const mayIdentify = (actor, p) => !p.dischargedAt && latestVisit(p)?.unidentified === true && can(actor.role, 'identity');

// A button that opens a form in `slot`; `build(close)` makes the form.
export const opener = (slot, text, build) => button(text, () => slot.replaceChildren(build(() => slot.replaceChildren())));

const identityButton = (ctx, p, slot) => opener(slot, 'Update identity', close => identityForm(ctx, p, close));

// Outside the ER, the only ER action left; null when it does not apply.
function identityCard(ctx, p) {
  if (!mayIdentify(ctx.actor, p)) return null;
  const slot = el('div', {});
  return el('section', { cls: 'card er-panel', attrs: { 'aria-label': 'Identity' } },
    el('h2', { text: 'Identity' }), el('div', { cls: 'toolbar' }, identityButton(ctx, p, slot)), slot);
}

// The ER actions at the top of the Overview; outside the ER only Update identity. Null when none apply.
// `openDischarge` opens the chart header's discharge form.
export function erPanel(ctx, p, openDischarge) {
  if (!inEr(p)) return identityCard(ctx, p);
  const { db, actor } = ctx;
  const may = action => can(actor.role, action);
  const panel = el('section', { cls: 'card er-panel', attrs: { 'aria-label': 'ER' } });
  const buttons = el('div', { cls: 'toolbar' });
  const rows = el('div', {});
  const slot = el('div', {});
  const act = fn => runAction(ctx, panel, fn);
  const { er } = p;

  if (!er && may('triage')) buttons.append(opener(slot, 'Triage', close => chartTriageForm(ctx, p, close)));
  if (er && may('seen') && !er.seenAt) buttons.append(button('Seen by doctor', () => act(() => markSeen(db, actor, p.id))));
  if (er && may('triage')) {
    buttons.append(button(`${er.suspectedInfection ? '✓ ' : ''}Suspected infection`,
      () => act(() => setSuspectedInfection(db, actor, p.id, !er.suspectedInfection)),
      { 'aria-pressed': String(er.suspectedInfection) }));
  }
  if (er && may('lwbs') && !er.seenAt) {
    buttons.append(button('Left without being seen', () => {
      if (window.confirm('Record that this patient left without being seen?')) act(() => leaveWithoutBeingSeen(db, actor, p.id));
    }));
  }
  if (mayIdentify(actor, p)) buttons.append(identityButton(ctx, p, slot));

  if (er && may('triage')) {
    const current = er.triages.at(-1).level;
    const level = select('er-level', option('', 'Choose a level'),
      ...CTAS.filter(c => c.level !== current).map(c => option(c.level, `CTAS ${c.level} · ${c.name}`)));
    rows.append(el('div', { cls: 'er-row form' }, ...field('Re-triage to', level.id, level),
      button('Re-triage', () => act(() => retriage(db, actor, p.id, Number(level.value))))));
  }
  if (er && may('erDecision')) {
    const group = el('div', { cls: 'toolbar', attrs: { role: 'group', 'aria-label': 'Decision' } }, el('strong', { text: 'Decision' }));
    for (const [kind, label] of DECISION_BUTTONS) {
      const chosen = er.decision?.kind === kind;
      group.append(button(`${chosen ? '✓ ' : ''}${label}`, () => act(() => setDecision(db, actor, p.id, kind)),
        { 'aria-pressed': String(chosen), ...(chosen ? { disabled: '' } : {}) }));
    }
    rows.append(group);
  }
  if (er?.decision?.kind === 'home' && may('discharge')) rows.append(el('div', { cls: 'toolbar' }, button('Discharge…', openDischarge)));
  if (currentStay(p).bed === null && may('erBed')) {
    const free = freeBeds(db, 'er');
    if (!free.length) rows.append(el('p', { cls: 'muted', text: 'No free ER beds' }));
    else {
      const bed = select('er-bed', ...free.map(b => option(b)));
      rows.append(el('div', { cls: 'er-row form' }, ...field('ER bed', bed.id, bed),
        button('Assign bed', () => act(() => assignErBed(db, actor, p.id, bed.value)))));
    }
  }

  if (!buttons.children.length && !rows.children.length) return null;
  panel.append(el('h2', { text: 'ER' }), buttons, rows, slot);
  return panel;
}

// Triage for a patient admitted without it. A blank arrival time means when the ER stay began.
function chartTriageForm(ctx, p, close) {
  const arrival = arrivalFields();
  const infection = input('tr-infection', 'checkbox');
  const form = el('form', { cls: 'form', attrs: { 'aria-label': 'Triage', novalidate: '' } },
    el('p', { cls: 'muted', text: 'Leave the arrival time blank to use the time the ER stay began.' }),
    ...arrival.nodes, check(infection, 'Suspected infection'), formActions('Save triage', close));
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, () => triageExisting(ctx.db, ctx.actor, p.id, { ...arrival.read(), suspectedInfection: infection.checked }));
  });
  return form;
}

function identityForm(ctx, p, close) {
  const name = input('er-name', 'text');
  const sex = select('er-sex');
  sex.required = true;
  fillSex(sex, SEXES, p.sex);
  const dob = input('er-dob', 'date');
  const form = el('form', { cls: 'form', attrs: { 'aria-label': 'Update identity', novalidate: '' } },
    ...field('Name', name.id, name), ...field('Sex', sex.id, sex), ...field('Date of birth', dob.id, dob),
    formActions('Save identity', close));
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, () => updateIdentity(ctx.db, ctx.actor, p.id, { name: name.value, sex: sex.value, dob: inputValue(dob) }));
  });
  return form;
}
