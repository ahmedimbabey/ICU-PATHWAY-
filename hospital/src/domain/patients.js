import { assertCan } from '../roles.js';
import { onUnitChange, endAllBundles } from './bundles.js';
import { leaveWard } from './obs.js';
import { sendUnsent } from './specimen-send.js';
import { returnAllFor } from './equipment-return.js';

const UNITS = ['er', 'ward', 'icu'];
const OPEN = ['ordered', 'requested', 'pending'];
const REQUIRED = ['name', 'sex', 'dob', 'diagnosis', 'attending', 'unit', 'bed'];

const blank = v => v == null || String(v).trim() === '';

function checkUnit(unit) {
  if (!UNITS.includes(unit)) throw new Error(`Unknown unit ${unit}`);
}

// A null bed is the ER waiting room, which any number of patients share.
export function checkBedFree(db, unit, bed) {
  if (bed === null) return;
  const taken = db.state.patients.some(p => {
    const s = currentStay(p);
    return s && s.unit === unit && s.bed === bed;
  });
  if (taken) throw new Error(`Bed ${bed} in ${unit} is occupied`);
}

export function currentStay(patient) {
  return patient.stays.find(s => s.to === null) ?? null;
}

export function unitAt(patient, t) {
  const ms = t.getTime();
  const stay = patient.stays.find(s => Date.parse(s.from) <= ms && (s.to === null || ms < Date.parse(s.to)));
  return stay ? stay.unit : null;
}

export function getPatient(db, id) {
  const p = db.state.patients.find(x => x.id === id);
  if (!p) throw new Error('Unknown patient');
  return p;
}

export function guardActive(patient) {
  if (patient.dischargedAt) throw new Error('Patient is discharged');
}

export const bedText = bed => (bed === null ? 'Waiting' : `bed ${bed}`);

const bedKey = p => currentStay(p)?.bed ?? null;
// Waiting (no bed) sorts after bedded patients, in the order registered.
const byBed = (a, b) => {
  const [x, y] = [bedKey(a), bedKey(b)];
  if (x === null || y === null) return (x === null) - (y === null);
  return x.localeCompare(y, undefined, { numeric: true });
};

export function listUnit(db, unit) {
  if (unit === 'discharged') return db.state.patients.filter(p => p.dischargedAt).sort((a, b) => Date.parse(b.dischargedAt) - Date.parse(a.dischargedAt));
  return db.state.patients.filter(p => currentStay(p)?.unit === unit).sort(byBed);
}

// The new patient record and first stay. Must run inside a commit; the caller validates `fields`.
export function addPatient(db, st, fields, at) {
  const pid = db.id('p');
  const patient = {
    id: pid,
    mrn: `MRN${String(st.seq).padStart(6, '0')}`,
    name: fields.name,
    sex: fields.sex,
    dob: fields.dob,
    allergies: [...(fields.allergies ?? [])],
    problems: [...(fields.problems ?? [])],
    codeStatus: fields.codeStatus || 'Full code',
    diagnosis: fields.diagnosis,
    attending: fields.attending,
    admittedAt: at,
    dischargedAt: null,
    stays: [{ unit: fields.unit, bed: fields.bed, from: at, to: null }],
  };
  st.patients.push(patient);
  return patient;
}

// Must run inside the commit that moves the patient out of the ER.
function leaveEr(patient, at) {
  if (patient.er && patient.er.leftAt === null) patient.er.leftAt = at;
}

// A return to the ER is a new visit: the finished record is archived and the patient shows as not triaged.
// Must run inside the commit that moves the patient into the ER.
function returnToEr(patient) {
  if (!patient.er?.leftAt) return;
  (patient.erVisits ??= []).push(patient.er);
  patient.er = null;
}

export function admitPatient(db, actor, input) {
  assertCan(actor, 'admit');
  for (const f of REQUIRED) if (blank(input[f])) throw new Error(`${f} is required`);
  checkUnit(input.unit);
  checkBedFree(db, input.unit, input.bed);
  // patientId is derived from mutate's result because the id is allocated inside the commit.
  const id = db.commit(actor, 'admit', pid => pid, `Admitted ${input.name} to ${input.unit} ${input.bed}`, st => {
    const at = db.now().toISOString();
    const patient = addPatient(db, st, input, at);
    onUnitChange(db, st, patient, at, actor);
    return patient.id;
  });
  return getPatient(db, id);
}

export function transferPatient(db, actor, patientId, { unit, bed }) {
  assertCan(actor, 'transfer');
  guardActive(getPatient(db, patientId));
  if (blank(unit)) throw new Error('unit is required');
  if (blank(bed)) throw new Error('bed is required');
  checkUnit(unit);
  checkBedFree(db, unit, bed);
  db.commit(actor, 'transfer', patientId, `Transferred to ${unit} ${bed}`, st => {
    const p = st.patients.find(x => x.id === patientId);
    const at = db.now().toISOString();
    if (currentStay(p).unit === 'ward' && unit !== 'ward') leaveWard(st, p, at);
    currentStay(p).to = at;
    p.stays.push({ unit, bed, from: at, to: null });
    if (unit === 'er') returnToEr(p);
    else leaveEr(p, at);
    onUnitChange(db, st, p, at, actor);
  });
  return getPatient(db, patientId);
}

// Ends the visit: stay, bundles, events, open orders and drafts; returns equipment; and sends specimens not yet
// sent, so that they can still be received and reported. Must run inside a commit, through its `afterLog`.
export function endVisit(db, st, actor, p, at, afterLog) {
  sendUnsent(db, st, actor, p.id, r => r.patientId === p.id, at, afterLog);
  if (currentStay(p).unit === 'ward') leaveWard(st, p, at);
  currentStay(p).to = at;
  p.dischargedAt = at;
  leaveEr(p, at);
  endAllBundles(st, p.id, at);
  returnAllFor(st, p.id, at, afterLog, actor, db);
  for (const o of st.orders) {
    if (o.patientId !== p.id || !OPEN.includes(o.status)) continue;
    o.status = 'cancelled';
    o.cancelledAt = at;
    o.cancelledBy = { name: actor.name, role: actor.role };
    o.cancelReason = 'Patient discharged';
  }
  for (const o of st.orders) {
    if (o.patientId !== p.id || o.status !== 'verified' || !o.details.continuous) continue;
    o.status = 'discontinued';
    o.discontinuedAt = at;
    o.discontinuedBy = { name: actor.name, role: actor.role };
  }
  for (const e of st.events) if (e.patientId === p.id && e.endedAt === null) e.endedAt = at;
  st.drafts = st.drafts.filter(d => d.patientId !== p.id);
}

export function dischargePatient(db, actor, patientId, summaryText) {
  assertCan(actor, 'discharge');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  // Someone admitted but still in the ER is boarding, not going home.
  if (currentStay(patient).unit === 'er' && ['ward', 'icu'].includes(patient.er?.decision?.kind)) {
    throw new Error('Change the ER decision to discharge home first');
  }
  if (blank(summaryText)) throw new Error('Discharge summary is required');
  db.commit(actor, 'discharge', patientId, 'Discharged', (st, afterLog) => {
    const p = st.patients.find(x => x.id === patientId);
    const at = db.now().toISOString();
    endVisit(db, st, actor, p, at, afterLog);
    st.notes.push({
      id: db.id('n'),
      patientId,
      kind: 'doctor',
      type: 'discharge',
      text: summaryText,
      author: { name: actor.name, role: actor.role },
      signedAt: at,
      parentId: null,
    });
  });
  return getPatient(db, patientId);
}
