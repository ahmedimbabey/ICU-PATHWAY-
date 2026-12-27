// Numbered equipment assigned to patients. An item is in use while its latest assignment has no end.
import { assertCan } from '../roles.js';
import { EQUIPMENT_TYPES } from '../data/equipment.js';
import { getPatient, guardActive } from './patients.js';
import { assertReversible, loggedBy } from './reversal.js';

export { returnAllFor } from './equipment-return.js';

const find = (st, itemId) => st.equipment.find(e => e.id === itemId);
const openAssignment = item => {
  const last = item.assignments.at(-1);
  return last && last.to === null ? last : null;
};

function getItem(db, itemId) {
  const item = find(db.state, itemId);
  if (!item) throw new Error('Unknown equipment');
  return item;
}

export function assignEquipment(db, actor, patientId, itemId) {
  assertCan(actor, 'equipment');
  guardActive(getPatient(db, patientId));
  if (openAssignment(getItem(db, itemId))) throw new Error(`${itemId} is in use`);
  db.commit(actor, 'equipment-assigned', patientId, `Equipment assigned: ${itemId}`, st => {
    find(st, itemId).assignments.push({ patientId, from: db.now().toISOString(), to: null, by: loggedBy(actor), reversed: null });
  });
}

export function returnEquipment(db, actor, itemId) {
  assertCan(actor, 'equipment');
  const assignment = openAssignment(getItem(db, itemId));
  if (!assignment) throw new Error(`${itemId} is not in use`);
  const { patientId } = assignment;
  guardActive(getPatient(db, patientId));
  db.commit(actor, 'equipment-returned', patientId, `Equipment returned: ${itemId}`, st => {
    openAssignment(find(st, itemId)).to = db.now().toISOString();
  });
}

// "Assigned in error": the latest assignment of the item is kept, flagged, and ended if still open.
export function reverseAssignment(db, actor, itemId) {
  assertCan(actor, 'equipment');
  const latest = getItem(db, itemId).assignments.at(-1);
  if (!latest) throw new Error(`${itemId} has no assignment`);
  guardActive(getPatient(db, latest.patientId));
  assertReversible(latest, latest.from, actor, db.now());
  db.commit(actor, 'equipment-reversed', latest.patientId, `Equipment assignment reversed: ${itemId}`, st => {
    const record = find(st, itemId).assignments.at(-1);
    const at = db.now().toISOString();
    record.to ??= at;
    record.reversed = { at, by: loggedBy(actor) };
  });
}

const view = item => {
  const assignment = openAssignment(item);
  return {
    id: item.id, type: item.type, label: EQUIPMENT_TYPES[item.type]?.label ?? item.type,
    patientId: assignment?.patientId ?? null, since: assignment?.from ?? null,
  };
};

// Copies of every assignment of any item to the patient, newest first. `latest` marks the item's last one,
// the only one that can still be reversed.
export const assignmentsFor = (db, patientId) => db.state.equipment
  .flatMap(item => item.assignments.map((a, i) => ({
    ...structuredClone(a), itemId: item.id, label: EQUIPMENT_TYPES[item.type]?.label ?? item.type,
    latest: i === item.assignments.length - 1,
  })))
  .filter(a => a.patientId === patientId)
  .reverse().sort((a, b) => Date.parse(b.from) - Date.parse(a.from));

export const equipmentList = db => db.state.equipment.map(view);
export const equipmentFor = (db, patientId) => equipmentList(db).filter(i => i.patientId === patientId);
export const freeItems = (db, type) => equipmentList(db).filter(i => i.type === type && i.patientId === null);
