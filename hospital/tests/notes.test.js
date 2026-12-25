import test from 'node:test';
import assert from 'node:assert/strict';
import * as notes from '../src/domain/notes.js';
import { addNote, addAddendum, notesFor } from '../src/domain/notes.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';

const input = { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'ward', bed: 'W1' };
function setup() {
  const h = makeDb();
  const p = admitPatient(h.db, DOC, input);
  return { ...h, p };
}

test('addNote signs with author and time', () => {
  const { db, p } = setup();
  const n = addNote(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: 'Improving' });
  assert.equal(n.kind, 'doctor');
  assert.equal(n.type, 'progress');
  assert.equal(n.parentId, null);
  assert.deepEqual(n.author, { name: DOC.name, role: 'doctor' });
  assert.equal(n.signedAt, new Date(2026, 11, 20, 8, 0).toISOString());
  assert.equal(db.state.audit.at(-1).action, 'note');
});

test('addNote validates text, type and permission', () => {
  const { db, p } = setup();
  assert.throws(() => addNote(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: '  ' }), /Note text is required/);
  assert.throws(() => addNote(db, DOC, p.id, { kind: 'doctor', type: 'shift', text: 'x' }), /Invalid note type shift/);
  assert.throws(() => addNote(db, NURSE, p.id, { kind: 'nursing', type: 'admission', text: 'x' }), /Invalid note type admission/);
  assert.throws(() => addNote(db, DOC, p.id, { kind: 'doctor', type: 'discharge', text: 'x' }), /Invalid note type discharge/);
  assert.throws(() => addNote(db, DOC, p.id, { kind: 'doctor', type: 'addendum', text: 'x' }), /Invalid note type addendum/);
  assert.throws(() => addNote(db, DOC, p.id, { kind: 'bogus', type: 'progress', text: 'x' }), /Invalid note kind/);
});

test('nurse cannot write a doctor note (and vice versa)', () => {
  const { db, p } = setup();
  const before = db.state.audit.length;
  assert.throws(() => addNote(db, NURSE, p.id, { kind: 'doctor', type: 'progress', text: 'x' }), /Not permitted/);
  assert.throws(() => addNote(db, DOC, p.id, { kind: 'nursing', type: 'shift', text: 'x' }), /Not permitted/);
  assert.equal(db.state.audit.length, before);
});

test('addAddendum links to parent and notesFor nests it', () => {
  const { db, p, setNow } = setup();
  const n = addNote(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: 'Original' });
  setNow(new Date(2026, 11, 20, 9, 0));
  const a1 = addAddendum(db, DOC, n.id, 'Correction 1');
  setNow(new Date(2026, 11, 20, 10, 0));
  const a2 = addAddendum(db, DOC, a1.id, 'Correction 2'); // attaches to top-level parent
  assert.equal(a1.parentId, n.id);
  assert.equal(a2.parentId, n.id);
  assert.equal(a1.type, 'addendum');
  assert.equal(a1.kind, 'doctor');
  assert.equal(a1.patientId, p.id);
  const list = notesFor(db, p.id, 'doctor');
  const top = list.find(x => x.id === n.id);
  assert.deepEqual(top.addenda.map(a => a.text), ['Correction 1', 'Correction 2']);
  assert.equal(top.text, 'Original');
  assert.ok(!list.some(x => x.type === 'addendum'));
  assert.equal(db.state.audit.at(-1).action, 'addendum');
});

test('addendum requires matching role and text', () => {
  const { db, p } = setup();
  const n = addNote(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: 'x' });
  assert.throws(() => addAddendum(db, NURSE, n.id, 'y'), /Not permitted/);
  assert.throws(() => addAddendum(db, DOC, n.id, ''), /Note text is required/);
  assert.throws(() => addAddendum(db, DOC, 'nope', 'y'), /Unknown note/);
});

test('notesFor is newest first, includes discharge note, returns copies', () => {
  const { db, p, setNow } = setup();
  addNote(db, DOC, p.id, { kind: 'doctor', type: 'admission', text: 'first' });
  setNow(new Date(2026, 11, 20, 12, 0));
  addNote(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: 'second' });
  addNote(db, NURSE, p.id, { kind: 'nursing', type: 'shift', text: 'nurse' });
  setNow(new Date(2026, 11, 21, 12, 0));
  dischargePatient(db, DOC, p.id, 'Summary');
  const docNotes = notesFor(db, p.id, 'doctor');
  assert.deepEqual(docNotes.map(n => n.text), ['Summary', 'second', 'first']);
  assert.equal(docNotes[0].type, 'discharge');
  assert.equal(notesFor(db, p.id, 'nursing').length, 1);
  docNotes[1].text = 'tampered';
  docNotes[1].addenda.push({});
  assert.equal(notesFor(db, p.id, 'doctor')[1].text, 'second');
  assert.equal(db.state.notes.find(n => n.text === 'second').addenda, undefined);
});

test('clinical writes on discharged patient are refused, nothing written', () => {
  const { db, p, setNow } = setup();
  const n = addNote(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: 'x' });
  dischargePatient(db, DOC, p.id, 'Summary');
  const audit = db.state.audit.length, count = db.state.notes.length;
  assert.throws(() => addNote(db, DOC, p.id, { kind: 'doctor', type: 'progress', text: 'y' }), /Patient is discharged/);
  assert.throws(() => addAddendum(db, DOC, n.id, 'y'), /Patient is discharged/);
  assert.equal(db.state.audit.length, audit);
  assert.equal(db.state.notes.length, count);
});

test('notes module exports no update or delete', () => {
  assert.deepEqual(Object.keys(notes).sort(), ['addAddendum', 'addNote', 'buildNote', 'checkNote', 'notesFor']);
});

test('unknown patient and admin role', () => {
  const { db, p } = setup();
  assert.throws(() => addNote(db, DOC, 'zzz', { kind: 'doctor', type: 'progress', text: 'x' }), /Unknown patient/);
  assert.throws(() => addNote(db, ADMIN, p.id, { kind: 'doctor', type: 'progress', text: 'x' }), /Not permitted/);
});
