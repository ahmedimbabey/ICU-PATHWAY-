// Procedures tab: plan, consent, time-out, record done or abandon, and the patient's consents.
// Also the chips for planned procedures and valid consents. The domain enforces every rule.
import { el, showError, runAction, mayRedraw, inputValue, fmtDateTime, fmtDate, hhmm } from './dom.js';
import { consentForm, emergencyConsentForm, consentName, consentTitle, STATE_LABEL } from './consent.js';
import { specimensBlock } from './histology.js';
import { specimenFields } from '../domain/histology.js';
import { can, isDoctor } from '../roles.js';
import { PROCEDURES, procedureInfo, URGENCY, ABANDON_REASONS, WITHDRAW_REASONS, COMPLICATIONS, SIDES, TIMEOUT_CHECKLIST } from '../data/procedures.js';
import { DEVICES } from '../data/bundles.js';
import {
  planProcedure, linkConsent, linkableConsents, tickTimeout, recordDone, abandonProcedure, resetTimeout, procedureStatus, proceduresFor,
} from '../domain/procedures.js';
import { consentsFor, consentState, withdrawConsent } from '../domain/consent.js';
import { listStaff, findStaff } from '../domain/staff.js';

const PENDING = 'Consent pending';
const LOCKED = 'Consent pending — time-out locked';
const EXPIRED = 'Time-out expired — repeat it';
const needsAttention = label => label === PENDING || label === EXPIRED;
const isOpen = proc => proc.status === 'planned' || proc.status === 'timeout';
// For a procedure record or a consent of any kind.
const nameOf = consentName;
const titleOf = consentTitle;
export const consentHref = (c, end = '') => `#/consent/${encodeURIComponent(c.id)}${end}`;

// { text, cls } for each chip of an admitted patient.
export function procedureChipList(db, patient, now) {
  if (patient.dischargedAt) return [];
  const procedures = proceduresFor(db, patient.id);
  const open = procedures.filter(isOpen).map(p => {
    const { label } = procedureStatus(db, p, now);
    return { text: `Procedure planned: ${nameOf(p)} · ${label.toLowerCase()}`, cls: needsAttention(label) ? 'review' : 'pending' };
  });
  const valid = consentsFor(db, patient.id).filter(c => consentState(db, c, now) === 'valid')
    .map(c => ({ text: `Consent valid: ${nameOf(c)}`, cls: 'state-done' }));
  return [...open, ...valid];
}

export const procedureChips = (db, patient, now) =>
  procedureChipList(db, patient, now).map(({ text, cls }) => el('span', { cls: `chip procedure ${cls}`, text }));

export function renderProcedures(ctx, root, patient) {
  const { db, actor } = ctx;
  const live = !patient.dischargedAt;
  const procedures = proceduresFor(db, patient.id);

  if (live && can(actor.role, 'procedure')) {
    const slot = el('div', {});
    root.append(el('div', { cls: 'toolbar' }, button('Plan procedure', () => slot.replaceChildren(planForm(ctx, patient, () => slot.replaceChildren())))), slot);
  }

  const open = procedures.filter(isOpen);
  root.append(el('h2', { text: 'Planned' }));
  if (!open.length) root.append(el('p', { cls: 'muted', text: 'No planned procedures.' }));
  for (const proc of open) root.append(openCard(ctx, patient, proc));

  const closed = procedures.filter(p => !isOpen(p));
  root.append(el('h2', { text: 'Completed and abandoned' }));
  if (!closed.length) root.append(el('p', { cls: 'muted', text: 'None.' }));
  for (const proc of closed) root.append(closedCard(ctx, patient, proc));

  const consents = consentsFor(db, patient.id);
  root.append(el('h2', { text: 'Consents' }));
  if (!consents.length) root.append(el('p', { cls: 'muted', text: 'No consents recorded.' }));
  for (const consent of consents) root.append(consentRow(ctx, patient, consent));
}

// ---- cards ----

export const button = (text, onClick, label) => el('button', { cls: 'btn small', text,
  attrs: { type: 'button', ...(label ? { 'aria-label': label } : {}) }, on: { click: onClick } });

function addSpecimens(ctx, patient, proc, card) {
  const block = specimensBlock(ctx, patient, { kind: 'procedure', id: proc.id });
  if (block) card.append(block);
}

function cardShell(ctx, proc, status) {
  const cls = needsAttention(status.label) ? 'review' : status.label === 'Done' ? 'state-done' : 'pending';
  return el('article', { cls: 'card procedure-card', attrs: { 'data-procedure': proc.id, 'aria-label': titleOf(proc) } },
    el('h3', {}, titleOf(proc), ' ', el('span', { cls: `chip ${cls}`, text: status.label })));
}

function consentLine(ctx, proc, status) {
  if (!status.needsConsent) return el('p', { cls: 'muted', text: 'No consent needed.' });
  const consent = ctx.db.state.consents.find(c => c.id === proc.consentId);
  if (!consent) return el('p', { text: 'Consent: none linked' });
  return el('p', {}, `Consent: ${consent.type} · ${STATE_LABEL[status.consentState]} · `,
    el('a', { text: 'View', attrs: { href: consentHref(consent), 'aria-label': `View linked consent: ${titleOf(proc)}` } }));
}

function openCard(ctx, patient, proc) {
  const { db, actor } = ctx;
  const live = !patient.dischargedAt;
  const status = procedureStatus(db, proc, db.now());
  const card = cardShell(ctx, proc, status);
  card.append(
    el('p', { text: [`${proc.urgency}`, proc.site && `Site: ${proc.site}`, `Indication: ${proc.indication}`].filter(Boolean).join(' · ') }),
    el('p', { cls: 'muted', text: `Planned ${fmtDateTime(proc.plannedAt)} by ${proc.plannedBy.name}` }),
    consentLine(ctx, proc, status));
  addSpecimens(ctx, patient, proc, card);
  if (!live) return card;

  const slot = el('div', {});
  const close = () => slot.replaceChildren();
  const show = node => slot.replaceChildren(node);
  const actions = el('div', { cls: 'toolbar' });

  if (status.label === PENDING) {
    if (can(actor.role, 'consent')) {
      actions.append(button('Take consent', () => show(consentForm(ctx, patient, {
        procedureId: proc.procedureId, side: proc.side, fixed: true, onCancel: close,
        onSaved: consent => linkNewConsent(ctx, proc.id, consent.id, close),
      }))));
    }
    const linkable = can(actor.role, 'procedure') ? linkableConsents(db, proc, db.now()) : [];
    if (linkable.length) actions.append(button('Link consent', () => show(linkForm(ctx, proc, linkable, close))));
    if (can(actor.role, 'consent') && proc.urgency === 'Emergency') {
      actions.append(button('Emergency consent', () => show(emergencyConsentForm(ctx, proc, { onSaved: () => ctx.rerender(), onCancel: close }))));
    }
  }
  if (can(actor.role, 'timeout')) card.append(checklist(ctx, proc, status));
  if (can(actor.role, 'procedure')) {
    // With an expired time-out, a procedure that started in time can still be recorded.
    if (proc.status === 'timeout' && status.label !== PENDING) actions.append(button('Record done', () => show(doneForm(ctx, proc, close))));
    actions.append(button('Abandon', () => show(abandonForm(ctx, proc, close))));
  }
  card.append(actions, slot);
  return card;
}

// The consent is saved by now, so the form closes even if linking fails, lest a second Save sign another.
function linkNewConsent(ctx, procId, consentId, close) {
  close();
  let failure = null;
  try { linkConsent(ctx.db, ctx.actor, procId, consentId); } catch (err) { failure = err; }
  ctx.rerender();
  if (!failure) return;
  const card = document.querySelector(`[data-procedure="${procId}"]`) ?? document.getElementById('app');
  showError(card, failure).scrollIntoView({ block: 'nearest' });
}

function checklist(ctx, proc, status) {
  const { db, actor } = ctx;
  const complete = proc.status === 'timeout';
  const set = el('fieldset', { cls: 'checklist' }, el('legend', { text: 'Time-out' }));
  if (status.label === PENDING) set.append(el('p', { cls: 'notice', text: LOCKED }));
  else if (status.label === EXPIRED) set.append(el('p', { cls: 'notice', text: EXPIRED }));
  else if (complete) set.append(el('p', { cls: 'muted', text: `Completed ${fmtDateTime(proc.timeout.at)} by ${proc.timeout.by.name}` }));
  for (const item of TIMEOUT_CHECKLIST) {
    const tick = proc.timeout?.ticks[item.id];
    const box = el('input', { attrs: { type: 'checkbox', id: `timeout-${proc.id}-${item.id}` } });
    box.checked = !!tick;
    box.disabled = complete || !status.gateOpen;
    box.addEventListener('change', () => {
      if (!mayRedraw()) { box.checked = !box.checked; return; }
      runAction(ctx, set, () => {
        try { tickTimeout(db, actor, proc.id, item.id, box.checked); } catch (err) { box.checked = !box.checked; throw err; }
      });
      document.getElementById(box.id)?.focus(); // the screen was redrawn under the keyboard
    });
    set.append(el('label', { cls: 'check', attrs: tick ? { title: `${tick.by.name}, ${hhmm(tick.at)}` } : {} }, box, item.label));
  }
  if (status.label === EXPIRED) {
    set.append(button('Repeat time-out',
      () => { if (mayRedraw()) runAction(ctx, set, () => resetTimeout(db, actor, proc.id)); }, `Repeat time-out: ${titleOf(proc)}`));
  }
  return set;
}

function closedCard(ctx, patient, proc) {
  const { db } = ctx;
  const card = cardShell(ctx, proc, procedureStatus(db, proc, db.now()));
  if (proc.status === 'abandoned') {
    const { at, by, reason } = proc.abandoned;
    card.append(el('p', { text: `Abandoned ${fmtDateTime(at)} by ${by.name}: ${reason}` }));
    addSpecimens(ctx, patient, proc, card);
    return card;
  }
  const d = proc.done;
  const operator = findStaff(db, d.operatorId)?.name ?? '—';
  const complications = d.complications.map(c => (c === 'Other' ? `Other: ${d.complicationOther}` : c)).join(', ');
  card.append(el('p', { text: `${fmtDateTime(d.endAt)} · ${operator}${proc.site ? ` · ${proc.site}` : ''} · Complications: ${complications}` }));
  const facts = [
    ['Indication', `${proc.indication} (${proc.urgency})`],
    ['Start', fmtDateTime(d.startAt)],
    ['End', fmtDateTime(d.endAt)],
    ['Assistant', d.assistant ?? '—'],
    ['Attempts', d.attempts],
    ['Specimens', d.specimens ? d.specimenText ?? 'Sent' : 'None sent'],
    ['Technique', d.technique ?? '—'],
    d.deviceInPlace !== null && ['Device in place', d.deviceInPlace ? 'Yes' : 'No'],
    d.deviceNote && ['Note', 'Device already recorded'],
    ['Recorded', `${fmtDateTime(d.recordedAt)} by ${d.recordedBy.name}`],
  ].filter(Boolean);
  card.append(el('details', {}, el('summary', { text: 'Full record' }),
    ...facts.map(([label, value]) => el('p', { cls: 'note-text' }, el('strong', { text: `${label}: ` }), String(value)))));
  addSpecimens(ctx, patient, proc, card);
  return card;
}

function consentRow(ctx, patient, consent) {
  const { db, actor } = ctx;
  const state = consentState(db, consent, db.now());
  const title = titleOf(consent);
  const row = el('article', { cls: 'card consent-row', attrs: { 'data-consent': consent.id, 'aria-label': `Consent: ${title}` } },
    el('h3', {}, title, ' ', el('span', { cls: `chip ${state === 'valid' ? 'state-done' : 'review'}`, text: STATE_LABEL[state] })),
    el('p', { cls: 'muted', text: `${consent.type} · signed ${fmtDateTime(consent.signedAt)}` }));
  const slot = el('div', {});
  const link = (text, href) => el('a', { cls: 'btn small', text, attrs: { href, 'aria-label': `${text} consent: ${title}, signed ${fmtDateTime(consent.signedAt)}` } });
  const actions = el('div', { cls: 'toolbar' }, link('View', consentHref(consent)), link('Print', consentHref(consent, '/print')));
  if (!patient.dischargedAt && state === 'valid' && can(actor.role, 'consent')) {
    actions.append(button('Withdraw', () => slot.replaceChildren(reasonForm(ctx, {
      title: 'Withdraw consent', reasons: WITHDRAW_REASONS, confirm: `Withdraw the consent for ${title}?`,
      run: reason => withdrawConsent(db, actor, consent.id, reason), close: () => slot.replaceChildren(),
    }))));
  }
  row.append(actions, slot);
  return row;
}

// ---- forms ----

let formCount = 0;
// A form of labelled rows that saves through runAction. `save` reads the controls and calls the domain.
// `proceed` returning false leaves the form as it is: no save, no redraw.
// `heading` is the title's level, lower where the form sits under deeper headings.
export function actionForm(ctx, { title, submit, close, save, proceed = mayRedraw, heading = 'h3' }) {
  const uid = `procedure-${++formCount}`;
  let count = 0;
  const row = (label, control) => {
    control.id = `${uid}-${++count}`;
    return el('div', { cls: 'form-row' }, el('label', { text: label, attrs: { for: control.id } }), control);
  };
  const form = el('form', { cls: 'card form procedure-form', attrs: { 'aria-label': title, novalidate: '' } }, el(heading, { text: title }));
  const actions = el('div', { cls: 'toolbar' },
    el('button', { cls: 'btn', text: submit, attrs: { type: 'submit' } }),
    // A form that is always open has nothing to cancel.
    close && el('button', { cls: 'btn', text: 'Cancel', attrs: { type: 'button' }, on: { click: close } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (!proceed(form)) return;
    runAction(ctx, form, save);
    form.querySelector(':scope > p.alert')?.scrollIntoView({ block: 'nearest' });
  });
  return { form, row, actions };
}

const option = ([value, text]) => el('option', { text, attrs: { value } });
const selectOf = list => el('select', {}, ...list.map(option));
const plain = values => values.map(v => [v, v]);
const blankThen = values => [['', '—'], ...plain(values)];
const textInput = () => el('input', { attrs: { type: 'text', autocomplete: 'off' } });
const check = (text, box) => el('label', { cls: 'check' }, box, text);
const checkbox = () => el('input', { attrs: { type: 'checkbox' } });

// The device sites for a procedure, leaving out those on the other side.
function sitesFor(procedureId, side) {
  const { createsEvent, sides } = procedureInfo(procedureId);
  const other = sides && { Right: 'L ', Left: 'R ' }[side];
  return (DEVICES[createsEvent]?.sites ?? []).filter(s => !other || !s.startsWith(other));
}

function linkForm(ctx, proc, consents, close) {
  const consent = selectOf(consents.map(c => [c.id, `${c.type} · signed ${fmtDateTime(c.signedAt)}`]));
  const { form, row, actions } = actionForm(ctx, {
    title: 'Link consent', submit: 'Link', close,
    save: () => linkConsent(ctx.db, ctx.actor, proc.id, consent.value),
  });
  form.append(row('Consent', consent), actions);
  return form;
}

// A reason from a list, then a confirmation.
export function reasonForm(ctx, { title, reasons, confirm, run, close }) {
  const reason = selectOf(blankThen(reasons));
  const { form, row, actions } = actionForm(ctx, {
    title, submit: title, close,
    // With no reason, go on to the save so that its message shows.
    proceed: own => mayRedraw(own) && (!reason.value || window.confirm(confirm)),
    save: () => {
      if (!reason.value) throw new Error('Choose a reason');
      run(reason.value);
    },
  });
  form.append(row('Reason', reason), actions);
  return form;
}

const abandonForm = (ctx, proc, close) => reasonForm(ctx, {
  title: 'Abandon procedure', reasons: ABANDON_REASONS, confirm: `Abandon ${titleOf(proc)}?`,
  run: reason => abandonProcedure(ctx.db, ctx.actor, proc.id, reason), close,
});

function planForm(ctx, patient, close) {
  const procedure = selectOf(Object.values(PROCEDURES).map(p => [p.id, p.name]));
  const side = el('select');
  const site = el('select');
  const indication = textInput();
  const urgency = selectOf(plain(URGENCY));
  const { form, row, actions } = actionForm(ctx, {
    title: 'Plan procedure', submit: 'Save plan', close,
    save: () => planProcedure(ctx.db, ctx.actor, patient.id, {
      procedureId: procedure.value, side: side.value || null, site: site.value || null,
      indication: indication.value, urgency: urgency.value,
    }),
  });
  const sideRow = row('Side', side);
  const siteRow = row('Site', site);
  const fillSites = () => {
    const sites = sitesFor(procedure.value, side.value);
    siteRow.hidden = !sites.length;
    site.replaceChildren(...blankThen(sites).map(option));
  };
  const fill = () => {
    const { sides, createsEvent } = procedureInfo(procedure.value);
    // A line goes in on one side.
    side.replaceChildren(...blankThen(sides ? SIDES.filter(s => !(createsEvent && s === 'Bilateral')) : []).map(option));
    sideRow.hidden = !sides;
    fillSites();
  };
  procedure.addEventListener('change', fill);
  side.addEventListener('change', fillSites);
  fill();
  form.append(row('Procedure', procedure), sideRow, siteRow, row('Indication', indication), row('Urgency', urgency), actions);
  return form;
}

// The value of a datetime-local box for `date`: local time, to the minute.
const localMinute = date => `${fmtDate(date)}T${hhmm(date)}`;

function doneForm(ctx, proc, close) {
  const { db, actor } = ctx;
  const { createsEvent } = procedureInfo(proc.procedureId);
  const doctors = listStaff(db).filter(isDoctor);
  const operator = selectOf(doctors.map(s => [s.id, s.name]));
  operator.value = actor.id;
  const assistant = textInput();
  const start = el('input', { attrs: { type: 'datetime-local' } });
  const end = el('input', { attrs: { type: 'datetime-local' } });
  start.value = end.value = localMinute(db.now());
  const site = createsEvent ? selectOf(proc.site ? plain(sitesFor(proc.procedureId, proc.side)) : blankThen(sitesFor(proc.procedureId, proc.side))) : null;
  if (site) site.value = proc.site ?? '';
  const attempts = el('input', { attrs: { type: 'number', min: '1', step: '1', inputmode: 'numeric' } });
  attempts.value = '1';
  const complications = COMPLICATIONS.map(name => ({ name, box: checkbox() }));
  const other = textInput();
  const specimens = selectOf([['', '—'], ['yes', 'Yes'], ['no', 'No']]);
  const specimenText = textInput();
  // Logged specimens fill the record in, so they are shown, not asked for.
  const fromLog = specimenFields(db.state, { kind: 'procedure', id: proc.id });
  const technique = el('textarea', { attrs: { rows: '3' } });
  const inPlace = createsEvent ? selectOf([['yes', 'Yes'], ['no', 'No']]) : null;
  const chosen = () => complications.filter(c => c.box.checked).map(c => c.name);

  const { form, row, actions } = actionForm(ctx, {
    title: 'Record done', submit: 'Save record', close,
    save: () => recordDone(db, actor, proc.id, {
      operatorId: operator.value,
      assistant: assistant.value,
      startAt: inputValue(start),
      endAt: inputValue(end),
      site: site?.value || null,
      attempts: Number(inputValue(attempts)),
      complications: chosen(),
      complicationOther: other.value,
      specimens: fromLog ? null : specimens.value ? specimens.value === 'yes' : null,
      specimenText: specimenText.value,
      technique: technique.value,
      deviceInPlace: inPlace ? inPlace.value === 'yes' : null,
    }),
  });
  const otherRow = row('Other complication', other);
  const specimenRow = row('Specimen description', specimenText);
  const sync = () => {
    otherRow.hidden = !chosen().includes('Other');
    specimenRow.hidden = !!fromLog || specimens.value !== 'yes';
  };
  // A failed attempt usually leaves nothing in place; the answer can still be changed either way.
  let answered = false;
  inPlace?.addEventListener('change', () => { answered = true; });
  const failed = complications.find(c => c.name === 'Failed attempt').box;
  failed.addEventListener('change', () => {
    if (!inPlace) return;
    if (failed.checked) inPlace.value = 'no';
    else if (!answered) inPlace.value = 'yes';
  });
  form.addEventListener('change', sync);
  sync();

  const set = el('fieldset', { cls: 'checklist' }, el('legend', { text: 'Complications' }),
    ...complications.map(c => check(c.name, c.box)));
  form.append(
    row('Operator', operator), row('Assistant', assistant), row('Start', start), row('End', end),
    ...(site ? [row('Site', site)] : []), row('Attempts', attempts), set, otherRow,
    ...(fromLog ? [el('p', { cls: 'note-text', text: `Specimens (from the log): ${fromLog.specimenText}` })]
      : [row('Specimens sent', specimens), specimenRow]),
    row('Technique', technique),
    ...(inPlace ? [row('Device in place', inPlace)] : []), actions);
  return form;
}
