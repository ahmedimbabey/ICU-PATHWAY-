import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, root, byTag, buttons, press, formNamed } from './fake-dom.js';
import { anaesthesiaBlock, anaestheticPrintView } from '../src/ui/anaesthesia.js';
import { theatresView } from '../src/ui/theatre.js';
import {
  anaestheticFor, saveAssessment, recordInduction, addEntry, endAnaesthetic, addAnaestheticAddendum,
} from '../src/domain/anaesthesia.js';
import { bookCase, cancelCase, linkCaseConsent, setFastingTimes, answerPreop, tickWho } from '../src/domain/theatre.js';
import { signConsent } from '../src/domain/consent.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST } from '../src/data/theatre.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE } from './helpers.js';

installDom();

const START = new Date(2026, 11, 20, 8, 0);
const at = (h, m) => new Date(2026, 11, 20, h, m).toISOString();
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };

function setup(extra = {}, allergies = []) {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Hernia', attending: DOC.name, unit: 'icu', bed: '1', allergies,
  }).id;
  const c = bookCase(db, SURGEON, pid, {
    operationId: 'hernia', side: 'Right', urgency: 'Elective', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Painful hernia', surgeonId: 'sur-1', anaesthetistId: 'ana-1', ...extra,
  });
  return { db, setNow, pid, id: c.id, type: c.anaesthesiaType };
}

const phase = (s, name) => WHO_CHECKLIST[name].forEach(i => tickWho(s.db, THEATRE_NURSE, s.id, name, i.id));

function signedIn(extra, allergies) {
  const s = setup(extra, allergies);
  const form = more => ({
    risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true, consenter: { name: 'Test Person', signature: SIG },
    witness: { name: 'Wit Ness', signature: SIG }, doctorSignature: SIG, ...more,
  });
  linkCaseConsent(s.db, SURGEON, s.id, 'surgical',
    signConsent(s.db, SURGEON, s.pid, form({ kind: 'surgical', procedureId: 'hernia', side: 'Right', additional: [] })).id);
  linkCaseConsent(s.db, ANAES, s.id, 'anaesthesia',
    signConsent(s.db, ANAES, s.pid, form({ kind: 'anaesthesia', anaesthesiaType: s.type })).id);
  setFastingTimes(s.db, NURSE, s.id, { lastFood: at(0, 0), lastFluid: at(5, 0) });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, s.id, item.id, 'Yes');
  phase(s, 'signIn');
  s.setNow(new Date(2026, 11, 20, 9, 0));
  return s;
}

const kase = s => s.db.state.cases.find(c => c.id === s.id);
const patient = s => s.db.state.patients.find(p => p.id === s.pid);
function block(s, actor = ANAES, open = true) {
  const ctx = { db: s.db, actor, rerender: () => {} };
  return anaesthesiaBlock(ctx, patient(s), kase(s), open);
}
const text = node => node.textContent;
const forms = node => byTag(node, 'form').map(f => f.attributes['aria-label']);
const alertOf = form => form.querySelector().textContent;
const submit = form => form.emit('submit');
const control = (form, label) => {
  const found = byTag(form, 'label').find(l => l.textContent === label);
  if (!found) throw new Error(`No label ${label}: ${byTag(form, 'label').map(l => l.textContent).join(', ')}`);
  return found.attributes.for ? form.find(n => n.id === found.attributes.for)[0] : byTag(found, 'input')[0];
};
const set = (form, label, value) => { control(form, label).value = value; };
const tick = (form, label) => { control(form, label).checked = true; };
const induce = (s, extra = {}) => recordInduction(s.db, ANAES, s.id,
  { at: at(8, 30), airway: { device: 'Endotracheal tube', size: 7.5, grade: 1, attempts: 1 }, regional: null, ...extra });
const end = s => endAnaesthetic(s.db, ANAES, s.id, {
  at: at(9, 0), airway: 'Extubated awake', state: 'Awake', handedTo: 'thn-1', instructions: ['Oxygen'],
  instructionsNote: '', handoverNote: 'Comfortable',
});
// The rows of the entries list, and those shown.
const rows = node => node.find(n => n.tagName === 'li' && n.parent?.className === 'entry-list');
const shownRows = node => rows(node).filter(n => !n.hidden);
const HINT = 'Leave as is to record the time you save';
const OTHER_ANAES = { id: 'ana-2', name: 'Dr. Other', role: 'anaesthetist' };
const clean = node => {
  for (const n of [node, ...node.find(() => true)]) {
    const shown = [n.own, ...Object.values(n.attributes), n.typed ?? '', ...n.children.filter(c => typeof c === 'string')];
    for (const value of shown) assert.doesNotMatch(value, /undefined|null|NaN/);
  }
};

test('a nurse reads the block without forms; an anaesthetist gets the assessment form', () => {
  const s = setup();
  const read = block(s, NURSE);
  assert.equal(byTag(read, 'h4')[0].textContent, 'Anaesthesia');
  assert.deepEqual(forms(read), []);
  assert.deepEqual(buttons(read), []);
  assert.match(text(read), /No known allergies/);
  assert.match(text(read), /Fasting: Not recorded/);
  assert.match(text(read), /Anaesthetic assessment not complete/);
  assert.deepEqual(forms(block(s)), ['Anaesthetic assessment']);
  assert.deepEqual(forms(block(s, ANAES, false)), []);
});

test('a Local case with no record says so, with nothing to fill in', () => {
  const s = setup({ anaesthesiaType: 'Local', anaesthetistId: null });
  const node = block(s);
  assert.match(text(node), /No anaesthetic record for local anaesthesia/);
  assert.deepEqual(forms(node), []);
  assert.doesNotMatch(text(node), /not complete/);
});

test('completing the assessment through the form shows Complete, with BMI and fasting', () => {
  const s = signedIn();
  const form = formNamed(block(s), 'Anaesthetic assessment');
  set(form, 'ASA grade', '2');
  set(form, 'Mallampati', '1');
  set(form, 'Mouth opening', '3 fingers or more');
  set(form, 'Neck movement', 'Full');
  set(form, 'Dentition', 'Normal');
  set(form, 'Weight (kg)', '72.5');
  set(form, 'Height (cm)', '170');
  tick(form, 'Diabetes');
  tick(form, 'Endotracheal tube');
  tick(form, 'Sore throat');
  press(form, 'Complete');
  const saved = anaestheticFor(s.db, s.id).assessment;
  assert.equal(saved.status, 'complete');
  assert.equal(saved.emergency, false);
  assert.deepEqual([saved.conditions, saved.airwayPlan, saved.risksDiscussed], [['Diabetes'], ['Endotracheal tube'], ['Sore throat']]);
  const node = block(s, NURSE);
  const chip = node.find(n => /chip/.test(n.className)).map(text);
  assert.ok(chip.includes('Complete'));
  assert.match(text(node), /BMI: 25\.1/);
  assert.match(text(node), /Last food 2026-12-20 00:00 · last clear fluid 2026-12-20 05:00/);
  assert.doesNotMatch(text(node), /not complete/);
});

test('Save keeps it in progress; an incomplete Complete shows the refusal', () => {
  const s = setup({ urgency: 'Emergency' });
  let form = formNamed(block(s), 'Anaesthetic assessment');
  press(form, 'Complete');
  assert.equal(alertOf(form),
    'Complete needs ASA, Mallampati, mouth opening, neck movement, dentition, weight and airway plan');
  assert.equal(anaestheticFor(s.db, s.id), null);
  form = formNamed(block(s), 'Anaesthetic assessment');
  submit(form);
  assert.equal(anaestheticFor(s.db, s.id).assessment.emergency, true);
  assert.match(text(block(s)), /In progress/);
});

test('induction: the form follows the device and type, and the side follows the case', () => {
  assert.deepEqual(forms(block(setup())), ['Anaesthetic assessment']);
  const s = signedIn({ anaesthesiaType: 'Spinal' });
  const form = formNamed(block(s), 'Induction');
  assert.equal(control(form, 'Side').value, 'Right');
  const shown = label => {
    let n = control(form, label);
    while (n && !n.hidden) n = n.parent;
    return !n;
  };
  assert.deepEqual(['Size', 'Laryngoscopy grade', 'Attempts'].map(shown), [false, false, false]);
  set(form, 'Airway device', 'Endotracheal tube');
  control(form, 'Airway device').emit('change');
  assert.deepEqual(['Size', 'Laryngoscopy grade', 'Attempts'].map(shown), [true, true, true]);
  tick(form, 'Airway already in place');
  control(form, 'Airway already in place').emit('change');
  assert.deepEqual(['Size', 'Laryngoscopy grade', 'Attempts'].map(shown), [true, false, false]);
  set(form, 'Size', '7.5');
  set(form, 'Site', 'L3–4');
  set(form, 'Needle gauge', '25');
  set(form, 'Needle type', 'Pencil-point');
  submit(form);
  const { airway, regional } = anaestheticFor(s.db, s.id).induction;
  assert.equal(airway.inPlace, true);
  assert.equal(regional.side, 'Right');
  assert.match(text(block(s)), /Airway already in place/);
  assert.equal(formNamed(block(s), 'Induction'), undefined);
  for (const [side, want] of [['Bilateral', 'Both'], [null, 'Not applicable']]) {
    const other = signedIn({ anaesthesiaType: 'Spinal' });
    kase(other).side = side;
    assert.equal(control(formNamed(block(other), 'Induction'), 'Side').value, want);
  }
});

test('a vitals entry adds a row and charts; striking it marks it and takes it off the graph', () => {
  const s = signedIn();
  induce(s);
  let node = block(s);
  assert.equal(byTag(node, 'svg').length, 0);
  const form = formNamed(node, 'Add chart entry');
  assert.equal(control(form, 'Time').value, '2026-12-20T09:00');
  set(form, 'Heart rate', '72');
  set(form, 'Systolic', '120');
  set(form, 'Diastolic', '80');
  submit(form);
  node = block(s);
  assert.equal(rows(node).length, 1);
  assert.match(text(rows(node)[0]), /^09:00 · Vitals · HR 72 · BP 120\/80 · Dr\. Linus Carrow/);
  assert.deepEqual(byTag(node, 'svg').map(n => n.attributes['aria-label']),
    ['Heart rate', 'Systolic blood pressure', 'Diastolic blood pressure', 'SpO₂', 'End-tidal CO₂']);
  // A graph with under two points draws no title of its own, so it is captioned.
  const captions = () => byTag(block(s), 'p').filter(n => n.className === 'muted').map(text);
  assert.ok(captions().includes('SpO₂') && captions().includes('Heart rate'));
  press(node, 'Strike out vitals 2026-12-20 09:00 HR 72 · BP 120/80');
  node = block(s);
  assert.match(text(rows(node)[0]), /Entered in error/);
  assert.equal(rows(node)[0].className, 'line-through');
  assert.equal(byTag(node, 'svg').length, 0);
});

test('drug entries: defaults, the allergy refusal and the warning on the row', () => {
  const s = signedIn({}, ['Cefazolin']);
  let form = formNamed(block(s), 'Add chart entry');
  set(form, 'Kind', 'drug');
  control(form, 'Kind').emit('change');
  set(form, 'Drug', 'Cefazolin');
  control(form, 'Drug').emit('change');
  assert.deepEqual([control(form, 'Unit').value, control(form, 'Route').value], ['g', 'IV']);
  set(form, 'Dose', '2');
  submit(form);
  assert.equal(alertOf(form), 'Allergy: Cefazolin — tick "Given despite allergy" to record it');
  tick(form, 'Given despite allergy');
  submit(form);
  assert.match(text(block(s)), /Cefazolin 2 g IV/);
  assert.match(text(block(s)), /Allergy: Cefazolin — given despite allergy/);
});

test('totals follow fluid and losses entries', () => {
  const s = signedIn();
  addEntry(s.db, ANAES, s.id, 'fluid', { fluid: 'Hartmann\'s', volume: 500 });
  addEntry(s.db, ANAES, s.id, 'losses', { bloodLoss: 100, urine: 50 });
  assert.match(text(block(s)), /Crystalloid 500 mL · Colloid 0 mL · Blood products 0 mL · Blood loss 100 mL · Urine 50 mL/);
});

test('end and addendum through the forms; then only the addendum form remains', () => {
  const s = signedIn();
  assert.equal(formNamed(block(s), 'End of anaesthetic'), undefined);
  induce(s);
  let node = block(s);
  assert.equal(formNamed(node, 'End of anaesthetic'), undefined);
  press(node, 'End anaesthetic');
  const form = formNamed(node, 'End of anaesthetic');
  assert.deepEqual(byTag(control(form, 'Handed over to'), 'option').map(o => o.textContent), ['—', THEATRE_NURSE.name]);
  set(form, 'Airway at the end', 'Extubated awake');
  set(form, 'Patient state', 'Awake');
  set(form, 'Handed over to', 'thn-1');
  tick(form, 'Oxygen');
  submit(form);
  node = block(s);
  assert.match(text(node), new RegExp(`Handed over to: ${THEATRE_NURSE.name}`));
  assert.deepEqual(forms(node), []);
  assert.deepEqual(buttons(node), ['Add addendum']);
  press(node, 'Add addendum');
  assert.deepEqual(forms(node), ['Add anaesthetic addendum']);
  const addendum = formNamed(node, 'Add anaesthetic addendum');
  byTag(addendum, 'textarea')[0].value = 'Sore throat in recovery';
  submit(addendum);
  node = block(s);
  assert.match(text(node), /Sore throat in recovery/);
  const link = byTag(node, 'a').find(a => a.textContent === 'Print anaesthetic record');
  assert.equal(link.attributes.href, `#/anaesthetic/${s.id}`);
});

test('record open: on the case block and the theatre list after sign out, gone after the end', () => {
  const s = signedIn();
  induce(s);
  phase(s, 'timeOut');
  phase(s, 'signOut');
  const list = () => {
    const page = root();
    theatresView({ db: s.db, actor: NURSE, rerender: () => {} }, page, { date: '2026-12-20' });
    return text(page);
  };
  assert.match(text(block(s)), /Anaesthetic record open/);
  assert.match(text(block(s)), /No vitals for over 5 minutes/);
  assert.match(list(), /Anaesthetic record open/);
  end(s);
  assert.doesNotMatch(text(block(s)), /Anaesthetic record open|No vitals/);
  assert.doesNotMatch(list(), /Anaesthetic record open/);
});

test('no undefined, null or NaN anywhere, for a fresh and a full record', () => {
  clean(block(setup()));
  clean(block(setup(), NURSE));
  const s = signedIn();
  clean(block(s));
  saveAssessment(s.db, ANAES, s.id, {});
  clean(block(s));
  induce(s);
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 70 });
  addEntry(s.db, ANAES, s.id, 'drug', { drug: 'Propofol', dose: 150 });
  addEntry(s.db, ANAES, s.id, 'fluid', { fluid: 'Gelatin', volume: 250 });
  addEntry(s.db, ANAES, s.id, 'losses', { urine: 50 });
  addEntry(s.db, ANAES, s.id, 'vent', { mode: 'Spontaneous' });
  addEntry(s.db, ANAES, s.id, 'event', { event: 'Position change' });
  clean(block(s));
  end(s);
  addAnaestheticAddendum(s.db, ANAES, s.id, 'Note');
  clean(block(s));
  clean(block(s, NURSE, false));
});

// The card is drawn at 09:00 and each form saved 20 minutes later.
function lateForms() {
  const s = signedIn();
  const node = block(s);
  const induction = formNamed(node, 'Induction');
  set(induction, 'Airway device', 'Face mask');
  const vitals = formNamed(node, 'Add chart entry');
  set(vitals, 'Heart rate', '72');
  s.setNow(new Date(2026, 11, 20, 9, 20));
  return { s, induction, vitals };
}

test('an untouched time box records the time of saving, not of drawing', () => {
  const { s, induction, vitals } = lateForms();
  submit(vitals);
  submit(induction);
  const record = anaestheticFor(s.db, s.id);
  assert.equal(record.entries[0].at, at(9, 20));
  assert.equal(record.induction.at, at(9, 20));
  const node = block(s);
  press(node, 'End anaesthetic');
  const form = formNamed(node, 'End of anaesthetic');
  set(form, 'Airway at the end', 'Extubated awake');
  set(form, 'Patient state', 'Awake');
  set(form, 'Handed over to', 'thn-1');
  s.setNow(new Date(2026, 11, 20, 9, 40));
  submit(form);
  assert.equal(anaestheticFor(s.db, s.id).end.at, at(9, 40));
});

test('an edited time box keeps the time typed into it', () => {
  const { s, induction, vitals } = lateForms();
  for (const [form, time] of [[vitals, '2026-12-20T08:45'], [induction, '2026-12-20T08:30']]) {
    set(form, 'Time', time);
    control(form, 'Time').emit('input');
    submit(form);
  }
  const record = anaestheticFor(s.db, s.id);
  assert.equal(record.entries[0].at, at(8, 45));
  assert.equal(record.induction.at, at(8, 30));
});

function printed(s, caseId = s.id, actor = NURSE) {
  const page = root();
  anaestheticPrintView({ db: s.db, actor, rerender: () => {} }, page, caseId);
  return page;
}

test('print page: every section, readable by nurse and finance, with only Print and the way back', () => {
  const s = signedIn();
  saveAssessment(s.db, ANAES, s.id, {});
  induce(s);
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 70, at: at(8, 35) });
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 74, at: at(8, 40) });
  addEntry(s.db, ANAES, s.id, 'drug', { drug: 'Propofol', dose: 150 });
  end(s);
  addAnaestheticAddendum(s.db, ANAES, s.id, 'Sore throat in recovery');
  const finance = STAFF.find(x => x.role === 'finance');
  for (const actor of [NURSE, finance, ANAES]) {
    const page = printed(s, s.id, actor);
    assert.equal(byTag(page, 'h1')[0].textContent, 'Anaesthetic record');
    for (const part of [
      /Patient: Test Person/, new RegExp(`MRN: ${patient(s).mrn}`), /Operation: Inguinal hernia repair — Right/, /Theatre: /,
      /Date: 2026-12-20/, /Booked anaesthetist: Dr\. Linus Carrow/, /Pre-op assessment/, /Induction and airway/,
      /Intra-operative chart/, /HR 70/, /Propofol 150 mg IV/, /Crystalloid 0 mL/, /End of anaesthetic/,
      /Handover note: Comfortable/, /Sore throat in recovery/,
    ]) assert.match(text(page), part);
    assert.ok(byTag(page, 'svg').length);
    assert.deepEqual(byTag(page, 'form'), []);
    assert.deepEqual(buttons(page), ['Print']);
    const back = byTag(page, 'a').find(a => a.textContent === 'Back to chart');
    assert.equal(back.attributes.href, `#/patient/${s.pid}/surgery`);
    clean(page);
  }
  let calls = 0;
  window.print = () => { calls++; };
  press(printed(s), 'Print');
  assert.equal(calls, 1);
});

test('print page: an unknown case, or a case with no record, is not found', () => {
  const s = setup();
  for (const id of ['nope', s.id]) {
    const page = printed(s, id);
    assert.equal(byTag(page, 'h1')[0].textContent, 'Record not found');
    assert.deepEqual(buttons(page), []);
  }
});

test('an assessment once saved is behind Edit assessment, with Cancel', () => {
  const s = signedIn();
  saveAssessment(s.db, ANAES, s.id, { asa: 2 });
  const node = block(s);
  assert.equal(formNamed(node, 'Anaesthetic assessment'), undefined);
  press(node, 'Edit assessment');
  const form = formNamed(node, 'Anaesthetic assessment');
  assert.equal(control(form, 'ASA grade').value, '2');
  form.emit('input');
  assert.equal(form.dataset.dirty, '');
  press(form, 'Cancel');
  assert.equal(formNamed(node, 'Anaesthetic assessment'), undefined);
  assert.equal(form.dataset.dirty, undefined);
  assert.equal(anaestheticFor(s.db, s.id).assessment.asa, 2);
});

test('Enter in a Complete assessment keeps it Complete; Save makes it In progress', () => {
  const s = signedIn();
  saveAssessment(s.db, ANAES, s.id, {
    asa: 2, mallampati: 1, mouthOpening: '3 fingers or more', neckMovement: 'Full', dentition: 'Normal', weight: 70,
    airwayPlan: ['Endotracheal tube'],
  }, { complete: true });
  let node = block(s);
  press(node, 'Edit assessment');
  let form = formNamed(node, 'Anaesthetic assessment');
  const kinds = byTag(form, 'button').map(b => [b.textContent, b.attributes.type]);
  assert.deepEqual(kinds, [['Complete', 'submit'], ['Cancel', 'button'], ['Save', 'button']]);
  set(form, 'Weight (kg)', '71');
  submit(form);
  assert.deepEqual([anaestheticFor(s.db, s.id).assessment.status, anaestheticFor(s.db, s.id).assessment.weight],
    ['complete', 71]);
  node = block(s);
  press(node, 'Edit assessment');
  form = formNamed(node, 'Anaesthetic assessment');
  press(form, 'Save');
  assert.equal(anaestheticFor(s.db, s.id).assessment.status, 'in progress');
  node = block(s);
  press(node, 'Edit assessment');
  assert.deepEqual(byTag(formNamed(node, 'Anaesthetic assessment'), 'button').map(b => [b.textContent, b.attributes.type]),
    [['Save', 'submit'], ['Cancel', 'button'], ['Complete', 'button']]);
});

test('the end and addendum forms close with Cancel, which clears the unsaved mark', () => {
  const s = signedIn();
  induce(s);
  let node = block(s);
  press(node, 'End anaesthetic');
  let form = formNamed(node, 'End of anaesthetic');
  form.emit('input');
  assert.equal(form.dataset.dirty, '');
  press(form, 'Cancel');
  assert.equal(formNamed(node, 'End of anaesthetic'), undefined);
  assert.equal(form.dataset.dirty, undefined);
  end(s);
  node = block(s);
  press(node, 'Add addendum');
  form = formNamed(node, 'Add anaesthetic addendum');
  press(form, 'Cancel');
  assert.deepEqual(forms(node), []);
});

test('typing into a form marks it unsaved', () => {
  const s = signedIn();
  for (const name of ['Anaesthetic assessment', 'Induction', 'Add chart entry']) {
    const form = formNamed(block(s), name);
    assert.equal(form.dataset.dirty, undefined, name);
    form.emit('input');
    assert.equal(form.dataset.dirty, '', name);
  }
});

test('form titles in the block come under the section headings', () => {
  const s = signedIn();
  const node = block(s);
  assert.deepEqual(byTag(node, 'h3'), []);
  assert.deepEqual(byTag(node, 'h6').map(text), ['Anaesthetic assessment', 'Induction', 'Add chart entry']);
});

test('each time box says what leaving it alone does', () => {
  const s = signedIn();
  let node = block(s);
  const boxes = [formNamed(node, 'Induction'), formNamed(node, 'Add chart entry')];
  induce(s);
  node = block(s);
  press(node, 'End anaesthetic');
  boxes.push(formNamed(node, 'End of anaesthetic'));
  for (const form of boxes) {
    const box = control(form, 'Time');
    const hint = box.parent.find(n => n.tagName === 'p' && n.textContent === HINT)[0];
    assert.ok(hint, form.attributes['aria-label']);
    assert.equal(box.attributes['aria-describedby'], hint.attributes.id);
  }
});

test('the block lists the latest 10 entries, with Show all; the print page lists them all', () => {
  const s = signedIn();
  induce(s);
  for (let m = 0; m < 12; m++) addEntry(s.db, ANAES, s.id, 'vitals', { hr: 60 + m, at: at(8, 31 + m) });
  const node = block(s, NURSE);
  assert.equal(rows(node).length, 12);
  assert.equal(shownRows(node).length, 10);
  assert.match(text(shownRows(node)[0]), /HR 62/);
  press(node, 'Show all 12 entries');
  assert.equal(shownRows(node).length, 12);
  assert.ok(!buttons(node).includes('Show all 12 entries'));
  const page = printed(s);
  assert.equal(shownRows(page).length, 12);
  const few = signedIn();
  addEntry(few.db, ANAES, few.id, 'vitals', { hr: 60 });
  assert.ok(!buttons(block(few, NURSE)).some(b => b.startsWith('Show all')));
});

test('the graphs and totals are under Chart, open until the end', () => {
  const s = signedIn();
  induce(s);
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 70 });
  const chart = node => byTag(node, 'details')[0];
  let details = chart(block(s));
  assert.equal(byTag(details, 'summary')[0].textContent, 'Chart');
  assert.equal(details.attributes.open, '');
  assert.ok(byTag(details, 'svg').length);
  assert.match(text(details), /Crystalloid 0 mL/);
  end(s);
  details = chart(block(s));
  assert.equal(details.attributes.open, undefined);
  assert.equal(chart(printed(s)).attributes.open, '');
});

test('no Strike out for another anaesthetist, or 2 hours after the entry was added', () => {
  const s = signedIn();
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 70 });
  const strikes = node => buttons(node).filter(b => b.startsWith('Strike out'));
  assert.equal(strikes(block(s)).length, 1);
  assert.deepEqual(strikes(block(s, OTHER_ANAES)), []);
  s.setNow(new Date(2026, 11, 20, 11, 0, 1));
  assert.deepEqual(strikes(block(s)), []);
});

test('Strike out names the entry, so two in the same minute differ', () => {
  const s = signedIn();
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 70 });
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 80 });
  assert.deepEqual(buttons(block(s)).filter(b => b.startsWith('Strike out')),
    ['Strike out vitals 2026-12-20 09:00 HR 70', 'Strike out vitals 2026-12-20 09:00 HR 80']);
});

test('a struck entry shows Entered in error on the print page', () => {
  const s = signedIn();
  addEntry(s.db, ANAES, s.id, 'vitals', { hr: 70 });
  press(block(s), 'Strike out vitals 2026-12-20 09:00 HR 70');
  const [row] = rows(printed(s));
  assert.equal(row.className, 'line-through');
  assert.match(text(row), /Entered in error/);
});

test('an edited end time is kept', () => {
  const s = signedIn();
  induce(s);
  const node = block(s);
  press(node, 'End anaesthetic');
  const form = formNamed(node, 'End of anaesthetic');
  set(form, 'Airway at the end', 'Extubated awake');
  set(form, 'Patient state', 'Awake');
  set(form, 'Handed over to', 'thn-1');
  set(form, 'Time', '2026-12-20T08:45');
  control(form, 'Time').emit('input');
  submit(form);
  assert.equal(anaestheticFor(s.db, s.id).end.at, at(8, 45));
});

test('a time box edited and then cleared is refused', () => {
  const s = signedIn();
  const form = formNamed(block(s), 'Induction');
  set(form, 'Airway device', 'Face mask');
  set(form, 'Time', '2026-12-20T08:30');
  control(form, 'Time').emit('input');
  set(form, 'Time', '');
  control(form, 'Time').emit('input');
  submit(form);
  assert.equal(alertOf(form), 'Enter the time');
  assert.equal(anaestheticFor(s.db, s.id), null);
});

test('after a refusal, an untouched time box records the time of the retry', () => {
  const s = signedIn();
  const form = formNamed(block(s), 'Induction');
  s.setNow(new Date(2026, 11, 20, 9, 10));
  submit(form);
  assert.equal(alertOf(form), 'Choose an airway device');
  set(form, 'Airway device', 'Face mask');
  s.setNow(new Date(2026, 11, 20, 9, 20));
  submit(form);
  assert.equal(anaestheticFor(s.db, s.id).induction.at, at(9, 20));
});

test('a cancelled case or a discharged patient with no record shows one line', () => {
  const cancelled = setup();
  cancelCase(cancelled.db, SURGEON, cancelled.id, 'Patient unfit');
  const gone = setup();
  dischargePatient(gone.db, DOC, gone.pid, 'Home');
  for (const s of [cancelled, gone]) {
    const node = block(s, ANAES, false);
    assert.deepEqual(byTag(node, 'h5'), []);
    assert.equal(text(node), 'AnaesthesiaNo anaesthetic record');
  }
});

test('the record open chip looks the same in the block as on the Theatres list', () => {
  const s = signedIn();
  phase(s, 'timeOut');
  phase(s, 'signOut');
  const chip = node => node.find(n => n.textContent === 'Anaesthetic record open' && /chip/.test(n.className))[0].className;
  const page = root();
  theatresView({ db: s.db, actor: NURSE, rerender: () => {} }, page, { date: '2026-12-20' });
  assert.equal(chip(block(s)), chip(page));
});
