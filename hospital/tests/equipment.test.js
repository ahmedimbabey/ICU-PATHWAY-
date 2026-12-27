import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignEquipment, returnEquipment, reverseAssignment, equipmentList, equipmentFor, freeItems,
} from '../src/domain/equipment.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { triageExisting, leaveWithoutBeingSeen } from '../src/domain/er.js';
import { equipmentItems } from '../src/data/equipment.js';
import { makeDb, DOC, NURSE, SURGEON, ADMIN, PHARM } from './helpers.js';

const START = new Date(2026, 11, 20, 8, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = ms => new Date(START.getTime() + ms).toISOString();

function setup() {
  const { db, setNow } = makeDb(START);
  db.state.equipment = equipmentItems().map(i => ({ ...i, assignments: [] }));
  let bed = 0;
  const admit = (unit = 'icu') => admitPatient(db, DOC, {
    name: `Test Person ${++bed}`, sex: 'F', dob: '1960-01-01', diagnosis: 'Sepsis', attending: DOC.name, unit, bed: String(bed),
  }).id;
  return { db, setNow, admit, pid: admit(), clock: ms => setNow(new Date(START.getTime() + ms)) };
}

function refused(s, fn, message) {
  const before = JSON.stringify(s.db.state);
  assert.throws(fn, message ? { message } : Error);
  assert.equal(JSON.stringify(s.db.state), before);
}
const item = (s, id) => s.db.state.equipment.find(e => e.id === id);
const lastAudit = s => s.db.state.audit.at(-1);

test('assigning a free item records who and when', () => {
  const s = setup();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  const [{ id }] = item(s, 'VENT-01').assignments;
  assert.match(id, /^ea-\d+$/);
  assert.deepEqual(item(s, 'VENT-01').assignments, [
    { id, patientId: s.pid, from: at(0), to: null, by: { id: NURSE.id, name: NURSE.name, role: 'nurse' }, reversed: null },
  ]);
  assert.equal(lastAudit(s).summary, 'Equipment assigned: VENT-01');
  assert.equal(lastAudit(s).patientId, s.pid);
  assignEquipment(s.db, SURGEON, s.pid, 'PUMP-01');
});

test('assigning is refused for an item in use, an unknown item, other roles and discharged patients', () => {
  const s = setup();
  const other = s.admit();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  refused(s, () => assignEquipment(s.db, NURSE, other, 'VENT-01'), 'VENT-01 is in use');
  refused(s, () => assignEquipment(s.db, NURSE, s.pid, 'VENT-01'), 'VENT-01 is in use');
  refused(s, () => assignEquipment(s.db, NURSE, other, 'VENT-99'), 'Unknown equipment');
  for (const actor of [PHARM, ADMIN]) {
    refused(s, () => assignEquipment(s.db, actor, other, 'VENT-02'), `Not permitted: ${actor.role} cannot equipment`);
  }
  dischargePatient(s.db, DOC, other, 'Home');
  refused(s, () => assignEquipment(s.db, NURSE, other, 'VENT-02'), 'Patient is discharged');
});

test('returning sets the end time and frees the item', () => {
  const s = setup();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  s.clock(HOUR);
  refused(s, () => returnEquipment(s.db, PHARM, 'VENT-01'), 'Not permitted: pharmacist cannot equipment');
  returnEquipment(s.db, DOC, 'VENT-01');
  assert.equal(item(s, 'VENT-01').assignments[0].to, at(HOUR));
  assert.equal(lastAudit(s).summary, 'Equipment returned: VENT-01');
  assert.equal(lastAudit(s).patientId, s.pid);
  refused(s, () => returnEquipment(s.db, DOC, 'VENT-01'), 'VENT-01 is not in use');
  refused(s, () => returnEquipment(s.db, DOC, 'VENT-99'), 'Unknown equipment');
  assignEquipment(s.db, NURSE, s.admit(), 'VENT-01');
});

test('an assignment made in error is reversed by the same user within 2 hours', () => {
  const s = setup();
  refused(s, () => reverseAssignment(s.db, NURSE, 'ea-99'), 'Unknown assignment');
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  const { id } = item(s, 'VENT-01').assignments[0];
  refused(s, () => reverseAssignment(s.db, DOC, id), 'Only the person who logged it can reverse it');
  // The same name and role on another staff id is someone else.
  refused(s, () => reverseAssignment(s.db, { ...NURSE, id: 'nur-2' }, id), 'Only the person who logged it can reverse it');
  refused(s, () => reverseAssignment(s.db, PHARM, id), 'Not permitted: pharmacist cannot equipment');
  s.clock(2 * HOUR + MIN);
  refused(s, () => reverseAssignment(s.db, NURSE, id), 'Too late to reverse (2 hours)');
  s.clock(2 * HOUR);
  reverseAssignment(s.db, NURSE, id);
  const [a] = item(s, 'VENT-01').assignments;
  assert.equal(a.to, at(2 * HOUR));
  assert.deepEqual(a.reversed, { at: at(2 * HOUR), by: { id: NURSE.id, name: NURSE.name, role: 'nurse' } });
  assert.equal(lastAudit(s).summary, 'Equipment assignment reversed: VENT-01');
  assert.equal(lastAudit(s).patientId, s.pid);
  assert.equal(equipmentFor(s.db, s.pid).length, 0);
  refused(s, () => reverseAssignment(s.db, NURSE, id), 'Already reversed');
});

test('a returned assignment can still be reversed and keeps its return time', () => {
  const s = setup();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  s.clock(30 * MIN);
  returnEquipment(s.db, NURSE, 'VENT-01');
  s.clock(HOUR);
  reverseAssignment(s.db, NURSE, item(s, 'VENT-01').assignments[0].id);
  const [a] = item(s, 'VENT-01').assignments;
  assert.equal(a.to, at(30 * MIN));
  assert.equal(a.reversed.at, at(HOUR));
});

test('an earlier assignment can be reversed without touching the later one', () => {
  const s = setup();
  const other = s.admit();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  returnEquipment(s.db, NURSE, 'VENT-01');
  assignEquipment(s.db, NURSE, other, 'VENT-01');
  const [first, second] = item(s, 'VENT-01').assignments;
  assert.notEqual(first.id, second.id);
  const untouched = structuredClone(second);
  s.clock(HOUR);
  reverseAssignment(s.db, NURSE, first.id);
  const [a, b] = item(s, 'VENT-01').assignments;
  assert.equal(a.reversed.at, at(HOUR));
  assert.equal(a.to, at(0));
  assert.deepEqual(b, untouched);
  assert.equal(lastAudit(s).patientId, s.pid);
  refused(s, () => returnEquipment(s.db, PHARM, 'VENT-01'));
  assert.deepEqual(equipmentFor(s.db, other).map(i => i.id), ['VENT-01']);
});

test('equipmentList, equipmentFor and freeItems', () => {
  const s = setup();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-02');
  const list = equipmentList(s.db);
  assert.equal(list.length, equipmentItems().length);
  assert.deepEqual(list[0], { id: 'VENT-01', type: 'vent', label: 'Ventilator', patientId: null, since: null });
  const taken = { id: 'VENT-02', type: 'vent', label: 'Ventilator', patientId: s.pid, since: at(0) };
  assert.deepEqual(list[1], taken);
  assert.deepEqual(equipmentFor(s.db, s.pid), [taken]);
  assert.deepEqual(freeItems(s.db, 'vent').map(i => i.id), ['VENT-01', 'VENT-03', 'VENT-04', 'VENT-05', 'VENT-06']);
  const before = JSON.stringify(s.db.state);
  equipmentList(s.db)[0].id = 'x';
  assert.equal(JSON.stringify(s.db.state), before);
});

test('discharge returns every item of that patient in the discharge commit, and no other', () => {
  const s = setup();
  const other = s.admit();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  assignEquipment(s.db, NURSE, s.pid, 'PUMP-01');
  assignEquipment(s.db, NURSE, s.pid, 'MONITOR-01');
  returnEquipment(s.db, NURSE, 'MONITOR-01');
  assignEquipment(s.db, NURSE, other, 'PUMP-02');
  s.clock(HOUR);
  const from = s.db.state.audit.length;
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.deepEqual(s.db.state.audit.slice(from).map(a => [a.summary, a.patientId]), [
    ['Discharged', s.pid], ['Equipment returned: VENT-01', s.pid], ['Equipment returned: PUMP-01', s.pid],
  ]);
  assert.equal(item(s, 'VENT-01').assignments[0].to, at(HOUR));
  assert.equal(item(s, 'PUMP-01').assignments[0].to, at(HOUR));
  assert.equal(item(s, 'MONITOR-01').assignments[0].to, at(0));
  assert.equal(item(s, 'PUMP-02').assignments[0].to, null);
  refused(s, () => reverseAssignment(s.db, NURSE, item(s, 'VENT-01').assignments[0].id), 'Patient is discharged');
});

test('leaving the ER without being seen returns equipment too', () => {
  const s = setup();
  const pid = s.admit('er');
  triageExisting(s.db, NURSE, pid, { arrivalMode: 'Walk-in', complaint: 'Fever', level: 3 });
  assignEquipment(s.db, NURSE, pid, 'MONITOR-02');
  leaveWithoutBeingSeen(s.db, NURSE, pid);
  assert.equal(item(s, 'MONITOR-02').assignments[0].to, at(0));
});
