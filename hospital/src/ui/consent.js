// Consent: the signing forms, the signed record and its printable page.
import { el, showError, fmtDateTime } from './dom.js';
import { signaturePad, signatureSvg } from './signature.js';
import { PROCEDURES, procedureInfo, CONSENT_TYPES, EMERGENCY_REASONS, SIDES } from '../data/procedures.js';
import { signConsent, consentState } from '../domain/consent.js';
import { recordEmergencyConsent } from '../domain/procedures.js';
import { listStaff } from '../domain/staff.js';
import { isDoctor } from '../roles.js';

const [PATIENT, , SUBSTITUTE, EMERGENCY] = CONSENT_TYPES;
const LISTS = [['risks', 'Risks'], ['benefits', 'Benefits'], ['alternatives', 'Alternatives']];
export const STATE_LABEL = { valid: 'Valid', withdrawn: 'Withdrawn', used: 'Used', discharged: 'No longer valid (discharged)', expired: 'Expired' };

// A labelled control. The ids are unique per form, so two forms can be open at once.
let formCount = 0;
function fields(prefix) {
  const uid = `${prefix}-${++formCount}`;
  return (label, name, control) => {
    control.id = `${uid}-${name}`;
    return el('div', { cls: 'form-row' }, el('label', { text: label, attrs: { for: control.id } }), control);
  };
}
const options = (select, list) => select.replaceChildren(...list.map(([value, text]) => el('option', { text, attrs: { value } })));
const selectOf = list => { const s = el('select'); options(s, list); return s; };
const textInput = () => el('input', { attrs: { type: 'text', autocomplete: 'off' } });
const check = (text, box) => el('label', { cls: 'check' }, box, text);
const checkbox = () => el('input', { attrs: { type: 'checkbox' } });

function pad(key, label) {
  const p = signaturePad({ label });
  p.el.setAttribute('data-pad', key);
  p.label = () => p.el.getAttribute('aria-label');
  const notice = el('p', { cls: 'notice', attrs: { role: 'status' } });
  notice.hidden = true;
  p.el.append(notice);
  // Signing again, or pressing Clear, answers the notice.
  p.el.addEventListener('pointerdown', e => { if (e.target.closest('canvas')) notice.hidden = true; });
  p.el.addEventListener('click', e => { if (e.target.closest('button')) notice.hidden = true; });
  p.notice = notice;
  return p;
}

// Clears the pads because what was signed, or who signs, changed; says so next to each one that had ink.
function clearSigned(pads) {
  for (const p of pads) {
    const had = p.value() || p.tooLong();
    p.clear();
    if (!had) continue;
    p.notice.textContent = `The details changed, so this signature was cleared: ${p.label()}.`;
    p.notice.hidden = false;
  }
}

// The signature, or a message saying which pad is missing it.
function signed(p) {
  if (p.tooLong()) throw new Error(`Signature too long — clear and sign again (${p.label()})`);
  const value = p.value();
  if (!value) throw new Error(`Signature needed: ${p.label()}`);
  return value;
}

function failed(form, err) {
  showError(form, err).scrollIntoView({ block: 'nearest' });
}

function formShell(title, submitText, onCancel) {
  const form = el('form', { cls: 'card form procedure-form', attrs: { 'aria-label': title, novalidate: '' } }, el('h2', { text: title }));
  const actions = el('div', { cls: 'toolbar' },
    el('button', { cls: 'btn', text: submitText, attrs: { type: 'submit' } }),
    el('button', { cls: 'btn', text: 'Cancel', attrs: { type: 'button' }, on: { click: () => (onCancel ? onCancel() : form.remove()) } }));
  return { form, actions };
}

// `fixed` holds the procedure and side to those given: the form opened from a procedure record.
export function consentForm(ctx, patient, { procedureId, side, fixed = false, onSaved, onCancel } = {}) {
  const { db, actor } = ctx;
  const row = fields('consent');
  const { form, actions } = formShell('Take consent', 'Save consent', onCancel);

  const consentable = Object.values(PROCEDURES).filter(p => p.consent !== 'none');
  const procedure = selectOf(consentable.map(p => [p.id, p.name]));
  if (consentable.some(p => p.id === procedureId)) procedure.value = procedureId;
  const sideSelect = el('select');
  const sideRow = row('Side', 'side', sideSelect);
  const lists = Object.fromEntries(LISTS.map(([key]) => [key, el('textarea', { attrs: { rows: '3' } })]));
  // Emergency consent has its own form, reached from the emergency procedure.
  const type = selectOf(CONSENT_TYPES.filter(t => t !== EMERGENCY).map(t => [t, t]));
  const dmName = textInput();
  const dmRelationship = textInput();
  const dmRows = el('div', { cls: 'form-row' }, row('Decision-maker name', 'dm-name', dmName), row('Relationship to patient', 'dm-rel', dmRelationship));
  const capacity = selectOf([['', '—'], ['yes', 'Yes'], ['no', 'No']]);
  const interpreted = checkbox();
  const interpreterName = textInput();
  const language = textInput();
  const unable = checkbox();
  const unableRow = check('Patient unable to sign (has capacity)', unable);

  const consenterName = textInput();
  const consenterPad = pad('consenter', 'Consenter’s signature');
  const consenterRows = el('div', { cls: 'form-row' }, row('Consenter name', 'consenter', consenterName), consenterPad.el);
  const witnessTitle = el('h3');
  const witnessStaff = selectOf([['', '— not a staff member —'], ...listStaff(db).filter(s => s.id !== actor.id).map(s => [s.id, s.name])]);
  const witnessName = textInput();
  const witnessNameRow = row('Witness name', 'witness-name', witnessName);
  const witnessPad = pad('witness', 'Witness’s signature');
  const interpreterPad = pad('interpreter', 'Interpreter’s signature');
  const interpreterRows = el('div', { cls: 'form-row' },
    row('Interpreter name', 'interpreter-name', interpreterName), row('Language', 'language', language));
  const doctorPad = pad('doctor', `Doctor’s signature — ${actor.name}`);
  const info = () => procedureInfo(procedure.value);
  const written = () => info().consent === 'written';
  // The tick counts only where it is offered; one left over from another procedure is ignored.
  const unableToSign = () => written() && type.value === PATIENT && unable.checked;
  const needsConsenter = () => written() && !unableToSign();

  function sync() {
    dmRows.hidden = type.value !== SUBSTITUTE;
    interpreterRows.hidden = interpreterPad.el.hidden = !interpreted.checked;
    unableRow.hidden = !(written() && type.value === PATIENT);
    consenterRows.hidden = !needsConsenter();
    witnessNameRow.hidden = !!witnessStaff.value;
    const required = written() || unableToSign();
    witnessTitle.textContent = `Witness (${required ? 'required' : 'optional'})`;
  }

  // A signature is given for what was on the screen: a change to that needs signing again.
  const allPads = [consenterPad, witnessPad, interpreterPad, doctorPad];

  function fillProcedure() {
    const p = info();
    // A line goes in on one side.
    const sides = p.sides ? SIDES.filter(s => !(p.createsEvent && s === 'Bilateral')) : [];
    options(sideSelect, [['', '—'], ...sides.map(s => [s, s])]);
    sideRow.hidden = !p.sides;
    for (const [key] of LISTS) lists[key].value = p[key].join('\n');
  }

  function typeChanged() {
    consenterName.value = type.value === PATIENT ? patient.name : '';
    if (type.value !== PATIENT) unable.checked = false;
    clearSigned([consenterPad]);
  }

  procedure.addEventListener('change', () => { fillProcedure(); clearSigned(allPads); sync(); });
  sideSelect.addEventListener('change', () => clearSigned(allPads));
  for (const box of Object.values(lists)) box.addEventListener('input', () => clearSigned(allPads));
  type.addEventListener('change', () => { typeChanged(); sync(); });
  capacity.addEventListener('change', () => clearSigned(allPads));
  language.addEventListener('input', () => clearSigned(allPads));
  // A drawing belongs to whoever was named when it was made.
  for (const [control, signer] of [[consenterName, consenterPad], [dmName, consenterPad], [dmRelationship, consenterPad],
    [witnessName, witnessPad], [interpreterName, interpreterPad]]) {
    control.addEventListener('input', () => clearSigned([signer]));
  }
  witnessStaff.addEventListener('change', () => clearSigned([witnessPad]));
  for (const control of [interpreted, unable, witnessStaff]) control.addEventListener('change', sync);

  form.append(
    row('Procedure', 'procedure', procedure), sideRow,
    ...LISTS.map(([key, label]) => row(`${label} (one per line)`, key, lists[key])),
    row('Consent type', 'type', type), dmRows,
    row('Patient has capacity to consent', 'capacity', capacity),
    check('Interpreter used', interpreted), interpreterRows,
    unableRow, consenterRows,
    witnessTitle, row('Witness is a staff member', 'witness-staff', witnessStaff), witnessNameRow, witnessPad.el,
    interpreterPad.el, doctorPad.el, actions);

  fillProcedure();
  if (side && info().sides) sideSelect.value = side;
  if (fixed) procedure.disabled = sideSelect.disabled = true;
  consenterName.value = patient.name;
  sync();

  function input() {
    let witness = null;
    const staffId = witnessStaff.value || null;
    const name = staffId ? '' : witnessName.value.trim();
    const touched = witnessPad.value() || witnessPad.tooLong();
    if (name || staffId || touched) witness = { name, staffId, signature: signed(witnessPad) };
    return {
      procedureId: procedure.value,
      side: sideSelect.value || null,
      ...Object.fromEntries(LISTS.map(([key]) => [key, lists[key].value.split('\n')])),
      type: type.value,
      capacity: capacity.value ? capacity.value === 'yes' : null,
      decisionMaker: type.value === SUBSTITUTE ? { name: dmName.value, relationship: dmRelationship.value } : null,
      interpreter: interpreted.checked
        ? { name: interpreterName.value, language: language.value, signature: signed(interpreterPad) } : null,
      unableToSign: unableToSign(),
      consenter: needsConsenter() ? { name: consenterName.value, signature: signed(consenterPad) } : null,
      witness,
      doctorSignature: signed(doctorPad),
    };
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    let consent;
    try { consent = signConsent(db, actor, patient.id, input()); } catch (err) { failed(form, err); return; }
    onSaved?.(consent);
  });
  return form;
}

export function emergencyConsentForm(ctx, proc, { onSaved, onCancel } = {}) {
  const { db, actor } = ctx;
  const row = fields('emergency');
  const { form, actions } = formShell('Emergency consent', 'Save emergency consent', onCancel);
  const reason = selectOf([['', '—'], ...EMERGENCY_REASONS.map(r => [r, r])]);
  const other = textInput();
  const otherRow = row('Describe the reason', 'other', other);
  const doctors = listStaff(db).filter(s => isDoctor(s) && s.id !== actor.id);
  const second = selectOf([['', '—'], ...doctors.map(s => [s.id, s.name])]);
  const doctorPad = pad('doctor', `Doctor’s signature — ${actor.name}`);
  const secondPad = pad('second', 'Second doctor’s signature');

  const sync = () => { otherRow.hidden = reason.value !== 'Other'; };
  // Both doctors sign for the reason on the screen.
  reason.addEventListener('change', () => { clearSigned([doctorPad, secondPad]); sync(); });
  other.addEventListener('input', () => clearSigned([doctorPad, secondPad]));
  second.addEventListener('change', () => {
    // The drawing belongs to whoever was named when it was made.
    clearSigned([secondPad]);
    const name = doctors.find(s => s.id === second.value)?.name;
    secondPad.setLabel(name ? `Second doctor’s signature — ${name}` : 'Second doctor’s signature');
  });
  sync();

  form.append(
    el('p', { text: `${procedureInfo(proc.procedureId).name}${proc.side ? ` — ${proc.side}` : ''}` }),
    row('Reason', 'reason', reason), otherRow, doctorPad.el,
    row('Second doctor', 'second', second), secondPad.el, actions);

  form.addEventListener('submit', e => {
    e.preventDefault();
    let updated;
    try {
      updated = recordEmergencyConsent(db, actor, proc.id, {
        reason: reason.value, other: other.value,
        doctorSignature: signed(doctorPad),
        secondDoctorId: second.value,
        secondDoctorSignature: signed(secondPad),
      });
    } catch (err) { failed(form, err); return; }
    onSaved?.(updated);
  });
  return form;
}

// Who signed, in the order shown.
function signatories(c) {
  return [
    c.consenter && [c.type === PATIENT ? 'Patient' : c.type, c.consenter],
    c.witness && ['Witness', c.witness],
    c.interpreter && [`Interpreter (${c.interpreter.language})`, c.interpreter],
    ['Doctor', c.doctor],
    c.secondDoctor && ['Second doctor', c.secondDoctor],
  ].filter(Boolean);
}

const fact = (label, text) => el('p', {}, el('strong', { text: `${label}: ` }), text);

// The signed record: everything except who the patient is.
function consentRecord(ctx, c) {
  const { db } = ctx;
  const facts = [
    fact('Procedure', procedureInfo(c.procedureId).name),
    c.side && fact('Side', c.side),
    fact('Consent type', c.type),
    c.capacity !== null && fact('Patient has capacity', c.capacity ? 'Yes' : 'No'),
    c.decisionMaker && fact('Decision-maker', `${c.decisionMaker.name} (${c.decisionMaker.relationship})`),
    c.interpreter && fact('Interpreter', `${c.interpreter.name}, ${c.interpreter.language}`),
    c.unableToSign && el('p', {}, el('strong', { text: 'Unable to sign: verbal consent witnessed' })),
    c.emergencyReason && fact('Emergency reason', c.emergencyOther ? `${c.emergencyReason}: ${c.emergencyOther}` : c.emergencyReason),
    fact('Signed', fmtDateTime(c.signedAt)),
    fact('Status', STATE_LABEL[consentState(db, c, db.now())]),
    c.withdrawn && fact('Withdrawn', `${fmtDateTime(c.withdrawn.at)} by ${c.withdrawn.by.name} (${c.withdrawn.reason})`),
    c.usedAt && fact('Used', fmtDateTime(c.usedAt)),
  ];
  const lists = LISTS.flatMap(([key, label]) => [el('h3', { text: label }),
    c[key].length ? el('ul', {}, ...c[key].map(text => el('li', { text }))) : el('p', { cls: 'muted', text: 'None recorded' })]);
  const signatures = signatories(c).map(([role, person]) => el('div', { cls: 'consent-signature' },
    el('p', {}, el('strong', { text: `${role}: ` }), person.name), signatureSvg(person.signature)));
  return el('div', {}, ...facts.filter(Boolean), ...lists, el('h3', { text: 'Signatures' }), ...signatures);
}

export function consentView(ctx, consent) {
  return el('article', { cls: 'card consent-view', attrs: { 'data-testid': 'consent' } },
    consentRecord(ctx, consent),
    el('p', {}, el('a', { cls: 'btn small', text: 'Print', attrs: { href: `#/consent/${encodeURIComponent(consent.id)}/print` } })));
}

const findConsent = (db, id) => db.state.consents.find(c => c.id === id);

function notFound(root) {
  root.append(el('h1', { text: 'Consent not found' }), el('a', { text: 'Back to start', attrs: { href: '#/' } }));
}

// Route #/consent/:id
export function consentPageView(ctx, root, { id }) {
  const consent = findConsent(ctx.db, id);
  if (!consent) { notFound(root); return; }
  const patient = ctx.db.state.patients.find(p => p.id === consent.patientId);
  root.append(el('h1', { text: `Consent — ${patient.name}` }),
    el('p', {}, el('a', { text: 'Back to chart', attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/procedures` } })),
    consentView(ctx, consent));
}

// Route #/consent/:id/print
export function consentPrintView(ctx, root, consentId) {
  const consent = findConsent(ctx.db, consentId);
  if (!consent) { notFound(root); return; }
  const patient = ctx.db.state.patients.find(p => p.id === consent.patientId);
  root.append(el('article', { cls: 'consent-print consent-view' },
    el('div', { cls: 'toolbar screen-only' },
      el('button', { cls: 'btn small', text: 'Print', attrs: { type: 'button' }, on: { click: () => window.print() } }),
      el('a', { text: 'Back to consent', attrs: { href: `#/consent/${encodeURIComponent(consent.id)}` } })),
    el('h1', { text: `Consent form — ${procedureInfo(consent.procedureId).name}` }),
    el('div', { cls: 'card' },
      fact('Patient', patient.name), fact('MRN', patient.mrn),
      fact('Date of birth', patient.dob || 'Not recorded'), fact('Sex', patient.sex)),
    el('div', { cls: 'card' }, consentRecord(ctx, consent))));
}
