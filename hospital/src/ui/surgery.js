// Surgery tab: booking and, for each theatre case, consent, the pre-op checklist, the WHO checklist, the
// operation note and recovery. Also the theatre chips of the chart header. The domain enforces every rule.
import { el, showError, runAction, mayRedraw, inputValue, fmtDate, fmtDayMonth, fmtDateTime, hhmm } from './dom.js';
import { consentForm, caseEmergencyConsentForm, STATE_LABEL } from './consent.js';
import { button, actionForm, reasonForm, consentHref } from './procedures.js';
import { specimensBlock } from './histology.js';
import { caseItemsBlock } from './supplies.js';
import { anaesthesiaBlock } from './anaesthesia.js';
import { specimenFields } from '../domain/histology.js';
import { can, isDoctor } from '../roles.js';
import { SIDES } from '../data/procedures.js';
import {
  THEATRES, OPERATIONS, operationInfo, ANAESTHESIA_TYPES, CASE_URGENCY, PREOP_CHECKLIST, WHO_CHECKLIST, CANCEL_REASONS,
  ADDITIONAL_CHOICES, OP_COMPLICATIONS, RECOVERY_OVERRIDE_REASONS, ABANDONED_BEFORE_START, ALDRETE, ALDRETE_DISCHARGE,
  CASE_MAX_DAYS,
} from '../data/theatre.js';
import {
  bookCase, moveCase, cancelCase, linkCaseConsent, linkableCaseConsents, requiredConsents, answerPreop, setFastingTimes,
  skipPreop, preopMustBeYes, tickWho, casesFor, caseStatus, operationName, isInTheatre,
} from '../domain/theatre.js';
import {
  recordOperationNote, addNoteAddendum, recordDiscussedAfterSurgery, consentedAdditional, arriveRecovery, scoreAldrete,
  overrideRecovery, dischargeRecovery, caseFlags,
} from '../domain/surgery-note.js';
import { consentState } from '../domain/consent.js';
import { listStaff, findStaff } from '../domain/staff.js';
import { getPatient, currentStay } from '../domain/patients.js';
import { UNIT_NAMES } from '../domain/summary.js';

const SLOT_LABEL = { surgical: 'Surgical', anaesthesia: 'Anaesthesia', blood: 'Blood' };
const SLOT_PERMISSION = { surgical: 'surgicalConsent', anaesthesia: 'anaesthesiaConsent', blood: 'consent' };
const PHASE_LABEL = { signIn: 'Sign in', timeOut: 'Time out', signOut: 'Sign out' };
const LOCKED = 'Consent or pre-op incomplete — sign in locked';
const [, COVERED, LIFE_THREATENING, NOT_DONE] = ADDITIONAL_CHOICES;
const OPERATION_TIMES = [
  ['intoTheatre', 'Into theatre'], ['anaesthesiaStart', 'Anaesthesia start'], ['knifeToSkin', 'Knife to skin'],
  ['closure', 'Closure'], ['outOfTheatre', 'Out of theatre'],
];

const titleOf = c => `${operationName(c)}${c.side ? ` — ${c.side}` : ''}`;
const theatreName = id => THEATRES.find(t => t.id === id)?.name ?? id;
const staffName = (db, id) => (id ? findStaff(db, id)?.name ?? '—' : '—');
const signedIn = c => !!c.who.signIn.completeAt;
const over = c => !!c.cancelled || !!c.recovery?.dischargedAt;
const whoAt = x => `${x.by.name}, ${fmtDateTime(x.at)}`;

// ---- chips ----

// { text, board, cls } for each theatre chip of an admitted patient: open cases left on a past date and never
// signed in, the next open case from today on, whether the patient is in theatre, and what is left to do
// afterwards. `board` is the short text of the unit boards, null where they show nothing (a future case).
export function surgeryChipList(db, patient, now) {
  if (patient.dischargedAt) return [];
  const cases = casesFor(db, patient.id);
  const today = fmtDate(now);
  const chips = [];
  const open = cases.filter(c => !over(c))
    .sort((a, b) => a.date.localeCompare(b.date) || a.theatreId.localeCompare(b.theatreId) || a.position - b.position);
  const left = open.filter(c => c.date < today && !signedIn(c));
  const next = open.find(c => c.date >= today);
  for (const c of [...left, ...(next ? [next] : [])]) {
    const { label } = caseStatus(db, c, now);
    const day = c.date === today ? 'today' : fmtDayMonth(`${c.date}T00:00`);
    chips.push({
      text: `Theatre ${day}: ${operationName(c)} · ${label.toLowerCase()}`,
      board: c.date > today ? null : `Theatre ${day}`,
      cls: label === 'Consent pending' ? 'review' : 'pending',
    });
  }
  const flag = (text, cls) => chips.push({ text, board: text, cls });
  if (cases.some(c => isInTheatre(db, c))) flag('In theatre', 'pending');
  const flags = cases.map(c => caseFlags(db, c, now));
  if (flags.some(f => f.consentAfterSurgery)) flag('Consent needed after surgery', 'review');
  if (flags.some(f => f.icuTransferNeeded)) flag('ICU transfer needed', 'review');
  return chips;
}

export const surgeryChips = (db, patient, now) =>
  surgeryChipList(db, patient, now).map(({ text, cls }) => el('span', { cls: `chip procedure ${cls}`, text }));

// ---- tab ----

export function renderSurgery(ctx, root, patient) {
  const { db, actor } = ctx;
  if (!patient.dischargedAt && can(actor.role, 'bookCase')) {
    const slot = el('div', {});
    root.append(el('div', { cls: 'toolbar' },
      button('Book operation', () => slot.replaceChildren(bookingForm(ctx, patient, () => slot.replaceChildren())))), slot);
  }
  const cases = casesFor(db, patient.id).reverse();
  if (!cases.length) root.append(el('p', { cls: 'muted', text: 'No operations booked.' }));
  for (const c of cases) root.append(caseCard(ctx, patient, c));
}

// ---- shared controls ----

const option = ([value, text]) => el('option', { text, attrs: { value } });
const selectOf = (list, value) => {
  const select = el('select', {}, ...list.map(option));
  if (value !== undefined && value !== null) select.value = value;
  return select;
};
const plain = values => values.map(v => [v, v]);
const blankThen = list => [['', '—'], ...list];
const staffOptions = (db, test) => listStaff(db).filter(test).map(s => [s.id, s.name]);
const input = (type, attrs = {}) => el('input', { attrs: { type, ...(type === 'text' ? { autocomplete: 'off' } : {}), ...attrs } });
const textarea = () => el('textarea', { attrs: { rows: '3' } });
const checkbox = () => input('checkbox');
const check = (text, box) => el('label', { cls: 'check' }, box, text);
const fact = (label, text) => el('p', { cls: 'note-text' }, el('strong', { text: `${label}: ` }), String(text));
// The value of a datetime-local box: local time, to the minute.
const localMinute = date => `${fmtDate(date)}T${hhmm(date)}`;
// A blank number box is missing, not zero.
const numberOf = box => (inputValue(box) === '' ? null : Number(box.value));

// Controls that save as they are changed: the screen is redrawn, so put the keyboard back. `confirm` returning
// false saves nothing; `undo` then puts the control back.
function saveOnChange(ctx, box, control, run, { confirm = () => true, undo = () => { control.checked = false; } } = {}) {
  control.addEventListener('change', () => {
    if (!mayRedraw()) { undo(); return; }
    if (!confirm()) { undo(); return; }
    runAction(ctx, box, () => {
      try { run(); } catch (err) { undo(); throw err; }
    });
    document.getElementById(control.id)?.focus();
  });
}

// ---- booking and moving ----

function dateInput(now, value) {
  const last = new Date(now.getFullYear(), now.getMonth(), now.getDate() + CASE_MAX_DAYS);
  const box = input('date', { min: fmtDate(now), max: fmtDate(last) });
  box.value = value;
  return box;
}

function bookingForm(ctx, patient, close) {
  const { db, actor } = ctx;
  const operation = selectOf(Object.values(OPERATIONS).map(o => [o.id, o.name]));
  const side = el('select');
  const urgency = selectOf(plain(CASE_URGENCY));
  const theatre = selectOf(THEATRES.map(t => [t.id, t.name]));
  const date = dateInput(db.now(), fmtDate(db.now()));
  const anaesthesia = selectOf(plain(ANAESTHESIA_TYPES));
  const blood = checkbox();
  const minutes = input('number', { min: '1', step: '1', inputmode: 'numeric' });
  const indication = input('text');
  const surgeon = selectOf(staffOptions(db, s => s.role === 'surgeon'), actor.id);
  const anaesthetist = selectOf(blankThen(staffOptions(db, s => s.role === 'anaesthetist')));

  const { form, row, actions } = actionForm(ctx, {
    title: 'Book operation', submit: 'Save booking', close,
    save: () => bookCase(db, actor, patient.id, {
      operationId: operation.value,
      side: side.value || null,
      urgency: urgency.value,
      theatreId: theatre.value,
      date: inputValue(date),
      anaesthesiaType: anaesthesia.value,
      bloodLikely: blood.checked,
      minutes: numberOf(minutes),
      indication: indication.value,
      surgeonId: surgeon.value,
      anaesthetistId: anaesthetist.value || null,
    }),
  });
  const sideRow = row('Side', side);
  const fill = () => {
    const info = operationInfo(operation.value);
    side.replaceChildren(...blankThen(info.sides ? plain(SIDES) : []).map(option));
    sideRow.hidden = !info.sides;
    blood.checked = info.bloodLikely;
    minutes.value = info.minutes;
  };
  operation.addEventListener('change', fill);
  fill();
  form.append(row('Operation', operation), sideRow, row('Urgency', urgency), row('Theatre', theatre), row('Date', date),
    row('Anaesthesia', anaesthesia), check('Blood likely', blood), row('Estimated minutes', minutes), row('Indication', indication),
    row('Surgeon', surgeon), row('Anaesthetist (optional for Local)', anaesthetist), actions);
  return form;
}

function moveForm(ctx, c, close) {
  const theatre = selectOf(THEATRES.map(t => [t.id, t.name]), c.theatreId);
  const date = dateInput(ctx.db.now(), c.date);
  const { form, row, actions } = actionForm(ctx, {
    title: 'Move case', submit: 'Move', close,
    save: () => moveCase(ctx.db, ctx.actor, c.id, { theatreId: theatre.value, date: inputValue(date) }),
  });
  form.append(row('Theatre', theatre), row('Date', date), actions);
  return form;
}

// ---- the case card ----

export function statusChip(label) {
  const cls = label === 'Consent pending' || label === 'Cancelled' || label === 'Not done — discharged' ? 'review'
    : label.startsWith('Done') ? 'state-done' : 'pending';
  return el('span', { cls: `chip ${cls}`, text: label });
}

export function readinessChips(readiness) {
  const chip = (label, state) => el('span', {
    cls: `chip ${state === 'na' ? '' : state === 'ok' || state === 'skipped' ? 'state-done' : 'review'}`,
    text: `${label} ${state === 'na' ? '—' : state === 'ok' || state === 'skipped' ? '✓' : '✗'}`,
  });
  return el('div', { cls: 'chips', attrs: { 'data-testid': 'readiness' } },
    ...Object.entries(SLOT_LABEL).map(([slot, label]) => chip(label, readiness[slot])), chip('Pre-op', readiness.preop));
}

function caseCard(ctx, patient, c) {
  const { db, actor } = ctx;
  const { label, readiness } = caseStatus(db, c, db.now());
  // Nothing more is written to a cancelled case, or once the patient has left hospital.
  const open = !patient.dischargedAt && !c.cancelled;
  const card = el('article', { cls: 'card procedure-card surgery-card', attrs: { 'data-case': c.id, 'aria-label': titleOf(c) } },
    el('h3', {}, titleOf(c), ' ', statusChip(label)),
    el('p', { text: [fmtDayMonth(`${c.date}T00:00`), theatreName(c.theatreId), c.urgency, `${c.anaesthesiaType} anaesthesia`,
      c.bloodLikely && 'Blood likely', `${c.minutes} min`].filter(Boolean).join(' · ') }),
    el('p', { text: `Surgeon: ${staffName(db, c.surgeonId)} · Anaesthetist: ${staffName(db, c.anaesthetistId)}` }),
    el('p', { cls: 'note-text', text: `Indication: ${c.indication}` }),
    el('p', { cls: 'muted', text: `Booked ${fmtDateTime(c.bookedAt)} by ${c.bookedBy.name}` }));
  if (c.cancelled) card.append(el('p', { text: `Cancelled ${fmtDateTime(c.cancelled.at)} by ${c.cancelled.by.name}: ${c.cancelled.reason}` }));
  else if (open) card.append(readinessChips(readiness));

  card.append(consentBlock(ctx, patient, c, readiness, open));
  card.append(preopBlock(ctx, c, open));
  if (open || Object.values(c.who).some(p => Object.keys(p.ticks).length)) card.append(whoBlock(ctx, c, readiness, open));
  card.append(anaesthesiaBlock(ctx, patient, c, open));
  const specimens = specimensBlock(ctx, patient, { kind: 'case', id: c.id });
  if (specimens) card.append(specimens);
  const items = caseItemsBlock(ctx, c);
  if (items) card.append(items);
  if (c.note) card.append(noteBlock(ctx, c, open));
  if (c.recovery) card.append(recoveryRecord(c));
  if (open) card.append(...nextActions(ctx, patient, c));
  return card;
}

// Operation note, recovery, move and cancel: the buttons and forms for what this user may do now.
function nextActions(ctx, patient, c) {
  const { db, actor } = ctx;
  const slot = el('div', {});
  const close = () => slot.replaceChildren();
  const actions = el('div', { cls: 'toolbar' });
  const add = (text, form) => actions.append(button(text, () => slot.replaceChildren(form())));

  // After time out; an operation abandoned before it started needs only sign in.
  if (can(actor.role, 'operationNote') && !c.note && signedIn(c)) add('Operation note', () => noteForm(ctx, c, close));
  if (can(actor.role, 'recovery') && c.who.signOut.completeAt && !c.recovery) add('Arrived in recovery', () => arrivalForm(ctx, c, close));
  if (c.recovery && !c.recovery.dischargedAt) {
    if (can(actor.role, 'recovery')) {
      add('Aldrete score', () => aldreteForm(ctx, c, close));
      add('Discharge from recovery', () => dischargeForm(ctx, patient, c, close));
    }
    if (can(actor.role, 'recoveryOverride') && !c.recovery.override) add('Recovery override', () => overrideForm(ctx, c, close));
  }
  if (can(actor.role, 'bookCase') && !signedIn(c)) {
    add('Move', () => moveForm(ctx, c, close));
    add('Cancel operation', () => reasonForm(ctx, {
      title: 'Cancel operation', reasons: CANCEL_REASONS, confirm: `Cancel ${titleOf(c)}?`,
      run: reason => cancelCase(db, actor, c.id, reason), close,
    }));
  }
  return [actions, slot];
}

// ---- consent ----

function consentBlock(ctx, patient, c, readiness, open) {
  const { db, actor } = ctx;
  const block = el('div', { cls: 'case-block', attrs: { 'data-block': 'consent' } }, el('h4', { text: 'Consent' }));
  const slot = el('div', {});
  const close = () => slot.replaceChildren();
  const show = node => slot.replaceChildren(node);
  const find = id => db.state.consents.find(x => x.id === id);
  const view = (consent, label) => el('a', { text: 'View', attrs: { href: consentHref(consent), 'aria-label': `View ${label} consent: ${titleOf(c)}` } });
  const describe = consent => `${consent.type} · ${STATE_LABEL[consentState(db, consent, db.now())]} · `;

  const emergency = find(c.emergencyConsentId);
  if (emergency) block.append(el('p', {}, `Emergency consent: ${describe(emergency)}`, view(emergency, 'emergency')));

  const changeable = open && !signedIn(c);
  for (const key of requiredConsents(c)) {
    const linked = find(c.consents[key]);
    const name = SLOT_LABEL[key].toLowerCase();
    const line = el('p', {}, `${SLOT_LABEL[key]}: `);
    if (linked) line.append(describe(linked), view(linked, name));
    else line.append(emergency && readiness[key] === 'ok' ? 'covered by the emergency consent' : 'none linked');
    block.append(line);
    if (!changeable || !can(actor.role, SLOT_PERMISSION[key])) continue;
    const actions = el('div', { cls: 'toolbar' });
    if (readiness[key] !== 'ok') {
      actions.append(button(`Take ${name} consent`, () => show(consentForm(ctx, patient, {
        ...(key === 'surgical' ? { kind: 'surgical', procedureId: c.operationId, side: c.side }
          : key === 'anaesthesia' ? { kind: 'anaesthesia', anaesthesiaType: c.anaesthesiaType }
            : { procedureId: 'transfusion' }),
        fixed: true, onCancel: close,
        onSaved: consent => linkNewConsent(ctx, c.id, key, consent.id, close),
      }))));
    }
    const linkable = linkableCaseConsents(db, c, key, db.now());
    if (linkable.length) actions.append(button(`Link ${name} consent`, () => show(linkForm(ctx, c, key, linkable, close))));
    if (actions.childElementCount) block.append(actions);
  }
  const doctor = can(actor.role, 'surgicalConsent') || can(actor.role, 'anaesthesiaConsent');
  if (changeable && doctor && c.urgency === 'Emergency' && requiredConsents(c).some(key => readiness[key] !== 'ok')) {
    block.append(el('div', { cls: 'toolbar' }, button('Emergency consent',
      () => show(caseEmergencyConsentForm(ctx, c, { onSaved: () => ctx.rerender(), onCancel: close })))));
  }
  block.append(slot);
  return block;
}

// The consent is saved by now, so the form closes even if linking fails, lest a second Save sign another.
function linkNewConsent(ctx, caseId, key, consentId, close) {
  close();
  let failure = null;
  try { linkCaseConsent(ctx.db, ctx.actor, caseId, key, consentId); } catch (err) { failure = err; }
  ctx.rerender();
  if (!failure) return;
  const card = document.querySelector(`[data-case="${caseId}"]`) ?? document.getElementById('app');
  showError(card, failure).scrollIntoView({ block: 'nearest' });
}

function linkForm(ctx, c, key, consents, close) {
  const consent = selectOf(consents.map(x => [x.id, `${x.type} · signed ${fmtDateTime(x.signedAt)}`]));
  const { form, row, actions } = actionForm(ctx, {
    title: `Link ${SLOT_LABEL[key].toLowerCase()} consent`, submit: 'Link', close,
    save: () => linkCaseConsent(ctx.db, ctx.actor, c.id, key, consent.value),
  });
  form.append(row('Consent', consent), actions);
  return form;
}

// ---- pre-op ----

function preopBlock(ctx, c, open) {
  const { db, actor } = ctx;
  const { preop } = c;
  const block = el('fieldset', { cls: 'checklist', attrs: { 'data-block': 'preop' } }, el('legend', { text: 'Pre-op checklist' }));
  if (preop.skipped) block.append(el('p', { cls: 'notice', text: `Skipped — emergency · ${whoAt(preop.skipped)}` }));
  if (preop.completeAt) block.append(el('p', { cls: 'muted', text: `Complete ${fmtDateTime(preop.completeAt)}` }));
  const editable = open && !preop.completeAt && !preop.skipped && can(actor.role, 'preop');
  const fasting = preop.lastFood && `Last food ${fmtDateTime(preop.lastFood)} · last clear fluid ${fmtDateTime(preop.lastFluid)}`;

  if (!editable) {
    if (fasting) block.append(el('p', { text: fasting }));
    const answered = PREOP_CHECKLIST.filter(i => preop.answers[i.id]);
    if (answered.length) {
      block.append(el('ul', {}, ...answered.map(i => el('li', { text: `${i.label}: ${preop.answers[i.id].value}` }))));
    } else if (!preop.skipped) block.append(el('p', { cls: 'muted', text: 'Not yet recorded.' }));
  } else {
    const food = input('datetime-local', { id: `food-${c.id}` });
    const fluid = input('datetime-local', { id: `fluid-${c.id}` });
    if (preop.lastFood) [food.value, fluid.value] = [preop.lastFood, preop.lastFluid].map(t => localMinute(new Date(t)));
    const times = el('div', { cls: 'form fasting' },
      el('label', { text: 'Last food', attrs: { for: food.id } }), food,
      el('label', { text: 'Last clear fluid', attrs: { for: fluid.id } }), fluid);
    times.append(button('Save fasting times', () => {
      if (!mayRedraw()) return;
      runAction(ctx, times, () => setFastingTimes(db, actor, c.id, { lastFood: inputValue(food), lastFluid: inputValue(fluid) }));
    }));
    if (fasting) times.append(el('p', { cls: 'muted', text: fasting }));
    block.append(times);
    for (const item of PREOP_CHECKLIST) {
      const set = el('fieldset', { cls: 'preop-item' }, el('legend', { text: item.label }));
      const saved = preop.answers[item.id]?.value;
      // The last answer locks the list, so it is confirmed first.
      const last = PREOP_CHECKLIST.every(i => i.id === item.id || preop.answers[i.id]);
      const radios = [];
      // A change not saved puts back the answer that was.
      const undo = () => { for (const r of radios) r.radio.checked = r.value === saved; };
      for (const value of ['Yes', 'N/A']) {
        const radio = input('radio', { name: `preop-${c.id}-${item.id}`, id: `preop-${c.id}-${item.id}-${value === 'Yes' ? 'yes' : 'na'}` });
        radio.checked = saved === value;
        radios.push({ radio, value });
        radio.disabled = value === 'N/A' && preopMustBeYes(c, item);
        saveOnChange(ctx, set, radio, () => answerPreop(db, actor, c.id, item.id, value), {
          undo, confirm: () => !last || window.confirm('This completes the pre-op checklist and locks it. Save?'),
        });
        set.append(check(value, radio));
      }
      block.append(set);
    }
  }
  const doctor = can(actor.role, 'surgicalConsent') || can(actor.role, 'anaesthesiaConsent');
  if (open && doctor && c.urgency === 'Emergency' && !preop.completeAt && !preop.skipped) {
    block.append(el('div', { cls: 'toolbar' }, button('Skip pre-op — emergency', () => {
      if (!mayRedraw() || !window.confirm(`Skip the pre-op checklist for ${titleOf(c)}?`)) return;
      runAction(ctx, block, () => skipPreop(db, actor, c.id));
    })));
  }
  return block;
}

// ---- WHO checklist ----

function whoBlock(ctx, c, readiness, open) {
  const { db, actor } = ctx;
  const may = open && can(actor.role, 'whoChecklist');
  const gateClosed = readiness.preop === 'pending' || requiredConsents(c).some(key => readiness[key] !== 'ok');
  const abandoned = c.note?.operationPerformed === ABANDONED_BEFORE_START;
  const later = c.date > fmtDate(db.now());
  // Whether the domain would take a tick in this phase now.
  const unlocked = {
    signIn: !gateClosed && !later,
    timeOut: signedIn(c) && !c.who.signOut.completeAt && !abandoned,
    signOut: !!c.who.timeOut.completeAt || (abandoned && signedIn(c)),
  };
  const block = el('div', { cls: 'case-block', attrs: { 'data-block': 'who' } }, el('h4', { text: 'WHO surgical safety checklist' }));
  for (const [phase, items] of Object.entries(WHO_CHECKLIST)) {
    const { ticks, completeAt } = c.who[phase];
    const set = el('fieldset', { cls: 'checklist', attrs: { 'data-phase': phase } }, el('legend', { text: PHASE_LABEL[phase] }));
    if (completeAt) set.append(el('p', { cls: 'muted', text: `Complete ${fmtDateTime(completeAt)}` }));
    else if (phase === 'signIn' && open && (gateClosed || later)) {
      set.append(el('p', { cls: 'notice', text: gateClosed ? LOCKED : 'Booked for a later date — sign in locked' }));
    }
    for (const item of items) {
      const tick = ticks[item.id];
      const box = input('checkbox', { id: `who-${c.id}-${item.id}` });
      box.checked = !!tick;
      box.disabled = !may || !!completeAt || !!tick || !unlocked[phase];
      saveOnChange(ctx, set, box, () => tickWho(db, actor, c.id, phase, item.id));
      const label = check(item.label, box);
      if (tick) label.title = `${tick.by.name}, ${hhmm(tick.at)}`;
      set.append(label);
    }
    block.append(set);
  }
  return block;
}

// ---- operation note ----

function noteBlock(ctx, c, open) {
  const { db, actor } = ctx;
  const { note } = c;
  const { additional } = note;
  const complications = note.complications.map(x => (x === 'Other' ? `Other: ${note.complicationOther}` : x)).join(', ');
  const performed = note.operationPerformed === ABANDONED_BEFORE_START ? ABANDONED_BEFORE_START : operationInfo(note.operationPerformed).name;
  const facts = [
    ['Surgeon', staffName(db, note.surgeonId)],
    ['Assistant', note.assistant ?? '—'],
    ['Anaesthetist', staffName(db, note.anaesthetistId)],
    ...OPERATION_TIMES.map(([key, label]) => [label, note.times[key] ? fmtDateTime(note.times[key]) : '—']),
    ['Operation performed', performed],
    ['Findings', note.findings ?? '—'],
    ['Procedure details', note.details ?? '—'],
    ['Implants', note.implants ?? '—'],
    ['Specimens', note.specimens ? note.specimenText ?? 'Yes' : 'None'],
    ['Estimated blood loss', `${note.bloodLoss} ml`],
    ['Complications', complications],
    ['Post-op instructions', note.postOp ?? '—'],
    ['Additional procedure', additional.choice],
    additional.items.length && ['Covered by consent', additional.items.join(', ')],
    additional.secondDoctorId && ['Second doctor', staffName(db, additional.secondDoctorId)],
    additional.procedureText && ['Procedure done', additional.procedureText],
    additional.findingText && ['Finding', additional.findingText],
    ['Recorded', whoAt({ by: note.recordedBy, at: note.recordedAt })],
  ].filter(Boolean);
  const block = el('div', { cls: 'case-block', attrs: { 'data-block': 'note' } }, el('h4', { text: 'Operation note' }),
    ...facts.map(([label, value]) => fact(label, value)),
    ...note.addenda.map(a => el('div', { cls: 'addendum' },
      el('p', { cls: 'byline muted', text: `${a.kind === 'discussed' ? 'Discussed with patient after surgery' : 'Addendum'} · ${whoAt(a)}` }),
      el('p', { cls: 'note-text', text: a.text }))));
  if (!open || !can(actor.role, 'operationNote')) return block;

  const slot = el('div', {});
  const actions = el('div', { cls: 'toolbar' });
  const add = (title, record) => actions.append(button(title,
    () => slot.replaceChildren(textForm(ctx, title, record, () => slot.replaceChildren()))));
  add('Add addendum', value => addNoteAddendum(db, actor, c.id, value));
  if (additional.choice === NOT_DONE && !note.addenda.some(a => a.kind === 'discussed')) {
    add('Discussed with patient after surgery', value => recordDiscussedAfterSurgery(db, actor, c.id, value));
  }
  block.append(actions, slot);
  return block;
}

function textForm(ctx, title, record, close) {
  const box = textarea();
  const { form, row, actions } = actionForm(ctx, { title, submit: 'Save addendum', close, save: () => record(box.value) });
  form.append(row('Text', box), actions);
  return form;
}

function noteForm(ctx, c, close) {
  const { db, actor } = ctx;
  const assistant = input('text');
  const anaesthetist = selectOf(blankThen(staffOptions(db, s => s.role === 'anaesthetist')), c.anaesthetistId ?? '');
  const times = OPERATION_TIMES.map(([key, label]) => [key, label, input('datetime-local')]);
  // Without a time out nothing is preselected: saying that the operation was abandoned is the surgeon's choice.
  const performed = selectOf(blankThen([...Object.values(OPERATIONS).map(o => [o.id, o.name]), [ABANDONED_BEFORE_START, ABANDONED_BEFORE_START]]),
    c.who.timeOut.completeAt ? c.operationId : '');
  const findings = textarea();
  const details = textarea();
  const implants = input('text');
  const specimens = selectOf(blankThen([['yes', 'Yes'], ['no', 'No']]));
  const specimenText = input('text');
  // Logged specimens fill the note in, so they are shown, not asked for.
  const fromLog = specimenFields(db.state, { kind: 'case', id: c.id });
  const bloodLoss = input('number', { min: '0', step: '1', inputmode: 'numeric' });
  const complications = OP_COMPLICATIONS.map(name => ({ name, box: checkbox() }));
  const complicationOther = input('text');
  const postOp = textarea();
  // No choice is made for the surgeon: how anything extra was consented has to be stated.
  const choice = selectOf(blankThen(plain(ADDITIONAL_CHOICES)));
  const listed = consentedAdditional(db, c).map(name => ({ name, box: checkbox() }));
  const second = selectOf(blankThen(staffOptions(db, s => isDoctor(s) && s.id !== actor.id)));
  const procedureText = textarea();
  const findingText = textarea();
  const chosen = list => list.filter(x => x.box.checked).map(x => x.name);

  const { form, row, actions } = actionForm(ctx, {
    title: 'Operation note', submit: 'Sign operation note', close,
    save: () => recordOperationNote(db, actor, c.id, {
      assistant: assistant.value,
      anaesthetistId: anaesthetist.value || null,
      times: Object.fromEntries(times.map(([key, , box]) => [key, inputValue(box)])),
      operationPerformed: performed.value,
      findings: findings.value,
      details: details.value,
      implants: implants.value,
      specimens: fromLog ? null : specimens.value ? specimens.value === 'yes' : null,
      specimenText: specimenText.value,
      bloodLoss: numberOf(bloodLoss),
      complications: chosen(complications),
      complicationOther: complicationOther.value,
      postOp: postOp.value,
      additional: {
        choice: choice.value, items: chosen(listed), secondDoctorId: second.value,
        procedureText: procedureText.value, findingText: findingText.value,
      },
    }),
  });
  const specimenRow = row('Specimen description', specimenText);
  const otherRow = row('Other complication', complicationOther);
  const covered = el('fieldset', { cls: 'checklist' }, el('legend', { text: 'What the consent covered' }),
    ...(listed.length ? listed.map(x => check(x.name, x.box))
      : [el('p', { cls: 'notice', text: 'The consent lists no additional procedures.' })]));
  const lifeRows = el('div', { cls: 'form-row' }, row('Second doctor who agreed', second), row('Procedure done', procedureText));
  const findingRow = row('Finding', findingText);
  const sync = () => {
    specimenRow.hidden = !!fromLog || specimens.value !== 'yes';
    otherRow.hidden = !chosen(complications).includes('Other');
    covered.hidden = choice.value !== COVERED;
    lifeRows.hidden = choice.value !== LIFE_THREATENING;
    findingRow.hidden = choice.value !== NOT_DONE;
  };
  form.addEventListener('change', sync);
  sync();

  form.append(
    el('p', { text: `Surgeon: ${staffName(db, c.surgeonId)}` }),
    row('Assistant', assistant), row('Anaesthetist', anaesthetist), ...times.map(([, label, box]) => row(label, box)),
    row('Operation performed', performed), row('Findings', findings), row('Procedure details', details), row('Implants', implants),
    ...(fromLog ? [el('p', { cls: 'note-text', text: `Specimens (from the log): ${fromLog.specimenText}` })]
      : [row('Specimens taken', specimens), specimenRow]),
    row('Estimated blood loss (ml)', bloodLoss),
    el('fieldset', { cls: 'checklist' }, el('legend', { text: 'Complications' }), ...complications.map(x => check(x.name, x.box))),
    otherRow, row('Post-op instructions', postOp),
    row('Additional procedure during the operation', choice), covered, lifeRows, findingRow, actions);
  return form;
}

// ---- recovery ----

function recoveryRecord(c) {
  const { arrivedAt, arrivedBy, scores, override, destinationLabel, dischargedAt, dischargedBy } = c.recovery;
  return el('div', { cls: 'case-block', attrs: { 'data-block': 'recovery' } }, el('h4', { text: 'Recovery' }),
    fact('Arrived', whoAt({ by: arrivedBy, at: arrivedAt })),
    ...scores.map(s => fact('Aldrete', `${s.total} · ${whoAt(s)}`)),
    override && fact('Override', `${override.reason}${override.other ? `: ${override.other}` : ''} · ${whoAt(override)}`),
    dischargedAt && fact('Discharged', `${destinationLabel} · ${whoAt({ by: dischargedBy, at: dischargedAt })}`));
}

function arrivalForm(ctx, c, close) {
  const at = input('datetime-local');
  at.value = localMinute(ctx.db.now());
  const { form, row, actions } = actionForm(ctx, {
    title: 'Arrived in recovery', submit: 'Save arrival', close,
    save: () => arriveRecovery(ctx.db, ctx.actor, c.id, inputValue(at)),
  });
  form.append(row('Arrived at', at), actions);
  return form;
}

function aldreteForm(ctx, c, close) {
  const groups = ALDRETE.map(item => ({
    item,
    radios: item.options.map(o => ({ ...o, box: input('radio', { name: `aldrete-${c.id}-${item.id}`, value: String(o.points) }) })),
  }));
  const { form, actions } = actionForm(ctx, {
    title: 'Aldrete score', submit: 'Save score', close,
    save: () => scoreAldrete(ctx.db, ctx.actor, c.id,
      Object.fromEntries(groups.map(g => [g.item.id, g.radios.find(r => r.box.checked)?.points]))),
  });
  form.append(...groups.map(g => el('fieldset', { cls: 'checklist' }, el('legend', { text: g.item.label }),
    ...g.radios.map(r => check(`${r.points} — ${r.label}`, r.box)))), actions);
  return form;
}

function dischargeForm(ctx, patient, c, close) {
  const unit = UNIT_NAMES[currentStay(getPatient(ctx.db, patient.id)).unit];
  const destination = selectOf([['unit', `Back to ${unit}`], ['icu', 'ICU — transfer needed']]);
  const { form, row, actions } = actionForm(ctx, {
    title: 'Discharge from recovery', submit: 'Discharge', close,
    save: () => dischargeRecovery(ctx.db, ctx.actor, c.id, destination.value),
  });
  const latest = c.recovery.scores.at(-1);
  form.append(
    el('p', { cls: 'muted', text: `Needs the operation note, and an Aldrete score of ${ALDRETE_DISCHARGE} or more (latest: ${latest?.total ?? 'none'}) or an anaesthetist override.` }),
    row('Destination', destination), actions);
  return form;
}

function overrideForm(ctx, c, close) {
  const reason = selectOf(blankThen(plain(RECOVERY_OVERRIDE_REASONS)));
  const other = input('text');
  const { form, row, actions } = actionForm(ctx, {
    title: 'Recovery override', submit: 'Save override', close,
    save: () => overrideRecovery(ctx.db, ctx.actor, c.id, reason.value, other.value),
  });
  const otherRow = row('Describe the reason', other);
  const sync = () => { otherRow.hidden = reason.value !== 'Other'; };
  reason.addEventListener('change', sync);
  sync();
  form.append(row('Reason', reason), otherRow, actions);
  return form;
}
