import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { notesFor } from '../src/domain/notes.js';
import { saveDraft, draftsFor, deleteDraft, signDraft } from '../src/domain/drafts.js';

const DOC2 = { id: 'doc-2', name: 'Dr. Other', role: 'doctor' };
const at = (h, m = 0) => new Date(2026, 11, 20, h, m);
const PROGRESS = { kind: 'doctor', type: 'progress', text: 'first words' };

function setup() {
  const { db, setNow } = makeDb(at(8));
  const pid = admitPatient(db, ADMIN, {
    name: 'Test Patient', sex: 'F', dob: '1970-01-01', diagnosis: 'Fever', attending: DOC.name, unit: 'icu', bed: 'ICU1',
  }).id;
  return { db, setNow, pid };
}

test('saveDraft creates a private draft and updating it does not duplicate', () => {
  const { db, setNow, pid } = setup();
  const d = saveDraft(db, DOC, pid, PROGRESS);
  assert.deepEqual(d.author, { id: 'doc-1', name: DOC.name, role: 'doctor' });
  assert.equal(d.createdAt, at(8).toISOString());
  assert.equal(db.state.audit.at(-1).action, 'draftSave');
  assert.equal(db.state.audit.at(-1).summary, 'Draft doctor progress note saved');
  setNow(at(9));
  saveDraft(db, DOC, pid, { ...PROGRESS, id: d.id, type: 'procedure', text: 'second words' });
  const mine = draftsFor(db, DOC, pid, 'doctor');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].text, 'second words');
  assert.equal(mine[0].type, 'procedure');
  assert.equal(mine[0].createdAt, at(8).toISOString());
  assert.equal(mine[0].updatedAt, at(9).toISOString());
  assert.deepEqual(notesFor(db, pid, 'doctor'), []);
});

test('draftsFor lists newest updated first', () => {
  const { db, setNow, pid } = setup();
  const a = saveDraft(db, DOC, pid, { ...PROGRESS, text: 'a' });
  setNow(at(9));
  saveDraft(db, DOC, pid, { ...PROGRESS, text: 'b' });
  assert.deepEqual(draftsFor(db, DOC, pid, 'doctor').map(d => d.text), ['b', 'a']);
  setNow(at(10));
  saveDraft(db, DOC, pid, { ...PROGRESS, id: a.id, text: 'a2' });
  assert.deepEqual(draftsFor(db, DOC, pid, 'doctor').map(d => d.text), ['a2', 'b']);
});

test('another doctor cannot see, delete or sign my draft', () => {
  const { db, pid } = setup();
  const d = saveDraft(db, DOC, pid, PROGRESS);
  assert.deepEqual(draftsFor(db, DOC2, pid, 'doctor'), []);
  assert.throws(() => deleteDraft(db, DOC2, d.id), /Draft not found/);
  assert.throws(() => signDraft(db, DOC2, d.id), /Draft not found/);
  assert.throws(() => saveDraft(db, DOC2, pid, { ...PROGRESS, id: d.id }), /Draft not found/);
  assert.throws(() => deleteDraft(db, DOC, 'd-999'), /Draft not found/);
  assert.equal(draftsFor(db, DOC, pid, 'doctor').length, 1);
});

test('a draft cannot be updated against a different patient', () => {
  const { db, pid } = setup();
  const other = admitPatient(db, ADMIN, {
    name: 'Other Patient', sex: 'M', dob: '1970-01-01', diagnosis: 'Fever', attending: DOC.name, unit: 'icu', bed: 'ICU2',
  }).id;
  const d = saveDraft(db, DOC, pid, PROGRESS);
  assert.throws(() => saveDraft(db, DOC, other, { ...PROGRESS, id: d.id }), /Draft not found/);
});

test('signDraft creates a signed note at sign time and removes the draft', () => {
  const { db, setNow, pid } = setup();
  const d = saveDraft(db, DOC, pid, PROGRESS);
  setNow(at(9, 30));
  const note = signDraft(db, DOC, d.id, { text: 'final text' });
  assert.equal(note.signedAt, at(9, 30).toISOString());
  assert.equal(note.text, 'final text');
  assert.equal(note.type, 'progress');
  assert.deepEqual(note.author, { name: DOC.name, role: 'doctor' });
  assert.deepEqual(draftsFor(db, DOC, pid, 'doctor'), []);
  assert.equal(notesFor(db, pid, 'doctor').length, 1);
  assert.equal(db.state.audit.at(-1).action, 'note');
  assert.equal(db.state.audit.at(-1).summary, 'doctor progress note signed');
});

test('signDraft without overrides signs the saved draft; bad overrides keep the draft', () => {
  const { db, pid } = setup();
  const d = saveDraft(db, DOC, pid, PROGRESS);
  assert.throws(() => signDraft(db, DOC, d.id, { text: '  ' }), /Note text is required/);
  assert.throws(() => signDraft(db, DOC, d.id, { type: 'shift' }), /Invalid note type/);
  assert.equal(draftsFor(db, DOC, pid, 'doctor').length, 1);
  assert.equal(notesFor(db, pid, 'doctor').length, 0);
  assert.equal(signDraft(db, DOC, d.id).text, 'first words');
});

test('draft permissions follow the note kind', () => {
  const { db, pid } = setup();
  assert.throws(() => saveDraft(db, NURSE, pid, PROGRESS), /Not permitted/);
  assert.throws(() => saveDraft(db, DOC, pid, { kind: 'nursing', type: 'shift', text: 'x' }), /Not permitted/);
  assert.throws(() => saveDraft(db, DOC, pid, { ...PROGRESS, text: '   ' }), /Note text is required/);
  assert.throws(() => saveDraft(db, DOC, pid, { ...PROGRESS, type: 'discharge' }), /Invalid note type/);
  assert.equal(db.state.drafts.length, 0);
});

test('draft text never appears in the audit', () => {
  const { db, pid } = setup();
  const d = saveDraft(db, DOC, pid, { ...PROGRESS, text: 'Secret-Draft-Words' });
  saveDraft(db, DOC, pid, { ...PROGRESS, id: d.id, text: 'Secret-Draft-Words again' });
  deleteDraft(db, DOC, d.id);
  assert.deepEqual(draftsFor(db, DOC, pid, 'doctor'), []);
  assert.equal(db.state.audit.at(-1).action, 'draftDelete');
  assert.equal(db.state.audit.at(-1).summary, 'Draft doctor progress note deleted');
  assert.equal(db.state.audit.at(-1).patientId, pid);
  assert.ok(!JSON.stringify(db.state.audit).includes('Secret-Draft-Words'));
});

test("discharge discards the patient's drafts", () => {
  const { db, pid } = setup();
  const d = saveDraft(db, DOC, pid, PROGRESS);
  dischargePatient(db, DOC, pid, 'Home');
  assert.equal(db.state.drafts.filter(x => x.patientId === pid).length, 0);
  assert.throws(() => saveDraft(db, DOC, pid, PROGRESS), /discharged/);
  assert.throws(() => signDraft(db, DOC, d.id), /Draft not found/);
});
