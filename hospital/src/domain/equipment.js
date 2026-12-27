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
    find(st, itemId).assignments.push({
      id: db.id('ea'), patientId, from: db.now().toISOString(), to: null, by: loggedBy(actor), reversed: null,
    });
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

// "Assigned in error": the assignment, whether or not it is the item's latest, is kept, flagged, and ended if
// still open.
export function reverseAssignment(db, actor, assignmentId) {
  assertCan(actor, 'equipment');
  const found = st => {
    for (const item of st.equipment) {
      const assignment = item.assignments.find(a => a.id === assignmentId);
      if (assignment) return { item, assignment };
    }
    throw new Error('Unknown assignment');
  };
  const { item, assignment } = found(db.state);
  const { patientId } = assignment;
  guardActive(getPatient(db, patientId));
  assertReversible(assignment, assignment.from, actor, db.now());
  db.commit(actor, 'equipment-reversed', patientId, `Equipment assignment reversed: ${item.id}`, st => {
    const record = found(st).assignment;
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

// Copies of every assignment of any item to the patient, newest first.
export const assignmentsFor = (db, patientId) => db.state.equipment
  .flatMap(item => item.assignments.map(a => ({
    ...structuredClone(a), itemId: item.id, label: EQUIPMENT_TYPES[item.type]?.label ?? item.type,
  })))
  .filter(a => a.patientId === patientId)
  .reverse().sort((a, b) => Date.parse(b.from) - Date.parse(a.from));

export const equipmentList = db => db.state.equipment.map(view);
export const equipmentFor = (db, patientId) => equipmentList(db).filter(i => i.patientId === patientId);
export const freeItems = (db, type) => equipmentList(db).filter(i => i.type === type && i.patientId === null);
