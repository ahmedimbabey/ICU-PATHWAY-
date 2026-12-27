import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  THEATRES, OPERATIONS, operationInfo, ANAESTHESIA_TYPES, ANAESTHESIA_RISKS, CASE_URGENCY, PREOP_CHECKLIST, WHO_CHECKLIST,
  OP_COMPLICATIONS, ADDITIONAL_CHOICES, CANCEL_REASONS, RECOVERY_OVERRIDE_REASONS, ABANDONED_BEFORE_START,
  ALDRETE, ALDRETE_DISCHARGE, CASE_MAX_DAYS, LIST_START,
} from '../src/data/theatre.js';
import { PROCEDURES } from '../src/data/procedures.js';

const texts = list => Array.isArray(list) && list.length > 0 && list.every(s => typeof s === 'string' && s);

test('theatres', () => {
  assert.deepEqual(THEATRES, [{ id: 'or1', name: 'OR 1' }, { id: 'or2', name: 'OR 2' }]);
});

test('the operation catalogue', () => {
  const rows = Object.values(OPERATIONS).map(o => [o.id, o.name, o.sides, o.bloodLikely, o.minutes, o.additional]);
  assert.deepEqual(rows, [
    ['lap_appendix', 'Laparoscopic appendicectomy', false, false, 60, ['Conversion to open operation']],
    ['lap_chole', 'Laparoscopic cholecystectomy', false, false, 90, ['Conversion to open operation', 'Intra-operative cholangiogram']],
    ['hernia', 'Inguinal hernia repair', true, false, 60, ['Mesh repair', 'Bowel resection if strangulated']],
    ['hemiarthroplasty', 'Hip hemiarthroplasty', true, true, 120, ['Cemented stem', 'Wire fixation of fracture']],
    ['laparotomy', 'Laparotomy', false, true, 150, ['Bowel resection', 'Stoma formation']],
    ['knee_scope', 'Knee arthroscopy', true, false, 45, ['Meniscal repair or trimming']],
    ['debridement', 'Wound debridement', true, false, 45, ['Further debridement', 'Vacuum dressing']],
    ['orif', 'Open reduction and internal fixation', true, true, 120, ['Bone graft']],
    ['tracheostomy', 'Tracheostomy', false, false, 45, []],
    ['bka', 'Below-knee amputation', true, true, 120, ['Above-knee amputation']],
  ]);
  for (const [id, o] of Object.entries(OPERATIONS)) {
    assert.equal(o.id, id);
    assert.equal(operationInfo(id), o);
    // Consent records name an operation or a procedure by the same field.
    assert.ok(!Object.hasOwn(PROCEDURES, id), id);
    for (const key of ['risks', 'benefits', 'alternatives']) assert.ok(texts(o[key]), `${id} ${key}`);
  }
  for (const bad of ['x', 'toString', undefined]) assert.throws(() => operationInfo(bad), { message: 'Unknown operation' });
});

test('anaesthesia types, their risks and case urgency', () => {
  assert.deepEqual(ANAESTHESIA_TYPES, ['General', 'Spinal', 'Epidural', 'Regional block', 'Sedation', 'Local']);
  assert.deepEqual(Object.keys(ANAESTHESIA_RISKS), ANAESTHESIA_TYPES);
  for (const type of ANAESTHESIA_TYPES) assert.ok(texts(ANAESTHESIA_RISKS[type]), type);
  assert.deepEqual(CASE_URGENCY, ['Elective', 'Urgent', 'Emergency']);
});

test('the pre-op checklist', () => {
  assert.deepEqual(PREOP_CHECKLIST, [
    { id: 'identity', label: 'Identity band correct', mustYes: true },
    { id: 'allergies', label: 'Allergies checked and recorded', mustYes: true },
    { id: 'fasting', label: 'Fasting confirmed', mustYes: true, fastingTimes: true },
    { id: 'consent', label: 'Consent forms present', mustYes: true },
    { id: 'site', label: 'Operation site marked', mustYesIf: 'sides' },
    { id: 'jewellery', label: 'Jewellery, make-up and prostheses removed' },
    { id: 'pregnancy', label: 'Pregnancy test done' },
    { id: 'blood', label: 'Group and save / blood available', mustYesIf: 'bloodLikely' },
    { id: 'meds', label: 'Pre-op medicines given or withheld as instructed' },
  ]);
});

test('the WHO checklist', () => {
  assert.deepEqual(Object.keys(WHO_CHECKLIST), ['signIn', 'timeOut', 'signOut']);
  const labels = phase => WHO_CHECKLIST[phase].map(i => i.label);
  assert.deepEqual(labels('signIn'), [
    'Patient has confirmed identity, site, procedure and consent', 'Site marked or not applicable',
    'Anaesthesia machine and medication check complete', 'Pulse oximeter on patient and functioning', 'Known allergy reviewed',
    'Difficult airway or aspiration risk assessed', 'Risk of more than 500 ml blood loss assessed',
  ]);
  assert.deepEqual(labels('timeOut'), [
    'All team members introduced by name and role', 'Patient, site and procedure confirmed',
    'Antibiotic prophylaxis given within the last 60 minutes, or not applicable', 'Anticipated critical events reviewed',
    'Essential imaging displayed, or not applicable',
  ]);
  assert.deepEqual(labels('signOut'), [
    'Name of procedure recorded', 'Instrument, sponge and needle counts correct', 'Specimens labelled',
    'Equipment problems addressed', 'Key concerns for recovery reviewed',
  ]);
  const ids = Object.values(WHO_CHECKLIST).flat().map(i => i.id);
  assert.equal(new Set(ids).size, 17);
  for (const id of ids) assert.match(id, /^[a-z]+(_[a-z]+)*$/);
});

test('operation note, cancel and recovery lists', () => {
  assert.deepEqual(OP_COMPLICATIONS, ['None', 'Bleeding', 'Organ injury', 'Anaesthetic problem', 'Unplanned return to theatre', 'Other']);
  assert.deepEqual(ADDITIONAL_CHOICES,
    ['None', 'Covered by consent', 'Life-threatening — done without consent', 'Not done — needs consent after waking']);
  assert.deepEqual(CANCEL_REASONS,
    ['Patient unfit', 'No consent', 'Patient declined', 'Theatre time ran out', 'Equipment unavailable', 'Entered in error']);
  assert.deepEqual(RECOVERY_OVERRIDE_REASONS, ['Transfer to ICU', 'Other']);
  assert.equal(ABANDONED_BEFORE_START, 'Abandoned before start');
  assert.equal(CASE_MAX_DAYS, 60);
  assert.equal(LIST_START, '08:00');
});

test('the Aldrete score', () => {
  assert.deepEqual(ALDRETE.map(i => i.id), ['activity', 'respiration', 'circulation', 'consciousness', 'saturation']);
  for (const item of ALDRETE) {
    assert.ok(item.label, item.id);
    assert.deepEqual(item.options.map(o => o.points).sort(), [0, 1, 2], item.id);
    assert.ok(texts(item.options.map(o => o.label)), item.id);
  }
  assert.equal(ALDRETE_DISCHARGE, 9);
});
